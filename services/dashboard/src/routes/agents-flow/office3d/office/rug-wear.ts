// office3d/office/rug-wear.ts
// Where people walk, an office's rug wears: every step greys the wool a little
// and a path shows between the door and the desks. It fades again in some weeks
// without steps, so what one sees is where the team has been walking lately.
//
// It costs a small one-channel picture, uploaded only every few seconds and only
// after somebody walked. Kept in this browser, per office.
import type { RugCell, RugSet } from './rugs.js';
import { WEAR_KNOTS } from './rugs.js';

const KEY = 'agentworld:rugwear:';
/** What is stored of an office's rug: this many squares each way, however large it is. */
const KEPT = 32;
/** Half the width of a path, in metres, and how fast a foot wears it, per second on the spot. */
const FOOT = 0.42, RATE = 0.3;
const UPLOAD_EVERY = 4, SAVE_EVERY = 30;
/** Days without steps until half of the wear is gone. */
const HALF_LIFE = 21;
const DAY = 86_400_000;

export interface WearRoom { id: string; cx: number; cz: number; /** The rug's size, not the room's. */ w: number; d: number }
export interface WearStore { getItem(k: string): string | null; setItem(k: string, v: string): void }
interface Patch { room: WearRoom; x: number; y: number; w: number; d: number; worn: Float32Array; walked: boolean }

/** What is left of a wear after `days` without steps. */
export const fade = (days: number): number => Math.pow(0.5, Math.max(0, days) / HALF_LIFE);

export class RugWear {
  private patches: Patch[] = [];
  private dirty = false;
  private sinceUpload = 0;
  private sinceSave = 0;
  private readonly n: number;

  constructor(rooms: WearRoom[], private rugs: Pick<RugSet, 'size' | 'cells' | 'wear'>,
    private store: WearStore | null, private now: () => number = Date.now) {
    this.n = rugs.size / WEAR_KNOTS;
    for (const room of rooms) {
      const c: RugCell | undefined = rugs.cells.get(room.id);
      if (!c) continue;
      // Whole squares that cover the rug; it need not start on one.
      const x = Math.floor(c.x / WEAR_KNOTS), y = Math.floor(c.y / WEAR_KNOTS);
      const w = Math.ceil((c.x + c.w) / WEAR_KNOTS) - x, d = Math.ceil((c.y + c.d) / WEAR_KNOTS) - y;
      this.patches.push({ room, x, y, w, d, worn: this.load(room.id, w, d), walked: false });
    }
    this.upload();
  }

  /** Somebody walked at (x, z) for `dt` seconds. */
  step(x: number, z: number, dt: number): void {
    for (const p of this.patches) {
      const r = p.room, u = (x - r.cx) / r.w + 0.5, v = (z - r.cz) / r.d + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const c = this.rugs.cells.get(r.id)!, perX = c.w / r.w / WEAR_KNOTS, perZ = c.d / r.d / WEAR_KNOTS;
      const px = (c.x + u * c.w) / WEAR_KNOTS - p.x - 0.5, pz = (c.y + v * c.d) / WEAR_KNOTS - p.y - 0.5;
      const rx = FOOT * perX, rz = FOOT * perZ;
      for (let j = Math.max(0, Math.ceil(pz - rz)); j <= Math.min(p.d - 1, pz + rz); j++) {
        for (let i = Math.max(0, Math.ceil(px - rx)); i <= Math.min(p.w - 1, px + rx); i++) {
          const q = 1 - ((i - px) / rx) ** 2 - ((j - pz) / rz) ** 2;
          if (q > 0) p.worn[j * p.w + i] += (1 - p.worn[j * p.w + i]) * Math.min(1, RATE * q * dt);
        }
      }
      p.walked = this.dirty = true;
      return;
    }
  }

  /** Once a frame: show and keep what was walked, now and then. */
  tick(dt: number): void {
    if (!this.dirty && !this.patches.some((p) => p.walked)) return;
    this.sinceUpload += dt; this.sinceSave += dt;
    if (this.dirty && this.sinceUpload >= UPLOAD_EVERY) this.upload();
    if (this.sinceSave >= SAVE_EVERY) this.save();
  }

  private upload(): void {
    const out: Uint8Array = this.rugs.wear.image.data;
    for (const p of this.patches) {
      for (let j = 0; j < p.d; j++) for (let i = 0; i < p.w; i++) out[(p.y + j) * this.n + p.x + i] = Math.round(p.worn[j * p.w + i] * 255);
    }
    this.rugs.wear.needsUpdate = true;
    this.dirty = false; this.sinceUpload = 0;
  }

  save(): void {
    this.sinceSave = 0;
    for (const p of this.patches) {
      if (!p.walked) continue;
      p.walked = false;
      let s = '';
      for (let j = 0; j < KEPT; j++) for (let i = 0; i < KEPT; i++) {
        s += String.fromCharCode(Math.round(sample(p.worn, p.w, p.d, (i + 0.5) / KEPT, (j + 0.5) / KEPT) * 255));
      }
      try { this.store?.setItem(KEY + p.room.id, JSON.stringify({ at: this.now(), worn: btoa(s) })); } catch { /* full or blocked: it is only a rug */ }
    }
  }

  private load(id: string, w: number, d: number): Float32Array {
    const out = new Float32Array(w * d);
    try {
      const kept = JSON.parse(this.store?.getItem(KEY + id) ?? 'null');
      const bytes = kept && atob(kept.worn);
      if (!bytes || bytes.length !== KEPT * KEPT) return out;
      const left = fade((this.now() - kept.at) / DAY) / 255;
      const grid = Float32Array.from(bytes, (c: string) => c.charCodeAt(0) * left);
      for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) out[j * w + i] = sample(grid, KEPT, KEPT, (i + 0.5) / w, (j + 0.5) / d);
    } catch { /* unreadable: a new rug */ }
    return out;
  }
}

/** Bilinear, u and v in 0..1 across the grid. */
function sample(g: Float32Array, w: number, d: number, u: number, v: number): number {
  const x = Math.max(0, Math.min(w - 1, u * w - 0.5)), y = Math.max(0, Math.min(d - 1, v * d - 0.5));
  const i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j, i1 = Math.min(w - 1, i + 1), j1 = Math.min(d - 1, j + 1);
  return (g[j * w + i] * (1 - a) + g[j * w + i1] * a) * (1 - b) + (g[j1 * w + i] * (1 - a) + g[j1 * w + i1] * a) * b;
}

// ── The offices of the world on screen ──────────────────────────────────────
let current: RugWear | null = null;

export function setRugWear(rooms: WearRoom[], rugs: RugSet): void {
  current?.save(); // the offices are being built again: what was walked goes along
  let store: WearStore | null = null;
  try { store = window.localStorage; } catch { /* blocked */ }
  current = new RugWear(rooms, rugs, store);
}

/** Once a frame, with everybody who is on their feet. */
export function treadRugs(walkers: Iterable<{ arrived?: boolean; progress: number; group: any }>, dt: number): void {
  if (!current) return;
  for (const w of walkers) if (!w.arrived && w.progress <= 1) current.step(w.group.position.x, w.group.position.z, dt);
  current.tick(dt);
}

export function dropRugWear(): void { current?.save(); current = null; }
