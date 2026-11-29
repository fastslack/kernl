/**
 * What the context-saving features actually save, measured on real runs.
 *
 * Three kinds of rows, one per day and subject (an agent, a code skill):
 *
 *   - `tool_defs`: tool definitions sent to the model. `sent` is what went,
 *     `baseline` what the agent's whole catalog would have cost on the same
 *     calls. Equal for an agent that sends its whole catalog; lower under
 *     progressive discovery.
 *   - `discovery`: what progressive discovery costs back — the results of
 *     kernel_tool_search / describe / activate the model read (`sent`).
 *   - `code_run`: kernel_code_run. `baseline` is the size of the tool results
 *     the script read inside the sandbox, which would have gone through the
 *     model as separate calls; `sent` is the result it handed back.
 *   - `pii`: personal-data markers. `sent` counts substitutions, `baseline`
 *     the distinct values masked.
 *
 * Token counts are estimates (~4 characters per token): good enough to
 * compare one mode with another, not to bill. Rows live in
 * `meta_context_metrics` once the meta module attaches the database; before
 * that (tests, a kernel still starting) they are kept in memory.
 */

import type { SqliteDb } from "../db/sqlite.js";
import { estimateTokens } from "./tool-loop.js";

export type ContextMetricKind = "tool_defs" | "discovery" | "code_run" | "pii";

export interface ContextMetricEntry {
  kind: ContextMetricKind;
  subject: string;
  /** LLM calls (tool_defs), runs (code_run, pii, discovery). */
  events: number;
  sent: number;
  baseline: number;
}

export interface ContextMetricRow extends ContextMetricEntry {
  day: string;
}

let db: SqliteDb | null = null;
const memory = new Map<string, ContextMetricRow>();

export function attachContextMetricsDb(sqlite: SqliteDb | null): void {
  db = sqlite;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function recordContextMetric(entry: ContextMetricEntry): void {
  if (entry.events <= 0 && entry.sent <= 0 && entry.baseline <= 0) return;
  const day = today();
  const subject = entry.subject.slice(0, 200);
  if (db) {
    try {
      db.prepare(
        `INSERT INTO meta_context_metrics (day, kind, subject, events, sent, baseline)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, kind, subject) DO UPDATE SET
           events = events + excluded.events,
           sent = sent + excluded.sent,
           baseline = baseline + excluded.baseline`,
      ).run(day, entry.kind, subject, Math.round(entry.events), Math.round(entry.sent), Math.round(entry.baseline));
      return;
    } catch {
      // Measuring must never break the thing measured: fall back to memory.
    }
  }
  const key = `${day}|${entry.kind}|${subject}`;
  const row = memory.get(key) ?? { day, kind: entry.kind, subject, events: 0, sent: 0, baseline: 0 };
  row.events += entry.events;
  row.sent += entry.sent;
  row.baseline += entry.baseline;
  memory.set(key, row);
}

/** Rows since `sinceDay` (YYYY-MM-DD, inclusive). */
export function readContextMetrics(sinceDay: string): ContextMetricRow[] {
  const fromMemory = [...memory.values()].filter((r) => r.day >= sinceDay);
  if (!db) return fromMemory;
  try {
    const rows = db
      .prepare(
        `SELECT day, kind, subject, events, sent, baseline FROM meta_context_metrics
         WHERE day >= ? ORDER BY day`,
      )
      .all(sinceDay) as ContextMetricRow[];
    return [...rows, ...fromMemory];
  } catch {
    return fromMemory;
  }
}

/** Test hook. */
export function resetContextMetrics(): void {
  memory.clear();
  db = null;
}

/** Tool names whose results are the price of progressive discovery. */
export const DISCOVERY_TOOLS = new Set(["kernel_tool_search", "kernel_tool_describe", "kernel_tool_activate"]);

/** The estimated size of a value as the model would read it. */
export function estimateValueTokens(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value === "string") return estimateTokens(value);
  try {
    return estimateTokens(JSON.stringify(value) ?? "");
  } catch {
    return 0;
  }
}
