// office3d/office/sky.ts
// The sky behind the town: clouds and far hills by day, stars and a moon by
// night. One painted dome (and one disc for the moon), unlit, no fog. It is
// carried along with the camera, so it stays as far away wherever one goes.
//
// The camera sees little more than the first degrees over the horizon, so the
// picture spends all its height on those (REACH) and leaves the rest plain. At
// its foot it is the colour of the fog, into which the ground fades; the fog is
// added after the tone mapping, so the sky skips it too.
import { GRADING } from '../grading.js';
import { byLook, isEvening } from '../look.js';
import { rt } from '../runtime.js';

/** Degrees over the horizon that the picture covers. */
export const REACH = 40;
/** The picture goes round twice, so nothing in it may be one of a kind. */
const TURNS = 2;
const W = 4096, H = 768, R = 100;

/** Height in the picture (0 the foot, 1 the top) of an elevation in degrees. */
export function skyRow(elevation: number): number {
  return Math.min(1, Math.max(0, elevation / REACH));
}

const css = (hex: number, a = 1) => `rgba(${hex >> 16},${(hex >> 8) & 255},${hex & 255},${a})`;
const y = (elevation: number) => H * (1 - skyRow(elevation));
const PX = H / REACH; // pixels per degree up; across it is W * TURNS / 360, about the same

function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Draw something at x, and again past the seam when it crosses it. */
function wrapped(x: number, half: number, draw: (x: number) => void): void {
  draw(x);
  if (x < half) draw(x + W);
  if (x > W - half) draw(x - W);
}

function puff(g: CanvasRenderingContext2D, x: number, py: number, rx: number, ry: number, color: number, a: number): void {
  g.save();
  g.translate(x, py);
  g.scale(rx, ry);
  const f = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  f.addColorStop(0, css(color, a)); f.addColorStop(0.55, css(color, a * 0.7)); f.addColorStop(1, css(color, 0));
  g.fillStyle = f;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
}

function clouds(g: CanvasRenderingContext2D, rnd: () => number): void {
  const lit = byLook(0xfbf6ea, 0, 0x36425f), shade = byLook(0x9fadb2, 0, 0x1c2742), alpha = byLook(0.62, 0, 0.3);
  for (let i = 0; i < 30; i++) {
    const el = 4 + rnd() ** 1.3 * 26, cx = rnd() * W, wide = (3 + rnd() ** 2 * 9) * PX, tall = wide * (0.16 + rnd() * 0.1);
    const parts = Array.from({ length: 46 }, () => ({ a: rnd() * 2 - 1, b: rnd(), r: 0.45 + rnd() * 0.55 }));
    wrapped(cx, wide * 1.5, (x) => {
      const base = y(el);
      for (const p of parts.slice(0, 14)) puff(g, x + p.a * wide * 0.85, base + tall * 0.12, wide * 0.3 * p.r, tall * 0.42 * p.r, shade, alpha * 0.7);
      for (const p of parts) {
        const mid = 1 - p.a * p.a, size = tall * (0.28 + 0.42 * mid) * p.r; // heaped in the middle, flat below
        puff(g, x + p.a * wide, base - tall * mid * p.b * 1.25, size * 1.5, size, lit, alpha);
      }
    });
  }
}

function stars(g: CanvasRenderingContext2D, rnd: () => number): void {
  for (let i = 0; i < 620; i++) {
    const el = 2.5 + rnd() * (REACH - 2.5), size = 0.7 + rnd() ** 5 * 1.9;
    // Thinner towards the haze over the ground.
    g.fillStyle = css(rnd() < 0.2 ? 0xffe2bd : 0xdbe6ff, (0.3 + rnd() * 0.65) * Math.min(1, el / 10));
    g.beginPath(); g.arc(rnd() * W, y(el), size, 0, 6.283); g.fill();
  }
}

