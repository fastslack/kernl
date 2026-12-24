/**
 * Puts actors in a scene graph. A performer is a light group (no meshes of its
 * own) that any code can move, hide, fade or hang things from, like the figures
 * it replaces; once per frame the troupe of a scene draws all its performers,
 * one call per look.
 */
import * as THREE from 'three';
import CAST from './cast.json';
import { Crowd, type Actor, type Tints } from './crowd.js';
import { unpack } from './load.js';
import { blend, newPose, pose, SEATED, sitAt, type Move, type Pose } from './poses.js';
import { J, JOINTS, jointRows, rig, skeleton, type Rig } from './rig.js';

export type LookId = string;
type Info = Omit<Actor, 'near' | 'far'>;
const INFO = new Map<LookId, Info>((CAST as unknown as Info[]).map((a) => [a.id, a]));
const RIGS = new Map<LookId, Rig>();
const loaded = new Map<LookId, Actor>(), loading = new Set<LookId>();

/** Fetches a look once. People of a look that is still on its way are simply not drawn yet. */
function actor(id: LookId): Actor | undefined {
  const a = loaded.get(id); if (a || loading.has(id)) return a;
  loading.add(id);
  void fetch(`/office3d/actors/${id}.bin`).then(async (r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    loaded.set(id, unpack(INFO.get(id)!, await r.arrayBuffer()));
  }).catch((err) => {
    console.error(`[actors] could not load "${id}":`, err);
    setTimeout(() => loading.delete(id), 10_000); // then the next frame tries again
  });
  return undefined;
}

/** The points other code hangs things from. They follow the body, whatever it is doing. */
export interface Performer {
  group: THREE.Group; head: THREE.Object3D; torso: THREE.Object3D;
  leftArm: THREE.Object3D; rightArm: THREE.Object3D; leftLeg: THREE.Object3D; rightLeg: THREE.Object3D;
}
/** A joint, and where the anchor's own origin sits from it: the hand is at y −0.52 of an arm, the head's centre at the head's origin. */
const ANCHORS = [['head', J.head, 0.1], ['torso', J.chest, -0.09], ['leftArm', J.handL, 0.45], ['rightArm', J.handR, 0.45], ['leftLeg', J.footL, 0.53], ['rightLeg', J.footR, 0.53]] as const;

interface State {
  parts: Performer; look: LookId; tints: Tints; seed: number; seat: number;
  /** An invisible box: it takes the pointer, and its material carries the fade (opacity) and the highlight (emissive). */
  body: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  move: Move; phase: number; since: number; now: Pose | null; lost: number;
}
const states = new WeakMap<object, State>();
const everyone = new Set<State>();
const BODY = new THREE.BoxGeometry(0.62, 1.75, 0.5).translate(0, 0.9, 0);
let born = 0;

export function createPerformer(look: LookId, tints: Tints = {}, scale = 1): Performer {
  const group = new THREE.Group(), parts = { group } as Performer;
  for (const [name] of ANCHORS) { const o = new THREE.Object3D(); o.matrixAutoUpdate = false; group.add(o); parts[name] = o; }
  const body = new THREE.Mesh(BODY, new THREE.MeshStandardMaterial({ visible: false, emissive: 0x000000 }));
  group.add(body); group.scale.setScalar(scale);
  const s: State = { parts, look: INFO.has(look) ? look : 'office-worker', tints, seed: (born++ * 2.399) % 6.283, seat: 0.57, body, move: 'idle', phase: 0, since: -1, now: null, lost: 0 };
  states.set(parts.head, s); everyone.add(s);
  return parts;
}

/**
 * Says what a performer is doing from now on. `phase` drives the moves that
 * follow it (steps in radians, the height of a hammer).
 */
export function perform(parts: { head: object }, move: Move, phase = 0): void {
  const s = states.get(parts.head); if (!s) return;
  if (s.move !== move) { s.move = move; s.since = -1; }
  s.phase = phase; everyone.add(s);
}

