/**
 * Sculpts actors offline. Shapes are distance fields, so parts melt into each
 * other like clay; each is meshed finely, shaded by how enclosed it is, and
 * simplified to the few triangles a figure on screen needs.
 */
import { MeshoptSimplifier } from "meshoptimizer";
import { J, SPREAD, type Rig, type V3 } from "../../src/lib/actors/rig.js";
import { STEP, type Body } from "../../src/lib/actors/crowd.js";
await MeshoptSimplifier.ready;

export type Sdf = (x: number, y: number, z: number) => number;
const { hypot, min, max, abs, sin, cos, sqrt } = Math;
export const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
export const ss = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// ── Shapes ──────────────────────────────────────────────────────────────
export const ball = (c: V3, r: number): Sdf => (x, y, z) => hypot(x - c[0], y - c[1], z - c[2]) - r;
export const egg = (c: V3, r: V3): Sdf => (x, y, z) => { const a = (x - c[0]) / r[0], b = (y - c[1]) / r[1], d = (z - c[2]) / r[2], k0 = hypot(a, b, d), k1 = hypot(a / r[0], b / r[1], d / r[2]); return k1 < 1e-9 ? -min(...r) : (k0 * (k0 - 1)) / k1; };
/** A limb: from `a` to `b`, thick `ra` then `rb`. */
export const limb = (a: V3, b: V3, ra: number, rb = ra): Sdf => { const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = d[0] ** 2 + d[1] ** 2 + d[2] ** 2; return (x, y, z) => { const t = clamp(((x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]) / l); return hypot(x - a[0] - d[0] * t, y - a[1] - d[1] * t, z - a[2] - d[2] * t) - mix(ra, rb, t); }; };
export const box = (c: V3, h: V3, r = 0.01): Sdf => (x, y, z) => { const a = abs(x - c[0]) - h[0] + r, b = abs(y - c[1]) - h[1] + r, d = abs(z - c[2]) - h[2] + r; return hypot(max(a, 0), max(b, 0), max(d, 0)) + min(max(a, b, d), 0) - r; };
/** A ring lying flat, stretched to `rx` × `rz`. */
export const ring = (c: V3, rx: number, rz: number, r: number): Sdf => (x, y, z) => { const a = x - c[0], b = z - c[2], k = hypot(a / rx, b / rz) || 1e-6; return hypot(hypot(a, b) * (1 - 1 / k), y - c[1]) - r; };
/** A round slab of stretched outline between two heights. */
export const drum = (c: V3, rx: number, rz: number, h: number, r = 0.008): Sdf => (x, y, z) => { const a = x - c[0], b = z - c[2], k = hypot(a / rx, b / rz) || 1e-6, d = hypot(a, b) * (1 - 1 / k) + r, e = abs(y - c[1]) - h + r; return hypot(max(d, 0), max(e, 0)) + min(max(d, e), 0) - r; };

export const join = (k: number, ...s: Sdf[]): Sdf => (x, y, z) => { let d = s[0]!(x, y, z); for (let i = 1; i < s.length; i++) { const e = s[i]!(x, y, z), h = max(k - abs(d - e), 0) / k; d = min(d, e) - h * h * k * 0.25; } return d; };
export const cut = (k: number, a: Sdf, ...s: Sdf[]): Sdf => (x, y, z) => { let d = a(x, y, z); for (const f of s) { const e = -f(x, y, z), h = max(k - abs(d - e), 0) / k; d = max(d, e) + h * h * k * 0.25; } return d; };
export const only = (k: number, a: Sdf, b: Sdf): Sdf => cut(k, a, (x, y, z) => -b(x, y, z));
export const grow = (a: Sdf, r: number): Sdf => (x, y, z) => a(x, y, z) - r;
export const above = (h: number): Sdf => (_x, y) => h - y;
export const below = (h: number): Sdf => (_x, y) => y - h;
export const bump = (a: Sdf, f: Sdf): Sdf => (x, y, z) => { const d = a(x, y, z); return d > 0.06 || d < -0.06 ? d : d - f(x, y, z); };
/** Sees the shape from a moved, turned and scaled frame. */
export const placed = (s: Sdf, at: V3, k = 1, rx = 0, rz = 0): Sdf => { const cx = cos(-rx), sx = sin(-rx), cz = cos(-rz), sz = sin(-rz); return (x, y, z) => { let a = (x - at[0]) / k, b = (y - at[1]) / k, c = (z - at[2]) / k; [a, b] = [a * cz - b * sz, a * sz + b * cz]; [b, c] = [b * cx - c * sx, b * sx + c * cx]; return s(a, b, c) * k; }; };
export const both = (s: Sdf): Sdf => (x, y, z) => s(abs(x), y, z);

