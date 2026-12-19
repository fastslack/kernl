import { describe, it, expect } from "bun:test";
import type { PanelView } from "./types.js";
import { tabViews, firstView, isEmptySource, pipelineView, placeOf, workAreas, todayViews, areaOf, settingsViews } from "./views.js";

const spec = { version: 1 as const, sources: {}, views: [
  { id: "issue", title: "Issue", component: "detail" as const, data: "l:$[{{key}}]" },
  { id: "issues", title: "Issues", component: "board" as const, data: "l:$", detail: "issue" },
  { id: "vigia", title: "Vigía", component: "form" as const, action: "a" },
] };

describe("panel views", () => {
  it("never offers a detail-only view as a tab", () => {
    expect(tabViews(spec).map((v) => v.id)).toEqual(["issues", "vigia"]);
  });
  it("opens the requested tab, else the first tab of THIS spec", () => {
    expect(firstView(spec, "vigia")).toBe("vigia");
    expect(firstView(spec, "issue")).toBe("issues");
    expect(firstView(spec, "ghost")).toBe("issues");
    expect(firstView(spec, null)).toBe("issues");
    expect(firstView({ ...spec, views: [] }, null)).toBeNull();
  });
  it("puts the flow (a board) first and opens it, the work queue right after it", () => {
    const withQueue = { ...spec, views: [{ id: "orden", title: "Orden", component: "table" as const, data: "c:$", action: "mover" }, ...spec.views] };
    expect(tabViews(withQueue).map((v) => v.id)).toEqual(["issues", "orden", "vigia"]);
    expect(firstView(withQueue, null)).toBe("issues");
    expect(firstView(withQueue, "orden")).toBe("orden");
  });
  it("puts the work queue first when there is no flow", () => {
    const noBoard = { ...spec, views: [{ id: "vigia", title: "Vigía", component: "form" as const, action: "a" }, { id: "orden", title: "Orden", component: "table" as const, data: "c:$", action: "mover" }] };
    expect(tabViews(noBoard).map((v) => v.id)).toEqual(["orden", "vigia"]);
    expect(pipelineView(noBoard)).toBeNull();
  });
  it("finds the view that draws the flow, never a detail-only one", () => {
    expect(pipelineView(spec)).toBe("issues");
    const hidden = { ...spec, views: [...spec.views, { id: "sub", title: "Sub", component: "board" as const, data: "l:$" }, { id: "p", title: "P", component: "detail" as const, data: "l:$", detail: "sub" }] };
    expect(pipelineView(hidden)).toBe("issues");
  });
  it("knows a source with nothing from one that has not answered", () => {
    const board = { component: "board" as const }, graph = { component: "graph" as const };
    expect(isEmptySource(board, null)).toBe(false);
    expect(isEmptySource(board, {})).toBe(true);
    expect(isEmptySource(board, { "app#1": {} })).toBe(false);
    expect(isEmptySource(graph, { nodes: {}, edges: [], groups: [1] })).toBe(true);
    expect(isEmptySource(graph, { nodes: { a: {} }, edges: [] })).toBe(false);
  });
});

describe("where views go in the office modal", () => {
  const v = (id: string, component: PanelView["component"], more: Partial<PanelView> = {}): PanelView =>
    ({ id, title: id, component, data: "s:$", ...more }) as PanelView;
  const spec = {
    views: [
      v("queue", "table", { action: "move", group: "issues" }),
      v("board", "board", { group: "issues" }),
      v("graph", "graph", { group: "issues" }),
      v("repos", "table"),
      v("state", "kpis", { place: "today" }),
      v("moves", "timeline", { place: "today" }),
      v("mini", "board", { place: "today", compact: true }),
      v("log", "timeline", { place: "settings" }),
      v("one", "detail"),
    ].map((x, i) => (i === 3 ? { ...x, detail: "one" } : x)),
  };

  it("defaults a view to work", () => {
    expect(placeOf(v("x", "table"))).toBe("work");
    expect(placeOf(v("x", "kpis", { place: "today" }))).toBe("today");
  });
  it("groups work views of one group into one area, flow first", () => {
    const areas = workAreas(spec);
    expect(areas.map((a) => a.id)).toEqual(["issues", "repos"]);
    expect(areas[0].views.map((x) => x.id)).toEqual(["queue", "board", "graph"]);
  });
  it("leaves today and settings views out of work", () => {
    const ids = workAreas(spec).flatMap((a) => a.views.map((x) => x.id));
    expect(ids).not.toContain("state");
    expect(ids).not.toContain("log");
    expect(ids).not.toContain("one");
  });
  it("picks the first today view of each kind", () => {
    expect(todayViews(spec)).toEqual({ kpis: "state", timeline: "moves", board: "mini" });
  });
  it("lists the views placed on settings, in spec order", () => {
    expect(settingsViews(spec)).toEqual(["log"]);
    expect(settingsViews({ views: [v("t", "timeline")] })).toEqual([]);
  });
  it("a spec with no placement keeps one area per tab view, in the old order", () => {
    const old = { views: [v("t", "timeline"), v("q", "table", { action: "a" }), v("b", "board")] };
    expect(workAreas(old).map((a) => a.id)).toEqual(["b", "q", "t"]);
    expect(todayViews(old)).toEqual({ kpis: null, timeline: null, board: null });
  });
  it("the flow shortcut lands on the work board, never Today's preview", () => {
    expect(pipelineView({ views: [v("mini", "board", { place: "today" }), v("big", "board")] })).toBe("big");
  });
  it("names the area of a view", () => {
    expect(areaOf(spec, "graph")).toBe("issues");
    expect(areaOf(spec, "repos")).toBe("repos");
    expect(areaOf(spec, "nope")).toBeNull();
  });
});
