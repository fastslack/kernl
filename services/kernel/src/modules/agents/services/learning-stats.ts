/**
 * The numbers behind "is the experience paying off?" — pure, so they can be
 * tested without a graph.
 *
 * A run counts as ok when it completed. In offices where nearly every run
 * completes that says little, so each side also carries the grader's mean
 * score (agent_feedback.rating, 1–5) over the runs it graded.
 */
import type { SqliteDb } from "../../../core/db/sqlite.js";
import type { ImpactSide } from "./experience-graph.js";

export interface RunOutcome { id: string; created_at: string; status: string; rating: number | null }

/** Monday 00:00 UTC of the week `iso` falls in, as YYYY-MM-DD; "" for a date that does not parse. */
export function weekOf(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return new Date(monday).toISOString().slice(0, 10);
}

/** Runs, completed, graded and mean score of a set of run outcomes. */
export function sideOf(rows: RunOutcome[]): ImpactSide {
  let ok = 0, graded = 0, sum = 0;
  for (const r of rows) {
    if (r.status === "completed") ok++;
    if (r.rating != null) { graded++; sum += r.rating; }
  }
  return { runs: rows.length, ok, graded, score: graded ? sum / graded : null };
}

/** Two sets of runs bucketed by week, oldest first; weeks where neither side ran are left out. */
export function weeklySides(withRuns: RunOutcome[], withoutRuns: RunOutcome[]): Array<{ week: string; with: ImpactSide; without: ImpactSide }> {
  const buckets = new Map<string, { w: RunOutcome[]; o: RunOutcome[] }>();
  const put = (r: RunOutcome, k: "w" | "o") => {
    const wk = weekOf(r.created_at);
    if (!wk) return;
    const b = buckets.get(wk) ?? { w: [], o: [] };
    b[k].push(r);
    buckets.set(wk, b);
  };
  for (const r of withRuns) put(r, "w");
  for (const r of withoutRuns) put(r, "o");
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week, b]) => ({ week, with: sideOf(b.w), without: sideOf(b.o) }));
}

/**
 * Each run's start, status and the grader's score (the mean when it was graded
 * more than once). Read in chunks: a lesson can ride in thousands of runs.
 */
export function runOutcomes(db: SqliteDb, ids: string[]): RunOutcome[] {
  const out: RunOutcome[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(",");
    try {
      out.push(...(db.prepare(
        `SELECT r.id, r.created_at, r.status,
                (SELECT AVG(f.rating) FROM agent_feedback f WHERE f.run_id = r.id) AS rating
           FROM agent_runs r WHERE r.id IN (${marks})`,
      ).all(...chunk) as RunOutcome[]));
    } catch { /* a missing table reads as no runs */ }
  }
  return out;
}

/** One week of an office's (or every office's) work: how many runs, how many completed, the mean grade. */
export interface QualityWeek { week: string; runs: number; ok: number; graded: number; score: number | null }

/** Finished runs per week since `sinceIso`, of one office's agents or of all. */
export function qualityByWeek(db: SqliteDb, flowId: string, sinceIso: string): QualityWeek[] {
  let rows: RunOutcome[] = [];
  try {
    rows = db.prepare(
      `SELECT r.id, r.created_at, r.status,
              (SELECT AVG(f.rating) FROM agent_feedback f WHERE f.run_id = r.id) AS rating
         FROM agent_runs r JOIN agents a ON a.id = r.agent_id
        WHERE r.created_at >= ? AND r.status IN ('completed', 'failed')
          AND (? = '' OR a.flow_id = ?)`,
    ).all(sinceIso, flowId, flowId) as RunOutcome[];
  } catch { return []; }
  return weeklySides(rows, []).map(({ week, with: s }) => ({ week, ...s }));
}

/**
 * Evenly spaced rows of a long series, always keeping the first and the last,
 * so a chart of a lesson that moved a thousand times still spans its whole life.
 */
export function sampleEvenly<T>(rows: T[], max: number): T[] {
  if (rows.length <= max || max < 2) return rows;
  const out: T[] = [];
  const step = (rows.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(rows[Math.round(i * step)]);
  return out;
}
