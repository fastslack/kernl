// office3d/day-textures.ts
// The surfaces of the day look, painted at load like the city's: no image
// files, one texture each for the whole world, in their real colours.
import { rt } from './runtime.js';
import { textureAnisotropy } from './textures.js';

type Ctx = CanvasRenderingContext2D;
export type DaySurface = 'plaster' | 'paving' | 'cobbles' | 'weave' | 'tiles' | 'foliage';

function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Soft blotches, drawn wrapped so the texture tiles. */
function blotches(g: Ctx, S: number, R: () => number, n: number, r0: number, r1: number, color: () => string): void {
  for (let i = 0; i < n; i++) {
    const x = R() * S, y = R() * S, r = r0 + R() * (r1 - r0), squash = 0.5 + R() * 0.5, turn = R() * 3;
    g.fillStyle = color();
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      if (x + ox < -r || x + ox > S + r || y + oy < -r || y + oy > S + r) continue;
      g.beginPath(); g.ellipse(x + ox, y + oy, r, r * squash, turn, 0, 7); g.fill();
    }
  }
}

function plaster(g: Ctx, S: number, R: () => number): void {
  g.fillStyle = '#ece5d6'; g.fillRect(0, 0, S, S);
  // Wide and faint: small stains read as spots up close.
  blotches(g, S, R, 170, 60, 260, () => (R() < 0.5 ? 'rgba(140,122,94,.008)' : 'rgba(255,255,250,.012)'));
  // The trowel: short strokes, a shade lighter or darker.
  for (let i = 0; i < 900; i++) {
    const x = R() * S, y = R() * S, l = 14 + R() * 46, a = R() * 3.1;
    g.strokeStyle = R() < 0.5 ? 'rgba(120,104,78,.05)' : 'rgba(255,255,255,.07)';
    g.lineWidth = 1 + R() * 2;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
  }
  blotches(g, S, R, 700, 0.7, 1.6, () => (R() < 0.7 ? 'rgba(110,95,72,.12)' : 'rgba(255,255,255,.16)'));
}

/** Flagstones in staggered rows with moss in the joints; one tile is 6 metres. */
function paving(g: Ctx, S: number, R: () => number): void {
  g.fillStyle = '#77725a'; g.fillRect(0, 0, S, S);
  const rows = 4, h = S / rows, gap = S / 220;
  for (let r = 0; r < rows; r++) {
    const cuts = r % 2 ? [0.3, 0.36, 0.34] : [0.38, 0.32, 0.3];
    let x = (r % 2) * S * 0.17;
    for (const c of cuts) {
      const w = c * S, v = 178 + R() * 26;
      g.fillStyle = `rgb(${v},${v * 0.965},${v * 0.88})`;
      for (const o of [0, -S]) { g.beginPath(); g.roundRect(x + o + gap, r * h + gap, w - 2 * gap, h - 2 * gap, 3); g.fill(); }
      x += w;
    }
  }
  blotches(g, S, R, 110, 40, 200, () => (R() < 0.55 ? 'rgba(92,80,56,.022)' : 'rgba(255,250,235,.03)'));
  blotches(g, S, R, 900, 0.8, 2, () => (R() < 0.7 ? 'rgba(70,62,46,.16)' : 'rgba(255,255,245,.16)'));
}

/** Rounded setts in offset rows. */
function cobbles(g: Ctx, S: number, R: () => number): void {
  g.fillStyle = '#575145'; g.fillRect(0, 0, S, S);
  const n = 24, d = S / n;
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) {
    const v = 126 + R() * 44, x = (k + (r % 2) / 2) * d, y = r * d;
    for (const o of [0, -S]) {
      g.fillStyle = `rgb(${v},${v * 0.96},${v * 0.88})`;
      g.beginPath(); g.roundRect(x + o + 2, y + 2, d - 4, d - 4, d * 0.28); g.fill();
      g.fillStyle = 'rgba(255,250,235,.13)';
      g.beginPath(); g.roundRect(x + o + 4, y + 3.5, d - 10, d * 0.36, d * 0.2); g.fill();
    }
  }
  blotches(g, S, R, 40, 20, 70, () => 'rgba(60,54,34,.07)');
}

