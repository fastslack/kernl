/**
 * What stands on a desk: keyboard, pad, mouse and the small things around them,
 * plus the frame underneath.
 *
 * Every shape here rests ON the desk top, never level with it: two faces in the
 * same plane fight for the same pixels and flicker as the camera moves.
 *
 * The keyboard is one slab with its keys painted on a mipmapped texture, which
 * stays quiet at any distance. Real keycaps grow out of it only on the desks
 * near the camera (`updateDeskDetail`), so a building full of desks pays for a
 * handful of them.
 */

import { rt } from './runtime.js';
import { textureAnisotropy } from './textures.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

const W = 0.5, D = 0.182, UNIT = 0.0313, ROW = 0.0268, HIGH = 0.016, RISE = 0.007;
/** Texture pixels per metre of keyboard. */
const PX = 1024 / W;

/** [legend, width in key units]; a 75% board, 15 units per row. */
const ROWS: [string, number][][] = [
  ['esc', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'prt', 'del'].map((k) => [k, 1]),
  [...[...'`1234567890-='].map((k): [string, number] => [k, 1]), ['⌫', 2]],
  [['tab', 1.5], ...[...'QWERTYUIOP[]'].map((k): [string, number] => [k, 1]), ['\\', 1.5]],
  [['caps', 1.75], ...[..."ASDFGHJKL;'"].map((k): [string, number] => [k, 1]), ['enter', 2.25]],
  [['shift', 2.25], ...[...'ZXCVBNM,./'].map((k): [string, number] => [k, 1]), ['shift', 1.75], ['↑', 1]],
  [['ctrl', 1.25], ['alt', 1.25], ['cmd', 1.25], ['', 6.25], ['cmd', 1], ['fn', 1], ['←', 1], ['↓', 1], ['→', 1]],
];

export interface Key { legend: string; x: number; z: number; w: number; d: number }

/** Every key, centred on the board, with the gap between neighbours taken off. */
export function keyLayout(): Key[] {
  const keys: Key[] = [];
  ROWS.forEach((row, r) => {
    let u = -7.5;
    for (const [legend, wide] of row) {
      keys.push({ legend, x: (u + wide / 2) * UNIT, z: (r - 2.5) * ROW, w: wide * UNIT - 0.0022, d: ROW - 0.0022 });
      u += wide;
    }
  });
  return keys;
}

/** Height of the slab's top: it slopes up away from the typist. */
const slope = (z: number): number => HIGH + (0.5 - z / D) * RISE;
const INSET = 0.0036;

let boardTexture: any = null;
function keyboardTexture(): any {
  if (boardTexture) return boardTexture;
  const c = document.createElement('canvas');
  c.width = 1024; c.height = Math.round(D * PX);
  const g = c.getContext('2d');
  if (g) {
    const box = (x: number, z: number, w: number, d: number, r: number, fill: string | CanvasGradient) => {
      g.fillStyle = fill; g.beginPath(); g.roundRect((x - w / 2 + W / 2) * PX, (z - d / 2 + D / 2) * PX, w * PX, d * PX, r); g.fill();
    };
    g.fillStyle = '#4a505c'; g.fillRect(0, 0, c.width, c.height);
    box(0, 0, 15 * UNIT + 0.004, 6 * ROW + 0.004, 8, '#14161b');
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const k of keyLayout()) {
      const accent = k.legend === 'esc' || k.legend === 'enter', mod = k.legend.length > 1 || k.w > UNIT * 1.2;
      const [side, top, low] = accent ? ['#1d5c5a', '#3a9a92', '#2f857e'] : mod && k.legend ? ['#23272f', '#454b58', '#3b414d'] : ['#767c88', '#cfd3da', '#bcc1ca'];
      box(k.x, k.z, k.w, k.d, 5, side);
      const y = (k.z + D / 2) * PX, face = g.createLinearGradient(0, y - k.d * PX / 2, 0, y + k.d * PX / 2);
      face.addColorStop(0, low); face.addColorStop(1, top);
      box(k.x, k.z - 0.0006, k.w - INSET * 2, k.d - INSET * 2, 6, face);
      g.fillStyle = mod || accent ? '#e6e9ee' : '#2b303a';
      g.font = `600 ${k.legend.length > 1 ? 13 : 20}px system-ui, sans-serif`;
      g.fillText(k.legend, (k.x + W / 2) * PX, y);
    }
  }
  boardTexture = new rt.THREE.CanvasTexture(c);
  boardTexture.colorSpace = rt.THREE.SRGBColorSpace;
  boardTexture.anisotropy = textureAnisotropy();
  return boardTexture;
}

export function keyboardMaterial(): any {
  const m = new rt.THREE.MeshStandardMaterial({ map: keyboardTexture(), roughness: 0.62, metalness: 0 });
  m.envMapIntensity = 0.35;
  return m;
}

