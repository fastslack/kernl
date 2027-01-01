import { describe, it, expect } from "bun:test";
import { DashboardRegistry } from "../src/core/dashboard-registry.js";
import type { KernelModule, ExtensibleModule, DashboardDescriptor, ModuleContext } from "../src/core/types.js";
import type { ExtensionServiceLike } from "../src/core/dashboard-registry.js";
import { extensionManifestSchema } from "../src/modules/extensions/schema.js";

// ── Helpers ────────────────────────────────────────────

function makeModule(name: string): KernelModule {
  return {
    name,
    async initialize() {},
    getTools() { return []; },
    async shutdown() {},
  };
}

function makeExtensibleModule(name: string, descriptor: DashboardDescriptor | null): ExtensibleModule {
  return {
    ...makeModule(name),
    getDashboardDescriptor() { return descriptor; },
  };
}

// ── Tests ──────────────────────────────────────────────

describe("DashboardRegistry", () => {
  it("ignores non-extensible modules", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(makeModule("tasks"));
    expect(reg.getRegisteredModules()).toEqual([]);
    expect(reg.getChannelNames()).toEqual([]);
  });

  it("ignores extensible modules returning null descriptor", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(makeExtensibleModule("tasks", null));
    expect(reg.getRegisteredModules()).toEqual([]);
  });

  it("registers channels from descriptor", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(makeExtensibleModule("finance", {
      channels: [
        { name: "finance", query: () => ({ totalBalanceCents: 1000 }) },
      ],
    }));

    expect(reg.getRegisteredModules()).toEqual(["finance"]);
    expect(reg.getChannelNames()).toEqual(["finance"]);
    expect(reg.hasChannel("finance")).toBe(true);
    expect(reg.hasChannel("nonexistent")).toBe(false);
  });

  it("queryChannel executes the registered query function", async () => {
    const reg = new DashboardRegistry();
    const queryFn = () => ({ accounts: [], totalBalanceCents: 5000 });
    reg.registerModule(makeExtensibleModule("finance", {
      channels: [{ name: "finance", query: queryFn }],
    }));

    const result = await reg.queryChannel("finance", {} as any, {} as any);
    expect(result).toEqual({ accounts: [], totalBalanceCents: 5000 });
  });

  it("queryChannel returns undefined for unregistered channels", async () => {
    const reg = new DashboardRegistry();
    const result = await reg.queryChannel("nonexistent", {} as any, {} as any);
    expect(result).toBeUndefined();
  });

  it("collects channel mappings from multiple modules", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(makeExtensibleModule("finance", {
      channelMappings: [{ moduleKey: "finance", channels: ["finance"] }],
    }));
    reg.registerModule(makeExtensibleModule("notes", {
      channelMappings: [{ moduleKey: "notes", channels: ["notes"] }],
    }));

    const mappings = reg.getChannelMappings();
    expect(mappings).toHaveLength(2);
    expect(mappings[0].moduleKey).toBe("finance");
    expect(mappings[1].moduleKey).toBe("notes");
  });

  it("builds manifest with all registered data", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(makeExtensibleModule("finance", {
      channels: [{ name: "finance", query: () => null }],
      channelMappings: [{ moduleKey: "finance", channels: ["finance"] }],
      stores: ["finance"],
      fetchEndpoints: [{ url: "/api/dashboard/finance", store: "finance" }],
    }));

    const manifest = reg.getManifest();
    expect(manifest.modules).toEqual(["finance"]);
    expect(manifest.stores).toEqual(["finance"]);
    expect(manifest.fetchEndpoints).toEqual([{ url: "/api/dashboard/finance", store: "finance" }]);
    expect(manifest.wsChannelMap).toEqual({ finance: ["finance"] });
  });

  it("collects nav items", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(makeExtensibleModule("finance", {
      nav: [{ id: "finance", label: "Finance", icon: "💰", group: "finance" }],
    }));

    const manifest = reg.getManifest();
    expect(manifest.navItems).toHaveLength(1);
    expect(manifest.navItems[0].id).toBe("finance");
  });

  it("overwrites duplicate channel names with warning", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(makeExtensibleModule("mod1", {
      channels: [{ name: "shared", query: () => ({ from: "mod1" }) }],
    }));
    reg.registerModule(makeExtensibleModule("mod2", {
      channels: [{ name: "shared", query: () => ({ from: "mod2" }) }],
    }));

    // Last one wins
    expect(reg.getChannelNames()).toEqual(["shared"]);
  });
});

