// src/lib/panels/pipeline.ts
/**
 * A board read as a pipeline: its columns in their order, the ones where work waits on someone set apart at the end,
 * and what each card says at a glance. Pure, so the 2D board and the 3D track draw the same thing.
 *
 * Conventions a row may follow (the table reads the same ones): `agent` names who works it right now (empty: nobody,
 * whatever agent the ticket last had); `working: "checks"` with `checks` says checks run for it with no agent at work.
 * `_past` says where a finished card got to after its last column: `of`, the stages past it in order, `at` the one it is
 * in, `path` how it got there, `in` the card that stands for it by now (it is not drawn). See `pastDone`.
 */
type Row = Record<string, unknown>;

export type Phase = 'flow' | 'stuck' | 'done' | 'after';
export interface Lane { column: string; rows: Row[]; total: number; phase: Phase; live: number }
export interface Pipeline { flow: Lane[]; stuck: Lane[]; done: Lane[]; after: Lane[]; summary: { open: number; live: number; checks: number; stuck: number; done: number; after: number } }

/** A column where the work stopped until someone acts: blocked, waiting on a person's answer, split into parts. */
export const isStuckColumn = (c: string) => /block|stuck|fail|error|needs|input|question|hold|split|paused|rechaz|bloque/i.test(c);
export const isDoneColumn = (c: string) => /^(done|closed|complete|completed|won|merged|ganad|terminad|cerrad)/i.test(c.trim());

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();
export const agentOf = (r: Row) => str(r.agent);
export const checksOf = (r: Row) => (str(r.working) === 'checks' ? str(r.checks) || 'checks' : '');

/**
 * The rows with each finished card in the stage it got to since (`_past`), and those stages in order. The column a row
 * itself names is untouched at its source: a board that knows nothing of `_past` shows the card as finished.
 */
export function pastDone(rows: Row[], field: string): { rows: Row[]; after: string[] } {
  const after: string[] = [];
  const out: Row[] = [];
  for (const r of rows) {
    const p = r._past && typeof r._past === 'object' ? (r._past as Row) : null;
    if (!p) { out.push(r); continue; }
    if (Array.isArray(p.of)) for (const s of p.of) if (str(s) && !after.includes(str(s))) after.push(str(s));
    if (str(p.in)) continue;
    const at = str(p.at);
    out.push(at ? { ...r, [field]: at, path: [...(Array.isArray(r.path) ? r.path : []), ...(Array.isArray(p.path) ? p.path : [])] } : r);
  }
  return { rows: out, after };
}

export function pipelineOf(columns: Array<{ column: string; rows: Row[] }>, totalOf: (column: string, shown: number) => number = (_c, n) => n, past: string[] = []): Pipeline {
  const flow: Lane[] = [], stuck: Lane[] = [], done: Lane[] = [], after: Lane[] = [];
  for (const c of columns) {
    const phase: Phase = past.includes(c.column) ? 'after' : isDoneColumn(c.column) ? 'done' : isStuckColumn(c.column) ? 'stuck' : 'flow';
    const lane: Lane = { column: c.column, rows: c.rows, total: totalOf(c.column, c.rows.length), phase, live: c.rows.filter((r) => agentOf(r)).length };
    (phase === 'stuck' ? stuck : phase === 'done' ? done : phase === 'after' ? after : flow).push(lane);
  }
  const sum = (ls: Lane[]) => ls.reduce((n, l) => n + l.total, 0);
  const all = [...flow, ...stuck];
  return {
    flow, stuck, done, after,
    summary: {
      open: sum(all), live: all.reduce((n, l) => n + l.live, 0),
      checks: all.reduce((n, l) => n + l.rows.filter((r) => !agentOf(r) && checksOf(r)).length, 0),
      stuck: sum(stuck), done: sum(done), after: sum(after),
    },
  };
}

/**
 * The card's title without the key it starts with ("api#12 · Fix login" → key "api#12", text "Fix login"), so the key
 * can be drawn apart. A title that does not start with the key keeps it whole.
 */
export function splitTitle(title: string, key: string): { key: string; text: string } {
  const t = title.trim();
  if (key && t.startsWith(key)) {
    const rest = t.slice(key.length).replace(/^\s*[·:—–|-]\s*/, '').trim();
    if (rest) return { key, text: rest };
  }
  return { key: '', text: t };
}

/** Lane widths for a grid that fits the panel: a lane with cards shares the room, an empty one is a thin marker. */
export function laneTrack(lanes: Lane[], marker = '30px'): string {
  return lanes.map((l) => (l.total > 0 ? 'minmax(0, 1fr)' : marker)).join(' ');
}