/** The slab, keys painted on. Its origin is on the surface it rests on. */
export function keyboardSlab(): any {
  const g: any = new RoundedBoxGeometry(W, HIGH, D, 2, 0.005), p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), top = n.getY(i) > 0.5;
    if (p.getY(i) > 0) p.setY(i, p.getY(i) + (0.5 - z / D) * RISE);
    // The sides take the plain colour of the case, at the corner of the image.
    if (top) uv.setXY(i, x / W + 0.5, 0.5 - z / D); else uv.setXY(i, 0.004, 0.99);
  }
  g.translate(0, HIGH / 2, 0);
  return g;
}

/** The keycaps: tapered, slightly dished, and open below, where nobody looks. */
export function keyboardCaps(): any {
  const pos: number[] = [], nor: number[] = [], uvs: number[] = [], idx: number[] = [], TALL = 0.0068;
  const quad = (pts: number[][], normals: number[][]) => {
    const o = pos.length / 3;
    pts.forEach((q, i) => { pos.push(q[0]!, q[1]!, q[2]!); nor.push(...normals[i]!); uvs.push(q[0]! / W + 0.5, 0.5 - q[2]! / D); });
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  for (const k of keyLayout()) {
    // Counter-clockwise from above: back left, front left, front right, back right.
    const ring = ([[-1, -1], [-1, 1], [1, 1], [1, -1]] as const).map(([a, b]) => ({ a, b, low: [k.x + a * k.w / 2, slope(k.z + b * k.d / 2) - 0.001, k.z + b * k.d / 2], high: [k.x + a * (k.w / 2 - INSET), slope(k.z) + TALL + b * -0.0006, k.z - 0.0006 + b * (k.d / 2 - INSET)] }));
    quad(ring.map((v) => v.high), ring.map((v) => { const x = -v.a * 0.2, z = -v.b * 0.12, l = Math.hypot(x, 1, z); return [x / l, 1 / l, z / l]; }));
    ring.forEach((v, i) => { const w = ring[(i + 1) % 4]!, n = [[-0.88, 0.47, 0], [0, 0.47, 0.88], [0.88, 0.47, 0], [0, 0.47, -0.88]][i]!; quad([v.high, v.low, w.low, w.high], [n, n, n, n]); });
  }
  const g = new rt.THREE.BufferGeometry();
  g.setAttribute('position', new rt.THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new rt.THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new rt.THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  return g;
}

/** A keyboard with all its keys, for the one-off desks. */
export function keyboardMesh(): any {
  const slab = keyboardSlab().toNonIndexed(), caps = keyboardCaps().toNonIndexed();
  return new rt.THREE.Mesh(mergeGeometries([slab, caps]), keyboardMaterial());
}

/** One geometry out of many, each painted its own colour. */
function painted(parts: [any, number][]): any {
  return mergeGeometries(parts.map(([geo, hex]) => {
    const g = geo.index ? geo.toNonIndexed() : geo, c = new rt.THREE.Color(hex), n = g.attributes.position.count, rgb = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) rgb.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new rt.THREE.BufferAttribute(rgb, 3)); g.deleteAttribute('uv');
    return g;
  }));
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): any => new rt.THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y, z);

/** A mouse, its origin on the surface below it, buttons toward -Z. */
export function mouseShape(): [any, number][] {
  const T = rt.THREE, shell = new T.SphereGeometry(1, 14, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.031, 0.026, 0.053);
  return [[shell, 0x2a2e37], [new T.CylinderGeometry(0.008, 0.008, 0.006, 8).rotateZ(Math.PI / 2).translate(0, 0.0215, -0.027), 0x8a93a3]];
}

/** Where the keyboard is, within reach of whoever sits there, and how thick the pad under it. */
export const KEYBOARD_Z = 0.235, PAD = 0.004;

/** Pad, mouse, coaster, notebook and pen. Origin on the desk top, at its centre. */
export function deskThings(): any {
  const T = rt.THREE, mouse = mouseShape(); for (const [g] of mouse) g.translate(0.36, PAD, KEYBOARD_Z + 0.01);
  return painted([
    [box(0.92, PAD, 0.3, 0.06, PAD / 2, KEYBOARD_Z), 0x1d212b], ...mouse,
    [new T.CylinderGeometry(0.066, 0.066, 0.006, 20).translate(0.7, 0.003, 0.2), 0x5a4130],
    [box(0.2, 0.016, 0.27, -0.82, 0.008, 0.2, 0.16), 0xe9e4d6], [box(0.206, 0.004, 0.276, -0.82, 0.018, 0.2, 0.16), 0x27405e], [box(0.012, 0.0215, 0.277, -0.75, 0.01075, 0.19, 0.16), 0xb4553c],
    [new T.CylinderGeometry(0.0045, 0.0045, 0.15, 6).rotateX(Math.PI / 2).rotateY(0.5).translate(-0.84, 0.0245, 0.2), 0xc9ced8],
  ]);
}

