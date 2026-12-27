/**
 * The time machine's track when a story has hundreds or thousands of moments.
 *
 * One dot per moment, spread evenly by index, turns into a solid dotted bar:
 * nothing says when things happened or where the important moments are. This
 * lays the moments on a real time axis instead — four lanes (world, LifeKernl
 * learns, runs, actions), a density histogram of the whole story to brush a
 * range from, runs of moments too close to tell apart folded into one pill
 * with a count, and the moments that matter (an action that rested on a stale
 * belief or on information LifeKernl got late) found and stepped through.
 *
 * Pure — no Svelte, no DOM — so it is pinned by tests.
 */

export type TickKind = 'world' | 'learned' | 'ended' | 'run' | 'action';
export interface TrackTick {
  at: string;
  kind: TickKind;
  label: string;
  agent_id?: string;
  agent_name?: string;
  verdict?: 'consistent' | 'late_information' | 'wrong_belief';
  why?: string;
}

/** The four lanes, top to bottom; a fact ending shares the "LifeKernl learns" lane. */
export const LANES = ['world', 'learned', 'run', 'action'] as const;
export type Lane = (typeof LANES)[number];
export const laneOf = (k: TickKind): Lane => (k === 'ended' ? 'learned' : k);

export const msOf = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

export interface TrackFilter {
  /** Lanes shown; all when empty. */
  lanes: Set<Lane>;
  /** Only moments of this agent ('' = any). */
  agent: string;
  /** Case-insensitive words that must all appear in the label or agent ('' = any). */
  query: string;
}

export const noFilter = (): TrackFilter => ({ lanes: new Set(LANES), agent: '', query: '' });

