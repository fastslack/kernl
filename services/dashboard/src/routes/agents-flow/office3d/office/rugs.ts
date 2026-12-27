// office3d/office/rugs.ts
// A rug of its own for every office, designed for the size of its room: the
// border holds a whole number of repeats and turns its corners. The office's id
// picks the design, so an office keeps its rug and two of one colour differ.
//
// All the rugs lie side by side in ONE picture, one pixel to the knot, and the
// offices go on sharing one material: more offices, no more draw calls. The
// shader keeps the knots sharp at any distance, gives them their wool from a
// small tile, and greys them where people walk (rug-wear.ts).
import { rt } from '../runtime.js';
import { textureAnisotropy } from '../textures.js';

export interface RugOrder { id: string; w: number; d: number; color: string }
/** Where a rug lies in the picture, in knots. `w` runs along x and `d` along z. */
export interface RugCell { x: number; y: number; w: number; d: number }

/** Knots to the metre when there is room for them. */
const KNOTS = 28;
/** The corner whatever is not a rug reads: plain white. */
const PLAIN = 16;
const GUTTER = 4;
const SIZES = [512, 1024, 2048];

export function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  return Math.imul(h, 0x2c1b3c6d) >>> 0;
}

/** A place in the picture for every rug: the smallest picture that takes them, coarser knots when even the largest is full. */
export function layoutRugs(orders: RugOrder[]): { size: number; cells: Map<string, RugCell> } {
  const tall = [...orders].sort((a, b) => b.d - a.d || (a.id < b.id ? -1 : 1));
  const pack = (size: number, knots: number): Map<string, RugCell> | null => {
    const cells = new Map<string, RugCell>();
    let x = PLAIN + GUTTER, y = GUTTER, row = PLAIN;
    for (const o of tall) {
      const w = Math.max(8, Math.round(o.w * knots)), d = Math.max(8, Math.round(o.d * knots));
      if (x + w + GUTTER > size) { x = GUTTER; y += row + 2 * GUTTER; row = 0; }
      if (x + w + GUTTER > size || y + d + GUTTER > size) return null;
      cells.set(o.id, { x, y, w, d });
      x += w + 2 * GUTTER;
      row = Math.max(row, d);
    }
    return cells;
  };
  // Knots a little coarser before a picture four times the size.
  for (const size of SIZES) {
    const least = size === SIZES[SIZES.length - 1] ? 0.5 : KNOTS * 0.68;
    for (let knots = KNOTS; knots > least; knots *= 0.92) {
      const cells = pack(size, knots);
      if (cells) return { size, cells };
    }
  }
  return { size: SIZES[0], cells: new Map() };
}

// ── The drawing ─────────────────────────────────────────────────────────────
export const FIELD = 0, DEEP = 1, CREAM = 2, MID = 3, ACCENT = 4;
/** The field speaks softly, so desks and name plates stay the first thing one sees: its dyes are near its ground. */
export const PALE = 5, SHADE = 6, TINT = 7;
const DESIGNS = 4, BORDERS = 3;

const near = (v: number, at: number, half: number) => Math.abs(v - at) <= half;

/** A flower from above, `r` across its half: petals, a ring, a heart. -1 outside it. */
function flower(x: number, z: number, r: number, petal: number, heart: number, ring = CREAM): number {
  const q = Math.hypot(x, z);
  if (q > r * (0.78 + 0.22 * Math.cos(8 * Math.atan2(z, x)))) return -1;
  return q > r * 0.55 ? petal : q > r * 0.3 ? ring : heart;
}

/** One repeat of the main border: `u` along it and `v` across, both -0.5..0.5. */
function borderMotif(kind: number, u: number, v: number): number {
  const a = Math.abs(u), b = Math.abs(v);
  if (kind === 0) { // diamonds with a heart
    const q = a + b;
    return q < 0.12 ? ACCENT : q < 0.24 ? DEEP : q < 0.42 ? CREAM : MID;
  }
  if (kind === 1) { // flowers, a bud between two of them
    const f = flower(u, v, 0.4, CREAM, ACCENT);
    return f >= 0 ? f : Math.hypot(0.5 - a, b) < 0.1 ? DEEP : MID;
  }
  // a running chevron, stepped like a flat weave
  const s = Math.floor((a * 2 + b) * 5) % 5;
  return s === 0 ? CREAM : s === 2 ? DEEP : s === 4 ? ACCENT : MID;
}

