import { describe, it, expect } from "bun:test";
import { tabViews, firstView, isEmptySource, pipelineView } from "./views.js";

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
