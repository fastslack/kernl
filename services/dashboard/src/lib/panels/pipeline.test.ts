import { describe, it, expect } from "bun:test";
import { pipelineOf, pastDone, splitTitle, laneTrack, isStuckColumn, isDoneColumn } from "./pipeline.js";

describe("board as a pipeline", () => {
  it("keeps the flow in order and sets apart where work waits and what finished", () => {
    const p = pipelineOf([
      { column: "ready", rows: [{ key: "a#1" }, { key: "a#2", agent: "Coder 1" }] },
      { column: "blocked", rows: [{ key: "a#3" }] },
      { column: "coding", rows: [] },
      { column: "needs_input", rows: [] },
      { column: "checking", rows: [{ key: "a#4", working: "checks", checks: "e2e-suite" }] },
      { column: "done", rows: [{ key: "a#5" }] },
    ]);
    expect(p.flow.map((l) => l.column)).toEqual(["ready", "coding", "checking"]);
    expect(p.stuck.map((l) => l.column)).toEqual(["blocked", "needs_input"]);
    expect(p.done.map((l) => l.column)).toEqual(["done"]);
    expect(p.summary).toEqual({ open: 4, live: 1, checks: 1, stuck: 1, done: 1, after: 0 });
    expect(p.flow[0].live).toBe(1);
  });
  it("counts a column's real total when the source caps its cards", () => {
    const p = pipelineOf([{ column: "ready", rows: [{ key: "a#1" }] }], (c, n) => (c === "ready" ? 9 : n));
    expect(p.flow[0].total).toBe(9);
    expect(p.summary.open).toBe(9);
  });
  it("tells stuck and done columns by name", () => {
    expect(["blocked", "NEEDS_INPUT", "split", "failed"].every(isStuckColumn)).toBe(true);
    expect(["ready", "coding", "pr_open", "queued_merge"].some(isStuckColumn)).toBe(false);
    expect(isDoneColumn("done")).toBe(true);
    expect(isDoneColumn("ready")).toBe(false);
  });
  it("draws the key apart from the title it starts", () => {
    expect(splitTitle("api#12 · Fix login", "api#12")).toEqual({ key: "api#12", text: "Fix login" });
    expect(splitTitle("Fix login", "api#12")).toEqual({ key: "", text: "Fix login" });
    expect(splitTitle("api#12", "api#12")).toEqual({ key: "", text: "api#12" });
  });
  it("gives empty lanes a thin marker", () => {
    expect(laneTrack([{ column: "a", rows: [], total: 0, phase: "flow", live: 0 }, { column: "b", rows: [{}], total: 1, phase: "flow", live: 0 }])).toBe("30px minmax(0, 1fr)");
  });
});

describe("the stages past done", () => {
  const of = ["in_test", "accepted", "uat", "blocked_env"];
  it("puts a finished card where it got to, and draws the stages nobody is in", () => {
    const rows = [
      { key: "a#1", state: "coding", _past: { of } },
      { key: "a#2", state: "done", path: [{ s: "commenting", at: "1" }, { s: "done", at: "2" }], _past: { of, at: "uat", path: [{ s: "in_test", at: "2" }, { s: "uat", at: "3" }] } },
      { key: "a#2:api", state: "done", _past: { of, path: [], in: "t2" } },
      { key: "a#3", state: "done", _past: { of, path: [] } },
    ];
    const p = pastDone(rows, "state");
    expect(p.after).toEqual(of);
    expect(p.rows.map((r) => [r.key, r.state])).toEqual([["a#1", "coding"], ["a#2", "uat"], ["a#3", "done"]]);
    expect((p.rows[1].path as any[]).map((x) => x.s)).toEqual(["commenting", "done", "in_test", "uat"]);
    expect(rows[1].state).toBe("done");
    const pipe = pipelineOf([...of, "coding", "done"].map((column) => ({ column, rows: p.rows.filter((r) => r.state === column) })), undefined, p.after);
    expect(pipe.after.map((l) => l.column)).toEqual(of);
    expect(pipe.summary).toMatchObject({ open: 1, done: 1, after: 1, stuck: 0 });
  });
  it("leaves rows that say nothing of it alone", () => {
    const rows = [{ key: "a", state: "done" }];
    expect(pastDone(rows, "state")).toEqual({ rows, after: [] });
  });
});