/** Whether a moment passes the filter. */
export function passes(t: TrackTick, f: TrackFilter): boolean {
  if (f.lanes.size && !f.lanes.has(laneOf(t.kind))) return false;
  if (f.agent && (t.agent_name ?? '') !== f.agent) return false;
  if (f.query.trim()) {
    const hay = `${t.label} ${t.agent_name ?? ''}`.toLocaleLowerCase();
    if (!f.query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
  }
  return true;
}

/** An action that rested on a stale belief, or on information LifeKernl got late. */
export const isImportant = (t: TrackTick): boolean => !!t.verdict && t.verdict !== 'consistent';

/** The next (dir 1) or previous (dir -1) index from `from` whose moment passes `ok`; -1 when none. */
export function step(ticks: TrackTick[], from: number, dir: 1 | -1, ok: (t: TrackTick) => boolean): number {
  for (let i = from + dir; i >= 0 && i < ticks.length; i += dir) if (ok(ticks[i])) return i;
  return -1;
}

/** The first index at or after `ms` (ticks are sorted by time); the last one when past the end. */
export function indexAtOrAfter(ticks: TrackTick[], ms: number): number {
  let lo = 0, hi = ticks.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (msOf(ticks[mid].at) < ms) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** First and last moment of the story, padded so a single moment still has a width. */
export function extent(ticks: TrackTick[]): [number, number] {
  if (!ticks.length) return [0, 1];
  const a = msOf(ticks[0].at), b = msOf(ticks[ticks.length - 1].at);
  const pad = Math.max(60_000, (b - a) * 0.01);
  return [a - pad, b + pad];
}

export interface Bin {
  from: number;
  to: number;
  /** Moments per lane. */
  counts: Record<Lane, number>;
  total: number;
  important: number;
}

/** The story cut into `n` equal spans of time, with how many moments of each lane fall in each. */
export function bins(ticks: TrackTick[], from: number, to: number, n: number, ok: (t: TrackTick) => boolean = () => true): Bin[] {
  const w = (to - from) / Math.max(1, n);
  const out: Bin[] = Array.from({ length: n }, (_, i) => ({
    from: from + i * w, to: from + (i + 1) * w,
    counts: { world: 0, learned: 0, run: 0, action: 0 }, total: 0, important: 0,
  }));
  for (const t of ticks) {
    if (!ok(t)) continue;
    const m = msOf(t.at);
    if (m < from || m > to) continue;
    const b = out[Math.min(n - 1, Math.floor((m - from) / w))];
    b.counts[laneOf(t.kind)]++;
    b.total++;
    if (isImportant(t)) b.important++;
  }
  return out;
}

/** What a lane draws: one moment, or a run of moments too close to tell apart. */
export type Mark =
  | { kind: 'dot'; lane: Lane; i: number; ms: number }
  | { kind: 'group'; lane: Lane; first: number; last: number; count: number; from: number; to: number; agents: string[] };

/**
 * The visible moments of each lane as marks: neighbours closer than `minPx` on
 * screen fold into one group (with the agents in it), so a lane never turns
 * into a solid bar. `pxPerMs` is the current zoom.
 */
export function marks(ticks: TrackTick[], from: number, to: number, pxPerMs: number, minPx: number, ok: (t: TrackTick) => boolean): Mark[] {
  const out: Mark[] = [];
  for (const lane of LANES) {
    let run: Array<{ i: number; ms: number }> = [];
    const flush = () => {
      if (!run.length) return;
      if (run.length === 1) out.push({ kind: 'dot', lane, i: run[0].i, ms: run[0].ms });
      else {
        const agents = [...new Set(run.map((r) => ticks[r.i].agent_name).filter((a): a is string => !!a))];
        out.push({ kind: 'group', lane, first: run[0].i, last: run[run.length - 1].i, count: run.length, from: run[0].ms, to: run[run.length - 1].ms, agents });
      }
      run = [];
    };
    for (let i = 0; i < ticks.length; i++) {
      const t = ticks[i];
      if (laneOf(t.kind) !== lane || !ok(t)) continue;
      const m = msOf(t.at);
      if (m < from || m > to) continue;
      const prev = run[run.length - 1];
      if (prev && (m - prev.ms) * pxPerMs < minPx) run.push({ i, ms: m });
      else { flush(); run.push({ i, ms: m }); }
    }
    flush();
  }
  return out;
}

const DAY = 86_400_000;
/** Axis ticks for a span: a round step (minutes to months) that leaves ~`target` labels. */
export function axisTicks(from: number, to: number, target = 6): Array<{ ms: number; label: string }> {
  const span = to - from;
  const steps = [60_000, 5 * 60_000, 15 * 60_000, 3_600_000, 3 * 3_600_000, 6 * 3_600_000, 12 * 3_600_000, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 91 * DAY];
  const stepMs = steps.find((s) => span / s <= target) ?? steps[steps.length - 1];
  const withTime = stepMs < DAY;
  const first = Math.ceil(from / stepMs) * stepMs;
  const out: Array<{ ms: number; label: string }> = [];
  for (let m = first; m <= to; m += stepMs) {
    const d = new Date(m);
    const day = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    out.push({ ms: m, label: withTime ? `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : day });
  }
  return out;
}

/** The agents that appear in the story, most moments first. */
export function agentsOf(ticks: TrackTick[]): Array<{ name: string; n: number }> {
  const m = new Map<string, number>();
  for (const t of ticks) if (t.agent_name) m.set(t.agent_name, (m.get(t.agent_name) ?? 0) + 1);
  return [...m.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
}

/** A view range of `width` ms centred on `ms`, kept inside the story. */
export function around(ms: number, width: number, [a, b]: [number, number]): [number, number] {
  const w = Math.min(width, b - a);
  let from = ms - w / 2;
  from = Math.max(a, Math.min(b - w, from));
  return [from, from + w];
}

// ── "At this moment": the facts on screen, and what changed since the previous one ──

export type FactState = 'known' | 'stale' | 'unknown' | 'lesson';
export interface MomentFact { id: string; predicate: string; object: string; state: FactState; writer?: string; detail?: string[] }
export interface FactChange { fact: MomentFact; was: FactState | null }

/** Facts that appeared or changed state since `prev`, and the ones that left. */
export function factChanges(prev: MomentFact[] | null, now: MomentFact[]): { changed: FactChange[]; gone: MomentFact[] } {
  if (!prev) return { changed: [], gone: [] };
  const before = new Map(prev.map((f) => [f.id, f]));
  const after = new Set(now.map((f) => f.id));
  const changed: FactChange[] = [];
  for (const f of now) {
    const b = before.get(f.id);
    if (!b) changed.push({ fact: f, was: null });
    else if (b.state !== f.state) changed.push({ fact: f, was: b.state });
  }
  return { changed, gone: prev.filter((f) => !after.has(f.id)) };
}
