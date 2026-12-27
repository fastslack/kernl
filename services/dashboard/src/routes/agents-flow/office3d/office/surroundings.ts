// office3d/office/surroundings.ts
// The neighbourhood of the town: trees, lamps and benches on the pavement,
// a row of houses across the street and woods behind them, in the manner of the
// city. Few draws: per side of the block one mesh of walls, one of roofs and one
// of instanced trees, plus two for everything on the pavement.
//
// What stands across the street must never hide the building. Each side knows
// how tall and how far out it is, and draws nothing while the camera looks in
// from over it at an angle its roofs would cut (see hiddenFrom).
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rt } from '../runtime.js';
import { addGlow, glowLamp, LIT, shining } from '../glow.js';
import { isNight } from '../look.js';
import { dayRelief, dayTexture, FOLIAGE_PLAIN } from '../day-textures.js';
import type { OffGridSite } from '$shared/world-plugin.js';

export interface Rect { x0: number; z0: number; x1: number; z1: number }
export interface Block {
  /** The pavement round the building: its inner and outer edge, and its height. */
  inner: Rect; pavement: Rect; pavementY: number;
  /** The outer edge of the street, and its height. */
  street: Rect; streetY: number;
  /** Kept clear on the south side. */
  entrance: { x: number; half: number };
  /** Ground other buildings stand on: no houses, trees or paving there. */
  taken?: Rect[];
  /** Ways over the street to them: nothing stands on the pavement there. */
  ways?: Rect[];
}

/** The ground the buildings of world plugins need: their sites and the crossings that lead to them. */
export function siteGround(sites: Iterable<Pick<OffGridSite, 'extent' | 'extraSegments'>>): { taken: Rect[]; ways: Rect[] } {
  const taken: Rect[] = [], ways: Rect[] = [];
  for (const { extent: e, extraSegments } of sites) {
    taken.push({ x0: e.minX, z0: e.minZ, x1: e.maxX, z1: e.maxZ });
    for (const g of extraSegments) {
      if (!g.outdoor) continue;
      const h = g.width / 2;
      ways.push({ x0: Math.min(g.x1, g.x2) - h, z0: Math.min(g.z1, g.z2) - h, x1: Math.max(g.x1, g.x2) + h, z1: Math.max(g.z1, g.z2) + h });
    }
  }
  return { taken, ways };
}

/** True when something reaching `hx`, `hz` around (x, z) would stand on one of `rects`. */
const standsOn = (rects: Rect[] | undefined, x: number, z: number, hx: number, hz = hx): boolean =>
  !!rects?.some((r) => x + hx > r.x0 && x - hx < r.x1 && z + hz > r.z0 && z - hz < r.z1);

/** What is left of the span `a0`..`a1` once `cuts` are taken out of it. */
export function without(a0: number, a1: number, cuts: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let from = a0;
  for (const [c0, c1] of [...cuts].sort((p, q) => p[0] - q[0])) {
    if (c1 <= from || c0 >= a1) continue;
    if (c0 > from) out.push([from, c0]);
    from = c1;
  }
  if (from < a1) out.push([from, a1]);
  return out;
}
export type Side = 'n' | 's' | 'w' | 'e';
export const SIDES: Side[] = ['n', 's', 'w', 'e'];
export interface Spot { x: number; z: number; turn: number }
export interface HousePlan extends Spot { w: number; d: number; h: number; tone: number }
export interface TreePlan extends Spot { size: number; shade: number }

export const GROUND_Y = -1.1;
const FAR_PAVEMENT = 3.2, HOUSE_D = 7, HOUSE_OUT = FAR_PAVEMENT + 1.4 + HOUSE_D / 2;
const WOODS_FROM = 15, WOODS_TO = 78, ROAD_OUT = 1500;
/** How tall the houses and the woods stand, from the ground. */
const ROOF_TOP = 9.5, TREE_TOP = 9;