/** One tile of rug, in greys so each office tints it: wool rows and a small diamond. */
function weave(g: Ctx, S: number, R: () => number): void {
  g.fillStyle = '#e4e4e4'; g.fillRect(0, 0, S, S);
  const n = 64, d = S / n;
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) {
    // How far this knot is from the middle of its diamond, in knots.
    const m = Math.abs((k % 32) - 15.5) + Math.abs((r % 32) - 15.5);
    const motif = m < 3 || (m > 6 && m < 8) ? 22 : m > 14 && m < 16 ? -20 : 0;
    const v = 222 + motif + (R() - 0.5) * 16;
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(k * d + 1, r * d + (k % 2) * 2, d - 2, d - 2);
  }
  // Whatever in the same mesh is not wool reads this corner: plain white.
  g.fillStyle = '#fff'; g.fillRect(0, 0, 8, 8);
}
/** Where the weave is plain white, and how many metres one tile covers. */
export const WEAVE_PLAIN = { u: 4 / 1024, v: 1 - 4 / 1024 };
export const WEAVE_TILE = 2.4;

/** Rows of round roof tiles in light greys: each roof tints them. One tile of it is 2.4 metres. */
function tiles(g: Ctx, S: number, R: () => number): void {
  g.fillStyle = '#6e6a66'; g.fillRect(0, 0, S, S);
  const rows = 8, cols = 12, h = S / rows, w = S / cols;
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
    const v = 196 + R() * 52, x = (k + (r % 2) / 2) * w, y = r * h;
    for (const o of [0, -S]) {
      const round = g.createLinearGradient(x + o, 0, x + o + w, 0);
      round.addColorStop(0, `rgb(${v * 0.62},${v * 0.6},${v * 0.58})`);
      round.addColorStop(0.45, `rgb(${v},${v},${v})`);
      round.addColorStop(1, `rgb(${v * 0.58},${v * 0.56},${v * 0.54})`);
      g.fillStyle = round;
      g.beginPath(); g.roundRect(x + o + 1.5, y, w - 3, h - 5, [0, 0, w * 0.42, w * 0.42]); g.fill();
    }
  }
  blotches(g, S, R, 60, 20, 90, () => (R() < 0.5 ? 'rgba(70,74,46,.06)' : 'rgba(255,240,220,.05)'));
}

/** A spray of leaves on nothing: the crowns are made of these. */
function foliage(g: Ctx, S: number, R: () => number): void {
  for (let i = 0; i < 420; i++) {
    const a = R() * 6.283, r = Math.sqrt(R()) * S * 0.44, x = S / 2 + Math.cos(a) * r, y = S / 2 + Math.sin(a) * r;
    const v = 0.62 + (i / 420) * 0.38, l = S * (0.028 + R() * 0.024);
    g.save(); g.translate(x, y); g.rotate(R() * 6.283);
    g.fillStyle = `rgb(${(128 + R() * 34) * v},${(150 + R() * 30) * v},${(78 + R() * 24) * v})`;
    g.beginPath(); g.ellipse(0, 0, l, l * 0.5, 0, 0, 7); g.fill();
    g.restore();
  }
  // The trunk reads this corner.
  g.fillStyle = '#fff'; g.fillRect(0, 0, 8, 8);
}
export const FOLIAGE_PLAIN = { u: 4 / 1024, v: 1 - 4 / 1024 };

const PAINT: Record<DaySurface, { seed: number; draw: (g: Ctx, S: number, R: () => number) => void }> = {
  plaster: { seed: 3, draw: plaster }, paving: { seed: 7, draw: paving }, cobbles: { seed: 11, draw: cobbles },
  weave: { seed: 17, draw: weave }, tiles: { seed: 19, draw: tiles }, foliage: { seed: 23, draw: foliage },
};
const cache = new Map<DaySurface, any>();

export function dayTexture(kind: DaySurface): any {
  let t = cache.get(kind);
  if (t) return t;
  const THREE = rt.THREE, S = 1024, { seed, draw } = PAINT[kind];
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  draw(cv.getContext('2d')!, S, random(seed));
  t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = textureAnisotropy();
  cache.set(kind, t);
  return t;
}

/** Paint a material with a day surface. Its colour becomes a tint over it. */
export function applyDaySurface(material: any, kind: DaySurface, tint = 0xffffff): void {
  material.map = dayTexture(kind);
  material.color.set(tint);
  material.roughness = 1;
  material.metalness = 0;
  material.envMapIntensity = 0.3;
  material.needsUpdate = true;
}