/** Modesty panel and a drawer unit. Origin on the floor. */
export function deskCase(): any {
  const parts: [any, number][] = [[box(1.9, 0.34, 0.03, 0.1, 0.58, -0.5), 0x4a5160], [box(0.42, 0.65, 0.94, -0.9, 0.443, -0.02), 0x59616f]];
  for (const [y, h] of [[0.675, 0.16], [0.497, 0.16], [0.268, 0.265]] as const) parts.push([box(0.39, h, 0.018, -0.9, y, 0.456), 0x6b7484], [box(0.15, 0.014, 0.02, -0.9, y + h / 2 - 0.045, 0.474), 0xc3c9d3]);
  return painted(parts);
}

/** The steel: a leg frame on the open side, a rail, the monitor's foot and arm. Origin on the floor. */
export function deskFrame(top: number, thick: number): any {
  const under = top - thick;
  return mergeGeometries([
    box(0.07, 0.035, 1.12, 1.06, 0.0175, 0), box(0.06, under - 0.03, 0.09, 1.06, under / 2 + 0.01, 0), box(0.05, 0.035, 1.1, 1.06, under - 0.014, 0),
    box(1.8, 0.05, 0.035, 0.16, under - 0.03, -0.42), ...[-0.38, 0.38].map((z) => box(0.36, 0.1, 0.05, -0.9, 0.06, z)),
    (new RoundedBoxGeometry(0.3, 0.014, 0.2, 1, 0.006) as any).translate(0, top + 0.007, -0.42), box(0.05, 0.34, 0.022, 0, top + 0.17, -0.455),
  ].map((g) => (g.index ? g.toNonIndexed() : g)));
}

/** Keycaps come up between these distances from the camera, in world units. */
const NEAR = 7, FAR = 11, MOST = 24;

export interface DeskDetail { mesh: any; desks: { x: number; y: number; z: number; scale: number }[]; seen: any }

/** Keycaps for the desks around the camera. Draws nothing until one is near. */
export function deskDetail(desks: DeskDetail['desks'], material: any): DeskDetail {
  const mesh = new rt.THREE.InstancedMesh(keyboardCaps(), material, Math.max(1, Math.min(MOST, desks.length)));
  // The instances change with the camera, so a bounding sphere would be stale; they are near by definition.
  mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = true; mesh.count = 0; mesh.visible = false;
  return { mesh, desks, seen: new rt.THREE.Vector3(Infinity, 0, 0) };
}

/** Call before drawing. Does nothing while the camera rests. */
export function updateDeskDetail(detail: DeskDetail | null, camera: any): void {
  if (!detail || detail.seen.distanceToSquared(camera.position) < 0.0025) return;
  detail.seen.copy(camera.position);
  const { x, y, z } = camera.position;
  const near = detail.desks.map((d) => ({ d, away: Math.hypot(d.x - x, d.y - y, d.z - z) })).filter((e) => e.away < FAR).sort((a, b) => a.away - b.away).slice(0, detail.mesh.instanceMatrix.count);
  near.forEach(({ d, away }, i) => {
    const t = Math.min(1, (FAR - away) / (FAR - NEAR)), up = Math.max(0.02, t * t * (3 - 2 * t));
    // Grown from the slab, not switched on: at first they lie flat over their own painted image.
    matrix ??= new rt.THREE.Matrix4();
    matrix.set(d.scale, 0, 0, d.x, 0, d.scale * up, 0, d.y + HIGH * d.scale * (1 - up), 0, 0, d.scale, d.z, 0, 0, 0, 1);
    detail.mesh.setMatrixAt(i, matrix);
  });
  detail.mesh.count = near.length; detail.mesh.visible = near.length > 0;
  detail.mesh.instanceMatrix.needsUpdate = true;
}
let matrix: any = null;

/** A sheet with a few lines written on it. */
let sheet: any = null;
export function paperTexture(): any {
  if (sheet) return sheet;
  const c = document.createElement('canvas'); c.width = 192; c.height = 256;
  const g = c.getContext('2d');
  if (g) {
    g.fillStyle = '#eef0f3'; g.fillRect(0, 0, 192, 256); g.fillStyle = '#3d5a80'; g.fillRect(18, 18, 84, 9); g.fillStyle = '#9aa2ae';
    for (let i = 0; i < 15; i++) if (i !== 6) g.fillRect(18, 44 + i * 13, [150, 156, 142, 154, 96][i % 5]!, 4);
  }
  sheet = new rt.THREE.CanvasTexture(c); sheet.colorSpace = rt.THREE.SRGBColorSpace; sheet.anisotropy = textureAnisotropy();
  return sheet;
}