const hash = (x: number, y: number, z: number) => { let h = (x * 374761393 + y * 668265263 + z * 1274126177) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
export const noise = (x: number, y: number, z: number): number => {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), f = (t: number) => t * t * (3 - 2 * t), u = f(x - i), v = f(y - j), w = f(z - k);
  const L = (dz: number) => mix(mix(hash(i, j, k + dz), hash(i + 1, j, k + dz), u), mix(hash(i, j + 1, k + dz), hash(i + 1, j + 1, k + dz), u), v); return mix(L(0), L(1), w) * 2 - 1;
};
/** Creases gathered around a point, running across `d`: what cloth does at a bend. */
export const crease = (c: V3, d: V3, reach: number, amp: number, gap = 0.026): Sdf => (x, y, z) => {
  const a = x - c[0], b = y - c[1], e = z - c[2], r2 = (a * a + b * b + e * e) / (reach * reach); if (r2 > 4) return 0;
  const t = a * d[0] + b * d[1] + e * d[2], w = sin((t / gap + noise(x * 9, y * 7, z * 9) * 1.5 + (a - e) * 7) * 6.283); return amp * Math.exp(-r2 * 1.6) * (w > 0 ? w : w * 0.55);
};
export const sum = (...f: Sdf[]): Sdf => (x, y, z) => { let s = 0; for (const g of f) s += g(x, y, z); return s; };

// ── Parts ───────────────────────────────────────────────────────────────
export type Rgb = [number, number, number];
export const hex = (h: number): Rgb => { const f = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return [f(h >> 16), f((h >> 8) & 255), f(h & 255)]; };
export type Ink = Rgb | ((x: number, y: number, z: number, n: V3) => Rgb);
export type Bend = (x: number, y: number, z: number) => [number, number, number];
export interface Part { shape: Sdf; lo: V3; hi: V3; cell: number; tris: number; ink: Ink; tint?: number; gloss?: number; bend: Bend; solid?: boolean; sharp?: number }
/** Ready-made triangles: eyes, buttons, glasses. */
export interface Piece { pos: number[]; nor: number[]; idx: number[]; ink: Rgb[]; tint?: number; gloss?: number; bend: Bend; far?: boolean; /** Only for the distant body. */ distant?: boolean }
interface Mesh { pos: Float32Array; nor: Float32Array; ink: Float32Array; idx: Uint32Array; part: Part | Piece }