/** Three ranges of hills, the farther the paler, each sinking into the haze at its foot. */
function hills(g: CanvasRenderingContext2D, rnd: () => number): void {
  const haze = GRADING.fogColor, tones = byLook([0xa9b8b4, 0x96a897, 0x84966f], [], [0x202c4a, 0x1e2945, 0x1a2540]);
  tones.forEach((tone, k) => {
    const high = [2.9, 2.0, 1.25][k], waves = [3, 5, 9, 17].map((n) => ({ n: n + k * 2, p: rnd() * 6.283, s: 1 / Math.sqrt(n) }));
    const sum = waves.reduce((t, w) => t + w.s, 0);
    const f = g.createLinearGradient(0, y(high), 0, y(0));
    f.addColorStop(0, css(tone)); f.addColorStop(byLook(0.9, 1, 0.6), css(haze)); f.addColorStop(1, css(haze));
    g.fillStyle = f;
    g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 4) {
      const v = waves.reduce((t, w) => t + w.s * Math.sin((x / W) * 6.2832 * w.n + w.p), 0) / sum;
      g.lineTo(x, y(high * (0.62 + 0.38 * v)));
    }
    g.lineTo(W, H); g.closePath(); g.fill();
  });
}

function picture(): any {
  const T = rt.THREE, cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!, rnd = random(19), haze = GRADING.fogColor;
  const f = g.createLinearGradient(0, H, 0, 0);
  const steps = byLook([[0.1, 0xbccac8], [0.35, 0x9dbccb], [1, 0x6f9dbd]], [], [[0.1, 0x18233f], [0.35, 0x101a34], [1, 0x090f22]]) as [number, number][];
  f.addColorStop(0, css(haze));
  for (const [at, c] of steps) f.addColorStop(at, css(c));
  g.fillStyle = f;
  g.fillRect(0, 0, W, H);
  if (isEvening) stars(g, rnd);
  clouds(g, rnd);
  hills(g, rnd);
  // Over the picture's top the dome is one colour, which its last row must be.
  const top = g.createLinearGradient(0, 0, 0, H * 0.2), c = steps[steps.length - 1][1];
  top.addColorStop(0, css(c)); top.addColorStop(1, css(c, 0));
  g.fillStyle = top;
  g.fillRect(0, 0, W, H * 0.2);
  const t = new T.CanvasTexture(cv);
  t.colorSpace = T.SRGBColorSpace;
  t.wrapS = T.RepeatWrapping;
  t.generateMipmaps = false;
  t.minFilter = T.LinearFilter;
  return t;
}

function moonPicture(): any {
  const T = rt.THREE, S = 256, cv = document.createElement('canvas'), rnd = random(7);
  cv.width = cv.height = S;
  const g = cv.getContext('2d')!, r = S * 0.17;
  puff(g, S / 2, S / 2, S / 2, S / 2, 0xaec2ee, 0.42);
  g.fillStyle = css(0xf4eeda);
  g.beginPath(); g.arc(S / 2, S / 2, r, 0, 6.283); g.fill();
  g.clip();
  for (let i = 0; i < 9; i++) puff(g, S / 2 + (rnd() - 0.5) * r * 1.7, S / 2 + (rnd() - 0.5) * r * 1.7, r * (0.2 + rnd() * 0.35), r * (0.2 + rnd() * 0.3), 0xbfb9aa, 0.55);
  const t = new T.CanvasTexture(cv);
  t.colorSpace = T.SRGBColorSpace;
  return t;
}

export function buildTownSky(scene: any): void {
  const T = rt.THREE;
  const carried = (geo: any, map: any, order: number, transparent: boolean) => {
    const m = new T.Mesh(geo, new T.MeshBasicMaterial({ map, side: T.DoubleSide, fog: false, depthWrite: false, depthTest: false, transparent, toneMapped: false }));
    m.name = 'sky';             // kept out of the static bake
    m.renderOrder = order;      // before everything that stands in front of it
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.raycast = () => {};
    m.onBeforeRender = (_r: any, _s: any, camera: any) => { m.matrixWorld.copyPosition(camera.matrixWorld); };
    scene.add(m);
  };
  const dome = new T.SphereGeometry(R, 64, 48), pos = dome.attributes.position, uv = dome.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, uv.getX(i) * TURNS, skyRow((Math.asin(pos.getY(i) / R) * 180) / Math.PI));
  carried(dome, picture(), -3, false);
  if (!isEvening) return;
  // Low, where the first view looks: a moon nobody sees lights nothing.
  const moon = new T.PlaneGeometry(17, 17);
  moon.lookAt(new T.Vector3(0.44, -0.13, 0.89));
  moon.translate(-0.44 * 95, 0.13 * 95, -0.89 * 95);
  carried(moon, moonPicture(), -2, true);
}