/**
 * The dye of every knot of one quarter of a rug of `w` by `d` knots, from its
 * corner to its middle; the other three are its mirror images. `seed` picks
 * border and field, `knots` is how many go to a metre.
 */
export function drawQuarter(w: number, d: number, seed: number, knots: number): { w: number; d: number; dyes: Uint8Array } {
  const qw = Math.ceil(w / 2), qd = Math.ceil(d / 2), dyes = new Uint8Array(qw * qd);
  const design = seed % DESIGNS, edge = (seed >>> 4) % BORDERS, turned = (seed >>> 8) % 2 === 1;
  const m = (metres: number, least = 1) => Math.max(least, Math.round(metres * knots));
  // From the rim inwards: a binding, a line, the main border between two lines, a guard.
  const rim = m(0.1), line = m(0.07), main = Math.min(m(0.46, 5), Math.floor(Math.min(w, d) / 6)), guard = m(0.12);
  const b0 = rim + line, b1 = b0 + main, b2 = b1 + line, inner = b2 + guard;
  const along = (len: number) => { const run = len - 2 * b1; return run / Math.max(1, Math.round(run / main)); };
  const stepX = along(w), stepZ = along(d);
  const fw = w - 2 * inner, fd = d - 2 * inner, ground = FIELD, other = SHADE, band = turned ? DEEP : SHADE;
  // A whole number of cells fills the field both ways.
  const cells = (pitch: number) => [fw / Math.max(1, Math.round(fw / pitch)), fd / Math.max(1, Math.round(fd / pitch))];
  const lattice = cells(2.6 * knots), stars = cells(3.4 * knots), steps = cells(3.2 * knots), sprigs = cells(1.3 * knots);
  /** Where in its cell a knot of the field is, from the cell's middle. */
  const inCell = (x: number, z: number, [cw, cd]: number[]) => [x - (Math.floor(x / cw) + 0.5) * cw, z - (Math.floor(z / cd) + 0.5) * cd];

  const field = (x: number, z: number): number => { // x, z in knots from the field's corner
    const X = x - fw / 2, Z = z - fd / 2;
    if (design === 0) { // a lobed medallion, a quarter of it again in each corner
      const lobed = (a: number, b: number) => Math.hypot(a, b) / (0.9 + 0.1 * Math.cos(12 * Math.atan2(b, a)));
      const q = lobed(X / (fw * 0.31), Z / (fd * 0.31)), c = lobed(x / (fw * 0.24), z / (fd * 0.24));
      if (c < 1) return c > 0.92 ? PALE : c > 0.8 ? TINT : c > 0.74 ? PALE : other;
      if (q < 1) {
        const f = flower(X, Z, Math.min(fw, fd) * 0.13, PALE, TINT, SHADE);
        return f >= 0 ? f : q > 0.94 ? PALE : q > 0.82 ? TINT : q > 0.77 ? PALE : other;
      }
      const [a, b] = inCell(x, z, sprigs), s = Math.abs(a) + Math.abs(b);
      return s < 1.6 ? PALE : s < 3 ? MID : ground;
    }
    if (design === 1) { // a lattice of vines, a flower where they cross and in every opening
      const [a, b] = inCell(x, z, lattice), u = Math.abs(a) / lattice[0], v = Math.abs(b) / lattice[1], r = Math.min(...lattice);
      const crossing = flower((0.5 - u) * lattice[0], v * lattice[1], r * 0.17, TINT, SHADE, PALE);
      if (crossing >= 0) return crossing;
      const opening = flower(u * lattice[0], (0.5 - v) * lattice[1], r * 0.17, PALE, MID, SHADE);
      if (opening >= 0) return opening;
      if (near(u + v, 0.5, 0.75 / r)) return MID;
      const s = Math.hypot(a, b);
      return s < r * 0.05 ? PALE : s < r * 0.1 ? MID : ground;
    }
    if (design === 2) { // eight-pointed stars, one inside the other
      const [a, b] = inCell(x, z, stars), r = Math.min(...stars) / 2, u = Math.abs(a) / r, v = Math.abs(b) / r;
      const q = Math.min(Math.max(u, v) * 1.42, u + v);
      if (q < 0.9) return q > 0.82 ? PALE : q > 0.56 ? other : q > 0.48 ? PALE : q > 0.24 ? TINT : q > 0.16 ? PALE : other;
      const c = Math.abs(stars[0] / 2 - Math.abs(a)) + Math.abs(stars[1] / 2 - Math.abs(b));
      return c < r * 0.12 ? PALE : c < r * 0.24 ? MID : ground;
    }
    // stepped diamonds, as a flat weave draws them
    const [a, b] = inCell(x, z, steps), stair = Math.max(1, Math.round(Math.min(...steps) / 16));
    const q = (Math.floor(Math.abs(a) / stair) * stair) / steps[0] + (Math.floor(Math.abs(b) / stair) * stair) / steps[1];
    return q < 0.08 ? PALE : q < 0.18 ? TINT : q < 0.25 ? PALE : q < 0.38 ? other : q < 0.43 ? PALE : ground;
  };

  for (let j = 0; j < qd; j++) for (let i = 0; i < qw; i++) {
    const e = Math.min(i, j);
    let c: number;
    if (e < rim) c = DEEP;
    else if (e < b0 || (e >= b1 && e < b2)) c = CREAM;
    else if (e < b1) {
      if (i < b1 && j < b1) { // the corner has a flower of its own
        const f = flower(i + 0.5 - (b0 + main / 2), j + 0.5 - (b0 + main / 2), main * 0.44, ACCENT, DEEP);
        c = f >= 0 ? f : MID;
      } else {
        const long = j < b1 ? (i + 0.5 - b1) / stepX : (j + 0.5 - b1) / stepZ;
        c = borderMotif(edge, long - Math.floor(long) - 0.5, (e + 0.5 - b0) / main - 0.5);
      }
    } else if (e < inner) c = band;
    else c = fw > 4 && fd > 4 ? field(i + 0.5 - inner, j + 0.5 - inner) : ground;
    dyes[j * qw + i] = c;
  }
  return { w: qw, d: qd, dyes };
}

