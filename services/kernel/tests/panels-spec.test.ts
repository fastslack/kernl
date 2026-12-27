// tests/panels-spec.test.ts
import { describe, it, expect } from "bun:test";
import { parsePanelSpec } from "../src/modules/panels/spec.js";

const base = {
  version: 1,
  sources: { ledger: { type: "state-file", path: "ledger.json" }, events: { type: "collection", name: "events" } },
  views: [
    { id: "issues", title: { es: "Issues" }, component: "board", data: "ledger:$.issues", columns: "state", detail: "issue" },
    { id: "issue", title: "Issue", component: "detail", data: "ledger:$.issues[{{key}}]", actions: ["nota"] },
    { id: "vigia", title: "Vigía", component: "form", action: "vigia.mode" },
    { id: "flujo", title: "Flujo", component: "timeline", data: "events:$", time: "at", text: "{{text}}" },
  ],
  anchors: [{ object: "wall-board", view: "issues" }],
  actions: {
    "vigia.mode": { type: "letter", label: "Mandar", to: "acme-vigia",
      subject: { by: "mode", cases: { uno: "TOMAR {{issue}}", ronda: "RONDA" } },
      input: { type: "object", required: ["mode"], properties: { mode: { type: "string", enum: ["uno", "ronda"] }, issue: { type: "string", visibleIf: { mode: "uno" } } } },
      confirm: { es: "¿Mandar?" } },
    nota: { type: "record", label: "Nota", collection: "notes", key: "{{key}}" },
    continuo: { type: "schedule", label: "Continuo", agent: "acme-vigia", state: "on" },
    ronda: { type: "run", label: "Ronda", agent: "acme-vigia", goal: "Ronda del vigía." },
  },
};
const ctx = { agentSlugs: ["acme-vigia", "acme-integrador"] };

describe("parsePanelSpec", () => {
  it("accepts a complete v1 spec", () => {
    const r = parsePanelSpec(base, ctx);
    expect(r.ok).toBe(true);
  });
  it("rejects an unknown component, version and source type", () => {
    expect(parsePanelSpec({ ...base, version: 2 }, ctx).ok).toBe(false);
    expect(parsePanelSpec({ ...base, views: [{ ...base.views[0], component: "iframe" }] }, ctx).ok).toBe(false);
    expect(parsePanelSpec({ ...base, sources: { x: { type: "http", url: "http://a" } } }, ctx).ok).toBe(false);
  });
  it("accepts what an empty view says, linking only inside LifeKernl", () => {
    const withLink = (href: string) => ({ ...base, views: [{ ...base.views[0], empty: { text: { es: "Nada" }, link: { label: "Ir", href } } }, ...base.views.slice(1)] });
    expect(parsePanelSpec(withLink("/devops?open=engine"), ctx).ok).toBe(true);
    for (const href of ["https://example.com", "//example.com", "/\\example.com", "javascript:alert(1)"]) expect(parsePanelSpec(withLink(href), ctx).ok).toBe(false);
  });
  it("accepts a quieter second line under a table field", () => {
    const table = { id: "t2", title: "T", component: "table", data: `${Object.keys(base.sources)[0]}:$`, fields: [{ key: "name", label: "Nombre", sub: "city" }] };
    expect(parsePanelSpec({ ...base, views: [...base.views, table] }, ctx).ok).toBe(true);
  });
  it("accepts board counts from a declared source, and refuses them elsewhere", () => {
    const board = { id: "b", title: "B", component: "board", data: `${Object.keys(base.sources)[0]}:$`, columns: "state" };
    const src = Object.keys(base.sources)[0];
    expect(parsePanelSpec({ ...base, views: [...base.views, { ...board, counts: `${src}:$.totals` }] }, ctx).ok).toBe(true);
    const err = (v: unknown) => { const r = parsePanelSpec({ ...base, views: [...base.views, v] }, ctx); return r.ok ? "" : r.error; };
    expect(err({ ...board, counts: "ghost:$" })).toContain('unknown source "ghost" in counts');
    expect(err({ ...board, id: "t", component: "table", counts: `${src}:$` })).toContain("counts is only for a board");
  });
  it("accepts a board notice from a declared source, and refuses it elsewhere", () => {
    const src = Object.keys(base.sources)[0];
    const board = { id: "b", title: "B", component: "board", data: `${src}:$`, columns: "state" };
    expect(parsePanelSpec({ ...base, views: [...base.views, { ...board, notice: `${src}:$.notice` }] }, ctx).ok).toBe(true);
    const err = (v: unknown) => { const r = parsePanelSpec({ ...base, views: [...base.views, v] }, ctx); return r.ok ? "" : r.error; };
    expect(err({ ...board, notice: "ghost:$" })).toContain('unknown source "ghost" in notice');
    expect(err({ ...board, id: "t", component: "table", notice: `${src}:$` })).toContain("notice is only for a board");
  });
  it("accepts a module channel with string params, and nothing else in it", () => {
    const withChannel = (src: unknown) => parsePanelSpec({ ...base, sources: { ...base.sources, pipe: src } }, ctx);
    expect(withChannel({ type: "channel", name: "salesPanel", params: { project: "acme" } }).ok).toBe(true);
    expect(withChannel({ type: "channel", name: "salesPanel", params: { project: 3 } }).ok).toBe(false);
    expect(withChannel({ type: "channel", name: "../etc", params: {} }).ok).toBe(false);
    expect(withChannel({ type: "channel", name: "salesPanel", url: "http://a" }).ok).toBe(false);
  });
  it("rejects broken references with the exact reason", () => {
    const badSource = parsePanelSpec({ ...base, views: [{ ...base.views[0], data: "nope:$" }] }, ctx);
    expect(badSource).toEqual({ ok: false, error: expect.stringContaining('unknown source "nope"') });
    const badDetail = parsePanelSpec({ ...base, views: [{ ...base.views[0], detail: "ghost" }] }, ctx);
    expect(badDetail.ok ? "" : badDetail.error).toContain('unknown view "ghost"');
    const badAction = parsePanelSpec({ ...base, views: [{ ...base.views[1], actions: ["ghost"] }] }, ctx);
    expect(badAction.ok ? "" : badAction.error).toContain('unknown action "ghost"');
    const badAgent = parsePanelSpec({ ...base, actions: { ...base.actions, ronda: { type: "run", label: "R", agent: "other-office-agent", goal: "x" } } }, ctx);
    expect(badAgent.ok ? "" : badAgent.error).toContain('agent "other-office-agent" is not in this office');
    const badAnchor = parsePanelSpec({ ...base, anchors: [{ object: "x", view: "ghost" }] }, ctx);
    expect(badAnchor.ok).toBe(false);
  });
  it("rejects state-file paths that leave the office folder", () => {
    for (const path of ["../x.json", "/etc/passwd", "a/../../b.json"]) {
      expect(parsePanelSpec({ ...base, sources: { ledger: { type: "state-file", path } } }, ctx).ok).toBe(false);
    }
  });
  it("rejects a case template whose field is not in the input", () => {
    const r = parsePanelSpec({ ...base, actions: { ...base.actions, "vigia.mode": { ...base.actions["vigia.mode"], subject: { by: "ghost", cases: { a: "x" } } } } }, ctx);
    expect(r.ok ? "" : r.error).toContain('"ghost" is not an input field');
  });
});

