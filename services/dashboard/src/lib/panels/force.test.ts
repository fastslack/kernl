import { describe, it, expect } from "bun:test";
import { createSim, settle, bounds, tick } from "./force.js";

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe("force layout", () => {
  const nodes = ["a", "b", "c", "d", "e"].map((id) => ({ id, r: 8 }));
  const links = [{ source: "a", target: "b", length: 40, strength: 0.8 }, { source: "b", target: "c", length: 40, strength: 0.8 }];

  it("settles linked nodes nearer than loose ones, without overlaps or NaN, the same way every time", () => {
    const s = settle(createSim(nodes, links));
    const at = (id: string) => s.nodes.find((n) => n.id === id)!;
    expect(s.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
    expect(dist(at("a"), at("b"))).toBeLessThan(dist(at("a"), at("e")));
    for (const p of s.nodes) for (const q of s.nodes) if (p !== q) expect(dist(p, q)).toBeGreaterThan(p.r + q.r);
    const again = settle(createSim(nodes, links));
    expect(again.nodes.map((n) => Math.round(n.x))).toEqual(s.nodes.map((n) => Math.round(n.x)));
  });

  it("keeps where nodes were on a refresh and holds a pinned node still", () => {
    const first = settle(createSim(nodes, links));
    const prev = new Map(first.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    const next = createSim(nodes, links, prev);
    expect(next.alpha).toBeLessThan(0.5);
    expect(next.nodes[0].x).toBe(first.nodes[0].x);
    next.nodes[0].fx = 500; next.nodes[0].fy = 500; next.alpha = 0.5;
    tick(next);
    expect([next.nodes[0].x, next.nodes[0].y]).toEqual([500, 500]);
  });

  it("drops links to nodes it does not have, and frames every node", () => {
    expect(createSim(nodes, [...links, { source: "a", target: "zz", length: 1, strength: 1 }]).links).toHaveLength(2);
    const b = bounds([{ id: "a", x: -100, y: 0, vx: 0, vy: 0, r: 10 }, { id: "b", x: 300, y: 50, vx: 0, vy: 0, r: 10 }], 20);
    expect(b.x).toBeLessThanOrEqual(-110);
    expect(b.x + b.w).toBeGreaterThanOrEqual(310);
  });
});
