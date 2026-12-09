import { describe, it, expect } from "bun:test";
import { readGraph, onlyDependencies, neighbours, shapeOf, rimSegment } from "./graph.js";

const data = {
  nodes: { "app#1": { label: "app#1", big: true, group: "queued", ring: true }, "app#1:api": { label: "api", group: "working" }, "app#1:ui": { label: "ui" }, "web#2": { big: true } },
  edges: [
    { from: "app#1", to: "app#1:api", style: "line" }, { from: "app#1", to: "app#1:ui" },
    { from: "app#1:ui", to: "app#1:api", style: "arrow" }, { from: "app#1", to: "ghost", style: "dashed" }, { from: "web#2", to: "web#2" },
  ],
  groups: [{ id: "queued", label: { es: "En cola" }, tone: "queued" }],
};

describe("panel graph data", () => {
  it("reads nodes from a map, keeps edges between known nodes only, and defaults the style", () => {
    const g = readGraph(data);
    expect(g.nodes.map((n) => [n.key, n.big, n.ring])).toEqual([["app#1", true, true], ["app#1:api", false, false], ["app#1:ui", false, false], ["web#2", true, false]]);
    expect(g.edges).toEqual([
      { from: "app#1", to: "app#1:api", style: "line" }, { from: "app#1", to: "app#1:ui", style: "line" }, { from: "app#1:ui", to: "app#1:api", style: "arrow" },
    ]);
    expect(g.groups[0].tone).toBe("queued");
    expect(readGraph(null).nodes).toEqual([]);
    expect(readGraph({ nodes: [{ key: "x" }, { id: "y" }, { label: "no key" }] }).nodes.map((n) => n.key)).toEqual(["x", "y"]);
  });
  it("narrows to what waits or is waited on, and finds a node's neighbours", () => {
    const g = readGraph(data);
    const d = onlyDependencies(g);
    expect(d.nodes.map((n) => n.key)).toEqual(["app#1:api", "app#1:ui"]);
    expect(d.edges).toEqual([{ from: "app#1:ui", to: "app#1:api", style: "arrow" }]);
    expect([...neighbours(g, "app#1:api")].sort()).toEqual(["app#1", "app#1:api", "app#1:ui"]);
  });
  it("tells a changed shape from changed words, and draws edges rim to rim", () => {
    const g = readGraph(data);
    const same = readGraph({ ...data, nodes: { ...data.nodes, "app#1": { ...data.nodes["app#1"], group: "working" } } });
    expect(shapeOf(same)).toBe(shapeOf(g));
    expect(shapeOf(onlyDependencies(g))).not.toBe(shapeOf(g));
    expect(rimSegment({ x: 0, y: 0, r: 10 }, { x: 100, y: 0, r: 5 }, 0)).toEqual({ x1: 10, y1: 0, x2: 95, y2: 0 });
  });
});
