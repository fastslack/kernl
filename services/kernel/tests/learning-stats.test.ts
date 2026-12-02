import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { weekOf, sideOf, weeklySides, runOutcomes, qualityByWeek, sampleEvenly } from "../src/modules/agents/services/learning-stats.js";

describe("learning stats", () => {
  it("buckets a date into its Monday (UTC)", () => {
    expect(weekOf("2026-12-01T10:00:00Z")).toBe("2026-11-30"); // Tuesday → Monday
    expect(weekOf("2026-11-30T00:00:00Z")).toBe("2026-11-30");
    expect(weekOf("2026-12-06T23:59:00Z")).toBe("2026-11-30"); // Sunday stays in the week
    expect(weekOf("nope")).toBe("");
  });

  it("counts completed runs and averages only the graded ones", () => {
    const s = sideOf([
      { id: "a", created_at: "", status: "completed", rating: 4 },
      { id: "b", created_at: "", status: "failed", rating: 2 },
      { id: "c", created_at: "", status: "completed", rating: null },
    ]);
    expect(s).toEqual({ runs: 3, ok: 2, graded: 2, score: 3 });
    expect(sideOf([]).score).toBeNull();
  });

  it("lines both sides up week by week, oldest first", () => {
    const w = weeklySides(
      [{ id: "a", created_at: "2026-11-24T10:00:00Z", status: "completed", rating: 5 }],
      [{ id: "b", created_at: "2026-11-17T10:00:00Z", status: "failed", rating: null },
       { id: "c", created_at: "2026-11-25T10:00:00Z", status: "completed", rating: 3 }],
    );
    expect(w.map((x) => x.week)).toEqual(["2026-11-16", "2026-11-23"]);
    expect(w[1].with.score).toBe(5);
    expect(w[1].without.score).toBe(3);
    expect(w[0].with.runs).toBe(0);
  });

  it("reads runs with their mean grade, and an office's weeks", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE agents (id TEXT, flow_id TEXT);
      CREATE TABLE agent_runs (id TEXT, agent_id TEXT, created_at TEXT, status TEXT);
      CREATE TABLE agent_feedback (run_id TEXT, rating INTEGER);
      INSERT INTO agents VALUES ('x', 'f1'), ('y', 'f2');
      INSERT INTO agent_runs VALUES ('r1', 'x', '2026-11-24T10:00:00Z', 'completed'), ('r2', 'y', '2026-11-25T10:00:00Z', 'failed'),
                                    ('r3', 'x', '2026-11-26T10:00:00Z', 'running');
      INSERT INTO agent_feedback VALUES ('r1', 4), ('r1', 2);`);
    const rows = runOutcomes(db as never, ["r1", "r2"]);
    expect(rows.find((r) => r.id === "r1")?.rating).toBe(3);
    expect(rows.find((r) => r.id === "r2")?.rating).toBeNull();
    const all = qualityByWeek(db as never, "", "2026-11-01T00:00:00Z");
    expect(all).toEqual([{ week: "2026-11-23", runs: 2, ok: 1, graded: 1, score: 3 }]);
    expect(qualityByWeek(db as never, "f2", "2026-11-01T00:00:00Z")[0].runs).toBe(1);
  });

  it("samples a long series over its whole life", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => i);
    const s = sampleEvenly(rows, 5);
    expect(s).toEqual([0, 250, 500, 749, 999]);
    expect(sampleEvenly([1, 2, 3], 5)).toEqual([1, 2, 3]);
  });
});