function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** A side's own frame: `a` along it, `out` away from the building, measured from the edge of `r`. */
export function onSide(r: Rect, side: Side, a: number, out: number): Spot {
  switch (side) {
    case 'n': return { x: a, z: r.z0 - out, turn: 0 };
    case 's': return { x: a, z: r.z1 + out, turn: Math.PI };
    case 'w': return { x: r.x0 - out, z: a, turn: Math.PI / 2 };
    case 'e': return { x: r.x1 + out, z: a, turn: -Math.PI / 2 };
  }
}
const span = (r: Rect, side: Side): [number, number] => (side === 'n' || side === 's' ? [r.x0, r.x1] : [r.z0, r.z1]);

/** What stands on the pavement: a tree, a lamp and a bench in turn, clear of the entrance and the corners. */
export function pavementPlan(b: Block): { trees: TreePlan[]; lamps: Spot[]; benches: Spot[] } {
  const R = random(5), trees: TreePlan[] = [], lamps: Spot[] = [], benches: Spot[] = [];
  const STEP = 6.5;
  for (const side of SIDES) {
    const [a0, a1] = span(b.inner, side), n = Math.max(1, Math.floor((a1 - a0) / STEP)), step = (a1 - a0) / n;
    for (let k = 0; k <= n; k++) {
      const a = a0 + k * step;
      if (side === 's' && Math.abs(a - b.entrance.x) < b.entrance.half + 2.5) continue;
      if (k % 2 === 0) trees.push({ ...onSide(b.pavement, side, a, -1.7), size: 0.8 + R() * 0.16, shade: R() });
      else if (k % 4 === 1) lamps.push(onSide(b.pavement, side, a, -0.9));
      else benches.push(onSide(b.inner, side, a, 0.9));
    }
  }
  const free = (p: Spot) => !standsOn(b.ways, p.x, p.z, 1.6);
  return { trees: trees.filter(free), lamps: lamps.filter(free), benches: benches.filter(free) };
}

/** The row of houses across the street on one side; now and then a gap. */
export function housePlan(b: Block, side: Side): HousePlan[] {
  const R = random(31 + SIDES.indexOf(side) * 7), out: HousePlan[] = [];
  const [a0, a1] = span(b.street, side);
  for (let a = a0 + 7; a < a1 - 5;) {
    const w = 8 + R() * 3.5;
    if (R() > 0.16) {
      out.push({ ...onSide(b.street, side, a + w / 2, HOUSE_OUT + R() * 1.2), w, d: HOUSE_D, h: R() < 0.45 ? 5.8 : 3.4, tone: Math.floor(R() * 4) });
    }
    a += w + 2.2 + R() * 4;
  }
  const along = side === 'n' || side === 's', M = 1.5;
  return out.filter((p) => !standsOn(b.taken, p.x, p.z, (along ? p.w : p.d) / 2 + M, (along ? p.d : p.w) / 2 + M));
}

/** The woods behind the houses, open where the road leaves town. */
export function woodsPlan(b: Block, side: Side): TreePlan[] {
  const R = random(101 + SIDES.indexOf(side) * 13), out: TreePlan[] = [];
  const [a0, a1] = span(b.street, side), reach = 45, n = Math.round((a1 - a0 + 2 * reach) / 3.4);
  const lane = (b.pavement.z1 + b.street.z1) / 2;
  for (let k = 0; k < n; k++) {
    const a = a0 - reach + R() * (a1 - a0 + 2 * reach), o = WOODS_FROM + R() ** 1.3 * (WOODS_TO - WOODS_FROM);
    const s = onSide(b.street, side, a, o), size = 1 + R() * 0.65, shade = R();
    if (Math.abs(s.z - lane) < 10 || standsOn(b.taken, s.x, s.z, size * 2.6)) continue;
    // Each corner belongs to the north or the south side.
    if ((side === 'w' || side === 'e') && (a < a0 || a > a1)) continue;
    out.push({ ...s, size, shade });
  }
  return out;
}

/** True when something this tall, this far out from the building's edge, would stand between it and the camera. */
export function hiddenFrom(b: Block, side: Side, eye: { x: number; y: number; z: number }, out: number, tall: number): boolean {
  const from = side === 'n' ? b.inner.z0 - eye.z : side === 's' ? eye.z - b.inner.z1 : side === 'w' ? b.inner.x0 - eye.x : eye.x - b.inner.x1;
  const height = eye.y - GROUND_Y;
  // Among the roofs themselves, the nearest one fills the picture.
  if (Math.abs(from - out) < 20 && height < tall + 8) return from > 0;
  return from > out * 0.55 && height * out < tall * from;
}

