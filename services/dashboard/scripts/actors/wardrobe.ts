/** Heads, hair, clothes and gear, cut to any body. A look is a handful of these. */
import * as THREE from "three";
import { J, rig, SPREAD, type Build, type Rig, type V3 } from "../../src/lib/actors/rig.js";
import { above, ball, below, bends, both, box, bump, clamp, crease, cut, drum, egg, grow, hex, join, limb, mix, noise, only, placed, ring, slope, ss, sum, type Bend, type Ink, type Part, type Piece, type Rgb, type Sdf } from "./sculpt.ts";

const { sin, cos, abs, hypot, atan2, min, max, sqrt } = Math;
export const SKIN = 1, HAIR = 2, MAIN = 3, SECOND = 4, THIRD = 5, /** Shines by itself. */ LIGHT = 7, W: Rgb = [1, 1, 1];
export interface Face { woman?: boolean; jaw?: number; nose?: number; eyes?: number; brow?: number; age?: number; iris?: number; lips?: number; smile?: number; wide?: number }
const tone = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];
/** Woven cloth: slightly uneven, a little worn on the edges. */
const cloth = (c: Rgb = W, k = 0.09): Ink => (x, y, z) => tone(c, 1 - k + noise(x * 38, y * 38, z * 38) * k * 0.6 + noise(x * 9, y * 7, z * 9) * k);

export class Dress {
  readonly r: Rig; readonly parts: Part[] = []; readonly pieces: Piece[] = [];
  readonly b; readonly hip: number; readonly sho: number; readonly head: V3; readonly hk: number; readonly face: Face;
  readonly torso: Sdf; readonly armW: number; readonly nk: number; /** The outermost trunk so far: belts and straps go around it. */ worn: Sdf;
  constructor(readonly build: Build, face: Face = {}) {
    this.r = rig(build); this.b = bends(this.r); this.face = face; this.hip = 0.94 * build.legs; this.sho = this.hip + 0.482; this.nk = this.hip + 0.545; this.hk = 1.13 * build.head;
    const h = this.hip, s = build.shoulders, k = build.bulk, w = face.woman ? 1 : 0, hp = build.hips, j = this.r.at[J.head]!; this.head = [0, j[1] + 0.022 + 0.115 * this.hk, 0.018]; this.armW = 0.047 * k * (w ? 0.88 : 1);
    this.torso = join(0.05, both(limb([0.03, this.sho + 0.062, -0.022], [0.125 * s, this.sho + 0.004, -0.018], 0.03, 0.036 * mix(1, k, 0.6))), egg([0, h + 0.345, -0.008], [mix(0.15, 0.134, w) * s * mix(1, k, 0.5), 0.175, mix(0.105, 0.098, w) * k]), limb([-0.128 * s, this.sho - 0.022, -0.014], [0.128 * s, this.sho - 0.022, -0.014], 0.047 * mix(1, k, 0.6)), egg([0, h + 0.17, 0], [mix(0.128, 0.108, w) * mix(1, k, 0.8), 0.15, mix(0.094, 0.084, w) * k]), egg([0, h + 0.015, -0.006], [mix(0.142, 0.152, w) * hp, 0.115, 0.104 * k]), ...(w ? [both(egg([0.062 * s, h + 0.345, 0.07], [0.058, 0.06, 0.05]))] : [egg([0, h + 0.375, 0.055], [0.115 * s, 0.075, 0.05 * k])] )); this.worn = grow(this.torso, 0.009);
  }
  private wear(f: Sdf): void { this.worn = f; }
  add(p: Partial<Part> & Pick<Part, "shape" | "lo" | "hi" | "tris" | "bend">): this { this.parts.push({ cell: 0.006, ink: W, ...p }); return this; }
  /** Triangles made elsewhere, moved into place. */
  piece(g: THREE.BufferGeometry, ink: Rgb | Rgb[], bend: Bend, o: { tint?: number; gloss?: number; far?: boolean } = {}): this {
    const a = g.attributes.position!, n = g.attributes.normal!, idx = g.index ? [...g.index.array] : [...Array(a.count).keys()];
    this.pieces.push({ pos: [...a.array], nor: [...n.array], idx, ink: Array.isArray(ink[0]) ? (ink as Rgb[]) : [ink as Rgb], bend, ...o }); return this;
  }
  /** From the face's own measures to the world. */
  inHead(s: Sdf): Sdf { return placed(s, this.head, this.hk); }
  onHead(p: Partial<Part> & Pick<Part, "shape" | "tris">, R = 0.2): this { const h = this.head, q = R * this.hk; return this.add({ lo: [-q, h[1] - q, h[2] - q], hi: [q, h[1] + q, h[2] + q], bend: this.b.fixed(J.head), cell: 0.0045, ...p, shape: this.inHead(p.shape) }); }
  headPiece(g: THREE.BufferGeometry, ink: Rgb | Rgb[], o: { tint?: number; gloss?: number; far?: boolean } = {}): this { return this.piece(g.scale(this.hk, this.hk, this.hk).translate(...this.head), ink, this.b.fixed(J.head), o); }

