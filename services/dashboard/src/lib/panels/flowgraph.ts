// src/lib/panels/flowgraph.ts
/**
 * The flow tickets really took, read off the cards themselves: a row may carry `path`, the states it went through
 * (oldest first, `[{ s, at }]` or plain names), and its current state ends it. Each step from one state to the next is
 * an edge, counted over every card, and named by what it means on the board: on to the next stage, a jump over some,
 * back to an earlier one (rework), out to where work waits on someone, or back in from there. Pure, so the 3D track
 * and its tests read the same thing; a board whose rows carry no path simply has no edges.
 */
type Row = Record<string, unknown>;

export type EdgeKind = 'next' | 'skip' | 'back' | 'stop' | 'resume';
export interface FlowEdge { from: string; to: string; n: number; kind: EdgeKind; last: string; keys: string[] }
export interface Step { s: string; at: string }

/** A card's steps, oldest first, ending in the state it is in now. */
export function stepsOf(r: Row, field = 'state'): Step[] {
  const raw = Array.isArray(r.path) ? (r.path as unknown[]) : [];
  const steps: Step[] = [];
  for (const p of raw) {
    const s = typeof p === 'string' ? p : p && typeof p === 'object' ? String((p as Row).s ?? (p as Row).state ?? '') : '';
    const at = p && typeof p === 'object' ? String((p as Row).at ?? '') : '';
    if (s && steps[steps.length - 1]?.s !== s) steps.push({ s, at });
  }
  const now = String(r[field] ?? '');
  if (now && steps.length && steps[steps.length - 1].s !== now) steps.push({ s: now, at: '' });
  return steps;
}

/**
 * The route of a card being followed, after a newer read of it: what was known stays, and what it did since goes at the
 * end. A row only carries its last steps, so the known ones are kept here and not replaced by the read.
 */
export function routeAfter(known: Step[], read: Step[]): Step[] {
  if (!read.length) return known;
  let d = known.length - 1;
  while (d >= 0 && !known[d].at) d--;
  const out = d < 0 ? known.slice() : known.slice(0, d + 1);
  let fresh: Step[];
  if (d < 0) fresh = read.slice(-1);
  else {
    const last = known[d];
    const i = read.map((x) => `${x.s} ${x.at}`).lastIndexOf(`${last.s} ${last.at}`);
    fresh = i >= 0 ? read.slice(i + 1) : read.filter((x) => !x.at || x.at > last.at);
  }
  for (const x of fresh) if (out[out.length - 1]?.s !== x.s) out.push(x);
  return out;
}

/**
 * Every step any card took, by pair of states. `main` is the pipeline's order (its stages and what finished), `side`
 * the states where work waits on someone; a state in neither is treated as one of those (discarded, failed…) and
 * listed in `extra` so it can be drawn.
 */
export function flowEdges(rows: Row[], main: string[], side: string[], field = 'state'): { edges: FlowEdge[]; extra: string[] } {
  const pos = new Map(main.map((c, i) => [c, i]));
  const sideSet = new Set(side);
  const extra: string[] = [];
  const by = new Map<string, FlowEdge>();
  for (const r of rows) {
    const steps = stepsOf(r, field);
    for (let i = 1; i < steps.length; i++) {
      const a = steps[i - 1], b = steps[i];
      for (const s of [a.s, b.s]) if (!pos.has(s) && !sideSet.has(s) && !extra.includes(s)) extra.push(s);
      const kind = edgeKind(a.s, b.s, main);
      const k = `${a.s}>${b.s}`;
      const e = by.get(k) ?? { from: a.s, to: b.s, n: 0, kind, last: '', keys: [] };
      e.n++;
      if (b.at > e.last) e.last = b.at;
      const key = String(r.key ?? '');
      if (key && e.keys.length < 6 && !e.keys.includes(key)) e.keys.push(key);
      by.set(k, e);
    }
  }
  return { edges: [...by.values()].sort((x, y) => y.n - x.n), extra };
}

/** What one step from a state to another means on the board, `main` being the pipeline's order. */
export function edgeKind(from: string, to: string, main: string[]): EdgeKind {
  const ia = main.indexOf(from), ib = main.indexOf(to);
  return ib < 0 ? 'stop' : ia < 0 ? 'resume' : ib === ia + 1 ? 'next' : ib > ia ? 'skip' : 'back';
}

/** How many cards came back into each state from a later one: the rework a stage receives. */
export function reworkInto(edges: FlowEdge[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of edges) if (e.kind === 'back') m.set(e.to, (m.get(e.to) ?? 0) + e.n);
  return m;
}
