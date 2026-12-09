// src/lib/panels/force.ts
/**
 * A small force layout for a panel's graph view: nodes push each other apart, edges pull their ends to a length,
 * a weak pull keeps loose groups near the middle, and nothing overlaps. Pure and deterministic (no random start),
 * so the same data lays out the same way every time. Sized for an office's few hundred nodes, not for thousands.
 */

export interface SimNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  /** Pinned while it is being dragged. */
  fx?: number | null;
  fy?: number | null;
}

export interface SimLink {
  source: string;
  target: string;
  /** The rest length. */
  length: number;
  /** 0..1: how hard it pulls. */
  strength: number;
}

export interface Sim {
  nodes: SimNode[];
  links: SimLink[];
  alpha: number;
  /** How hard nodes push apart: a few nodes have room for their names, so they spread wider. */
  charge: number;
  /** The stage's width over its height: the pull to the middle is weaker sideways on a wide stage, so the graph fills it. */
  aspect: number;
}

const CHARGE = 160;
const CHARGE_FEW = 420;
const FEW = 40;
const MAX_REACH2 = 420 * 420;
const GRAVITY = 0.09;
const DECAY = 0.58;
const ALPHA_MIN = 0.004;
const ALPHA_DECAY = 0.03;

/**
 * Nodes start on a sunflower spiral (no randomness), except those `prev` already placed: a refresh keeps the picture
 * where the operator left it, and only what is new finds its place.
 */
export function createSim(
  nodes: Array<{ id: string; r: number }>,
  links: SimLink[],
  prev?: Map<string, { x: number; y: number }>,
): Sim {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const placed = nodes.map((n, i) => {
    const p = prev?.get(n.id);
    const rad = 18 * Math.sqrt(i + 0.5);
    return { id: n.id, r: n.r, x: p?.x ?? rad * Math.cos(i * golden), y: p?.y ?? rad * Math.sin(i * golden), vx: 0, vy: 0 };
  });
  const ids = new Set(placed.map((n) => n.id));
  const fresh = prev ? placed.filter((n) => !prev.has(n.id)).length : placed.length;
  return { nodes: placed, links: links.filter((l) => ids.has(l.source) && ids.has(l.target)), alpha: fresh === 0 ? 0.12 : 1,
    charge: placed.length <= FEW ? CHARGE_FEW : CHARGE, aspect: 1 };
}

/** One step. Returns whether the layout still moves. */
export function tick(sim: Sim): boolean {
  const { nodes, links } = sim;
  const a = sim.alpha;
  if (a < ALPHA_MIN) return false;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Edges pull their ends to their length.
  for (const l of links) {
    const s = byId.get(l.source)!;
    const t = byId.get(l.target)!;
    let dx = t.x + t.vx - (s.x + s.vx);
    let dy = t.y + t.vy - (s.y + s.vy);
    const d = Math.hypot(dx, dy) || 1e-6;
    const k = ((d - l.length) / d) * a * l.strength;
    dx *= k; dy *= k;
    t.vx -= dx * 0.5; t.vy -= dy * 0.5;
    s.vx += dx * 0.5; s.vy += dy * 0.5;
  }
  // Every pair pushes apart (nearer: harder), and never overlaps.
  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const q = nodes[j];
      let dx = q.x - p.x;
      let dy = q.y - p.y;
      if (dx === 0 && dy === 0) { dx = (j - i) * 0.01; dy = 0.01; }
      const d2 = dx * dx + dy * dy;
      if (d2 < MAX_REACH2) {
        const f = (sim.charge * a) / Math.max(d2, 25);
        p.vx -= dx * f * (q.r / 10); p.vy -= dy * f * (q.r / 10);
        q.vx += dx * f * (p.r / 10); q.vy += dy * f * (p.r / 10);
      }
      const min = p.r + q.r + 6;
      if (d2 < min * min) {
        const d = Math.sqrt(d2);
        const push = ((min - d) / d) * 0.5;
        p.x -= dx * push; p.y -= dy * push;
        q.x += dx * push; q.y += dy * push;
      }
    }
  }
  for (const n of nodes) {
    n.vx -= (n.x * GRAVITY * a) / Math.max(0.5, Math.min(3, sim.aspect || 1));
    n.vy -= n.y * GRAVITY * a;
    if (n.fx != null && n.fy != null) {
      n.x = n.fx; n.y = n.fy; n.vx = 0; n.vy = 0;
      continue;
    }
    n.vx *= DECAY; n.vy *= DECAY;
    n.x += n.vx; n.y += n.vy;
  }
  sim.alpha += (0 - sim.alpha) * ALPHA_DECAY;
  return sim.alpha >= ALPHA_MIN;
}

/** Runs until the layout rests or `max` steps pass. */
export function settle(sim: Sim, max = 400): Sim {
  for (let i = 0; i < max && tick(sim); i++);
  return sim;
}

/** Wakes the layout up (a node moved, a node arrived) without throwing it back to its start. */
export function reheat(sim: Sim, to = 0.3): void {
  sim.alpha = Math.max(sim.alpha, to);
}

/** The box that shows every node with a margin, never smaller than `min` across. */
export function bounds(nodes: SimNode[], margin = 40, min = 240): { x: number; y: number; w: number; h: number } {
  if (!nodes.length) return { x: -min / 2, y: -min / 2, w: min, h: min };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x - n.r); y0 = Math.min(y0, n.y - n.r);
    x1 = Math.max(x1, n.x + n.r); y1 = Math.max(y1, n.y + n.r);
  }
  const w = Math.max(min, x1 - x0 + margin * 2);
  const h = Math.max(min, y1 - y0 + margin * 2);
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
}