  // ── Head ──────────────────────────────────────────────────────────────
  readonly skull: Sdf = egg([0, 0.03, -0.014], [0.0765, 0.086, 0.094]);
  headShape(): Sdf {
    const f = this.face, w = f.woman ? 1 : 0, jaw = (f.jaw ?? 1) * mix(1, 0.88, w), wd = f.wide ?? 1, ns = (f.nose ?? 1) * mix(1, 0.82, w), br = (f.brow ?? 1) * mix(1, 0.35, w), e = 0.0145 * (f.eyes ?? 1) * mix(1, 1.06, w), lip = (f.lips ?? 1) * mix(1, 1.25, w), sm = f.smile ?? 0.4;
    let s = join(0.035, this.skull, egg([0, -0.03, 0.02], [0.0605 * wd, 0.08, 0.068]), both(egg([0.034 * jaw * wd, -0.068, 0.012], [0.027, 0.03, 0.042])));
    s = join(0.028, s, egg([0, -0.096, 0.055], [0.021 * jaw, 0.016, 0.018]), both(egg([0.041 * wd, -0.024, 0.052], [0.022, 0.018, 0.02])));
    s = join(0.02, s, both(limb([0.012, 0.024, 0.079], [0.045, 0.024, 0.064], 0.0095 * br + 0.002)));
    s = cut(0.018, s, both(egg([0.031, 0.002, 0.099], [0.021, 0.0145, 0.02])));
    // Lids: a shell around each eye, open in front.
    const lid = both(cut(0.002, ball([0.031, 0.002, 0.0745], e + 0.0024), egg([0.0315, -0.0008, 0.0745 + e], [e * 1.12, e * mix(0.47, 0.56, w), 0.016]))); s = join(0.006, s, lid);
    s = join(0.012, s, limb([0, 0.016, 0.08], [0, -0.026, 0.1 + 0.004 * ns], 0.0062 * ns, 0.0098 * ns), both(ball([0.0098 * ns, -0.031, 0.092], 0.0072 * ns)));
    s = join(0.007, s, both(limb([0, -0.0565, 0.0885], [0.021, -0.0575 + sm * 0.006, 0.075], 0.0052 * lip, 0.0022)), both(limb([0, -0.066, 0.0865], [0.017, -0.0635 + sm * 0.006, 0.0755], 0.0062 * lip, 0.0026)));
    s = cut(0.0035, s, both(limb([0, -0.0612, 0.0945], [0.0235, -0.0604 + sm * 0.0075, 0.0795], 0.0016, 0.0012)));
    if (f.age) s = cut(0.008, s, both(limb([0.02, -0.032, 0.0925], [0.033, -0.058, 0.0745], 0.0022 * f.age, 0.001)));
    const ear = both(cut(0.006, placed(egg([0, 0, 0], [0.0085, 0.028, 0.0175]), [0.0765, -0.002, -0.006], 1, 0.15), egg([0.088, 0.002, 0.0], [0.0075, 0.0165, 0.0095]))); return join(0.008, s, ear);
  }
  person(neck = 1): this {
    const f = this.face, w = f.woman ? 1 : 0, e = 0.0145 * (f.eyes ?? 1) * mix(1, 1.06, w), h = this.head, k = this.hk, sm = f.smile ?? 0.4, skinInk: Ink = (X, Y, Z) => {
      const x = abs(X - h[0]) / k, y = (Y - h[1]) / k, z = (Z - h[2]) / k; let c: Rgb = [1, 1, 1];
      const blush = Math.exp(-(((x - 0.043) / 0.02) ** 2 + ((y + 0.026) / 0.017) ** 2)) * (z > 0.03 ? 1 : 0) * 0.2 + Math.exp(-((x / 0.012) ** 2 + ((y + 0.03) / 0.012) ** 2)) * (z > 0.08 ? 0.2 : 0) + (x > 0.074 ? 0.14 : 0);
      c = [1, 1 - blush * 0.8, 1 - blush * 0.75]; const ly = y + 0.0612 - sm * 5 * x * x * 0.6, l = z > 0.066 && x < 0.022 ? (1 - ss(0.0055, 0.0095, abs(ly))) * (1 - ss(0.017, 0.022, x)) : 0, q = l * mix(0.42, 0.85, w);
      c = [mix(c[0], 0.74, q), mix(c[1], 0.36, q), mix(c[2], 0.38, q)]; const beard = w ? 0 : ss(-0.04, -0.062, y) * ss(-0.02, 0.03, z) * 0.1; const lash = z > 0.06 ? Math.exp(-((hypot((x - 0.031) / 1.25, y - 0.0085) / 0.0062) ** 2)) * mix(0.18, 0.4, w) : 0; return tone(c, 1 - beard - lash);
    };
    const n = 0.05 * neck * mix(1, 0.84, w), neckS = limb([0, h[1] - 0.215 * k, -0.02], [0, h[1] - 0.06 * k, -0.006], n * 1.12, n * 0.97), all = join(0.02, this.inHead(this.headShape()), neckS), hy = this.r.at[J.head]![1];
    this.add({ shape: all, lo: [-0.11 * k, h[1] - 0.24 * k, -0.13 * k], hi: [0.11 * k, h[1] + 0.13 * k, 0.15 * k], cell: 0.0031, tris: 2300, sharp: 0.3, ink: skinInk, tint: SKIN, gloss: 0.42, bend: (_x, y) => [J.head, J.chest, ss(hy - 0.05, hy + 0.035, y)] });
    // Eyes: a ball whose rings follow the pupil, the iris and the white, so the edges stay crisp at any distance.
    const iris = hex(f.iris ?? 0x5b4028), rings: [number, Rgb][] = [[0, [0.005, 0.005, 0.006]], [0.2, [0.005, 0.005, 0.006]], [0.21, tone(iris, 0.9)], [0.4, tone(iris, 1.5)], [0.5, tone(iris, 0.35)], [0.53, [0.62, 0.59, 0.55]], [1, [0.5, 0.45, 0.42]], [1.45, [0.38, 0.3, 0.28]]];
    for (const q of [1, -1]) {
      const pos: number[] = [], nor: number[] = [], ink: Rgb[] = [], idx: number[] = [], N = 14; rings.forEach(([a, c], r) => { for (let i = 0; i < N; i++) { const t = (i / N) * 6.2832, v: V3 = [sin(a) * cos(t), sin(a) * sin(t), cos(a)]; pos.push(q * 0.031 + v[0] * e, 0.001 + v[1] * e, 0.0745 + v[2] * e); nor.push(...v); ink.push(c); if (r) { const p = (r - 1) * N, o = r * N, j = (i + 1) % N; idx.push(p + i, o + i, o + j, p + i, o + j, p + j); } } });
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx); this.headPiece(g, ink, { gloss: 0.95, far: false });
      this.headPiece(new THREE.CircleGeometry(e * 0.14, 6).translate(q * 0.031 + 0.0042, 0.0062, 0.0745 + e * 1.0), [1, 1, 1]);
    }
    const by = 0.0265, bt = (w ? 0.0022 : 0.0036) * (f.brow ?? 1) ** 0.5; this.onHead({ shape: both(join(0.004, limb([0.0145, by + 0.0012, 0.0895], [0.032, by + 0.0042, 0.082], bt, bt), limb([0.032, by + 0.0042, 0.082], [0.0485, by - 0.0035, 0.0655], bt, bt * 0.45))), cell: 0.0022, tris: 90, tint: HAIR, ink: [0.75, 0.75, 0.75], solid: false }, 0.12);
    return this.hands();
  }
  hands(o: { tint?: number; ink?: Ink; glove?: number } = {}): this {
    const S = sin(SPREAD), C = cos(SPREAD), h = this.r.at[J.handL]!, k = (this.face.woman ? 0.9 : 1.02) * mix(1, this.build.bulk, 0.3) * (o.glove ?? 1);
    // Drawn hanging from the wrist: palm, four curled fingers and a thumb.
    const p = (x: number, y: number, z: number): V3 => [h[0] + (x * C - y * S) * k, h[1] + (x * S + y * C) * k, h[2] + z * k], f: Sdf[] = [];
    for (let i = 0; i < 4; i++) { const z = 0.03 - i * 0.0195, l = [0.036, 0.042, 0.039, 0.03][i]!; f.push(join(0.004, limb(p(0.002, -0.082, z), p(-0.004, -0.082 - l, z * 0.95), 0.0095, 0.0088), limb(p(-0.004, -0.082 - l, z * 0.95), p(-0.022, -0.082 - l * 1.6, z * 0.9), 0.0088, 0.0074))); }
    const palm = join(0.02, limb(p(0, 0.03, 0), p(0, -0.02, 0), 0.0275 * (o.glove ? 1.15 : 1), 0.0245), limb(p(0.001, -0.045, 0.02), p(0.001, -0.075, 0.018), 0.0175, 0.0145), limb(p(0.001, -0.045, -0.018), p(0.001, -0.072, -0.018), 0.0175, 0.014)), thumb = join(0.006, limb(p(-0.006, -0.035, 0.026), p(-0.017, -0.066, 0.045), 0.0135, 0.0105), limb(p(-0.017, -0.066, 0.045), p(-0.021, -0.092, 0.047), 0.0105, 0.0085));
    const one = join(0.007, palm, thumb, join(0.0035, ...f)), a = p(0.05, 0.06, 0), b = p(-0.05, -0.18, 0), s = both(one), lo: V3 = [min(a[0], b[0], h[0]) - 0.05, h[1] - 0.2, -0.09], hi: V3 = [max(a[0], b[0], h[0]) + 0.06, h[1] + 0.07, 0.09];
    for (const q of [1, -1]) this.add({ shape: s, lo: q > 0 ? lo : [-hi[0], lo[1], lo[2]], hi: q > 0 ? hi : [-lo[0], hi[1], hi[2]], cell: 0.0036, tris: 330, tint: o.tint ?? SKIN, ink: o.ink ?? W, gloss: o.tint === undefined ? 0.35 : 0.2, bend: this.b.arms }); return this;
  }

  // ── Hair ──────────────────────────────────────────────────────────────
  hair(kind: "short" | "side" | "bob" | "bun" | "pony" | "curly" | "long" | "crop" | "wild" | "slick", o: { ink?: Rgb; under?: number } = {}): this {
    const base = kind === "crop" ? 0.0045 : kind === "slick" ? 0.007 : 0.0125, cap = grow(egg([0, 0.031, -0.015], [0.0775, 0.087, 0.095]), base), strands: Sdf = (x, y, z) => { const a = atan2(x + 0.02, z + 0.03 + y * 0.35); return sin(a * 34 + noise(x * 30, y * 14, z * 30) * 2.5) * 0.0019 + sin(a * 13 + y * 40) * 0.0016; };
    const line = kind === "bob" || kind === "long" ? 0.052 : 0.062, brow = egg([0, -0.038, 0.088], [0.066, 0.1 + (line - 0.062), 0.074]), side: Sdf = (x, y, z) => max(y - (z > -0.02 ? mix(-0.012, 0.05, clamp((z + 0.02) / 0.08)) : mix(-0.012, -0.055, clamp((-0.02 - z) / 0.05))), 0 * x);
    let s: Sdf = cut(0.014, cap, brow, side), ink: Rgb = o.ink ?? W, tris = 900;
    if (o.under !== undefined) s = only(0.004, s, (x, y, z) => y - o.under! - (z > 0 ? z * 0.12 : z * 0.1));
    const wave = (c: Sdf) => bump(c, strands);
    if (kind === "short" || kind === "side") s = join(0.022, s, placed(egg([0, 0, 0], [0.056, 0.017, 0.04]), kind === "side" ? [-0.012, 0.106, 0.036] : [0, 0.106, 0.03], 1, 0.5, kind === "side" ? 0.22 : 0), ...(kind === "side" ? [placed(egg([0, 0, 0], [0.03, 0.013, 0.02]), [0.034, 0.092, 0.058], 1, 0.6, -0.5)] : []));
    if (kind === "wild") s = join(0.012, s, ...Array.from({ length: 22 }, (_, i): Sdf => { const a = i * 2.4, u = 0.25 + (i / 22) * 0.95, d: V3 = [sin(a) * sin(u), cos(u) * 0.9 + 0.1, cos(a) * sin(u) * 0.9 - 0.12], c: V3 = [d[0] * 0.07, 0.035 + d[1] * 0.075, -0.012 + d[2] * 0.085]; return limb(c, [c[0] + d[0] * 0.048, c[1] + d[1] * 0.045, c[2] + d[2] * 0.045 - 0.008], 0.019, 0.003); }));
    if (kind === "bob" || kind === "long") {
      const low = kind === "bob" ? -0.092 : -0.19, lock = both(limb([0.077, 0.035, 0.012], [0.079 + (kind === "bob" ? 0.004 : 0), low + 0.012, 0.006], 0.024, kind === "bob" ? 0.021 : 0.015)), back = join(0.03, egg([0, -0.01, -0.06], [0.082, 0.09, 0.052]), limb([-0.045, low + 0.03, -0.062], [0.045, low + 0.03, -0.062], 0.034, 0.034));
      s = join(0.02, cut(0.014, cap, brow, (x, y, z) => max(y + 0.02, -0.03 - z)), cut(0.012, join(0.03, lock, back), egg([0, -0.05, 0.085], [0.064, 0.115, 0.082]))); s = join(0.014, s, placed(egg([0, 0, 0], [0.052, 0.013, 0.03]), [-0.02, 0.1, 0.045], 1, 0.75, 0.25)); tris = 1300;
    }
    if (kind === "bun") s = join(0.012, s, ball([0, 0.075, -0.108], 0.036), both(limb([0.074, 0.03, 0.03], [0.074, -0.025, 0.03], 0.007, 0.003)));
    if (kind === "pony") s = join(0.012, s, limb([0, 0.055, -0.108], [0, 0.03, -0.142], 0.02, 0.028), limb([0, 0.03, -0.142], [0, -0.1, -0.128], 0.029, 0.007));
    if (kind === "curly") { const c = grow(cut(0.014, cap, brow, side), 0.012); return this.onHead({ shape: bump(c, (x, y, z) => { const n = noise(x * 62, y * 62, z * 62); return n * 0.011 + noise(x * 130, y * 130, z * 130) * 0.003; }), tris: 1500, tint: HAIR, ink, gloss: 0.2, cell: 0.004 }, 0.18); }
    const lit: Ink = (X, Y, Z) => { const x = (X - this.head[0]) / this.hk, y = (Y - this.head[1]) / this.hk, z = (Z - this.head[2]) / this.hk, a = atan2(x + 0.02, z + 0.03 + y * 0.35); return tone(ink, 0.92 + sin(a * 34 + noise(x * 30, y * 14, z * 30) * 2.5) * 0.12 + noise(x * 50, y * 20, z * 50) * 0.08); };
    return this.onHead({ shape: wave(s), tris, tint: HAIR, ink: lit, gloss: 0.42, cell: 0.0038, sharp: 0.45 }, kind === "long" ? 0.24 : 0.19);
  }
  beard(kind: "full" | "moustache" | "goatee"): this {
    const m = both(join(0.004, limb([0.003, -0.0485, 0.0965], [0.021, -0.053, 0.0855], 0.0062, 0.0052), limb([0.021, -0.053, 0.0855], [0.034, -0.0465, 0.073], 0.0052, 0.0016)));
    const jaw = only(0.012, grow(join(0.03, egg([0, -0.034, 0.018], [0.0615, 0.08, 0.068]), egg([0, -0.1, 0.052], [0.03, 0.024, 0.024]), both(egg([0.035, -0.068, 0.012], [0.028, 0.032, 0.042]))), 0.0085), (x, y, z) => max(y + 0.012 - max(0, (abs(x) - 0.045) * 1.6), -z - 0.012 + 0 * y)), open = cut(0.008, jaw, egg([0, -0.063, 0.09], [0.024, 0.012, 0.03]), egg([0, 0.004, 0.085], [0.05, 0.052, 0.06]));
    const s = kind === "moustache" ? m : kind === "goatee" ? join(0.006, m, egg([0, -0.099, 0.067], [0.017, 0.02, 0.015])) : join(0.008, m, open); return this.onHead({ shape: bump(s, (x, y, z) => sin(x * 420 + noise(x * 60, y * 30, z * 60) * 3) * 0.0009), tris: kind === "full" ? 700 : 260, tint: HAIR, ink: cloth(W, 0.2), cell: 0.0029, gloss: 0.25 }, 0.15);
  }
  // ── Hats ──────────────────────────────────────────────────────────────
  hat(kind: "sailor" | "beret" | "fedora" | "postman" | "helmet" | "flat" | "scarf" | "hardhat" | "tricorn" | "straw", ink: Rgb, tint = 0, trim: Rgb = [0.02, 0.018, 0.015]): this {
    const O = 0.062, H = (s: Sdf, i: Ink, tris: number, t = tint, gloss = 0.12) => this.onHead({ shape: s, ink: i, tris, tint: t, gloss, cell: 0.0045, sharp: 0.5 }, 0.24), tilt = (s: Sdf, rx: number, rz = 0): Sdf => placed(s, [0, O, -0.012], 1, rx, rz), brim = (r: number, z: number): Sdf => only(0.004, limb([0, 0, 0.055], [0, -0.014, z], r, r * 0.9), (x, y, zz) => max(abs(y + 0.002 + (zz - 0.05) * 0.22 + x * x * 2.2) - 0.0034, 0.062 - zz));
    switch (kind) {
      case "sailor": case "postman": {
        const hi = kind === "postman"; H(tilt(drum([0, 0.004, 0], 0.0905, 0.106, 0.018), -0.12), tone(trim, 1), 260, 0, 0.3); H(tilt(bump(join(0.012, drum([0, 0.036, hi ? -0.002 : 0.004], hi ? 0.108 : 0.113, 0.126, 0.013, 0.011), drum([0, 0.026, 0], 0.09, 0.105, 0.012)), (x, y, z) => noise(x * 24, y * 24, z * 24) * 0.003), -0.12), cloth(ink), 420);
        H(tilt(brim(0.082, 0.082), -0.02), hex(0x0d0c0b), 260, 0, 0.75); this.badge([0, 0.079, 0.106], 0.011, hex(0xc9a24a)); return this;
      }
      case "beret": return H(tilt(bump(join(0.02, placed(egg([0, 0, 0], [0.122, 0.03, 0.122]), [0.018, 0.042, -0.006], 1, -0.1, -0.24), drum([0, 0.012, 0], 0.088, 0.104, 0.012)), sum(crease([0.05, 0.03, 0.06], [0.7, 0.2, 0.6], 0.07, 0.002, 0.03), (x, y, z) => noise(x * 20, y * 20, z * 20) * 0.003)), -0.16), cloth(ink), 620), H(tilt(limb([0.012, 0.07, -0.01], [0.016, 0.084, -0.01], 0.004), -0.16), ink, 30);
      case "fedora": case "straw": {
        const st = kind === "straw", R = st ? 0.185 : 0.15, plate: Sdf = (x, y, z) => { const d = hypot(x / 0.93, z), lift = st ? -0.05 * (d / R) ** 3 : abs(x) ** 2 * 1.9 - max(0, z) ** 2 * 2.4 + max(0, -z) ** 2 * 1.4; return max(abs(y - lift) - 0.0035, d - R); };
        const crown = st ? join(0.03, drum([0, 0.026, 0], 0.091, 0.106, 0.034, 0.02)) : cut(0.02, join(0.02, limb([0, 0.03, 0.02], [0, 0.05, 0.028], 0.082, 0.07), limb([0, 0.03, -0.02], [0, 0.062, -0.025], 0.087, 0.074), drum([0, 0.012, 0], 0.09, 0.106, 0.015)), egg([0, 0.142, 0.004], [0.02, 0.034, 0.095]), both(egg([0.083, 0.115, 0.062], [0.03, 0.045, 0.045])));
        H(tilt(join(0.012, plate, only(0.002, crown, above(-0.002))), st ? -0.14 : -0.09), st ? (x, y, z) => tone(ink, 0.86 + (sin(hypot(x, z - this.head[2]) * 900) * 0.5 + sin(y * 900) * 0.4) * 0.14) : cloth(ink), 1100); return H(tilt(drum([0, 0.026, 0], 0.0945, 0.1095, 0.0125, 0.004), st ? -0.14 : -0.09), tone(trim, 1), 240, 0, 0.3);
      }
      case "flat": return H(tilt(bump(join(0.024, egg([0, 0.03, -0.006], [0.099, 0.034, 0.112]), egg([0, 0.018, 0.07], [0.078, 0.016, 0.05])), (x, y, z) => noise(x * 26, y * 26, z * 26) * 0.003), 0.02), cloth(ink, 0.2), 560), H(tilt(brim(0.074, 0.07), 0.06), tone(ink, 0.8), 200);
      case "scarf": return H(tilt(join(0.012, only(0.006, egg([0, -0.031, 0.0], [0.0915, 0.104, 0.108]), above(-0.022)), ball([-0.03, 0.055, 0.075], 0.016), limb([-0.03, 0.055, 0.075], [-0.062, 0.088, 0.078], 0.01, 0.017), limb([-0.03, 0.055, 0.075], [0.004, 0.09, 0.08], 0.01, 0.016)), -0.1), (x, y, z) => { const a = hypot((x * 46) % 1 - 0.5 * Math.sign(x), (y * 46) % 1 - 0.5, 0) < 0.24 ? 1 : 0; return a && z > -1 ? hex(0xf0e6d0) : ink; }, 1100);
      case "helmet": H(tilt(cut(0.004, join(0.03, only(0.004, egg([0, -0.028, -0.003], [0.112, 0.126, 0.126]), above(-0.028)), drum([0, -0.022, 0.002], 0.122, 0.138, 0.0055, 0.004)), only(0.004, egg([0, -0.034, -0.003], [0.102, 0.112, 0.114]), below(0.02))), -0.07), (x, y, z) => tone(ink, 0.94 + noise(x * 30, y * 30, z * 30) * 0.1), 900, tint, 0.4); return H(join(0.002, both(limb([0.093, 0.045, 0.012], [0.062, -0.09, 0.036], 0.0042)), limb([-0.062, -0.09, 0.036], [0.062, -0.09, 0.036], 0.0042)), hex(0x3a2a1c), 200, 0);
      case "hardhat": return H(tilt(join(0.01, only(0.004, egg([0, -0.024, -0.003], [0.104, 0.112, 0.12]), above(-0.012)), limb([0, 0.082, 0.05], [0, 0.082, -0.06], 0.011), drum([0, -0.008, 0.016], 0.112, 0.138, 0.0045, 0.003)), -0.08), ink, 800, tint, 0.6);
      case "tricorn": return H(tilt(join(0.012, only(0.006, egg([0, -0.01, 0], [0.092, 0.088, 0.107]), above(0)), (x, y, z) => { const d = hypot(x, z), a = atan2(x, z), R = 0.165 + 0.03 * cos(a * 3), l = 0.075 * max(0, (d - 0.095) / 0.07) ** 1.1 * (1 - 0.65 * cos(a * 3) ** 2); return max(abs(y - l) - 0.004, d - R, 0.085 - d) * 0.75; }), -0.06), cloth(ink), 1300);
    }
  }
  badge(at: V3, r: number, c: Rgb): this { return this.headPiece(new THREE.CylinderGeometry(r, r, 0.004, 10).rotateX(Math.PI / 2 - 0.1).translate(...at), c, { gloss: 0.8 }); }
  glasses(c: Rgb = hex(0x1d1a18), lens = 0.0225, tinted?: Rgb): this {
    for (const q of [1, -1]) { this.headPiece(new THREE.TorusGeometry(lens, 0.0021, 5, 20).rotateY(q * 0.13).translate(q * 0.0315, 0.0, 0.0965), c, { gloss: 0.7, far: true }); this.headPiece(new THREE.CylinderGeometry(0.0016, 0.0016, 0.085, 4).rotateX(Math.PI / 2 - 0.04).rotateY(q * -0.16).translate(q * 0.0635, 0.004, 0.05), c, { gloss: 0.6 }); if (tinted) this.headPiece(new THREE.SphereGeometry(lens * 1.6, 14, 5, 0, 6.2832, 0, 0.67).rotateX(Math.PI / 2).translate(0, 0, -lens * 1.25).rotateY(q * 0.13).translate(q * 0.0315, 0, 0.0965), tinted, { gloss: 1, far: true }); }
    return this.headPiece(new THREE.TorusGeometry(0.0085, 0.0019, 4, 8, Math.PI).translate(0, 0.002, 0.1015), c, { gloss: 0.7 });
  }

  // ── Clothes ───────────────────────────────────────────────────────────
  arm(grow_: number, to = 1, wide = 0): Sdf {
    const r = this.r, a = r.at[J.armL]!, f = r.at[J.foreL]!, h = r.at[J.handL]!, w = this.armW + grow_, end: V3 = to <= 0.5 ? [mix(a[0], f[0], to * 2), mix(a[1], f[1], to * 2), a[2]] : [mix(f[0], h[0], to * 2 - 1), mix(f[1], h[1], to * 2 - 1), a[2]], S = sin(SPREAD), C = cos(SPREAD), len = hypot(end[0] - a[0], end[1] - a[1]);
    const shape = to <= 0.5 ? limb([a[0] - 0.004, a[1] - 0.012, a[2]], end, w * 0.98, w * 1.0 + wide) : join(0.02, limb([a[0] - 0.004, a[1] - 0.012, a[2]], f, w * 0.98, w * 0.92), limb(f, end, w * 0.93, w * 0.74 + wide)), over: Sdf = (x, y) => (x - a[0]) * S - (y - a[1]) * C - len; return both(only(0.004, shape, over));
  }
  sleeveFolds(k = 1): Sdf { const r = this.r, f = r.at[J.foreL]!, a = r.at[J.armL]!, h = r.at[J.handL]!, d: V3 = [sin(SPREAD), -cos(SPREAD), 0]; return both(sum(crease(f, d, 0.075, 0.0042 * k, 0.027), crease([a[0] + 0.02, a[1] - 0.05, 0.02], [0.75, -0.35, 0.3], 0.07, 0.0034 * k, 0.034), crease([h[0] - 0.02, h[1] + 0.03, 0], d, 0.05, 0.0034 * k, 0.021))); }
  /** Shirt, sweater, polo, T-shirt: anything that ends at the belt. */
  top(o: { ink?: Rgb; tint?: number; sleeves?: number; loose?: number; neck?: "collar" | "roll" | "round" | "vee" | "sailor"; stripes?: Rgb; tail?: number; folds?: number; tris?: number; knit?: boolean; gloss?: number; under?: boolean } = {}): this {
    if ((o.sleeves ?? 1) < 0.9) this.add({ shape: this.arm(-0.001, 0.99), lo: [-0.62, this.sho - 0.52, -0.12], hi: [0.62, this.sho + 0.08, 0.1], tris: 620, tint: SKIN, gloss: 0.35, bend: this.b.arms, sharp: 0.2 });
    const g = o.under ? 0.005 : 0.009 + (o.loose ?? 0), h = this.hip, fold = o.folds ?? (o.under ? 0.4 : 1), hem = h + 0.055 - (o.tail ?? 0), sl = o.sleeves ?? 1, nk = this.nk, ink = o.ink ?? W, tint = o.tint ?? MAIN;
    this.wear(grow(this.torso, g)); let s = join(0.03, grow(this.torso, g), this.arm(o.under ? -0.004 : g, sl, sl <= 0.5 ? 0.007 : 0.003)); s = only(0.008, s, above(hem));
    s = bump(s, sum(this.sleeveFolds(fold), both(crease([0.1, h + 0.13, 0.05], [0.25, 0.95, 0.1], 0.1, 0.0036 * fold, 0.037)), crease([0, h + 0.12, -0.09], [0, 1, 0], 0.1, 0.0034 * fold, 0.034), both(crease([0.13, h + 0.36, 0.06], [0.7, 0.6, 0.2], 0.075, 0.0028 * fold, 0.03)), ...(o.knit ? [((x, y, z) => sin(y * 520) * 0.0006 + sin(atan2(x, z) * 60) * 0.0007) as Sdf] : [])));
    s = cut(0.006, s, o.neck === "vee" ? join(0.02, egg([0, nk + 0.01, 0.02], [0.06, 0.05, 0.07]), limb([0, nk, 0.09], [0, nk - 0.1, 0.13], 0.045, 0.004)) : egg([0, nk + 0.018, 0.008], [0.066, 0.04, 0.07]));
    this.add({ shape: s, lo: [-0.56, hem - 0.03, -0.2], hi: [0.56, this.sho + 0.12, 0.2], tris: o.tris ?? 1700, tint, gloss: o.gloss ?? 0.08, bend: this.b.top, ink: (x, y, z, n) => { const c = cloth(ink)  as (x: number, y: number, z: number, n: V3) => Rgb; const S = o.stripes && ((y * 26) % 1 + 1) % 1 < 0.42 ? o.stripes : null; return S ? tone(S, 1) : c(x, y, z, n); } });
    const N = (sh: Sdf, tris: number, c: Rgb = ink, t = tint) => this.add({ shape: sh, lo: [-0.2, nk - 0.2, -0.16], hi: [0.2, nk + 0.09, 0.19], tris, tint: t, ink: cloth(c), bend: this.b.trunk, cell: 0.0045 });
    if (o.neck === "roll") N(bump(join(0.012, ring([0, nk + 0.022, -0.004], 0.054, 0.057, 0.0165), ring([0, nk + 0.002, -0.002], 0.063, 0.067, 0.0145)), (x, _y, z) => sin(atan2(x, z) * 44) * 0.0011), 360, tone(ink, 0.95));
    if (o.neck === "round" || o.neck === "vee") N(o.neck === "round" ? ring([0, nk - 0.006, 0.003], 0.063, 0.066, 0.0062) : both(limb([0.052, nk + 0.012, 0.03], [0.001, nk - 0.095, 0.127], 0.0065)), 200, tone(ink, 0.78));
    if (o.neck === "collar") this.collar(ink, tint);
    if (o.neck === "sailor") { N(only(0.003, grow(this.torso, g + 0.008), (x, y, z) => max(nk - 0.115 - y, z - 0.06, abs(x) - 0.13)), 420, hex(0x1d2c44), 0); N(both(limb([0.055, nk + 0.012, 0.05], [0.004, nk - 0.095, 0.133], 0.016, 0.01)), 260, hex(0x1d2c44), 0); N(join(0.01, ball([0, nk - 0.1, 0.139], 0.015), both(limb([0, nk - 0.1, 0.139], [0.028, nk - 0.165, 0.135], 0.008, 0.015))), 260, hex(0xb23a2a), 0); }
    return this;
  }
  collar(ink: Rgb, tint: number, out = 0): this {
    const nk = this.nk, R = 0.0585 + out, top = nk + 0.036, band: Sdf = (x, y, z) => { const l = hypot(x, (z + 0.004) / 1.04), t = clamp((top - z * 0.2 - y) / 0.05), fold = R + 0.004 + 0.019 * t; return max(min(abs(l - R) - 0.003, abs(l - fold) - 0.0032) * 0.95, y - top + z * 0.2, nk - 0.012 - z * 0.24 - y, max(0, z) * 1.15 - abs(x)); };
    const wing = both((x, y, z) => { const Y = y - nk, tz = 0.0735 + out - max(0, x - 0.012) * 0.75 + (0.02 - Y) * 0.5; return max(abs(z - tz) * 0.8 - 0.0036, 0.004 + (0.026 - Y) * 0.36 - x, (x - 0.03) * 0.72 - (Y + 0.026) * 0.69, Y - 0.03) * 0.95; });
    return this.add({ shape: join(0.004, wing, band), lo: [-0.13, nk - 0.08, -0.13], hi: [0.13, nk + 0.07, 0.16], tris: 520, tint, ink: cloth(ink), bend: this.b.trunk, cell: 0.0034 });
  }
  tie(ink: Rgb, tint = 0, bow = false, long = 0.31): this {
    const nk = this.nk, h = this.hip, front = (y: number) => { let z = 0.2; for (let i = 0; i < 30; i++) z -= this.torso(0, y, z) * 0.9; return z + 0.016; }, a = nk - 0.004, pts = [a - 0.02, a - 0.12, a - 0.22, max(h + 0.09, a - long)].map((y): V3 => [0, y, front(y)]);
    const strip: Sdf = (x, y) => { const t = clamp((a - y) / (a - pts[3]![1])); return max(abs(x) - 0.0125 - t * 0.0155, y - a, pts[3]![1] + abs(x) * 0.9 - y) * 0.8; }, flat: Sdf = (x, y, z) => max(abs(this.torso(x * 0.3, y, z) - 0.0165) - 0.0045, -z);
    const s = bow ? join(0.006, ball([0, a, front(a) + 0.006], 0.0095), both(limb([0.006, a, front(a) + 0.005], [0.04, a + 0.002, front(a) - 0.002], 0.006, 0.018))) : join(0.004, only(0.002, strip, flat), limb([0, a + 0.004, front(a) + 0.002], [0, a - 0.016, front(a - 0.016) + 0.004], 0.0145, 0.01)); return this.add({ shape: s, lo: [-0.07, h + 0.04, 0.02], hi: [0.07, nk + 0.03, 0.22], tris: 300, ink: cloth(ink, 0.05), tint, gloss: 0.35, bend: this.b.trunk, cell: 0.0042 });
  }
  /** Jacket or coat, open in front; `down` is how far it falls below the hips. */
  coat(o: { ink?: Rgb; tint?: number; down?: number; open?: number; flare?: number; lapel?: boolean; belt?: Rgb; buttons?: Rgb; double?: boolean; loose?: number; collarUp?: boolean; pockets?: boolean; tris?: number; sleeves?: number; gloss?: number; trim?: Rgb } = {}): this {
    const h = this.hip, down = o.down ?? 0.06, g = 0.017 + (o.loose ?? 0), hem = h + 0.0 - down, nk = this.nk, ink = o.ink ?? W, tint = o.tint ?? MAIN, op = o.open ?? 0.4, long = down > 0.2, fl = o.flare ?? (long ? 0.075 : 0.012), hw = 0.15 * this.build.hips * mix(1, this.build.bulk, 0.5);
    const tail: Sdf = (x, y, z) => { const t = clamp((h + 0.06 - y) / max(0.12, down + 0.06), 0, 1.15), pl = long ? sin(atan2(x, z) * 9) * 0.011 * t : 0, rx = hw + g + fl * t + pl, rz = 0.108 * this.build.bulk + g + fl * 0.85 * t + pl, k = hypot(x / rx, z / rz) || 1e-6; return max(hypot(x, z) * (1 - 1 / k) * 0.92, y - h - 0.1, hem - 0.02 - y); };
    this.wear(join(0.06, grow(this.torso, g), tail)); let s = join(0.03, grow(this.torso, g), this.arm(g - 0.004, o.sleeves ?? 0.97, 0.008)); s = only(0.006, join(0.06, s, tail), above(hem));
    // The opening: a V down to the first button, then the two fronts meet.
    const vy = nk - 0.06 - op * 0.24, vee: Sdf = (x, y, z) => max((abs(x) - max(0, (y - vy) * 0.42)) * 0.92, 0.02 - z), slit: Sdf = (x, y, z) => max(abs(x + (o.double ? 0.045 : 0.012)) - 0.0022, 0.05 - z, y - vy - 0.01, h + 0.02 - y), vent: Sdf = (x, y, z) => max(abs(x) - max(0.002, (h + 0.02 - y) * (long ? 0.2 : 0.35)), 0.03 - z, y - h - 0.02);
    s = cut(0.005, s, egg([0, nk + 0.02, 0.006], [0.07, 0.05, 0.075]), vee, vent); s = bump(s, (x, y, z) => { const d = slit(x, y, z); return d < 0.006 ? -0.0045 * (1 - ss(-0.002, 0.006, d)) : 0; });
    s = bump(s, sum(this.sleeveFolds(1.15), both(crease([0.1, h + 0.15, 0.06], [0.3, 0.9, 0.1], 0.1, 0.0045, 0.045)), crease([0, h + 0.16, -0.1], [0, 1, 0], 0.11, 0.004, 0.04)));
    this.add({ shape: s, lo: [-0.58, hem - 0.03, -0.3], hi: [0.58, this.sho + 0.13, 0.3], tris: o.tris ?? (long ? 2300 : 1900), tint, gloss: o.gloss ?? 0.08, bend: long ? this.b.skirt : this.b.top, ink: cloth(ink) });
    const surf = (x: number, y: number) => { let z = 0.35; for (let i = 0; i < 40; i++) z -= s(x, y, z) * 0.8; return z; }, skin = grow(join(0.05, grow(this.torso, g), tail), 0.0055);
    if (o.lapel !== false) { const up = o.collarUp ? 0.03 : 0, lap = only(0.003, skin, both((x, y, z) => { const e = (y - vy) * 0.42, w = 0.012 + 0.05 * ss(vy, vy + 0.09, y) * (1 - 0.55 * ss(nk - 0.05, nk + 0.0, y)); return max(abs(x - e - w * 0.5) - w * 0.62, vy - y, y - nk - 0.0, 0.03 - z); })), R = 0.075, back: Sdf = (x, y, z) => { const l = hypot(x / R, (z + 0.004) / (R * 1.02)); return max(abs(l - 1 - (nk + 0.035 + up - y) * 2.4) * R * 0.8 - 0.006, abs(y - nk - 0.008 - up * 0.5) - 0.026 - up * 0.5, z - 0.05); };
      this.add({ shape: join(0.008, lap, back), lo: [-0.19, vy - 0.02, -0.15], hi: [0.19, nk + 0.1, 0.24], tris: 620, tint: o.trim ? 0 : tint, gloss: o.gloss ?? 0.1, ink: cloth(o.trim ?? tone(ink, 0.88)), bend: this.b.trunk, cell: 0.0045 }); }
    if (o.pockets !== false) for (const q of [1, -1]) { const y = h + 0.005, x = q * 0.098 * this.build.hips; this.add({ shape: only(0.002, grow(s, 0.0055), box([x, y, 0.1], [0.04, 0.016, 0.12], 0.006)), lo: [x - 0.06, y - 0.04, 0], hi: [x + 0.06, y + 0.04, 0.26], tris: 90, tint, ink: tone(ink, 0.86), bend: long ? this.b.skirt : this.b.top, cell: 0.0045 }); }
    if (o.belt) this.belt(o.belt, h + 0.135, 0.002, 0.02);
    const c = o.buttons ?? tone(ink, 0.35); for (let i = 0; i < (o.double ? 3 : long ? 4 : 3); i++) { const y = vy - 0.012 - i * 0.085; if (y < h - 0.02 || (o.belt && abs(y - h - 0.135) < 0.035)) continue; for (const x of o.double ? [-0.012, 0.062] : [0.006]) this.piece(new THREE.CylinderGeometry(0.0085, 0.0095, 0.005, 10).rotateX(Math.PI / 2).translate(x, y, surf(x, y) + 0.001), c, this.b.trunk, { gloss: 0.6, tint: o.buttons ? 0 : tint }); }
    return this;
  }
  belt(c: Rgb, y: number, out: number, w = 0.018, buckle: Rgb = hex(0xb08d4c)): this {
    const s = only(0.002, grow(this.worn, max(0.0065, out)), (x, yy) => max(abs(yy - y) - w, abs(x) - 0.25)); this.add({ shape: s, lo: [-0.26, y - 0.04, -0.2], hi: [0.26, y + 0.04, 0.2], tris: 300, ink: c, gloss: 0.45, bend: this.b.trunk, cell: 0.0045 }); let z = 0.3; for (let i = 0; i < 40; i++) z -= s(0, y, z) * 0.8;
    const f = new THREE.Shape([new THREE.Vector2(-0.024, -w), new THREE.Vector2(0.024, -w), new THREE.Vector2(0.024, w), new THREE.Vector2(-0.024, w)].map((v) => v)); f.holes.push(new THREE.Path([new THREE.Vector2(-0.016, -w * 0.55), new THREE.Vector2(-0.016, w * 0.55), new THREE.Vector2(0.016, w * 0.55), new THREE.Vector2(0.016, -w * 0.55)])); return this.piece(new THREE.ExtrudeGeometry(f, { depth: 0.005, bevelEnabled: false }).translate(0, y, z + 0.0025), buckle, this.b.trunk, { gloss: 0.8 });
  }
  trousers(o: { ink?: Rgb; tint?: number; wide?: number; to?: number; tuck?: boolean; high?: number; gloss?: number; tris?: number } = {}): this {
    const h = this.hip, w = o.wide ?? 0, k = this.build.bulk, t = this.r.at[J.thighL]!, n = this.r.at[J.shinL]!, f = this.r.at[J.footL]!, up = h + 0.09 + (o.high ?? 0), hem = o.to ?? 0.055, ink = o.ink ?? W, wm = this.face.woman ? 1 : 0;
    const leg = both(join(0.03, limb([t[0] + 0.002, t[1] - 0.02, -0.002], [n[0], n[1], n[2] + 0.004], 0.082 * mix(1, k, 0.7) + w * 0.4, 0.058 + w * 0.7), limb([n[0], n[1], n[2]], [f[0], hem, f[2] + 0.012], 0.057 + w * 0.7, (o.tuck ? 0.04 : 0.052) + w))), seat = join(0.05, only(0.02, grow(this.torso, 0.008), below(up)), both(egg([0.062, h - 0.02, -0.055], [0.075, 0.08, 0.062 + wm * 0.006])));
    let s = only(0.005, join(0.035, seat, leg), (_x, y) => max(hem - y, y - up)); s = cut(0.012, s, limb([0, h - 0.13, -0.2], [0, h - 0.13, 0.2], 0.004), box([0, h - 0.13 - 0.4, 0], [0.004, 0.4, 0.3], 0.002));
    s = bump(s, both(sum(crease([n[0], n[1], -0.05], [0, 1, 0.2], 0.09, 0.0048, 0.031), crease([n[0], n[1] + 0.02, 0.06], [0.2, 1, 0], 0.07, 0.0034, 0.034), crease([f[0], hem + 0.05, 0.04], [0.1, 1, 0.3], 0.075, o.tuck ? 0.005 : 0.0062, 0.032), crease([0.05, h - 0.06, 0.08], [0.55, 0.8, 0], 0.075, 0.0045, 0.034), crease([0.08, h - 0.1, -0.09], [0.4, 0.9, 0], 0.07, 0.004, 0.035))));
    return this.add({ shape: s, lo: [-0.3, hem - 0.03, -0.24], hi: [0.3, up + 0.03, 0.24], tris: o.tris ?? 1500, tint: o.tint ?? SECOND, gloss: o.gloss ?? 0.08, ink: cloth(ink), bend: this.b.legs });
  }
  skirt(o: { ink?: Rgb; tint?: number; down?: number; flare?: number; pleats?: number }): this {
    const h = this.hip, d = o.down ?? 0.42, hem = h - d, fl = o.flare ?? 0.1, n = o.pleats ?? 11, up = h + 0.11, s: Sdf = (x, y, z) => { const t = clamp((h + 0.05 - y) / (d + 0.05), 0, 1.1), p = sin(atan2(x, z) * n) * 0.012 * t, rx = 0.152 * this.build.hips + 0.01 + fl * t + p, rz = 0.115 + 0.01 + fl * 0.9 * t + p, k = hypot(x / rx, z / rz) || 1e-6; return hypot(x, z) * (1 - 1 / k) * 0.9; };
    return this.add({ shape: only(0.005, join(0.05, only(0.01, grow(this.torso, 0.011), below(up)), only(0.02, s, below(h + 0.03))), (_x, y) => max(hem - y, y - up)), lo: [-0.36, hem - 0.03, -0.34], hi: [0.36, up + 0.03, 0.34], tris: 1300, tint: o.tint ?? SECOND, ink: cloth(o.ink ?? W), bend: this.b.skirt });
  }
  /** Bare or stockinged shins, seen under a skirt. */
  shins(ink: Rgb = W, tint = SKIN, from = 0.62): this { const n = this.r.at[J.shinL]!, f = this.r.at[J.footL]!; return this.add({ shape: both(join(0.02, limb([n[0], from, 0], n, 0.052, 0.041), limb([n[0], n[1], -0.004], [f[0], 0.08, f[2]], 0.043, 0.027), limb([n[0], n[1] - 0.08, -0.014], [n[0], n[1] - 0.15, -0.014], 0.036, 0.03))), lo: [-0.2, 0.05, -0.1], hi: [0.2, from + 0.04, 0.1], tris: 420, tint, ink, gloss: 0.3, bend: this.b.legs }); }
  shoes(kind: "shoe" | "boot" | "pump" | "sneaker" | "clunky" = "shoe", ink: Rgb = hex(0x2b1d14), o: { tint?: number; sole?: Rgb; gloss?: number; up?: number } = {}): this {
    const f = this.r.at[J.footL]!, k = kind === "clunky" ? 1.22 : kind === "sneaker" ? 1.08 : this.face.woman ? 0.92 : 1, x = f[0] + 0.004, up = o.up ?? (kind === "boot" ? 0.29 : kind === "clunky" ? 0.2 : 0.1), P = (a: number, b: number, c: number): V3 => [x + a * k, b * k, f[2] + c * k];
    let s = join(0.03, limb(P(0, 0.052, -0.022), P(0.002, 0.052, 0.01), 0.036 * k, 0.037 * k), egg(P(0.004, 0.036, 0.098), [0.042 * k, 0.034 * k, 0.066 * k]), egg(P(0.003, 0.055, 0.045), [0.036 * k, 0.034 * k, 0.055 * k])); if (up > 0.12) s = join(0.03, s, limb(P(0, 0.08, -0.01), [x, up, f[2] + 0.004], 0.044 * k, 0.056 * k)); else if (kind !== "pump") s = join(0.02, s, limb(P(0, 0.06, -0.012), [x, up, f[2] + 0.002], 0.038 * k, 0.037 * k));
    s = only(0.004, s, (_x, y) => max(0.014 - y, y - up)); if (up > 0.12) s = bump(s, crease([x, 0.12, 0.02], [0, 1, 0.3], 0.07, 0.004, 0.03));
    const lift = kind === "pump" ? 0.004 : 0, sole = only(0.002, grow(join(0.03, egg(P(0.004, 0.02, 0.098), [0.045 * k, 0.05, 0.069 * k]), egg(P(0, 0.02, -0.022), [0.038 * k, 0.05, 0.042 * k]), limb(P(0, 0.02, 0), P(0.003, 0.02, 0.07), 0.034 * k, 0.038 * k)), 0.001), (_x, y, z) => max(abs(y - 0.009 - lift) - 0.0085 - (kind === "clunky" ? 0.006 : 0), z > f[2] + 0.028 * k && z < f[2] + 0.05 * k && kind !== "sneaker" ? 0.0045 - y : -1));
    const B = { lo: [0.0, -0.01, f[2] - 0.09 * k] as V3, hi: [0.24, up + 0.02, f[2] + 0.19 * k] as V3 };
    for (const q of [1, -1]) { const m = (b: { lo: V3; hi: V3 }) => (q > 0 ? b : { lo: [-b.hi[0], b.lo[1], b.lo[2]] as V3, hi: [-b.lo[0], b.hi[1], b.hi[2]] as V3 }); this.add({ shape: both(s), ...m(B), tris: up > 0.12 ? 420 : 300, tint: o.tint ?? 0, ink, gloss: o.gloss ?? 0.5, bend: this.b.legs, cell: 0.0048 }); this.add({ shape: both(sole), ...m({ lo: B.lo, hi: [B.hi[0], 0.05, B.hi[2]] }), tris: 120, ink: o.sole ?? hex(0x17110d), bend: this.b.legs, cell: 0.0045 }); } return this;
  }
  neckerchief(ink: Rgb, tint = 0, loose = false): this { const nk = this.nk, s = loose ? join(0.016, bump(ring([0, nk + 0.014, 0.004], 0.064, 0.069, 0.0225), crease([0, nk, 0.05], [0.4, 1, 0.2], 0.12, 0.004, 0.02)), limb([0.02, nk - 0.005, 0.085], [0.035, nk - 0.17, 0.135], 0.021, 0.027), limb([0.0, nk - 0.005, 0.085], [0.0, nk - 0.13, 0.142], 0.02, 0.024)) : join(0.012, bump(ring([0, nk + 0.01, 0.002], 0.06, 0.064, 0.0165), crease([0, nk, 0.05], [0.4, 1, 0.2], 0.12, 0.0035, 0.018)), ball([0, nk - 0.012, 0.077], 0.014), both(limb([0, nk - 0.012, 0.077], [0.026, nk - 0.064, 0.105], 0.008, 0.015))); return this.add({ shape: s, lo: [-0.12, nk - 0.24, -0.12], hi: [0.12, nk + 0.07, 0.2], tris: 620, ink: cloth(ink), tint, bend: this.b.trunk, cell: 0.0045 }); }
  /** Satchel on the left hip with its strap across the chest. */
  bag(ink: Rgb = hex(0x6d4a2a), o: { big?: number; over?: number } = {}): this {
    const k = o.big ?? 1, h = this.hip, x = 0.205 * this.build.hips + (o.over ?? 0.02), c: V3 = [x, h - 0.045, -0.02], hang: Bend = () => [J.hips, J.hips, 1]; this.add({ shape: join(0.012, box(c, [0.034 * k, 0.095 * k, 0.12 * k], 0.02), box([x + 0.012, c[1] + 0.03 * k, c[2]], [0.028 * k, 0.07 * k, 0.126 * k], 0.014)), lo: [x - 0.07 * k, c[1] - 0.12 * k, c[2] - 0.15 * k], hi: [x + 0.09 * k, c[1] + 0.12 * k, c[2] + 0.15 * k], tris: 420, ink: (a, y, z) => tone(ink, (y > c[1] - 0.04 * k && a > x + 0.02 ? 1.18 : 0.9) + noise(a * 40, y * 40, z * 40) * 0.09), gloss: 0.4, bend: hang });
    for (const z of [-0.055, 0.055]) this.piece(new THREE.BoxGeometry(0.008, 0.024, 0.018).translate(x + 0.046 * k, c[1] - 0.045 * k, c[2] + z * k), hex(0xb08d4c), hang, { gloss: 0.8 }); const g = 0.026 + (o.over ?? 0.02); return this.strap([x - 0.02, h + 0.05, 0], [-0.1 * this.build.shoulders, this.sho + 0.04, 0], tone(ink, 0.8), g);
  }
  /** A band around the trunk through two points, hugging whatever `out` says is worn. */
  strap(a: V3, b: V3, ink: Rgb, out: number, w = 0.014): this { const l = hypot(b[0] - a[0], b[1] - a[1]), n: [number, number] = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l], s = only(0.002, grow(this.worn, max(0.0085, out)), (x, y) => max(abs((x - a[0]) * n[0] + (y - a[1]) * n[1]) - w, a[1] - 0.02 - y)); return this.add({ shape: s, lo: [-0.28, a[1] - 0.04, -0.22], hi: [0.28, b[1] + 0.08, 0.22], tris: 460, ink, gloss: 0.4, bend: this.b.trunk, cell: 0.0048 }); }
  /** Bib and braces over trousers. */
  bib(o: { ink?: Rgb; tint?: number; pocket?: boolean } = {}): this {
    const h = this.hip, g = 0.0165, ink = o.ink ?? W, tint = o.tint ?? SECOND, nk = this.nk, T = grow(this.worn, 0.0085), s = only(0.004, T, (x, y, z) => min(max(abs(x) - 0.088, y - h - 0.35, h + 0.05 - y, -z), max(abs(abs(x) - 0.078 + (z < 0 ? (y - h) * 0.12 : 0)) - 0.016, h + 0.05 - y), max(y - h - 0.12, h + 0.05 - y)));
    this.add({ shape: s, lo: [-0.27, h + 0.03, -0.2], hi: [0.27, nk + 0.06, 0.22], tris: 1000, tint, ink: cloth(ink), bend: this.b.trunk, cell: 0.005 }); if (o.pocket !== false) this.add({ shape: only(0.003, grow(this.worn, 0.0145), box([0, h + 0.245, 0.15], [0.052, 0.05, 0.15], 0.008)), lo: [-0.07, h + 0.18, 0.02], hi: [0.07, h + 0.31, 0.24], tris: 140, tint, ink: tone(ink, 0.9), bend: this.b.trunk, cell: 0.0045 });
    let z = 0.3; for (let i = 0; i < 40; i++) z -= s(0.078, h + 0.33, z) * 0.8; for (const q of [1, -1]) this.piece(new THREE.CylinderGeometry(0.011, 0.011, 0.006, 10).rotateX(Math.PI / 2).translate(q * 0.078, h + 0.328, z + 0.002), hex(0xb08d4c), this.b.trunk, { gloss: 0.8 }); return this;
  }
  apron(ink: Rgb, tint = 0, spots?: number[]): this {
    const h = this.hip, g = 0.02, T = grow(this.torso, g), low: Sdf = (x, y, z) => { const t = clamp((h + 0.05 - y) / 0.47), rx = 0.152 * this.build.hips + g + 0.012 * t + 0.1 * t, rz = 0.115 + g + 0.012 * t + 0.092 * t, k = hypot(x / rx, z / rz) || 1e-6; return hypot(x, z) * (1 - 1 / k) * 0.92; };
    const s = only(0.004, join(0.03, T, only(0.02, low, below(h + 0.04))), (x, y, z) => max(min(max(abs(x) - 0.095, y - h - 0.34), max(abs(x) - 0.17, y - h - 0.1), max(abs(y - h - 0.115) - 0.011, -1)), h - 0.33 - y, y > h + 0.13 || y < h + 0.1 ? 0.03 - z : -1)); const dots = (spots ?? []).map((c, i) => ({ c: hex(c), x: sin(i * 4.1) * 0.11, y: h - 0.12 + sin(i * 2.7) * 0.2, r: 0.012 + 0.014 * abs(sin(i * 1.9)) }));
    this.add({ shape: s, lo: [-0.28, h - 0.36, -0.2], hi: [0.28, h + 0.37, 0.28], tris: 1200, tint, ink: (x, y, z, n) => { for (const d of dots) if (z > 0 && hypot(x - d.x, y - d.y) < d.r * (1 + noise(x * 60, y * 60, 3) * 0.7)) return d.c; return (cloth(ink) as (x: number, y: number, z: number, n: V3) => Rgb)(x, y, z, n); }, bend: this.b.skirt, cell: 0.0055 });
    const nk = this.nk; return this.add({ shape: only(0.002, grow(this.torso, g), (x, y, z) => max(abs(abs(x) - 0.075 + (y - h - 0.33) * 0.16) - 0.009, h + 0.33 - y, 0 * z)), lo: [-0.13, h + 0.3, -0.18], hi: [0.13, nk + 0.06, 0.2], tris: 260, tint, ink: tone(ink, 0.85), bend: this.b.trunk, cell: 0.005 });
  }
  robot(): this {
    const h = this.hip, r = this.r, H = this.b.fixed(J.head), dark = hex(0x2b3038), glow: Rgb = [0.25, 1, 0.92], plate: Ink = (x, y, z) => tone(W, 0.96 + noise(x * 14, y * 14, z * 14) * 0.05);
    const line = (s: Sdf, ...g: Sdf[]) => bump(s, (x, y, z) => { let d = 1; for (const f of g) d = min(d, abs(f(x, y, z))); return -0.004 * (1 - ss(0.0015, 0.0045, d)); });
    const shell = join(0.02, box([0, 0.02, -0.004], [0.094, 0.082, 0.09], 0.045), both(drum([0.094, 0.01, -0.004], 0.026, 0.026, 0.026, 0.01)));
    this.onHead({ shape: line(cut(0.006, shell, box([0, 0.012, 0.11], [0.074, 0.044, 0.05], 0.03)), (_x, y) => y - 0.068), tint: MAIN, ink: plate, gloss: 0.72, tris: 1100 }, 0.2); this.onHead({ shape: box([0, 0.012, 0.05], [0.072, 0.042, 0.032], 0.028), ink: hex(0x0b1016), gloss: 0.95, tris: 260 }, 0.2);
    for (const q of [1, -1]) this.headPiece(new THREE.SphereGeometry(0.0145, 12, 8).scale(0.8, 1.25, 0.3).translate(q * 0.031, 0.016, 0.0825), glow, { gloss: 0.2, far: true }); this.headPiece(new THREE.TorusGeometry(0.014, 0.0022, 4, 10, Math.PI).rotateZ(Math.PI).translate(0, -0.006, 0.083), glow);
    this.onHead({ shape: join(0.004, limb([0.05, 0.09, -0.01], [0.062, 0.155, -0.012], 0.0035), ball([0.062, 0.158, -0.012], 0.0105)), ink: hex(0xd8582e), gloss: 0.6, tris: 120 }, 0.2);
    const T = join(0.05, egg([0, h + 0.34, 0], [0.165, 0.17, 0.125]), egg([0, h + 0.06, 0], [0.128, 0.085, 0.1])); this.add({ shape: line(only(0.01, T, (_x, y) => max(h + 0.19 - y, y - h - 0.5)), (x, y) => max(abs(x) - 0.075, abs(y - h - 0.36) - 0.06), (_x, y) => y - h - 0.46), lo: [-0.22, h + 0.15, -0.18], hi: [0.22, h + 0.55, 0.18], tint: MAIN, ink: plate, gloss: 0.7, tris: 1000, bend: this.b.trunk });
    this.add({ shape: only(0.008, T, (_x, y) => max(y - h - 0.1, h - 0.03 - y)), lo: [-0.2, h - 0.06, -0.16], hi: [0.2, h + 0.14, 0.16], tint: SECOND, ink: plate, gloss: 0.6, tris: 400, bend: this.b.trunk });
    this.add({ shape: join(0.004, ...[0, 1, 2, 3].map((i) => ring([0, h + 0.1 + i * 0.03, 0], 0.088, 0.07, 0.017)), limb([0, h + 0.46, -0.005], [0, h + 0.62, 0], 0.036), ring([0, h + 0.535, 0], 0.038, 0.038, 0.01)), lo: [-0.13, h + 0.06, -0.12], hi: [0.13, h + 0.66, 0.12], ink: dark, gloss: 0.4, tris: 700, bend: this.b.trunk }); for (let i = 0; i < 3; i++) this.piece(new THREE.SphereGeometry(0.011, 10, 6).scale(1, 1, 0.5).translate(-0.04 + i * 0.04, h + 0.36, 0.124 - abs(i - 1) * 0.003), [glow, hex(0xf0b040), hex(0xd8582e)][i]!, this.b.trunk, { gloss: 0.5, far: true });
    const a = r.at[J.armL]!, f = r.at[J.foreL]!, w = r.at[J.handL]!, t = r.at[J.thighL]!, n = r.at[J.shinL]!, k = r.at[J.footL]!, m = (p: V3, q: V3, u: number): V3 => [mix(p[0], q[0], u), mix(p[1], q[1], u), mix(p[2], q[2], u)], arms = { lo: [-0.56, w[1] - 0.05, -0.12] as V3, hi: [0.56, a[1] + 0.12, 0.12] as V3, bend: this.b.arms }, legs = { lo: [-0.2, 0.02, -0.12] as V3, hi: [0.2, h + 0.08, 0.14] as V3, bend: this.b.legs };
    this.add({ ...arms, shape: both(join(0.004, limb(a, f, 0.026), limb(f, w, 0.024), ball(f, 0.036), ball(w, 0.03))), ink: dark, gloss: 0.45, tris: 700 }); this.add({ ...arms, shape: both((x, y, z) => min(ball([a[0] + 0.006, a[1] - 0.004, a[2]], 0.07)(x, y, z), limb(m(a, f, 0.42), m(a, f, 0.72), 0.043, 0.04)(x, y, z), limb(m(f, w, 0.32), m(f, w, 0.78), 0.041, 0.048)(x, y, z))), tint: MAIN, ink: plate, gloss: 0.7, tris: 900 });
    this.add({ ...legs, shape: both(join(0.004, limb(t, n, 0.034), limb(n, k, 0.03), ball(n, 0.046), ball(k, 0.04))), ink: dark, gloss: 0.45, tris: 700 }); this.add({ ...legs, shape: both((x, y, z) => min(limb(m(t, n, 0.2), m(t, n, 0.72), 0.064, 0.056)(x, y, z), limb(m(n, k, 0.26), m(n, k, 0.8), 0.052, 0.066)(x, y, z))), tint: SECOND, ink: plate, gloss: 0.7, tris: 800 });
    void H; return this.hands({ tint: 0, ink: dark, glove: 1.12 }).shoes("clunky", W, { tint: MAIN, gloss: 0.7, up: 0.1, sole: dark });
  }

  /** Paint laid on a surface seen from the front: a grid of points (u, v) → (x, y), each dropped onto `on`. */
  private decal(on: Sdf, nu: number, nv: number, at: (u: number, v: number) => [number, number], ink: (x: number, y: number, u: number, v: number) => Rgb, bend: Bend, o: { lift?: number; tint?: number; gloss?: number; far?: boolean; distant?: boolean; k?: number; o?: V3 } = {}): this {
    // Seen from afar half the points do.
    if (o.far && !o.distant) { this.decal(on, Math.ceil(nu / 2), Math.ceil(nv / 2), at, ink, bend, { ...o, distant: true }); return this.decal(on, nu, nv, at, ink, bend, { ...o, far: false }); }
    const pos: number[] = [], nor: number[] = [], inks: Rgb[] = [], idx: number[] = [], k = o.k ?? 1, c = o.o ?? [0, 0, 0];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const [x, y] = at(i / nu, j / nv); let z = 0.3; for (let n = 0; n < 90; n++) z -= on(x, y, z) * 0.7; const m = slope(on, x, y, z, 0.002), l = o.lift ?? 0.0008;
      pos.push((x + m[0] * l) * k + c[0], (y + m[1] * l) * k + c[1], (z + m[2] * l) * k + c[2]); nor.push(...m); inks.push(ink(x, y, i / nu, j / nv));
      if (i && j) { const d = j * (nu + 1) + i, a = d - nu - 2, b = a + 1, e = d - 1, flat = (p: number, q: number, r: number): void => { const s = (pos[q * 3]! - pos[p * 3]!) * (pos[r * 3 + 1]! - pos[p * 3 + 1]!) - (pos[r * 3]! - pos[p * 3]!) * (pos[q * 3 + 1]! - pos[p * 3 + 1]!); if (abs(s) > 1e-10) idx.push(...(s > 0 ? [p, q, r] : [p, r, q])); }; flat(a, b, d); flat(a, d, e); }
    }
    this.pieces.push({ pos, nor, idx, ink: inks, bend, tint: o.tint, gloss: o.gloss ?? 0.5, far: o.far, distant: o.distant }); return this;
  }

  /** Kernl's own robot: the logo grown up. Glossy violet shells, a lit visor, the sprout, and the orbit worn over the chest. */
  kernl(chief = false): this {
    const h = this.hip, S = this.sho, r = this.r, head = this.b.fixed(J.head), cyan: Rgb = [0.03, 0.72, 0.68], dark = hex(0x14162c), gold = hex(0xe9b645);
    const blend = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)], deep = hex(0x1f2470), blue = hex(0x413fa6), violet = hex(0x9a88f4), sea = hex(0x1c8fc4);
    /** The enamel of the logo: violet where light falls, blue at the sides, a cool bounce from below. */
    const enamel = (_x: number, _y: number, _z: number, n: V3): Rgb => { let c = blend(deep, blue, ss(-0.5, 0.5, n[1] + n[2] * 0.25)); c = blend(c, violet, ss(0.45, 1, n[1]) * 0.6); return blend(c, sea, ss(-0.25, -0.95, n[1]) * 0.55); };
    const suit: Ink = (x, y, z) => tone(dark, 0.9 + noise(x * 50, y * 50, z * 50) * 0.15);

    // ── Head, in the face's own measures ──
    const helmet = join(0.045, egg([0, 0.026, -0.008], [0.084, 0.09, 0.095]), egg([0, -0.028, 0.012], [0.064, 0.058, 0.07])), visor = join(0.035, egg([0, 0.012, 0.1], [0.073, 0.045, 0.095]), egg([0, -0.016, 0.1], [0.06, 0.04, 0.095])), glass = grow(helmet, -0.0035);
    const seam = bump(helmet, (x, y, z) => -0.0022 * (1 - ss(0.0006, 0.0022, abs(z + 0.022 + (y - 0.03) * 0.25))));
    // The helmet catches a wide soft light on one side and the glow of the visor along its edge.
    const mine = (x: number, y: number, z: number): V3 => [x / this.hk, (y - this.head[1]) / this.hk, (z - this.head[2]) / this.hk], blob = (x: number, y: number, cx: number, cy: number, a: number, b: number, tilt: number): number => { const u = (x - cx) * cos(tilt) + (y - cy) * sin(tilt), v = (y - cy) * cos(tilt) - (x - cx) * sin(tilt); return 1 - ss(0.35, 1, hypot(u / a, v / b)); };
    const lacquer: Ink = (X, Y, Z, n) => { const [x, y, z] = mine(X, Y, Z), sheen = z > 0 ? max(blob(x, y, 0.034, 0.087, 0.026, 0.0115, -0.55), blob(x, y, 0.061, 0.066, 0.0085, 0.0065, -0.8) * 0.8) : 0; let c = blend(enamel(X, Y, Z, n), hex(0xc9bdff), sheen * 0.7); c = blend(c, [0.05, 0.55, 0.66], Math.exp(-max(0, visor(x, y, z)) / 0.0075) * 0.6 * ss(-0.02, 0.03, z)); return c; };
    const deepGlass = (x: number, y: number): Rgb => blend(blend(hex(0x110f36), hex(0x43319c), ss(0.035, -0.055, y)), hex(0x0a0928), ss(0.035, 0.07, abs(x)) * 0.7);
    this.onHead({ shape: cut(0.004, seam, visor), ink: lacquer, gloss: 0.8, tris: 2700, cell: 0.0034 });
    this.onHead({ shape: only(0.001, grow(visor, 0.002), glass), ink: (X, Y, Z) => { const [x, y] = mine(X, Y, Z); return deepGlass(x, y); }, gloss: 0.92, tris: 700, cell: 0.0036 });
    const front = (x: number, y: number): number => { let z = 0.3; for (let k = 0; k < 90; k++) z -= helmet(x, y, z) * 0.7; return z; }, edge = Array.from({ length: 57 }, (_, k) => { const a = (k / 56) * Math.PI * 2; let q = 0.02; for (; q < 0.09; q += 0.0004) { const x = sin(a) * q, y = 0.004 + cos(a) * q; if (visor(x, y, front(x, y)) > 0.0006) break; } return q; });
    const lip = edge.map((_, k) => { let t = 0; for (let d = -2; d <= 2; d++) t += edge[(k + d + 56) % 56]!; return t / 5; });
    this.decal(grow(helmet, 0.0004), 56, 1, (u, v) => { const k = Math.round(u * 56), q = lip[k]! + (v - 0.3) * 0.0034, a = u * Math.PI * 2; return [sin(a) * q, 0.004 + cos(a) * q]; }, (_x, y) => tone(cyan, mix(1, 0.45, ss(-0.05, 0.05, y))), head, { k: this.hk, o: this.head, tint: LIGHT, far: true });
    const on = { k: this.hk, o: this.head, tint: LIGHT, far: true };
    for (const q of [1, -1]) {
      // The logo's eye: a dark lens with the light pooled in its lower half.
      const ex = 0.0302, ey = 0.0062, w = 0.0182, t = 0.0196;
      this.decal(glass, 32, 11, (u, v) => { const a = u * Math.PI * 2, y = sin(a), k = v; return [q * (ex + cos(a) * w * k), ey + (y > 0 ? y * 0.9 : y) * t * k]; }, (x, y) => {
        const dx = (x - q * ex) / w, dy = (y - ey) / t, d = hypot(dx, dy > 0 ? dy / 0.9 : dy);
        let c = blend([0.002, 0.05, 0.09], [0.004, 0.4, 0.42], ss(0.5, -0.6, dy)); c = blend(c, [0.09, 0.9, 0.72], ss(0.6, 0.78, d) * (1 - ss(0.82, 0.95, d)) * ss(0, -0.7, dy)); c = blend(c, [0.002, 0.012, 0.035], 1 - ss(0.5, 0.64, hypot(dx, dy - 0.07))); return blend(c, [0.002, 0.03, 0.06], ss(0.88, 0.97, d) * 0.9); }, head, on);
      const dot = (x0: number, y0: number, a: number, b: number, c: Rgb): this => this.decal(glass, 16, 1, (u, v) => [x0 + cos(u * 6.2832) * a * v, y0 + sin(u * 6.2832) * b * v], () => c, head, { ...on, lift: 0.0014, far: false }); dot(q * ex - 0.0055, ey + 0.0072, 0.0052, 0.0057, [1, 1, 1]); dot(q * ex + 0.0062, ey + 0.0022, 0.0021, 0.0024, [0.8, 1, 1]); dot(q * ex + 0.0036, ey - 0.0098, 0.0016, 0.0013, [0.7, 1, 0.95]);
      // The lid, drawn once and lifting at the outer corner; a relaxed brow; the warmth of the cheeks.
      this.decal(glass, 20, 1, (u, v) => { const a = mix(2.75, 0.22, u), th = 0.0004 + 0.0025 * ss(0, 0.62, u) * (1 - ss(0.72, 1, u)), k = 1.03; return [q * (ex + cos(a) * w * k + ss(0.8, 1, u) * 0.0026), ey + sin(a) * 0.9 * t * k + ss(0.8, 1, u) * 0.0012 + v * th]; }, () => hex(0xa79cff), head, { ...on, lift: 0.0013 });
      this.decal(glass, 16, 1, (u, v) => { const b = sin(u * Math.PI); return [q * mix(0.0175, 0.0445, u), 0.0342 + b * 0.0036 - u * 0.0012 + (v - 0.5) * (0.0004 + b * 0.0024) * (1.1 - u * 0.35)]; }, () => hex(0x6f66d2), head, { ...on, far: false });
      this.decal(glass, 18, 4, (u, v) => [q * 0.0472 + cos(u * 6.2832) * 0.0088 * v, -0.0198 + sin(u * 6.2832) * 0.0052 * v], (x, y, _u, v) => blend(hex(0x7a45b8), deepGlass(x, y), ss(0.1, 1, v)), head, { ...on, lift: 0.0012, far: false });
      // Ear: a flush hub with a thread of light.
      const e = 0.0785; this.headPiece(new THREE.CylinderGeometry(0.0175, 0.0215, 0.011, 24).rotateZ(-q * Math.PI / 2).translate(q * e, 0.006, -0.02), dark, { gloss: 0.7, far: true }); this.headPiece(new THREE.TorusGeometry(0.0128, 0.0013, 6, 24).rotateY(Math.PI / 2).translate(q * (e + 0.0057), 0.006, -0.02), cyan, { tint: LIGHT });
    }
    // An easy open smile: a fine lip that turns up at the corners, and the tongue.
    const lipY = (x: number): number => -0.027 + x * x * 0.0034;
    this.decal(glass, 20, 5, (u, v) => { const x = 2 * u - 1, top = lipY(x), low = top - 0.0092 * max(0, 1 - x ** 4) ** 0.8; return [x * 0.0142, mix(top, low, v)]; }, (x, y) => blend([0.42, 0.02, 0.09], [1, 0.22, 0.3], ss(-0.0305, -0.0325, y - x * x * 9)), head, on);
    this.decal(glass, 22, 1, (u, v) => { const x = (2 * u - 1) * 1.16; return [x * 0.0142, lipY(x) + (v - 0.3) * (0.0004 + 0.0009 * (1 - ss(0.6, 1.16, abs(x))))]; }, () => [0.8, 0.26, 0.42], head, { ...on, lift: 0.0013, far: false });
    if (chief) this.captain(gold); else this.sprout();
    for (const [x, y, a] of [[-0.052, 0.074, 9], [-0.03, 0.093, 6], [0.012, 0.079, 5], [-0.066, 0.045, 6], [0.068, -0.03, 6], [-0.05, -0.055, 7], [0.03, -0.072, 5]] as const) if (!chief || y < 0.05) this.decal(helmet, 8, 1, (u, v) => [x + cos(u * 6.2832) * a * 1e-4 * v, y + sin(u * 6.2832) * a * 1e-4 * v], () => [0.55, 0.9, 1], head, { k: this.hk, o: this.head, tint: LIGHT });

    // ── Trunk ──
    const chest = join(0.055, both(limb([0.045, S + 0.022, -0.022], [0.128 * this.build.shoulders, S - 0.006, -0.016], 0.044, 0.05)), egg([0, h + 0.365, -0.002], [0.16 * this.build.shoulders, 0.135, 0.108]), egg([0, h + 0.25, -0.002], [0.116, 0.115, 0.086])), hem: Sdf = (x, y) => h + 0.185 + abs(x) * 0.42 - y;
    const plates = only(0.012, chest, hem);
    this.add({ lo: [-0.25, h + 0.13, -0.17], hi: [0.25, h + 0.58, 0.17], shape: cut(0.008, plates, limb([0, S + 0.03, -0.01], [0, S + 0.2, 0.004], 0.058), both(ball([r.at[J.armL]![0] + 0.006, S + 0.002, -0.012], 0.063))), ink: enamel, gloss: 0.8, tris: 2000, cell: 0.005, sharp: 0.7, bend: this.b.trunk });
    this.add({ lo: [-0.17, h - 0.12, -0.14], hi: [0.17, h + 0.36, 0.14], shape: bump(join(0.05, egg([0, h + 0.2, 0], [0.104, 0.14, 0.078]), egg([0, h + 0.06, 0], [0.118, 0.09, 0.086]), egg([0, h - 0.025, 0], [0.118, 0.078, 0.074])), (x, y) => -0.0028 * (1 - ss(0.002, 0.006, abs(((y - h + abs(x) * -0.25 + 0.5) % 0.034) - 0.017)))), ink: suit, gloss: 0.35, tris: 900, bend: this.b.trunk });
    this.add({ lo: [-0.08, S - 0.04, -0.09], hi: [0.08, S + 0.17, 0.09], shape: bump(limb([0, S - 0.02, -0.012], [0, S + 0.15, 0.004], 0.047, 0.04), (_x, y) => -0.0025 * (1 - ss(0.002, 0.005, abs(((y + 1) % 0.022) - 0.011)))), ink: suit, gloss: 0.4, tris: 500, bend: (_x, y) => [J.head, J.chest, ss(S + 0.03, S + 0.12, y)] });
    // Hips and legs hide nothing of the suit under them (`solid: false`): it shows when a leg swings.
    const groin = (x: number, y: number): number => y - (h - 0.098 + max(0, abs(x) - 0.018) * 0.62);
    this.add({ lo: [-0.19, h - 0.14, -0.15], hi: [0.19, h + 0.13, 0.15], shape: only(0.008, join(0.045, egg([0, h + 0.035, -0.004], [0.134, 0.08, 0.1]), egg([0, h - 0.05, 0], [0.07, 0.06, 0.078]), both(egg([0.075, h - 0.03, -0.01], [0.075, 0.09, 0.086]))), (x, y) => max(y - h - 0.082, -groin(x, y))), solid: false, ink: enamel, gloss: 0.8, tris: 800, cell: 0.005, bend: this.b.trunk });
    this.add({ lo: [-0.19, h + 0.05, -0.15], hi: [0.19, h + 0.13, 0.15], shape: drum([0, h + 0.088, -0.002], 0.123, 0.0905, 0.0125, 0.005), tint: SECOND, gloss: 0.6, tris: 420, cell: 0.0045, bend: this.b.trunk });
    // The orbit of the logo, worn like a chain of office: from shoulder to shoulder through the core.
    const core = h + 0.338, orbit = (x: number): number => core + 0.082 * (abs(x) / 0.135) ** 1.7;
    this.decal(chest, 48, 1, (u, v) => { const x = mix(-0.142, 0.142, u); return [x, orbit(x) + (v - 0.5) * 0.0046]; }, () => cyan, this.b.trunk, { tint: LIGHT, lift: 0.0016, far: true });
    for (const q of [1, -1]) this.decal(chest, 16, 1, (u, v) => [q * mix(0.004, 0.125, u), h + 0.268 + u * 0.062 + u * u * 0.012 + (v - 0.5) * 0.0036], () => tone(deep, 0.35), this.b.trunk, { gloss: 0.3 });
    const disc = (x: number, y: number, a: number, c: Rgb, lift: number, tint = LIGHT, far = false): this => this.decal(chest, 22, 1, (u, v) => [x + cos(u * 6.2832) * a * v, y + sin(u * 6.2832) * a * v], () => c, this.b.trunk, { tint, lift, far, gloss: 0.7 });
    disc(0, core, 0.0265, dark, 0.0022, 0); disc(0, core, 0.0215, cyan, 0.0028, LIGHT, true); disc(0, core, 0.0165, hex(0x0c5866), 0.0034, 0); disc(0, core, 0.0125, [0.3, 1, 0.92], 0.004, LIGHT, true); for (const x of [0.074, -0.074, 0.122, -0.122]) disc(x, orbit(x), 0.0062, [0.25, 0.95, 0.9], 0.0024);

    // ── Limbs: close shells over a dark suit ──
    const a = r.at[J.armL]!, f = r.at[J.foreL]!, w = r.at[J.handL]!, t = r.at[J.thighL]!, n = r.at[J.shinL]!, o = r.at[J.footL]!, m = (p: V3, q: V3, u: number, z = 0): V3 => [mix(p[0], q[0], u), mix(p[1], q[1], u), mix(p[2], q[2], u) + z];
    const arms = { lo: [-0.56, w[1] - 0.05, -0.12] as V3, hi: [0.56, a[1] + 0.12, 0.12] as V3, bend: this.b.arms }, legs = { lo: [-0.22, 0, -0.14] as V3, hi: [0.22, h + 0.08, 0.2] as V3, bend: this.b.legs };
    const cross = (p: V3, q: V3, u: number): Sdf => { const c = m(p, q, u), l = hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), d: V3 = [(q[0] - p[0]) / l, (q[1] - p[1]) / l, (q[2] - p[2]) / l]; return (x, y, z) => (x - c[0]) * d[0] + (y - c[1]) * d[1] + (z - c[2]) * d[2]; }, span = (s: Sdf, p: V3, q: V3, u0: number, u1: number): Sdf => { const A = cross(p, q, u0), B = cross(p, q, u1); return only(0.01, s, (x, y, z) => max(-A(x, y, z), B(x, y, z))); };
    this.add({ ...arms, shape: both(join(0.01, limb(a, f, 0.036, 0.029), limb(f, w, 0.03, 0.022))), ink: suit, gloss: 0.4, tris: 800 });
    const upper = join(0.012, egg([a[0] + 0.004, a[1] + 0.002, a[2]], [0.05, 0.054, 0.052]), limb(a, m(a, f, 0.45), 0.047, 0.043), limb(m(a, f, 0.45), f, 0.043, 0.033)), fore = join(0.01, limb(m(f, w, 0.05), m(f, w, 0.35), 0.036, 0.0415), limb(m(f, w, 0.35), w, 0.0415, 0.027));
    this.add({ ...arms, shape: both(span(upper, a, f, -0.4, 0.8)), ink: enamel, gloss: 0.82, tris: 900 }); this.add({ ...arms, shape: both(span(fore, f, w, 0.16, 0.93)), ink: enamel, gloss: 0.82, tris: 800 });
    const cuff = (p: V3, rad: number, tall: number): void => { for (const q of [1, -1]) this.piece(new THREE.LatheGeometry([[rad - 0.012, -tall], [rad, -tall + 0.002], [rad, tall - 0.002], [rad - 0.012, tall]].map(([x, y]) => new THREE.Vector2(x, y)), 28).rotateZ(q * SPREAD).translate(q * p[0], p[1], p[2]), W, this.b.arms, { tint: SECOND, gloss: 0.6, far: true }); };
    cuff(m(a, f, 0.62), 0.0465, 0.011);
    this.hands({ tint: 0, ink: suit, glove: 1.02 });
    this.add({ ...legs, shape: both(join(0.012, limb(m(t, n, 0.06), n, 0.052, 0.039), limb(n, o, 0.039, 0.03))), solid: false, ink: suit, gloss: 0.4, tris: 800 });
    const thigh = join(0.008, limb(m(t, n, -0.08), m(t, n, 0.4, 0.006), 0.075, 0.0665), limb(m(t, n, 0.4, 0.006), n, 0.0665, 0.043)), shin = join(0.03, limb(n, m(n, o, 0.95), 0.046, 0.033), egg(m(n, o, 0.32, -0.018), [0.046, 0.115, 0.043]));
    this.add({ ...legs, shape: both(only(0.008, span(only(0.01, thigh, (x) => 0.014 - x), t, n, -0.3, 0.9), (x, y) => groin(x, y) + 0.011)), solid: false, ink: enamel, gloss: 0.82, tris: 1000 }); this.add({ ...legs, shape: both(span(shin, n, o, 0.12, 0.88)), ink: enamel, gloss: 0.82, tris: 900 });
    this.add({ ...legs, shape: both(only(0.006, egg([n[0], n[1] + 0.004, n[2] + 0.014], [0.035, 0.045, 0.045]), (_x, _y, z) => n[2] + 0.018 - z)), tint: SECOND, gloss: 0.6, tris: 260, cell: 0.0045 });
    const boot = only(0.008, join(0.035, limb([o[0], 0.12, -0.014], [o[0], 0.06, -0.018], 0.041, 0.042), egg([o[0] + 0.004, 0.034, 0.05], [0.043, 0.04, 0.1]), egg([o[0], 0.04, -0.03], [0.04, 0.046, 0.042])), above(0.002));
    this.add({ ...legs, shape: both(only(0.004, boot, above(0.02))), ink: enamel, gloss: 0.82, tris: 800, cell: 0.005 }); return this.add({ ...legs, shape: both(only(0.004, grow(boot, 0.003), below(0.022))), ink: suit, gloss: 0.3, tris: 260, cell: 0.005 });
  }

  /** Two leaves on the crown. */
  private sprout(): this {
    const L = 0.088, half = 0.0235, R = (L * L / 4 + half * half) / (2 * half), crown = 0.116;
    const leaf: Sdf = (x, y, z) => { const e = max(hypot(x - L / 2, z - (R - half)), hypot(x - L / 2, z + (R - half))) - R, s = y - 0.016 * sin(x / L * 2.6) + abs(z) * 0.22 * 0.5; return max(e, abs(s) - 0.0016) * 0.8; }, one = placed(leaf, [0.001, crown + 0.012, -0.012], 1, 0.85, 0.52), inv = (x: number, y: number, z: number): V3 => { let a = abs(x) - 0.001, b = y - crown - 0.012, c = z + 0.012; const k = cos(-0.52), s = sin(-0.52), p = cos(-0.85), q = sin(-0.85); [a, b] = [a * k - b * s, a * s + b * k]; [b, c] = [b * p - c * q, b * q + c * p]; return [a, b, c]; };
    const [, hy, hz] = this.head, K = this.hk;
    return this.onHead({ shape: join(0.004, (x, y, z) => one(abs(x), y, z), limb([0, crown - 0.008, -0.012], [0, crown + 0.014, -0.012], 0.0042, 0.003)), cell: 0.0024, tris: 900, gloss: 0.6, ink: (x, y, z) => {
      const [u, , v] = inv(x / K, (y - hy) / K, (z - hz) / K), rib = 1 - ss(0.0005, 0.0018, abs(v)), side = 1 - ss(0, 0.32, abs(sin((u - abs(v) * 0.9) * 210))), t = clamp(ss(0.0235, 0.002, abs(v)) * 0.75 + 0.1), a = hex(0x2a8f1f), b = hex(0x9be32c), c = hex(0xd6f77a); const g: Rgb = [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)], q = max(rib * 0.8, side * 0.3); return [mix(g[0], c[0], q), mix(g[1], c[1], q), mix(g[2], c[2], q)]; } });
  }

  /** A captain's cap with the leaves in gold. */
  private captain(gold: Rgb): this {
    const y0 = 0.081, z0 = -0.008, tilt = (f: Sdf): Sdf => placed(f, [0, y0, z0], 1, -0.13), navy = hex(0x191d47), cream = hex(0xf3efe6), wool = (c: Rgb): Ink => (x, y, z) => tone(c, 0.93 + noise(x * 60, y * 60, z * 60) * 0.12);
    this.onHead({ shape: tilt(drum([0, 0.012, 0], 0.0835, 0.0965, 0.017, 0.004)), ink: wool(navy), gloss: 0.25, tris: 420 }, 0.24);
    this.onHead({ shape: tilt(join(0.014, drum([0, 0.033, 0], 0.086, 0.098, 0.006, 0.004), egg([0, 0.05, 0.004], [0.112, 0.0205, 0.119]))), ink: wool(cream), gloss: 0.25, tris: 800 }, 0.24);
    for (const [y, a, b, w] of [[-0.001, 0.0845, 0.0975, 0.0022], [0.0285, 0.0862, 0.0992, 0.0024]] as const) this.headPiece(new THREE.TorusGeometry(1, 0.026, 6, 44).rotateX(Math.PI / 2).scale(a, w / 0.026, b).translate(0, y, 0).rotateX(-0.13).translate(0, y0, z0), gold, { gloss: 0.9 });
    this.onHead({ shape: tilt(only(0.002, placed(drum([0, 0, 0], 0.078, 0.062, 0.003, 0.0025), [0, -0.007, 0.076], 1, 0.38), (_x, _y, z) => 0.07 - z)), ink: hex(0x0b0c16), gloss: 1, tris: 300 }, 0.24);
    const l = placed(egg([0.017, 0, 0], [0.018, 0.0024, 0.0072]), [0, y0 + 0.022, z0 + 0.1], 1, 1.1, 0.5); return this.onHead({ shape: join(0.002, (x, y, z) => l(abs(x), y, z), ball([0, y0 + 0.019, z0 + 0.1], 0.0072)), ink: gold, gloss: 0.9, tris: 380, cell: 0.0024 }, 0.24);
  }
}
