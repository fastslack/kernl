import { readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SqliteDb } from "./db/sqlite.js";
import type { Neo4jClient } from "./db/neo4j.js";
import type { KernelHttpServer } from "./http-server.js";
import type {
  DashboardChannel,
  DashboardNavGroup,
  DashboardNavItem,
  DashboardPage,
  ModuleChannelMapping,
  DashboardDescriptor,
  KernelModule,
  ExtensibleModule,
  AgentPanelTab,
  CalendarSource,
} from "./types.js";
import { log } from "./logger.js";

/**
 * Minimal read surface the registry needs from ExtensionService. We keep this
 * local to avoid an import cycle with the extensions module.
 */
export interface ExtensionServiceLike {
  list(filter?: { status?: string; type?: string }): Array<{
    id: string;
    slug: string;
    status: string;
    manifest_json: string;
    /** Where the extension is installed; its bundle's mtime goes into the page version. */
    install_path?: string;
  }>;
}

// ── Manifest shape served to the frontend ────────────────

export interface DashboardManifest {
  navItems: DashboardNavItem[];
  /** New top-level sidebar groups contributed by modules/extensions. */
  navGroups: DashboardNavGroup[];
  stores: string[];
  fetchEndpoints: Array<{ url: string; store: string }>;
  wsChannelMap: Record<string, string[]>;
  modules: string[];
  pages: Array<{ path: string; label: string }>;
  /** Custom tabs contributed to the 3D agent/office panel (id → bound in the dashboard registry). */
  agentPanelTabs: AgentPanelTab[];
  /**
   * Frontend page bundles contributed by active extensions
   * (`frontend.pages` in their manifests). The dashboard's ext-host mounts
   * `/ext-assets/<slug>/<entry>?v=<version>` when the user navigates to
   * `/<view>`. `entry` is relative to the extension's frontend/ dir.
   */
  extPages: Array<{
    view: string;
    slug: string;
    /** The extension's manifest id: what an office records as `source_extension_id`. */
    extensionId?: string;
    entry: string;
    version: string;
    title?: string;
    /** WS channels the shell subscribes to while this view is open. */
    channels?: string[];
    /** Render the view full-bleed (no inner shell padding). */
    fullBleed?: boolean;
  }>;
  /**
   * 3D world plugins of active extensions (`frontend.worlds`): the dashboard
   * imports `/ext-assets/<slug>/<entry>?v=<version>` when an office of one of
   * `kinds` exists. Contract: assets/extensions/_shared/world-plugin.ts.
   */
  /**
   * Result renderers of active extensions (`frontend.toolRenderers`): for the named tools, the agent run views (LIVE,
   * HISTORY) import `/ext-assets/<slug>/<entry>?v=<version>` and call its `export` (default "mountTool") to draw the
   * call and its result instead of the plain text. Contract: assets/extensions/_shared/tool-renderer.ts.
   */
  extToolRenderers: Array<{ slug: string; entry: string; version: string; export: string; tools: string[] }>;
  /**
   * Live boxes of active extensions in the header (`frontend.header`): the dashboard shows one icon per entry and
   * calls `rpc` (one of the extension's own actions) for `{ count, rows, empty?, more_href? }`, drawing the rows itself.
   */
  extHeader: Array<{ slug: string; id: string; icon: HeaderBoxIcon; title: string | Record<string, string>; rpc: string }>;
  /**
   * Tabs active extensions add to the office modal (`frontend.officeTabs`), for offices of one of `kinds`: the
   * dashboard imports `/ext-assets/<slug>/<entry>?v=<version>` and calls its `export` (default "mountOfficeTab") with
   * the office. Contract: assets/extensions/_shared/office-tab.ts.
   */
  extOfficeTabs: Array<{
    slug: string; extensionId?: string; id: string; icon: OfficeTabIcon; title: string | Record<string, string>;
    entry: string; version: string; export: string; kinds: string[];
  }>;
  /**
   * Sections active extensions draw in Settings (`frontend.settingsPanel`), at most one each: the dashboard imports
   * `/ext-assets/<slug>/<entry>?v=<version>` and calls its `export` (default "mountSettings"). Contract:
   * assets/extensions/_shared/settings-panel.ts.
   */
  extSettingsPanels: Array<{ slug: string; title: string | Record<string, string>; icon: string; entry: string; version: string; export: string }>;
  /**
   * What active extensions add to the office modal's Today inbox (`frontend.officeInbox`), for offices of one of
   * `kinds`: `list` and `act` are the extension's own RPC actions.
   */
  extOfficeInbox: Array<{ slug: string; list: string; act: string; kinds: string[] }>;
  extWorlds: Array<{
    slug: string;
    entry: string;
    version: string;
    kinds: Array<{ id: string; offGrid?: boolean; labels?: Record<string, string> }>;
  }>;
}