function net(p: Part): { pos: number[]; idx: number[] } {
  const c = p.cell, n = [0, 1, 2].map((k) => Math.ceil((p.hi[k]! - p.lo[k]!) / c) + 2) as V3, B = 6, [nx, ny, nz] = n, lo = p.lo.map((v) => v - c / 2) as V3;
  const D = new Float32Array(nx * ny * nz).fill(1), at = (i: number, j: number, k: number) => i + nx * (j + ny * k), near = c * B * 0.95;
  for (let k = 0; k < nz; k += B) for (let j = 0; j < ny; j += B) for (let i = 0; i < nx; i += B) {
    const h = (B / 2) * c, d = p.shape(lo[0] + i * c + h, lo[1] + j * c + h, lo[2] + k * c + h), skip = abs(d) > near * 1.6;
    for (let kk = k; kk < min(k + B, nz); kk++) for (let jj = j; jj < min(j + B, ny); jj++) for (let ii = i; ii < min(i + B, nx); ii++) D[at(ii, jj, kk)] = skip ? d : p.shape(lo[0] + ii * c, lo[1] + jj * c, lo[2] + kk * c);
  }
  const id = new Int32Array(nx * ny * nz).fill(-1), pos: number[] = [], idx: number[] = [], v = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let m = 0; for (let q = 0; q < 8; q++) { v[q] = D[at(i + (q & 1), j + ((q >> 1) & 1), k + (q >> 2))]!; if (v[q]! < 0) m |= 1 << q; } if (m === 0 || m === 255) continue;
    let x = 0, y = 0, z = 0, e = 0;
    for (let a = 0; a < 8; a++) for (const b of [1, 2, 4]) { if (a & b) continue; const o = a | b; if (v[a]! < 0 === v[o]! < 0) continue; const t = v[a]! / (v[a]! - v[o]!); x += (a & 1) + (b === 1 ? t : 0); y += ((a >> 1) & 1) + (b === 2 ? t : 0); z += (a >> 2) + (b === 4 ? t : 0); e++; }
    id[at(i, j, k)] = pos.length / 3; pos.push(lo[0] + (i + x / e) * c, lo[1] + (j + y / e) * c, lo[2] + (k + z / e) * c);
  }
  const quad = (a: number, b: number, d: number, e: number, flip: boolean) => { if (min(a, b, d, e) < 0) return; if (flip) idx.push(a, d, b, a, e, d); else idx.push(a, b, d, a, d, e); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = D[at(i, j, k)]! < 0;
    if (s !== D[at(i + 1, j, k)]! < 0) quad(id[at(i, j - 1, k - 1)]!, id[at(i, j, k - 1)]!, id[at(i, j, k)]!, id[at(i, j - 1, k)]!, !s);
    if (s !== D[at(i, j + 1, k)]! < 0) quad(id[at(i - 1, j, k - 1)]!, id[at(i - 1, j, k)]!, id[at(i, j, k)]!, id[at(i, j, k - 1)]!, !s);
    if (s !== D[at(i, j, k + 1)]! < 0) quad(id[at(i - 1, j - 1, k)]!, id[at(i, j - 1, k)]!, id[at(i, j, k)]!, id[at(i - 1, j, k)]!, !s);
  }
  return { pos, idx };
}
export const slope = (f: Sdf, x: number, y: number, z: number, e: number): V3 => { const a = f(x + e, y - e, z - e), b = f(x - e, y - e, z + e), c = f(x - e, y + e, z - e), d = f(x + e, y + e, z + e), gx = a - b - c + d, gy = -a - b + c + d, gz = -a + b - c + d, l = hypot(gx, gy, gz) || 1; return [gx / l, gy / l, gz / l]; };

function simplify(m: Mesh, tris: number, sharp: number): Mesh {
  const n = m.pos.length / 3, at = new Float32Array(n * 6); for (let i = 0; i < n; i++) { at.set(m.nor.subarray(i * 3, i * 3 + 3), i * 6); at.set(m.ink.subarray(i * 3, i * 3 + 3), i * 6 + 3); }
  const [r] = MeshoptSimplifier.simplifyWithAttributes(m.idx, m.pos, 3, at, 6, [sharp, sharp, sharp, 0.9, 0.9, 0.9], null, min(m.idx.length, Math.floor(tris) * 3), 1, ["Prune"]);
  const map = new Map<number, number>(), idx = new Uint32Array(r.length); r.forEach((v, i) => { let k = map.get(v); if (k === undefined) map.set(v, (k = map.size)); idx[i] = k; });
  const pick = (a: Float32Array) => { const o = new Float32Array(map.size * 3); for (const [f, t] of map) o.set(a.subarray(f * 3, f * 3 + 3), t * 3); return o; };
  return { pos: pick(m.pos), nor: pick(m.nor), ink: pick(m.ink), idx, part: m.part };
}

