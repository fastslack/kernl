// src/lib/panels/graph.ts
/**
 * What a panel's graph view reads: `{ nodes, edges, groups? }` at its data selector. `nodes` is a list or a map by
 * key; a node has `key` (or its map key), and may have `label`, `title`, `group`, `big` (drawn larger) and `ring`
 * (drawn ringed: held, flagged). An edge is `{ from, to, style? }`: `line` (default, belongs to), `arrow` (from
 * waits on to) or `dashed` (a looser wait). `groups` names and colours the groups: `{ id, label, tone }`, where
 * `tone` is a word the panel palette knows ("working", "blocked", …).
 */
import type { Text } from './types.js';

export type GraphRow = Record<string, unknown>;
export interface GNode { key: string; label: string; title: string; group: string; big: boolean; ring: boolean; row: GraphRow }
export interface GEdge { from: string; to: string; style: 'line' | 'arrow' | 'dashed' }
export interface GGroup { id: string; label: Text; tone: string }
export interface GraphData { nodes: GNode[]; edges: GEdge[]; groups: GGroup[] }

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const isObj = (v: unknown): v is GraphRow => !!v && typeof v === 'object' && !Array.isArray(v);

export function readGraph(data: unknown): GraphData {
  if (!isObj(data)) return { nodes: [], edges: [], groups: [] };
  const raw = data.nodes;
  const list: GraphRow[] = Array.isArray(raw)
    ? raw.filter(isObj)
    : isObj(raw) ? Object.entries(raw).filter(([, v]) => isObj(v)).map(([k, v]) => ({ key: k, ...(v as GraphRow) })) : [];
  const nodes: GNode[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    const key = str(r.key || r.id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    nodes.push({ key, label: str(r.label) || key, title: str(r.title), group: str(r.group), big: r.big === true, ring: !!r.ring, row: r });
  }
  const edges: GEdge[] = (Array.isArray(data.edges) ? data.edges : []).filter(isObj)
    .map((e) => ({ from: str(e.from), to: str(e.to), style: (['arrow', 'dashed'].includes(str(e.style)) ? str(e.style) : 'line') as GEdge['style'] }))
    .filter((e) => seen.has(e.from) && seen.has(e.to) && e.from !== e.to);
  const groups: GGroup[] = (Array.isArray(data.groups) ? data.groups : []).filter(isObj)
    .map((g) => ({ id: str(g.id), label: (g.label as Text) ?? str(g.id), tone: str(g.tone) || str(g.id) }))
    .filter((g) => g.id);
  return { nodes, edges, groups };
}

/** Only what waits or is waited on: the nodes at either end of an arrow or a dashed edge, and the edges among them. */
export function onlyDependencies(g: GraphData): GraphData {
  const keep = new Set<string>();
  for (const e of g.edges) if (e.style !== 'line') { keep.add(e.from); keep.add(e.to); }
  return { ...g, nodes: g.nodes.filter((n) => keep.has(n.key)), edges: g.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
}

/** A node and everything one edge away from it, to light up around a selection. */
export function neighbours(g: Pick<GraphData, 'edges'>, key: string): Set<string> {
  const out = new Set([key]);
  for (const e of g.edges) {
    if (e.from === key) out.add(e.to);
    if (e.to === key) out.add(e.from);
  }
  return out;
}

/** Same nodes and edges: a refresh that only changed what the nodes say keeps the layout still. */
export function shapeOf(g: GraphData): string {
  return [g.nodes.map((n) => `${n.key}${n.big ? '*' : ''}`).sort().join(','), g.edges.map((e) => `${e.from}>${e.to}${e.style[0]}`).sort().join(',')].join('|');
}

/** Where an edge drawn between two circles starts and ends: on their rims, so an arrow head stays visible. */
export function rimSegment(a: { x: number; y: number; r: number }, b: { x: number; y: number; r: number }, gap = 3) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  const ux = dx / d;
  const uy = dy / d;
  return { x1: a.x + ux * (a.r + gap), y1: a.y + uy * (a.r + gap), x2: b.x - ux * (b.r + gap), y2: b.y - uy * (b.r + gap) };
}
