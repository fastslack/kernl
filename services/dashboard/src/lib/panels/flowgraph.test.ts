import { describe, it, expect } from "bun:test";
import { stepsOf, flowEdges, reworkInto } from "./flowgraph.js";

const main = ["ready", "coding", "proving", "pr_open", "done"];
const side = ["blocked", "needs_input"];

describe("the flow the cards took", () => {
  it("reads a card's steps oldest first and ends them in its state now", () => {
    expect(stepsOf({ state: "proving", path: [{ s: "ready", at: "1" }, { s: "coding", at: "2" }] }).map((s) => s.s)).toEqual(["ready", "coding", "proving"]);
    expect(stepsOf({ state: "coding", path: ["ready", "coding", "coding"] }).map((s) => s.s)).toEqual(["ready", "coding"]);
    expect(stepsOf({ state: "ready" })).toEqual([]);
  });
  it("counts each step by pair and names it by what it means on the board", () => {
    const rows = [
      { key: "a#1", state: "pr_open", path: ["ready", "coding", "proving", "coding", "proving", "pr_open"] },
      { key: "a#2", state: "coding", path: ["ready", "coding", "blocked", "coding"] },
      { key: "a#3", state: "done", path: ["ready", "proving", "done"] },
      { key: "a#4", state: "discarded", path: ["ready"] },
    ];
    const { edges, extra } = flowEdges(rows, main, side);
    const of = (f: string, t: string) => edges.find((e) => e.from === f && e.to === t);
    expect(of("ready", "coding")).toMatchObject({ n: 2, kind: "next", keys: ["a#1", "a#2"] });
    expect(of("coding", "proving")).toMatchObject({ n: 2, kind: "next" });
    expect(of("proving", "coding")).toMatchObject({ n: 1, kind: "back" });
    expect(of("ready", "proving")).toMatchObject({ kind: "skip" });
    expect(of("coding", "blocked")).toMatchObject({ kind: "stop" });
    expect(of("blocked", "coding")).toMatchObject({ kind: "resume" });
    expect(of("ready", "discarded")).toMatchObject({ kind: "stop" });
    expect(extra).toEqual(["discarded"]);
    expect(edges[0].n).toBeGreaterThanOrEqual(edges[edges.length - 1].n);
    expect(reworkInto(edges).get("coding")).toBe(1);
  });
});