/** Height of the seat they use, in their own metres. */
export function seatAt(parts: { head: object }, y: number): void { const s = states.get(parts.head); if (s) s.seat = y; }

const want = newPose(), local = new Float32Array(JOINTS.length * 12), glow = new THREE.Color(), sphere = new THREE.Sphere();

export class Troupe {
  readonly root = new THREE.Group();
  private readonly crowds = new Map<LookId, Crowd>(); private last = 0;
  /** How many people the last update put on stage. */
  drawn = 0;
  constructor(private readonly scene: THREE.Object3D) { this.root.name = 'actors'; this.root.userData.noMerge = true; scene.add(this.root); }

  /** Call right before drawing the scene. `seconds` is the scene's own clock. */
  update(camera: THREE.PerspectiveCamera, seconds: number, frustum?: THREE.Frustum): void {
    if (this.root.parent !== this.scene) this.scene.add(this.root); // a rebuild swept it away
    const dt = Math.min(0.1, Math.max(0, seconds - this.last)); this.last = seconds;
    this.drawn = 0;
    for (const c of this.crowds.values()) c.begin();
    for (const s of everyone) {
      const g = s.parts.group; let top: THREE.Object3D = g, shown = g.visible;
      while (top.parent) { top = top.parent; shown &&= top.visible; }
      if (top !== this.scene) { if (!top.type.endsWith('Scene') && ++s.lost > 600) everyone.delete(s); continue; }
      s.lost = 0; const fade = s.body.material.opacity;
      if (!shown || fade <= 0.01) { s.now = null; continue; }
      const a = actor(s.look); if (!a) continue;
      g.updateWorldMatrix(true, false);
      const e = g.matrixWorld.elements, scale = Math.hypot(e[0]!, e[1]!, e[2]!), x = e[12]!, y = e[13]!, z = e[14]!;
      const held = ANCHORS.some(([n]) => s.parts[n].children.length > 0);
      // Out of the picture, but near enough for its shadow to reach in, still counts.
      if (frustum) { sphere.center.set(x, y + scale, z); sphere.radius = 2.5 * scale; if (!frustum.intersectsSphere(sphere)) continue; }
      pose(want, s.move, seconds, s.phase, s.seed);
      const r = RIGS.get(s.look) ?? rig(a.build); RIGS.set(s.look, r);
      if (SEATED.has(s.move)) sitAt(want, s.seat, a.build.legs);
      if (s.since < 0 || s.since > seconds) s.since = seconds;
      if (!s.now) { s.now = want.slice(); s.since = -9; } else blend(s.now, want, seconds - s.since < 0.4 ? 1 - Math.exp(-dt * 13) : 1);
      let c = this.crowds.get(s.look); if (!c) { c = new Crowd(a, 4); c.begin(); this.crowds.set(s.look, c); this.root.add(c.root); }
      const m = s.body.material; glow.copy(m.emissive).multiplyScalar(m.emissiveIntensity);
      c.add(s.now, x, y, z, Math.atan2(e[8]!, e[10]!), scale, s.tints, false, fade, glow);
      this.drawn++;
      if (held) this.anchor(s, r);
    }
    for (const c of this.crowds.values()) c.end(camera);
  }

  /** Moves the hooks to where the joints are, in the performer's own space. */
  private anchor(s: State, r: Rig): void {
    skeleton(r, s.now!, local, 0, 0, 0, 0, 0, 1);
    for (const [name, joint, up] of ANCHORS) {
      const o = s.parts[name]; if (!o.children.length) continue; const w = jointRows(joint);
      o.matrix.set(w[0]!, w[1]!, w[2]!, w[1]! * up + w[3]!, w[4]!, w[5]!, w[6]!, w[5]! * up + w[7]!, w[8]!, w[9]!, w[10]!, w[9]! * up + w[11]!, 0, 0, 0, 1);
      o.matrixWorldNeedsUpdate = true;
    }
  }

  dispose(): void { for (const c of this.crowds.values()) c.dispose(); this.crowds.clear(); this.root.removeFromParent(); }
}