/** The icons a header box may use: the header draws them, an extension only names one. */
export const HEADER_BOX_ICONS = ["pulse", "globe", "chart", "bolt", "users"] as const;
export type HeaderBoxIcon = (typeof HEADER_BOX_ICONS)[number];

/** The icons an office tab may use (the dashboard's own icon set). */
export const OFFICE_TAB_ICONS = ["grid", "branch", "check", "server", "play", "eye", "shield", "spark", "activity", "inbox"] as const;
export type OfficeTabIcon = (typeof OFFICE_TAB_ICONS)[number];

/** A title an extension gives in one language or per locale; "" when it gave none. */
function titleOf(v: unknown): string | Record<string, string> {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return "";
  const per = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === "string" && x)) as Record<string, string>;
  return Object.keys(per).length ? per : "";
}

// ── Registry ─────────────────────────────────────────────

export class DashboardRegistry {
  private channels = new Map<string, DashboardChannel>();
  private channelMappings: ModuleChannelMapping[] = [];
  private navItems: DashboardNavItem[] = [];
  private navGroups: DashboardNavGroup[] = [];
  private stores: string[] = [];
  private fetchEndpoints: Array<{ url: string; store: string }> = [];
  private customRouteRegistrars: Array<(server: KernelHttpServer, db: SqliteDb, neo4j: Neo4jClient) => void> = [];
  private registeredModules: string[] = [];
  private pages: DashboardPage[] = [];
  private agentPanelTabs: AgentPanelTab[] = [];
  private calendarSources = new Map<string, CalendarSource>();

  /**
   * Collect dashboard descriptor from a module.
   * Safe to call on any KernelModule — non-extensible modules are silently skipped.
   */
  registerModule(mod: KernelModule): void {
    const ext = mod as ExtensibleModule;
    if (typeof ext.getDashboardDescriptor !== "function") return;

    const desc = ext.getDashboardDescriptor();
    if (!desc) return;

    this.registeredModules.push(mod.name);

    if (desc.channels) {
      for (const ch of desc.channels) {
        if (this.channels.has(ch.name)) {
          log.warn(`DashboardRegistry: duplicate channel "${ch.name}" from module "${mod.name}", overwriting`);
        }
        this.channels.set(ch.name, ch);
      }
    }

    if (desc.channelMappings) {
      this.channelMappings.push(...desc.channelMappings);
    }

    if (desc.nav) {
      // Same rule the extension-manifest merge enforces, and the same one
      // `navGroups` below already had: one view id, one owner. Two modules
      // claiming it would put the tab on two dials with only one able to own
      // the route.
      for (const item of desc.nav) {
        const claimed = this.navItems.find((x) => x.id === item.id);
        if (claimed) {
          log.warn(
            `DashboardRegistry: duplicate nav id "${item.id}" from module "${mod.name}" ` +
              `(already registered under group "${claimed.group}"), ignoring`,
          );
          continue;
        }
        this.navItems.push({ ...item, module: item.module ?? mod.name });
      }
    }

    if (desc.navGroups) {
      for (const g of desc.navGroups) {
        if (this.navGroups.find((x) => x.id === g.id)) {
          log.warn(`DashboardRegistry: duplicate nav group "${g.id}" from module "${mod.name}", ignoring`);
          continue;
        }
        this.navGroups.push(g);
      }
    }

    if (desc.stores) {
      this.stores.push(...desc.stores);
    }

    if (desc.fetchEndpoints) {
      this.fetchEndpoints.push(...desc.fetchEndpoints);
    }

    if (desc.registerRoutes) {
      this.customRouteRegistrars.push(desc.registerRoutes);
    }

    if (desc.pages) {
      for (const page of desc.pages) {
        if (existsSync(page.filePath)) {
          this.pages.push(page);
        } else {
          log.warn(`DashboardRegistry: page file not found: ${page.filePath} (module "${mod.name}")`);
        }
      }
    }

    if (desc.agentPanelTabs) {
      for (const tab of desc.agentPanelTabs) {
        if (this.agentPanelTabs.find((x) => x.id === tab.id)) {
          log.warn(`DashboardRegistry: duplicate agent panel tab "${tab.id}" from module "${mod.name}", ignoring`);
          continue;
        }
        this.agentPanelTabs.push(tab);
      }
    }

    if (desc.calendarSources) {
      for (const src of desc.calendarSources) {
        if (this.calendarSources.has(src.id)) {
          log.warn(`DashboardRegistry: duplicate calendar source "${src.id}" from module "${mod.name}", overwriting`);
        }
        this.calendarSources.set(src.id, src);
      }
    }

    log.debug(
      `DashboardRegistry: registered module "${mod.name}" ` +
      `(${desc.channels?.length ?? 0} ch, ${desc.nav?.length ?? 0} nav, ${desc.pages?.length ?? 0} pages)`,
    );
  }