/*
 * A view id is the URL segment, and the dashboard maps each one to exactly one
 * group (`viewToGroup`). Letting the same id land in two groups therefore can
 * never render correctly: the tab appears on both dials, but only one of them
 * can own the view, so on the other it never highlights.
 *
 * This is not hypothetical — the torrents extension declared `torrents` under
 * `people` from its module descriptor and under `leisure` from its manifest,
 * and both survived a dedup keyed on (id, group).
 */
describe("DashboardRegistry — one view id, one group", () => {
  function extStub(manifests: Array<Record<string, unknown>>): ExtensionServiceLike {
    return {
      list: () =>
        manifests.map((m, i) => ({
          id: `ext${i}`,
          slug: String(m.slug ?? `ext${i}`),
          status: "active",
          manifest_json: JSON.stringify(m),
        })),
    };
  }

  it("keeps the module's nav item when an extension manifest claims the same id for another group", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(
      makeExtensibleModule("torrents", {
        nav: [{ id: "torrents", label: "Torrents", icon: "🧲", group: "people", order: 6 }],
      }),
    );

    const manifest = reg.getManifest(
      extStub([
        {
          slug: "torrents",
          frontend: {
            navItems: [{ id: "torrents", label: "Torrents", icon: "🧲", group: "leisure", order: 40 }],
          },
        },
      ]),
    );

    const torrents = manifest.navItems.filter((i) => i.id === "torrents");
    expect(torrents).toHaveLength(1);
    expect(torrents[0].group).toBe("people"); // first registration wins
  });

  it("does not let two extensions claim one view id for different groups", () => {
    const reg = new DashboardRegistry();
    const manifest = reg.getManifest(
      extStub([
        { slug: "a", frontend: { navItems: [{ id: "shared", label: "A", icon: "①", group: "leisure" }] } },
        { slug: "b", frontend: { navItems: [{ id: "shared", label: "B", icon: "②", group: "people" }] } },
      ]),
    );

    const shared = manifest.navItems.filter((i) => i.id === "shared");
    expect(shared).toHaveLength(1);
    expect(shared[0].group).toBe("leisure");
  });

  it("does not let two in-process modules claim one view id", () => {
    const reg = new DashboardRegistry();
    reg.registerModule(
      makeExtensibleModule("a", { nav: [{ id: "shared", label: "A", icon: "①", group: "leisure" }] }),
    );
    reg.registerModule(
      makeExtensibleModule("b", { nav: [{ id: "shared", label: "B", icon: "②", group: "people" }] }),
    );

    const shared = reg.getManifest().navItems.filter((i) => i.id === "shared");
    expect(shared).toHaveLength(1);
    expect(shared[0].group).toBe("leisure");
  });

  it("still allows distinct ids inside the same group", () => {
    const reg = new DashboardRegistry();
    const manifest = reg.getManifest(
      extStub([
        {
          slug: "a",
          frontend: {
            navItems: [
              { id: "one", label: "One", icon: "①", group: "leisure" },
              { id: "two", label: "Two", icon: "②", group: "leisure" },
            ],
          },
        },
      ]),
    );
    expect(manifest.navItems.map((i) => i.id).sort()).toEqual(["one", "two"]);
  });
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("extension page bundles: cache key", () => {
  it("the page version carries the bundle's mtime, so a bundle replaced in place reaches the browser", () => {
    const dir = mkdtempSync(join(tmpdir(), "ext-page-"));
    try {
      mkdirSync(join(dir, "frontend"));
      const file = join(dir, "frontend", "entry.js");
      writeFileSync(file, "export {}");
      const manifest = { slug: "growth", version: "0.8.9", frontend: { pages: [{ view: "growth", entry: "frontend/entry.js" }] } };
      const svc = { list: () => [{ slug: "growth", manifest_json: JSON.stringify(manifest), install_path: dir }] } as unknown as ExtensionServiceLike;
      utimesSync(file, new Date(1_800_000_000_000), new Date(1_800_000_000_000));
      const first = new DashboardRegistry().getManifest(svc).extPages[0].version;
      expect(first.startsWith("0.8.9+")).toBe(true);
      utimesSync(file, new Date(1_800_000_100_000), new Date(1_800_000_100_000));
      expect(new DashboardRegistry().getManifest(svc).extPages[0].version).not.toBe(first);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("without the install folder it is the manifest version", () => {
    const manifest = { slug: "x", version: "1.2.3", frontend: { pages: [{ view: "x", entry: "entry.js" }] } };
    const svc = { list: () => [{ slug: "x", manifest_json: JSON.stringify(manifest) }] } as unknown as ExtensionServiceLike;
    expect(new DashboardRegistry().getManifest(svc).extPages[0].version).toBe("1.2.3");
  });
});

describe("extension tool renderers", () => {
  const svcOf = (...rows: Array<{ slug: string; frontend: unknown }>) => ({
    list: () => rows.map((r) => ({ slug: r.slug, manifest_json: JSON.stringify({ slug: r.slug, version: "2.0.0", frontend: r.frontend }) })),
  }) as unknown as ExtensionServiceLike;

  it("lists each extension's renderer with its tools, entry relative to frontend/ and the export to call", () => {
    const m = new DashboardRegistry().getManifest(svcOf({
      slug: "devops",
      frontend: { toolRenderers: [{ tools: ["kernel_devops_e2e_run", "kernel_devops_e2e_inspect"], entry: "frontend/entry.js" }] },
    }));
    expect(m.extToolRenderers).toEqual([
      { slug: "devops", entry: "entry.js", version: "2.0.0", export: "mountTool", tools: ["kernel_devops_e2e_run", "kernel_devops_e2e_inspect"] },
    ]);
  });

  it("a tool keeps its first renderer, and bad names or exports are dropped", () => {
    const m = new DashboardRegistry().getManifest(svcOf(
      { slug: "a", frontend: { toolRenderers: [{ tools: ["t1"], entry: "frontend/a.js", export: "drawIt" }] } },
      { slug: "b", frontend: { toolRenderers: [{ tools: ["t1", "t2", "bad name"], entry: "b.js", export: "not valid!" }] } },
    ));
    expect(m.extToolRenderers).toEqual([
      { slug: "a", entry: "a.js", version: "2.0.0", export: "drawIt", tools: ["t1"] },
      { slug: "b", entry: "b.js", version: "2.0.0", export: "mountTool", tools: ["t2"] },
    ]);
  });
});

describe("extension header boxes", () => {
  const svcOf = (...rows: Array<{ slug: string; frontend: unknown }>) => ({
    list: () => rows.map((r) => ({ slug: r.slug, manifest_json: JSON.stringify({ slug: r.slug, version: "1.0.0", frontend: r.frontend }) })),
  }) as unknown as ExtensionServiceLike;

  it("lists each box with its icon, title and the extension's own rpc", () => {
    const m = new DashboardRegistry().getManifest(svcOf({ slug: "acme", frontend: { header: [{ id: "live", icon: "globe", title: { es: "En vivo", en: "Live" }, rpc: "acme.header.live" }] } }));
    expect(m.extHeader).toEqual([{ slug: "acme", id: "live", icon: "globe", title: { es: "En vivo", en: "Live" }, rpc: "acme.header.live" }]);
  });

  it("drops an rpc of another extension, a bad id or no title, and an unknown icon falls back to pulse", () => {
    const m = new DashboardRegistry().getManifest(svcOf({ slug: "acme", frontend: { header: [
      { id: "steal", title: "x", rpc: "other.secret" }, { id: "bad id!", title: "x", rpc: "acme.a" }, { id: "nt", rpc: "acme.a" },
      { id: "ok", icon: "rocket", title: "Live", rpc: "acme.live" }, { id: "ok", title: "again", rpc: "acme.live" },
    ] } }));
    expect(m.extHeader).toEqual([{ slug: "acme", id: "ok", icon: "pulse", title: "Live", rpc: "acme.live" }]);
  });
});

describe("extension office tabs", () => {
  const svcOf = (...rows: Array<{ slug: string; frontend: unknown }>) => ({
    list: () => rows.map((r) => ({ slug: r.slug, manifest_json: JSON.stringify({ slug: r.slug, version: "1.0.0", frontend: r.frontend }) })),
  }) as unknown as ExtensionServiceLike;

  it("lists each tab with its kinds, entry, export and the extension's version", () => {
    const m = new DashboardRegistry().getManifest(svcOf({ slug: "acme", frontend: { officeTabs: [
      { id: "work", icon: "branch", title: { es: "Trabajo", en: "Work" }, entry: "frontend/entry.js", kinds: ["dev"] },
    ] } }));
    expect(m.extOfficeTabs).toEqual([{ slug: "acme", id: "work", icon: "branch", title: { es: "Trabajo", en: "Work" }, entry: "entry.js", version: "1.0.0", export: "mountOfficeTab", kinds: ["dev"] }]);
  });

  it("drops a tab with no kinds, a bad id, no title or an unsafe entry, and an unknown icon falls back to grid", () => {
    const m = new DashboardRegistry().getManifest(svcOf({ slug: "acme", frontend: { officeTabs: [
      { id: "nk", title: "x", entry: "frontend/entry.js", kinds: [] },
      { id: "bad id!", title: "x", entry: "frontend/entry.js", kinds: ["dev"] },
      { id: "nt", entry: "frontend/entry.js", kinds: ["dev"] },
      { id: "up", title: "x", entry: "../secret.js", kinds: ["dev"] },
      { id: "ok", icon: "rocket", title: "Tests", entry: "entry.js", export: "mountTests", kinds: ["dev", "Bad Kind"] },
      { id: "ok", title: "again", entry: "entry.js", kinds: ["dev"] },
    ] } }));
    expect(m.extOfficeTabs).toEqual([{ slug: "acme", id: "ok", icon: "grid", title: "Tests", entry: "entry.js", version: "1.0.0", export: "mountTests", kinds: ["dev"] }]);
  });
});

describe("extension settings panels", () => {
  const panelsOf = (settingsPanel: unknown) => new DashboardRegistry().getManifest({
    list: () => [{ slug: "acme", manifest_json: JSON.stringify({ slug: "acme", version: "1.0.0", frontend: { settingsPanel } }) }],
  } as unknown as ExtensionServiceLike).extSettingsPanels;

  it("lists the panel with its entry, export and the extension's version", () => {
    expect(panelsOf({ title: { es: "Tienda", en: "Shop" }, icon: "🛍️", entry: "frontend/entry.js" }))
      .toEqual([{ slug: "acme", title: { es: "Tienda", en: "Shop" }, icon: "🛍️", entry: "entry.js", version: "1.0.0", export: "mountSettings" }]);
  });
  it("drops a panel with no title or an unsafe entry", () => {
    expect(panelsOf({ entry: "frontend/entry.js" })).toEqual([]);
    expect(panelsOf({ title: "x", entry: "../secret.js" })).toEqual([]);
    expect(panelsOf(undefined)).toEqual([]);
  });
  it("survives the manifest schema", () => {
    const frontend = { settingsPanel: { title: "Shop", entry: "frontend/entry.js", export: "mountSettings" } };
    const r = extensionManifestSchema.safeParse({ $schema: "kernl://extension/v1", id: "com.acme.shop", slug: "shop", name: "Shop", version: "1.0.0", type: "module", description: "A shop", author: "Acme", license: "MIT", category: "productivity", frontend });
    expect(r.error?.issues ?? []).toEqual([]);
    expect(r.data?.frontend?.settingsPanel).toEqual(frontend.settingsPanel);
  });
});

describe("extension office inbox", () => {
  const svcOf = (...rows: Array<{ slug: string; frontend: unknown }>) => ({
    list: () => rows.map((r) => ({ slug: r.slug, manifest_json: JSON.stringify({ slug: r.slug, version: "1.0.0", frontend: r.frontend }) })),
  }) as unknown as ExtensionServiceLike;

  it("lists an extension's inbox with its actions and kinds", () => {
    const m = new DashboardRegistry().getManifest(svcOf({ slug: "acme", frontend: { officeInbox: { list: "acme.inbox", act: "acme.inboxAct", kinds: ["dev"] } } }));
    expect(m.extOfficeInbox).toEqual([{ slug: "acme", list: "acme.inbox", act: "acme.inboxAct", kinds: ["dev"] }]);
  });
  it("drops an inbox that reads or acts through another extension", () => {
    const m = new DashboardRegistry().getManifest(svcOf(
      { slug: "acme", frontend: { officeInbox: { list: "other.inbox", act: "acme.inboxAct", kinds: ["dev"] } } },
      { slug: "beta", frontend: { officeInbox: { list: "beta.inbox", act: "other.act", kinds: ["dev"] } } },
    ));
    expect(m.extOfficeInbox).toEqual([]);
  });
  it("drops an inbox with no valid kind", () => {
    const m = new DashboardRegistry().getManifest(svcOf({ slug: "acme", frontend: { officeInbox: { list: "acme.inbox", act: "acme.inboxAct", kinds: ["Bad Kind"] } } }));
    expect(m.extOfficeInbox).toEqual([]);
  });
});