/** Shapes painted by vertex colour, merged into one mesh. */
class Bag {
  private list: any[] = [];
  private frame: any = null;
  at(s: Spot, y: number): this {
    const T = rt.THREE;
    this.frame = new T.Matrix4().makeRotationY(s.turn).setPosition(s.x, y, s.z);
    return this;
  }
  add(color: number, geo: any, x: number, y: number, z: number, tile = 0): void {
    const T = rt.THREE, g = geo.index ? geo.toNonIndexed() : geo, c = new T.Color(color);
    g.translate(x, y, z);
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv, col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      col.set([c.r, c.g, c.b], i * 3);
      if (!tile) continue;
      const up = Math.abs(nor.getY(i)) > 0.9, sideways = Math.abs(nor.getX(i)) > 0.7;
      uv.setXY(i, (sideways ? pos.getZ(i) : pos.getX(i)) / tile, (up ? pos.getZ(i) : pos.getY(i)) / tile);
    }
    g.setAttribute('color', new T.BufferAttribute(col, 3));
    g.applyMatrix4(this.frame);
    this.list.push(g);
  }
  box(color: number, w: number, h: number, d: number, x: number, y: number, z: number, tile = 5): void {
    this.add(color, new rt.THREE.BoxGeometry(w, h, d), x, y, z, tile);
  }
  cyl(color: number, top: number, bottom: number, h: number, x: number, y: number, z: number, seg = 8): void {
    this.add(color, new rt.THREE.CylinderGeometry(top, bottom, h, seg), x, y, z);
  }
  /** A pane or a lantern: by night it shines by itself, see LIT. */
  shine(color: number, geo: any, x: number, y: number, z: number): void {
    this.add(color, geo, x, y, z);
    if (!isNight) return;
    const c = this.list[this.list.length - 1].attributes.color;
    for (let i = 0; i < c.count; i++) c.setXYZ(i, ...LIT);
  }
  get empty(): boolean { return this.list.length === 0; }
  geometry(): any {
    const merged = mergeGeometries(this.list, false);
    for (const g of this.list) g.dispose();
    this.list = [];
    return merged;
  }
}

const WALLS = [0xf0dcae, 0xe8c4a0, 0xece6d2, 0xdcc89c], SHUTTERS = [0x4b6350, 0x4d6478, 0x7b4a34, 0x566247];
const ROOFS = [0xd9805a, 0xc87252, 0xd27a55, 0xbd7355], DOORS = [0x6b4a30, 0x3f5a4c, 0x5a3b2c, 0x4a5868];