export function sculpt(parts: Part[], pieces: Piece[]): { near: Body; far: Body } {
  const solid = parts.filter((p) => p.solid !== false), inBox = (p: Part, x: number, y: number, z: number, m: number) => x > p.lo[0] - m && y > p.lo[1] - m && z > p.lo[2] - m && x < p.hi[0] + m && y < p.hi[1] + m && z < p.hi[2] + m;
  const world = (x: number, y: number, z: number, m: number) => { let d = m; for (const p of solid) if (inBox(p, x, y, z, m)) d = min(d, p.shape(x, y, z)); return d; };
  const shade = (x: number, y: number, z: number, n: V3) => { let o = 0; for (const [h, w] of [[0.008, 0.5], [0.02, 0.35], [0.045, 0.24], [0.09, 0.15], [0.16, 0.09]] as const) o += (max(0, h - world(x + n[0] * h, y + n[1] * h, z + n[2] * h, h)) / h) * w; return max(0.2, 1 - o * 0.95) * mix(0.86, 1.03, n[1] * 0.5 + 0.5); };
  const near: Mesh[] = [], far: Mesh[] = [];
  for (const p of parts) {
    const g = net(p), n = g.pos.length / 3, nor = new Float32Array(n * 3), ink = new Float32Array(n * 3), hidden = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      let [x, y, z] = [g.pos[i * 3]!, g.pos[i * 3 + 1]!, g.pos[i * 3 + 2]!];
      for (let k = 0; k < 2; k++) { const s = slope(p.shape, x, y, z, p.cell * 0.3), d = clamp(p.shape(x, y, z), -p.cell * 0.5, p.cell * 0.5); x -= s[0] * d; y -= s[1] * d; z -= s[2] * d; }
      const s = slope(p.shape, x, y, z, p.cell * 0.45); g.pos[i * 3] = x; g.pos[i * 3 + 1] = y; g.pos[i * 3 + 2] = z; nor.set(s, i * 3);
      for (const q of solid) if (q !== p && inBox(q, x, y, z, 0) && q.shape(x, y, z) < -0.006) { hidden[i] = 1; break; }
      const c = typeof p.ink === "function" ? p.ink(x, y, z, s) : p.ink, a = p.tint === 7 ? 1 : hidden[i] ? 0.4 : shade(x, y, z, s); ink.set([c[0] * a, c[1] * a, c[2] * a], i * 3);
    }
    // What another garment covers is never seen.
    const idx: number[] = []; for (let i = 0; i < g.idx.length; i += 3) if (!(hidden[g.idx[i]!] && hidden[g.idx[i + 1]!] && hidden[g.idx[i + 2]!])) idx.push(g.idx[i]!, g.idx[i + 1]!, g.idx[i + 2]!);
    if (!idx.length) continue; const full: Mesh = { pos: new Float32Array(g.pos), nor, ink, idx: new Uint32Array(idx), part: p };
    near.push(simplify(full, p.tris, p.sharp ?? 0.35)); far.push(simplify(full, Math.max(24, p.tris * 0.14), 0.12));
  }
  for (const p of pieces) {
    const ink = new Float32Array(p.pos.length); for (let i = 0; i < p.pos.length / 3; i++) { const n: V3 = [p.nor[i * 3]!, p.nor[i * 3 + 1]!, p.nor[i * 3 + 2]!], a = p.tint === 7 ? 1 : mix(shade(p.pos[i * 3]!, p.pos[i * 3 + 1]!, p.pos[i * 3 + 2]!, n), 1, 0.35), c = p.ink[i] ?? p.ink[0]!; ink.set([c[0] * a, c[1] * a, c[2] * a], i * 3); }
    const m: Mesh = { pos: new Float32Array(p.pos), nor: new Float32Array(p.nor), ink, idx: new Uint32Array(p.idx), part: p }; if (!p.distant) near.push(m); if (p.far) far.push(m);
  }
  return { near: pack(near), far: pack(far) };
}