/** The dyes of an office's rug, as sRGB bytes: its own colour, muted, and what goes with it. */
function dyesFor(color: string, seed: number): number[][] {
  const T = rt.THREE, hex = (c: string | number) => new T.Color(c);
  const field = hex(color).lerp(hex(0x9a8c70), 0.68);
  const accent = [0xb98a3a, 0x8c4a38, 0x5d7a6a, 0x4d6a80][(seed >>> 12) % 4];
  return [field, field.clone().multiplyScalar(0.62), hex(0xe2d5b8), field.clone().lerp(hex(0xb98a5a), 0.35), hex(accent).lerp(field, 0.25),
    field.clone().lerp(hex(0xe2d5b8), 0.3), field.clone().multiplyScalar(0.8), hex(accent).lerp(field, 0.62)]
    .map((c) => { const v = c.getHex(T.SRGBColorSpace); return [v >> 16, (v >> 8) & 255, v & 255]; });
}

/** Every rug drawn into one picture, row 0 at v = 0. */
export function paintRugs(orders: RugOrder[], size: number, cells: Map<string, RugCell>): Uint8Array {
  const out = new Uint8Array(size * size * 4).fill(255), px = new Uint32Array(out.buffer);
  for (const o of orders) {
    const c = cells.get(o.id);
    if (!c) continue;
    const seed = hashId(o.id), q = drawQuarter(c.w, c.d, seed, c.w / o.w);
    const dyes = dyesFor(o.color, seed).map(([r, g, b]) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0);
    // The rim runs on a little past the rug, so the small mips take no colour from its neighbour.
    for (let j = -GUTTER; j < c.d + GUTTER; j++) {
      const jj = Math.max(0, Math.min(c.d - 1, j)), qj = Math.min(jj, c.d - 1 - jj) * q.w, row = (c.y + j) * size + c.x;
      for (let i = -GUTTER; i < c.w + GUTTER; i++) {
        const ii = Math.max(0, Math.min(c.w - 1, i));
        px[row + i] = dyes[q.dyes[qj + Math.min(ii, c.w - 1 - ii)]];
      }
    }
  }
  return out;
}

// ── The picture and its material ────────────────────────────────────────────
/** One wear value covers this many knots each way. */
export const WEAR_KNOTS = 4;

export interface RugSet { size: number; cells: Map<string, RugCell>; map: any; wear: any }
let set: RugSet | null = null, madeFor = '';
let wool: any = null;