/** A house in its own frame: its front looks at +Z, the street. */
function house(walls: Bag, roofs: Bag, p: HousePlan): void {
  const T = rt.THREE, { w, d, h, tone } = p, rise = d * 0.4;
  walls.at(p, GROUND_Y); roofs.at(p, GROUND_Y);
  walls.box(WALLS[tone], w, h, d, 0, h / 2, 0);
  walls.box(0xb7ad98, w + 0.14, 0.6, d + 0.14, 0, 0.3, 0);
  // Gable ends: one prism under the roof.
  const s = new T.Shape(); s.moveTo(-d / 2, 0); s.lineTo(d / 2, 0); s.lineTo(0, rise); s.closePath();
  const prism = new T.ExtrudeGeometry(s, { depth: w, bevelEnabled: false });
  prism.rotateY(Math.PI / 2);
  walls.add(WALLS[tone], prism, -w / 2, h, 0, 5);
  // Two slopes with their eaves.
  const slope = Math.atan2(rise, d / 2), run = Math.hypot(rise, d / 2) + 0.55;
  for (const k of [-1, 1]) {
    const g = new T.BoxGeometry(w + 0.7, 0.14, run), uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * (w + 0.7)) / 2.4, (uv.getY(i) * run) / 2.4);
    if (k < 0) g.rotateY(Math.PI);
    g.translate(0, 0.07, k * (run / 2));
    g.rotateX(k * slope);
    roofs.add(ROOFS[tone], g, 0, h + rise, 0);
  }
  const ch = 1.5;
  walls.box(0xb0856c, 0.7, ch + 0.8, 0.6, w * 0.26, h + rise * 0.72 + ch / 2, -d * 0.16);
  walls.box(0x9c9484, 0.86, 0.14, 0.76, w * 0.26, h + rise * 0.72 + ch + 0.42, -d * 0.16);
  // Windows on the front and back, a door in the middle of the front.
  const n = w > 9.5 ? 4 : 3, floors = h > 5 ? 2 : 1, R = random(1 + Math.round(Math.abs(p.x * 97 + p.z * 31)));
  glowLamp({ x: p.x + Math.sin(p.turn) * (d / 2 + 1), z: p.z + Math.cos(p.turn) * (d / 2 + 1), r: 6, level: 0.55 });
  for (const face of [1, -1]) for (let f = 0; f < floors; f++) for (let k = 0; k < n; k++) {
    const x = (k - (n - 1) / 2) * (w / n), z = face * (d / 2), y = 1.75 + f * 2.6;
    if (face > 0 && f === 0 && k === 1) {
      walls.box(0xbdb39c, 1.5, 2.45, 0.16, x, 1.22, z); walls.box(DOORS[tone], 1.02, 2.1, 0.24, x, 1.1, z);
      walls.box(0xb2a992, 1.8, 0.16, 0.8, x, 0.12, z + 0.35);
      continue;
    }
    walls.box(0xd8ccb0, 1.05, 1.4, 0.1, x, y, z); 
    const pane = new T.BoxGeometry(0.85, 1.2, 0.14);
    if (R() < 0.55) walls.shine(0x4a5658, pane, x, y, z); else walls.add(0x4a5658, pane, x, y, z, 5);
    walls.box(0xd8ccb0, 0.06, 1.2, 0.18, x, y, z); walls.box(0xc9c0aa, 1.3, 0.12, 0.34, x, y - 0.74, z);
    for (const s of [-1, 1]) walls.box(SHUTTERS[tone], 0.42, 1.3, 0.09, x + s * 0.77, y, z + face * 0.05);
  }
}

/** A lamp post of the city: iron foot and pole, a six-sided lantern. */
function lampPost(b: Bag): void {
  b.cyl(0x2e332e, 0.15, 0.2, 0.4, 0, 0.2, 0);
  b.cyl(0x2e332e, 0.05, 0.08, 3.4, 0, 1.7, 0);
  b.shine(0xefdfa6, new rt.THREE.CylinderGeometry(0.2, 0.13, 0.42, 6), 0, 3.62, 0);
  b.add(0x2e332e, new rt.THREE.ConeGeometry(0.29, 0.24, 6), 0, 3.94, 0);
}
/** Slats on iron legs, the back against the building. */
function bench(b: Bag): void {
  for (const z of [-0.18, 0, 0.18]) b.box(0x96704a, 1.9, 0.07, 0.14, 0, 0.48, z);
  b.box(0x96704a, 1.9, 0.3, 0.06, 0, 0.82, -0.28);
  for (const x of [-0.75, 0.75]) b.box(0x34362f, 0.08, 0.95, 0.5, x, 0.47, -0.04);
}