function pack(ms: Mesh[]): Body {
  const n = ms.reduce((s, m) => s + m.pos.length / 3, 0), position = new Int16Array(n * 3), normal = new Int8Array(n * 4), paint = new Uint8Array(n * 4), bones = new Uint8Array(n * 4), index = new Uint16Array(ms.reduce((s, m) => s + m.idx.length, 0)); let v = 0, k = 0;
  if (n > 65535) throw new Error("too many points");
  for (const m of ms) {
    for (const i of m.idx) index[k++] = i + v;
    for (let i = 0; i < m.pos.length / 3; i++, v++) for (let a = 0; a < 3; a++) {
      position[v * 3 + a] = Math.round(m.pos[i * 3 + a]! * STEP); normal[v * 4 + a] = Math.round(clamp(m.nor[i * 3 + a]!, -1, 1) * 127); paint[v * 4 + a] = Math.round(sqrt(clamp(m.ink[i * 3 + a]!)) * 255);
      if (a) continue; const [j0, j1, w] = m.part.bend(m.pos[i * 3]!, m.pos[i * 3 + 1]!, m.pos[i * 3 + 2]!); paint[v * 4 + 3] = m.part.tint ?? 0; bones.set([j0, j1, Math.round(clamp(w) * 255), Math.round((m.part.gloss ?? 0.1) * 255)], v * 4);
    }
  }
  return { position, normal, paint, bones, index };
}

// ── How cloth follows the body ──────────────────────────────────────────
export function bends(r: Rig) {
  const S = sin(SPREAD), C = cos(SPREAD), el = 0.285 * r.build.arms, fo = 0.25 * r.build.arms, a = r.at[J.armL]!, hip = r.at[J.thighL]![1], knee = r.at[J.shinL]![1], hy = r.at[J.hips]![1];
  const arm = (x: number, y: number): { t: number; off: number; left: boolean } => { const u = abs(x) - a[0], v = y - a[1], t = u * S - v * C; return { t, off: abs(u * C + v * S), left: x > 0 }; };
  const along = (t: number, left: boolean): [number, number, number] => { const A = left ? J.armL : J.armR, F = left ? J.foreL : J.foreR, H = left ? J.handL : J.handR; return t < el + 0.1 ? [F, A, ss(el - 0.045, el + 0.045, t)] : [H, F, ss(el + fo - 0.02, el + fo + 0.02, t)]; };
  const trunk: Bend = (_x, y) => [J.chest, J.hips, ss(hy + 0.04, hy + 0.24, y)];
  const top: Bend = (x, y, z) => { const q = arm(x, y), w = ss(-0.035, 0.075, q.t) * (1 - ss(0.082, 0.125, hypot(q.off, z * 0.6))); if (q.t > 0.09 && w > 0.5) return along(q.t, q.left); return w > 0.001 ? [q.left ? J.armL : J.armR, J.chest, w] : trunk(x, y, z); };
  const legs: Bend = (x, y) => { const L = x > 0, T = L ? J.thighL : J.thighR, K = L ? J.shinL : J.shinR, F = L ? J.footL : J.footR; if (y < 0.2) return [F, K, 1 - ss(0.075, 0.125, y)]; if (y < knee + 0.14) return [K, T, 1 - ss(knee - 0.05, knee + 0.05, y)]; return [T, J.hips, (1 - ss(hip - 0.09, hip + 0.05, y)) * ss(-0.004, 0.03, abs(x))]; };
  /** Coat tails and skirts swing with the legs, less than the legs do. */
  const skirt: Bend = (x, y, z) => (y > hy + 0.03 ? top(x, y, z) : arm(x, y).off < 0.07 && arm(x, y).t > 0.2 ? along(arm(x, y).t, x > 0) : [x > 0 ? J.thighL : J.thighR, J.hips, ss(0, 0.42, hy - y) * 0.92 * ss(0, 0.075, abs(x))]);
  const fixed = (j: number): Bend => () => [j, j, 1];
  const arms: Bend = (x, y) => { const q = arm(x, y); return along(q.t, q.left); };
  return { top, legs, skirt, fixed, arms, trunk };
}