  /** Execute a registered channel's query function. Returns undefined if channel not found. */
  async queryChannel(name: string, db: SqliteDb, neo4j: Neo4jClient, params?: Record<string, string>): Promise<unknown | undefined> {
    const ch = this.channels.get(name);
    if (!ch) return undefined;
    return ch.query(db, neo4j, params);
  }

  /** Check if a channel is registered */
  hasChannel(name: string): boolean {
    return this.channels.has(name);
  }

  /** All registered channel names */
  getChannelNames(): string[] {
    return [...this.channels.keys()];
  }

  /**
   * Calendar sources contributed by registered modules, for `queryCalendar()`.
   * Unordered: the calendar sorts all sources by `order`.
   */
  getCalendarSources(): CalendarSource[] {
    return [...this.calendarSources.values()];
  }

  /** Merged channel mappings from all modules (tool-prefix → channels) */
  getChannelMappings(): ModuleChannelMapping[] {
    return this.channelMappings;
  }

  /**
   * Auto-generate GET /api/dashboard/{channel} for each registered channel,
   * serve module-declared static HTML pages, then call custom registerRoutes.
   */
  registerAllRoutes(server: KernelHttpServer, db: SqliteDb, neo4j: Neo4jClient): void {
    // Auto-register channel endpoints
    for (const [name, ch] of this.channels) {
      const path = `/api/dashboard/${name}`;
      server.route("GET", path, async () => {
        try {
          const data = await ch.query(db, neo4j);
          return data ? { available: true, ...(data as Record<string, unknown>) } : { available: false };
        } catch (err) {
          log.error(`Dashboard channel "${name}" query failed`, err);
          return { available: false };
        }
      });
      log.debug(`DashboardRegistry: auto-registered route ${path}`);
    }

    // Serve module-declared static HTML pages (HTML, so not server.route)
    for (const page of this.pages) {
      server.get(page.path, (_req: IncomingMessage, res: ServerResponse) => {
        try {
          const html = readFileSync(page.filePath, "utf-8");
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(html);
        } catch (err) {
          log.error(`Failed to serve page ${page.path}`, err);
          res.writeHead(500);
          res.end("Internal Server Error");
        }
      });
      log.debug(`DashboardRegistry: auto-registered page ${page.path}`);
    }

    // Custom route registrars from module descriptors
    for (const register of this.customRouteRegistrars) {
      register(server, db, neo4j);
    }
  }