/** One tree a unit big: a trunk and a crown of leafy cards, each lit as part of the crown. */
function treeGeometry(): any {
  const T = rt.THREE, R = random(77), list: any[] = [];
  const paint = (g0: any, r: number, gr: number, bl: number) => {
    const g = g0.index ? g0.toNonIndexed() : g0, n = g.attributes.position.count, c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set([r, gr, bl], i * 3);
    g.setAttribute('color', new T.BufferAttribute(c, 3));
    list.push(g);
    return g;
  };
  const trunk = paint(new T.CylinderGeometry(0.12, 0.22, 2.6, 6, 1, true), 0.16, 0.1, 0.06);
  trunk.translate(0, 1.3, 0);
  for (let i = 0; i < trunk.attributes.uv.count; i++) trunk.attributes.uv.setXY(i, FOLIAGE_PLAIN.u, FOLIAGE_PLAIN.v);
  const n = 58, top = 3.7, rad = 1.7;
  for (let i = 0; i < n; i++) {
    // Evenly over a ball, some of them inside it.
    const c = 1 - (2 * (i + 0.5)) / n, a = i * 2.39996, s = Math.sqrt(1 - c * c), k = (0.6 + R() * 0.42) * rad;
    const size = 1.5 + R() * 0.6, shade = (0.42 + 0.58 * Math.min(1, (c + 1) * 0.62)) * (0.85 + R() * 0.3);
    const g = paint(new T.PlaneGeometry(size, size), shade, shade, shade);
    g.rotateZ(R() * 6.283); g.rotateX(-0.6 + (R() - 0.5) * 1.2); g.rotateY(R() * Math.PI);
    g.translate(Math.cos(a) * s * k, top + c * k * 0.86, Math.sin(a) * s * k);
    for (let j = 0; j < g.attributes.normal.count; j++) g.attributes.normal.setXYZ(j, Math.cos(a) * s, c * 0.9 + 0.25, Math.sin(a) * s);
  }
  const merged = mergeGeometries(list, false);
  for (const g of list) g.dispose();
  return merged;
}

function leafMaterial(): any {
  const T = rt.THREE;
  const m = new T.MeshLambertMaterial({ map: dayTexture('foliage'), vertexColors: true, alphaTest: 0.5, side: T.DoubleSide });
  // A leaf is lit as part of its crown, whichever side of the card is seen.
  m.onBeforeCompile = (sh: any, renderer: any) => {
    addGlow(sh, renderer);
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
      T.ShaderChunk.normal_fragment_begin.replace(/gl_FrontFacing \? 1\.0 : - ?1\.0/, '1.0'));
  };
  return m;
}

function treeMesh(geo: any, mat: any, plan: TreePlan[], y: number): any {
  const T = rt.THREE, m = new T.InstancedMesh(geo, mat, plan.length);
  const at = new T.Matrix4(), q = new T.Quaternion(), up = new T.Vector3(0, 1, 0), tint = new T.Color();
  const dark = new T.Color(0x9aa86a), light = new T.Color(0xd6dc94);
  plan.forEach((p, i) => {
    q.setFromAxisAngle(up, p.shade * 6.283);
    at.compose(new T.Vector3(p.x, y, p.z), q, new T.Vector3(p.size, p.size * (0.92 + p.shade * 0.2), p.size));
    m.setMatrixAt(i, at);
    m.setColorAt(i, tint.copy(dark).lerp(light, p.shade));
  });
  m.computeBoundingSphere();
  return m;
}

/** Scenery: it takes no clicks and is left out of the static bake. */
function scenery(m: any, shadow: boolean): any {
  m.userData.scenery = true;
  m.raycast = () => {};
  m.castShadow = shadow;
  m.receiveShadow = true;
  return m;
}

/** Draw nothing while the mesh would stand in the way; its shadow stays. */
function stepAside(m: any, b: Block, side: Side, out: number, tall: number): void {
  const eye = new rt.THREE.Vector3(), g = m.geometry;
  const all = g.index ? g.index.count : g.attributes.position.count;
  m.onBeforeRender = (_r: any, _s: any, camera: any) => {
    eye.setFromMatrixPosition(camera.matrixWorld);
    g.setDrawRange(0, hiddenFrom(b, side, eye, out, tall) ? 0 : all);
  };
  m.onAfterRender = () => g.setDrawRange(0, all);
}