describe("parsePanelSpec graph and timeline details", () => {
  it("accepts a graph view and a timeline that opens another key's detail", () => {
    const graph = { id: "grafo", title: "Grafo", component: "graph", data: "ledger:$.graph", fields: [{ key: "state", label: "Estado" }], detail: "issue" };
    const flow = { ...base.views[3], card: { title: "{{issue}}", badges: ["kind"] }, columns: "kind", detail: "issue", detailKey: "{{issue}}" };
    expect(parsePanelSpec({ ...base, views: [...base.views.slice(0, 3), flow, graph] }, ctx).ok).toBe(true);
  });
  it("refuses a detailKey with no detail to open", () => {
    const r = parsePanelSpec({ ...base, views: [...base.views, { ...base.views[3], id: "f2", detailKey: "{{issue}}" }] }, ctx);
    expect(r.ok ? "" : r.error).toContain("detailKey needs");
  });
});

describe("parsePanelSpec patterns", () => {
  it("rejects a pattern that does not compile", () => {
    const bad = { ...base, actions: { ...base.actions, "vigia.mode": { ...base.actions["vigia.mode"],
      input: { type: "object", properties: { mode: { type: "string", pattern: "([" } } } } } };
    const r = parsePanelSpec(bad, ctx);
    expect(r.ok ? "" : r.error).toContain("pattern");
  });
  it("accepts a kpis view", () => {
    const r = parsePanelSpec({ version: 1, sources: { g: { type: "channel", name: "growthPanel", params: { project: "acme" } } },
      views: [{ id: "resumen", title: { es: "Resumen", en: "Summary" }, component: "kpis", data: "g:$.kpis" }] }, ctx);
    expect(r.ok ? r.spec.views[0].component : r.error).toBe("kpis");
  });
});

describe("parsePanelSpec — where a view goes in the office modal", () => {
  it("accepts place, group, compact and workTitle", () => {
    const views = base.views.map((v, i) => (i === 0 ? { ...v, place: "today", group: "issues", compact: true } : v));
    const r = parsePanelSpec({ ...base, workTitle: { es: "Issues", en: "Issues" }, views }, ctx);
    expect(r.ok).toBe(true);
  });
  it("still accepts a spec without them", () => {
    expect(parsePanelSpec(base, ctx).ok).toBe(true);
  });
  it("rejects an unknown place", () => {
    const views = base.views.map((v, i) => (i === 0 ? { ...v, place: "sidebar" } : v));
    expect(parsePanelSpec({ ...base, views }, ctx).ok).toBe(false);
  });
  it("rejects a group id with capitals", () => {
    const views = base.views.map((v, i) => (i === 0 ? { ...v, group: "Issues" } : v));
    expect(parsePanelSpec({ ...base, views }, ctx).ok).toBe(false);
  });
});