/** The picture for these offices; the one there is, when nothing about them changed. */
export function rugSet(orders: RugOrder[]): RugSet {
  const key = JSON.stringify(orders.map((o) => [o.id, o.w, o.d, o.color]).sort());
  if (set && key === madeFor) return set;
  disposeRugs();
  const T = rt.THREE, { size, cells } = layoutRugs(orders);
  const map = new T.DataTexture(paintRugs(orders, size, cells), size, size, T.RGBAFormat);
  map.colorSpace = T.SRGBColorSpace;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = textureAnisotropy();
  map.needsUpdate = true;
  const n = size / WEAR_KNOTS, wear = new T.DataTexture(new Uint8Array(n * n), n, n, T.RedFormat);
  wear.magFilter = wear.minFilter = T.LinearFilter;
  wear.needsUpdate = true;
  madeFor = key;
  return (set = { size, cells, map, wear });
}

export function disposeRugs(): void {
  set?.map.dispose(); set?.wear.dispose();
  set = null; madeFor = '';
}

/** 16 by 16 knots of wool, in greys: rounded rows, none quite as dark as the next. */
function woolTile(): any {
  if (wool) return wool;
  const T = rt.THREE, n = 16, k = 16, S = n * k, data = new Uint8Array(S * S * 4);
  let s = 17;
  const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const tone = Float32Array.from({ length: n * n }, () => 236 + (R() - 0.5) * 26);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = ((x % k) + 0.5) / k - 0.5, v = ((y % k) + 0.5) / k - 0.5;
    const round = 1 - 0.17 * Math.pow(2 * Math.max(Math.abs(u), Math.abs(v)), 6) - 0.05 * Math.sin((u + v) * 19);
    const i = (y * S + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = Math.min(255, tone[Math.floor(y / k) * n + Math.floor(x / k)] * round); data[i + 3] = 255;
  }
  wool = new T.DataTexture(data, S, S, T.RGBAFormat);
  wool.colorSpace = T.SRGBColorSpace;
  wool.wrapS = wool.wrapT = T.RepeatWrapping;
  wool.magFilter = T.LinearFilter;
  wool.minFilter = T.LinearMipmapLinearFilter;
  wool.generateMipmaps = true;
  wool.anisotropy = textureAnisotropy();
  wool.needsUpdate = true;
  return wool;
}

/** Where whatever is not a rug reads the picture. */
export const plainUv = (size: number) => ({ u: PLAIN / 2 / size, v: PLAIN / 2 / size });

const SAMPLE = `
#ifdef USE_MAP
  {
    vec2 rKnot = vMapUv * rugSize, rDx = dFdx( vMapUv ), rDy = dFdy( vMapUv );
    if ( max( rKnot.x, rKnot.y ) > ${PLAIN.toFixed(1)} ) {
      // Every knot is one flat colour up close, and blends with the next only over the width of a pixel.
      vec2 rWide = clamp( ( abs( rDx ) + abs( rDy ) ) * rugSize, 0.0001, 1.0 );
      vec2 rAt = floor( rKnot - 0.5 ) + clamp( ( fract( rKnot - 0.5 ) - 0.5 ) / rWide + 0.5, 0.0, 1.0 ) + 0.5;
      vec3 rDye = textureGrad( map, rAt / rugSize, rDx, rDy ).rgb;
      rDye *= textureGrad( rugWool, rKnot / 16.0, rDx * rugSize / 16.0, rDy * rugSize / 16.0 ).rgb;
      float rWorn = texture2D( rugWear, vMapUv ).r;
      float rGrey = dot( rDye, vec3( 0.2126, 0.7152, 0.0722 ) );
      diffuseColor.rgb *= mix( rDye, vec3( 1.10, 1.0, 0.86 ) * ( rGrey * 0.7 + 0.12 ), rWorn * 0.62 );
    }
  }
#endif
`;

/** Let a furnishing material whose map is the picture of `rugs` draw them. */
export function wearRugs<M>(material: M, rugs: RugSet): M {
  const m = material as any, before = m.onBeforeCompile;
  const uniforms = { rugWool: { value: woolTile() }, rugWear: { value: rugs.wear }, rugSize: { value: rugs.size } };
  m.onBeforeCompile = (shader: any, renderer: any) => {
    before.call(m, shader, renderer); // the night's light, when there is one
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = 'uniform sampler2D rugWool;\nuniform sampler2D rugWear;\nuniform float rugSize;\n'
      + shader.fragmentShader.replace('#include <map_fragment>', SAMPLE);
  };
  return material;
}