export function buildSurroundings(scene: any, b: Block): void {
  const T = rt.THREE;
  const painted = shining(new T.MeshLambertMaterial({ map: dayTexture('plaster'), vertexColors: true }), 'always');
  const tiled = new T.MeshLambertMaterial({ map: dayTexture('tiles'), normalMap: dayRelief('tiles'), vertexColors: true });
  const leaves = leafMaterial(), tree = treeGeometry();

  // ── On the pavement ──
  const street = pavementPlan(b), props = new Bag();
  for (const p of street.trees) {
    props.at(p, b.pavementY);
    props.box(0xc9c0aa, 1.5, 0.12, 1.5, 0, 0.06, 0); props.box(0x5a4630, 1.2, 0.06, 1.2, 0, 0.11, 0);
  }
  for (const p of street.lamps) {
    lampPost(props.at(p, b.pavementY));
    glowLamp({ x: p.x, z: p.z, r: 12, level: 0.95 });
  }
  glowLamp({ x: b.entrance.x, z: b.inner.z1 - 1, r: b.entrance.half + 7, level: 0.7 });
  for (const p of street.benches) bench(props.at({ ...p, turn: p.turn + Math.PI }, b.pavementY));
  if (!props.empty) scene.add(scenery(new T.Mesh(props.geometry(), painted), true));
  if (street.trees.length) scene.add(scenery(treeMesh(tree, leaves, street.trees, b.pavementY), true));

  // ── The far pavement and the road out of town, east and west along the south street ──
  const stone = new T.MeshLambertMaterial({ map: dayTexture('paving'), normalMap: dayRelief('paving'), color: 0xf0e6d0 });
  const cobbles = new T.MeshLambertMaterial({ map: dayTexture('cobbles'), normalMap: dayRelief('cobbles') });
  const slab = (mat: any, x0: number, z0: number, x1: number, z1: number, y: number, tile: number) => {
    const w = x1 - x0, d = z1 - z0, h = y - GROUND_Y, g = new T.BoxGeometry(w, h, d);
    const uv = g.attributes.uv, pos = g.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (pos.getX(i) + (x0 + x1) / 2) / tile, (pos.getZ(i) + (z0 + z1) / 2) / tile);
    const m = scenery(new T.Mesh(g, mat), false);
    m.position.set((x0 + x1) / 2, GROUND_Y + h / 2, (z0 + z1) / 2);
    delete m.userData.scenery; // plain slabs share a material: let the bake join them
    scene.add(m);
  };
  const o = b.street, F = FAR_PAVEMENT, top = b.streetY + 0.18, lane0 = b.pavement.z1;
  // The far pavement stops where another building brings its own ground.
  const pave = (x0: number, z0: number, x1: number, z1: number) => {
    const long = x1 - x0 > z1 - z0;
    const cuts = (b.taken ?? []).filter((r) => r.x0 < x1 && r.x1 > x0 && r.z0 < z1 && r.z1 > z0)
      .map((r): [number, number] => (long ? [r.x0, r.x1] : [r.z0, r.z1]));
    for (const [p, q] of long ? without(x0, x1, cuts) : without(z0, z1, cuts)) {
      if (long) slab(stone, p, z0, q, z1, top, 6); else slab(stone, x0, p, x1, q, top, 6);
    }
  };
  pave(o.x0 - F, o.z0 - F, o.x1 + F, o.z0);
  pave(o.x0 - F, o.z1, o.x1 + F, o.z1 + F);
  pave(o.x0 - F, o.z0, o.x0, lane0);
  pave(o.x1, o.z0, o.x1 + F, lane0);
  slab(cobbles, o.x0 - ROAD_OUT, lane0, o.x0, o.z1, b.streetY, 6);
  slab(cobbles, o.x1, lane0, o.x1 + ROAD_OUT, o.z1, b.streetY, 6);

  // ── Across the street, side by side ──
  const gap = b.street.x0 - b.inner.x0; // negative: how far out the street ends
  const houseOut = -gap + HOUSE_OUT, woodsOut = -gap + WOODS_FROM + 10;
  for (const side of SIDES) {
    const walls = new Bag(), roofs = new Bag();
    for (const p of housePlan(b, side)) house(walls, roofs, p);
    if (!walls.empty) {
      for (const m of [new T.Mesh(walls.geometry(), painted), new T.Mesh(roofs.geometry(), tiled)]) {
        stepAside(m, b, side, houseOut, ROOF_TOP);
        scene.add(scenery(m, true));
      }
    }
    const woods = woodsPlan(b, side);
    if (woods.length) {
      const m = treeMesh(tree.clone(), leaves, woods, GROUND_Y);
      stepAside(m, b, side, woodsOut, TREE_TOP);
      scene.add(scenery(m, false));
    }
  }
}