  /**
   * Build the frontend manifest. When `extensionService` is provided, also
   * merges `frontend.navItems` and `frontend.navGroups` declared in the
   * manifests of all extensions with `status='active'`. This lets every
   * sidebar tab be contributed by a toggleable extension — nothing in the
   * sidebar needs to be hardcoded at runtime.
   */
  getManifest(extensionService?: ExtensionServiceLike): DashboardManifest {
    // Build wsChannelMap: moduleKey → channel names
    const wsChannelMap: Record<string, string[]> = {};
    for (const m of this.channelMappings) {
      wsChannelMap[m.moduleKey] = m.channels;
    }

    const navItems = [...this.navItems];
    const navGroups = [...this.navGroups];
    const agentPanelTabs = [...this.agentPanelTabs];
    const extPages: DashboardManifest["extPages"] = [];
    const extWorlds: DashboardManifest["extWorlds"] = [];
    const extToolRenderers: DashboardManifest["extToolRenderers"] = [];
    const extHeader: DashboardManifest["extHeader"] = [];
    const extOfficeTabs: DashboardManifest["extOfficeTabs"] = [];
    const extSettingsPanels: DashboardManifest["extSettingsPanels"] = [];
    const extOfficeInbox: DashboardManifest["extOfficeInbox"] = [];

    if (extensionService) {
      try {
        const active = extensionService.list({ status: "active" });
        for (const row of active) {
          try {
            const manifest = JSON.parse(row.manifest_json) as {
              id?: string;
              slug?: string;
              version?: string;
              agentPanelTabs?: AgentPanelTab[];
              frontend?: {
                nav?: Partial<DashboardNavItem> & Record<string, unknown>;
                navItems?: Array<Partial<DashboardNavItem> & Record<string, unknown>>;
                navGroups?: DashboardNavGroup[];
                pages?: Array<{
                  view?: string;
                  entry?: string;
                  title?: string;
                  channels?: string[];
                  fullBleed?: boolean;
                }>;
                toolRenderers?: Array<{ tools?: string[]; entry?: string; export?: string }>;
                header?: Array<{ id?: unknown; icon?: unknown; title?: unknown; rpc?: unknown }>;
                officeTabs?: Array<{ id?: unknown; icon?: unknown; title?: unknown; entry?: unknown; export?: unknown; kinds?: unknown }>;
                settingsPanel?: { title?: unknown; icon?: unknown; entry?: unknown; export?: unknown };
                officeInbox?: { list?: unknown; act?: unknown; kinds?: unknown };
                worlds?: Array<{
                  entry?: string;
                  kinds?: Array<{ id: string; offGrid?: boolean; labels?: Record<string, string> }>;
                }>;
              };
            };

            // Tabs contributed declaratively by any active extension (id must be
            // bound to a Svelte component in the dashboard's panel-tab registry).
            for (const tab of manifest.agentPanelTabs ?? []) {
              if (!tab?.id || !tab?.label) continue;
              if (!agentPanelTabs.find((x) => x.id === tab.id)) agentPanelTabs.push(tab);
            }

            const frontend = manifest.frontend;
            if (!frontend) continue;
            // The bundle URL is cached for a year (?v=…, immutable), so the version also carries the file's
            // mtime: a bundle replaced in place (a hotfix, a rebuild without a version bump) reaches the browser.
            const stamp = (entry: string): string => {
              const base = manifest.version ?? "0.0.0";
              try {
                const dir = row.install_path;
                return dir ? `${base}+${Math.floor(statSync(join(dir, "frontend", entry)).mtimeMs).toString(36)}` : base;
              } catch { return base; }
            };

            // Frontend page bundles — one entry per view; first writer wins.
            // `entry` is normalized to be relative to the extension's
            // frontend/ dir (what /ext-assets/:slug/* serves from), so the
            // host can import `/ext-assets/<slug>/<entry>` directly.
            for (const p of frontend.pages ?? []) {
              if (!p?.view || !p?.entry) continue;
              if (extPages.find((x) => x.view === p.view)) continue;
              extPages.push({
                view: p.view,
                slug: row.slug,
                extensionId: manifest.id,
                entry: p.entry.replace(/^frontend\//, ""),
                version: stamp(p.entry.replace(/^frontend\//, "")),
                title: p.title,
                channels: Array.isArray(p.channels)
                  ? p.channels.filter((c): c is string => typeof c === "string")
                  : undefined,
                fullBleed: p.fullBleed === true ? true : undefined,
              });
            }

            // 3D world plugin bundles (entry relative to frontend/, like pages).
            for (const w of frontend.worlds ?? []) {
              if (!w?.entry || !Array.isArray(w.kinds) || w.kinds.length === 0) continue;
              extWorlds.push({
                slug: row.slug,
                entry: w.entry.replace(/^frontend\//, ""),
                version: stamp(w.entry.replace(/^frontend\//, "")),
                kinds: w.kinds.filter((k: { id: string }) => typeof k?.id === "string"),
              });
            }

            // Tool result renderers (entry relative to frontend/, like pages). A tool another extension already
            // renders keeps its first renderer.
            for (const r of frontend.toolRenderers ?? []) {
              if (!r?.entry || !Array.isArray(r.tools)) continue;
              const taken = new Set(extToolRenderers.flatMap((x) => x.tools));
              const tools = r.tools.filter((t): t is string => typeof t === "string" && /^[\w.:-]{1,128}$/.test(t) && !taken.has(t));
              if (!tools.length) continue;
              const entry = r.entry.replace(/^frontend\//, "");
              const exp = typeof r.export === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(r.export) ? r.export : "mountTool";
              extToolRenderers.push({ slug: row.slug, entry, version: stamp(entry), export: exp, tools });
            }

            // Header live boxes: the rpc has to be one of the extension's own actions (its slug's namespace).
            for (const h of frontend.header ?? []) {
              const id = typeof h?.id === "string" && /^[\w-]{1,40}$/.test(h.id) ? h.id : "";
              const rpc = typeof h?.rpc === "string" && h.rpc.startsWith(`${row.slug}.`) && /^[\w.:-]{1,128}$/.test(h.rpc) ? h.rpc : "";
              const title = titleOf(h?.title);
              if (!id || !rpc || !title || extHeader.some((x) => x.slug === row.slug && x.id === id)) continue;
              const icon = (HEADER_BOX_ICONS as readonly string[]).includes(String(h.icon)) ? h.icon as HeaderBoxIcon : "pulse";
              extHeader.push({ slug: row.slug, id, icon, title, rpc });
            }

            // Office modal tabs: one bundle export per tab, shown on offices of the kinds it names.
            for (const o of frontend.officeTabs ?? []) {
              const id = typeof o?.id === "string" && /^[\w-]{1,40}$/.test(o.id) ? o.id : "";
              const raw = typeof o?.entry === "string" ? o.entry.replace(/^frontend\//, "") : "";
              const entry = raw && !raw.startsWith("/") && !raw.split("/").includes("..") && /^[\w./-]{1,200}$/.test(raw) ? raw : "";
              const title = titleOf(o?.title);
              const kinds = Array.isArray(o?.kinds) ? (o.kinds as unknown[]).filter((k): k is string => typeof k === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(k)).slice(0, 8) : [];
              if (!id || !entry || !title || !kinds.length || extOfficeTabs.some((x) => x.slug === row.slug && x.id === id)) continue;
              const icon = (OFFICE_TAB_ICONS as readonly string[]).includes(String(o.icon)) ? o.icon as OfficeTabIcon : "grid";
              const exp = typeof o.export === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(o.export) ? o.export : "mountOfficeTab";
              extOfficeTabs.push({ slug: row.slug, extensionId: manifest.id, id, icon, title, entry, version: stamp(entry), export: exp, kinds });
            }

            // The extension's own section in Settings.
            const sp = frontend.settingsPanel;
            if (sp && typeof sp === "object") {
              const raw = typeof sp.entry === "string" ? sp.entry.replace(/^frontend\//, "") : "";
              const entry = raw && !raw.startsWith("/") && !raw.split("/").includes("..") && /^[\w./-]{1,200}$/.test(raw) ? raw : "";
              const title = titleOf(sp.title);
              const exp = typeof sp.export === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(sp.export) ? sp.export : "mountSettings";
              if (entry && title) extSettingsPanels.push({ slug: row.slug, title, icon: typeof sp.icon === "string" ? sp.icon.slice(0, 16) : "", entry, version: stamp(entry), export: exp });
            }

            // Today's inbox: the extension's own list/act actions, for the office kinds it names.
            const ib = frontend.officeInbox;
            if (ib && typeof ib === "object") {
              const own = (v: unknown) => typeof v === "string" && v.startsWith(`${row.slug}.`) && /^[a-z][a-z0-9-]*\.[A-Za-z][\w]{0,63}$/.test(v) ? v : "";
              const list = own(ib.list), act = own(ib.act);
              const kinds = Array.isArray(ib.kinds) ? (ib.kinds as unknown[]).filter((k): k is string => typeof k === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(k)).slice(0, 8) : [];
              if (list && act && kinds.length) extOfficeInbox.push({ slug: row.slug, list, act, kinds });
            }

            // Merge groups (first writer wins — hardcoded and already-seen groups protected).
            for (const g of frontend.navGroups ?? []) {
              if (!navGroups.find((x) => x.id === g.id)) navGroups.push(g);
            }

            const contributed: Array<Partial<DashboardNavItem> & Record<string, unknown>> = [];
            if (frontend.nav) contributed.push(frontend.nav);
            if (Array.isArray(frontend.navItems)) contributed.push(...frontend.navItems);

            for (const raw of contributed) {
              const id = (typeof raw.id === "string" && raw.id) || row.slug;
              if (!raw.group || !raw.label || !raw.icon) continue;
              // One view id belongs to exactly one group. The id is the URL
              // segment and the dashboard maps each segment to a single group
              // (`viewToGroup`), so the same id in two groups cannot render
              // correctly: it shows up on both dials while only one of them can
              // own the view, leaving the tab permanently unlit on the other.
              //
              // Keyed on (id, group) this check let exactly that through —
              // torrents shipped under `people` from its module descriptor and
              // `leisure` from its manifest, and both survived. First
              // registration wins; a second claim is dropped and reported,
              // because silently picking one is how the original went unnoticed.
              const claimed = navItems.find((x) => x.id === id);
              if (claimed) {
                if (claimed.group !== raw.group) {
                  log.warn(
                    `DashboardRegistry: extension ${row.slug} claims nav id "${id}" for group ` +
                      `"${String(raw.group)}", but it is already registered under "${claimed.group}". ` +
                      `Ignoring the duplicate — declare the tab in exactly one place.`,
                  );
                }
                continue;
              }
              const item: DashboardNavItem = {
                id,
                // NOT String(): a localized label is a { locale: text } map and
                // stringifying it yields "[object Object]" on the user's dial.
                label: (typeof raw.label === "object" && raw.label !== null
                  ? (raw.label as Record<string, string>)
                  : String(raw.label)),
                icon: String(raw.icon),
                group: String(raw.group),
                order: typeof raw.order === "number" ? raw.order : undefined,
                path: typeof raw.path === "string" ? raw.path : undefined,
                parent: typeof raw.parent === "string" ? raw.parent : undefined,
                requires: typeof raw.requires === "string" ? raw.requires : undefined,
                module: row.slug,
              };
              navItems.push(item);
            }
          } catch (err) {
            log.warn(`DashboardRegistry: failed to parse manifest for extension ${row.slug}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } catch (err) {
        log.warn(`DashboardRegistry: failed to enumerate extensions: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      navItems,
      navGroups,
      stores: this.stores,
      fetchEndpoints: this.fetchEndpoints,
      wsChannelMap,
      modules: this.registeredModules,
      pages: this.pages.map(p => ({
        path: p.path,
        label: p.path.replace(/^\//, "").replace(/-/g, " "),
      })),
      agentPanelTabs,
      extPages,
      extWorlds,
      extToolRenderers,
      extHeader,
      extOfficeTabs,
      extSettingsPanels,
      extOfficeInbox,
    };
  }

  /** Names of modules that registered a descriptor */
  getRegisteredModules(): string[] {
    return this.registeredModules;
  }
}
