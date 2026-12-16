/**
 * Sitting humanoid pool — collapses N seated worker humanoids (typically
 * 60-200) into 13 shared InstancedMesh draw calls.
 *
 * The original code created a 14-mesh Group per sitting worker. With 69
 * agents that meant ~966 individual meshes / draw calls / materials, all
 * walked twice per frame (shadow pass + screen pass). InstancedMesh keeps
 * one geometry + one material per body part and animates via per-instance
 * Matrix4 updates uploaded as a single buffer.
 *
 * Walkers (the moving humanoids) stay on the old per-mesh code path —
 * they're <30 simultaneous, animate across many states, and their Group
 * hierarchy makes per-mesh animation easier to reason about.
 */

import { createSeatedPool, instanceFactory, paint } from './seated-pool.js';
import { applyPBR } from './office/_materials.js';
import { rt } from './runtime.js';

let THREE: any;
export function initHumanoidPool(three: any) { THREE = three; }

// ── Geometry sizes (mirror humanoid.ts) ────────────────────────────────
const G = {
  torso:   { w: 0.5,  h: 0.6, d: 0.3 },
  head:    { r: 0.18, segs: 10 },
  hair:    { r: 0.19, ws: 8, hs: 6 },
  neck:    { rTop: 0.06, rBot: 0.08, h: 0.15, segs: 6 },
  arm:     { r: 0.06, h: 0.45, caps: 4, rad: 8 },
  hand:    { r: 0.05, segs: 6 },
  pants:   { w: 0.5,  h: 0.2, d: 0.3 },
  leg:     { r: 0.07, h: 0.5, caps: 4, rad: 8 },
  shoe:    { w: 0.1,  h: 0.06, d: 0.18 },
};

// Local pivot offsets — relative to the humanoid origin (feet at y=0).
const O = {
  torso:    [0, 1.05, 0],
  tie:      [0, 1.07, 0.16],     // chest accent (slightly forward)
  head:     [0, 1.55, 0],
  hair:     [0, 1.57, 0],
  neck:     [0, 1.38, 0],
  leftArmPivot:  [-0.32, 1.28, 0],
  rightArmPivot: [ 0.32, 1.28, 0],
  arm:      [0, -0.28, 0],   // arm offset from its pivot
  hand:     [0, -0.52, 0],   // hand offset from arm pivot
  pants:    [0, 0.7, 0],
  leftLegPivot:  [-0.12, 0.62, 0],
  rightLegPivot: [ 0.12, 0.62, 0],
  leg:      [0, -0.30, 0],
  shoe:     [0, -0.56, 0.03],
  // Eye offsets are HEAD-local — composed against the head rotation matrix
  // each frame so they track headX/headY look-around.
  leftEye:  [-0.06, 0.02, 0.155],
  rightEye: [ 0.06, 0.02, 0.155],
} as const;

type Vec3 = [number, number, number];

export interface SittingHumanoidPool {
  capacity: number;
  add(opts: {
    pos: Vec3;
    rotY: number;
    scale?: number;
    color: number | string;
    skinColor?: number;
    /** Hair color override; falls back to a tone derived from clothes when undefined. */
    hairColor?: number;
    /** Pants color override; defaults to charcoal when undefined. */
    pantsColor?: number;
    phase?: number;
  }): number;                                                         // returns slot id
  remove(slot: number): void;
  setHidden(slot: number, hidden: boolean): void;
  setAnimMode(slot: number, isRunning: boolean, isBeingSpokenTo: boolean, isStretching?: boolean): void;
  /**
   * Update per-instance matrices. If `frustum` is supplied, slots whose
   * world position is outside the camera frustum get hidden (zero-scale
   * matrix) and skip all rotation math. The cull radius (default 4 units)
   * widens the test by the humanoid's bounding sphere so culling doesn't
   * pop near the screen edge.
   */
  update(timeSec: number, frustum?: { containsPoint(p: any): boolean }, cullRadius?: number): void;
  /** Toggle anim updates for slots whose desk is offscreen. */
  setSlotVisible(slot: number, visible: boolean): void;
  dispose(): void;
}

/**
 * Build a pool of N sitting-humanoid slots and add 13 shared InstancedMesh
 * objects to the scene. Returns the pool API.
 */
export function createSittingHumanoidPool(scene: any, capacity: number): SittingHumanoidPool {
  // ── Shared geometries (created once) ──────────────────────────────────
  const torsoGeo = new THREE.BoxGeometry(G.torso.w, G.torso.h, G.torso.d);
  // Slightly elongated head so the silhouette reads as "head" not "ball".
  // Scaling vertices is a one-time op; no per-frame cost.
  const headGeo  = new THREE.SphereGeometry(G.head.r, G.head.segs, G.head.segs);
  headGeo.scale(1, 1.08, 1);
  const hairGeo  = new THREE.SphereGeometry(G.hair.r, G.hair.ws, G.hair.hs, 0, Math.PI * 2, 0, Math.PI * 0.6);
  const neckGeo  = new THREE.CylinderGeometry(G.neck.rTop, G.neck.rBot, G.neck.h, G.neck.segs);
  const armGeo   = new THREE.CapsuleGeometry(G.arm.r, G.arm.h, G.arm.caps, G.arm.rad);
  const handGeo  = new THREE.SphereGeometry(G.hand.r, G.hand.segs, G.hand.segs);
  const pantsGeo = new THREE.BoxGeometry(G.pants.w, G.pants.h, G.pants.d);
  const legGeo   = new THREE.CapsuleGeometry(G.leg.r, G.leg.h, G.leg.caps, G.leg.rad);
  const shoeGeo  = new THREE.BoxGeometry(G.shoe.w, G.shoe.h, G.shoe.d);
  // Tiny dark dots for eyes — basic shading is plenty, no need for PBR.
  const eyeGeo   = new THREE.SphereGeometry(0.022, 5, 5);
  // Tie — small vertical accent on the chest.
  const tieGeo   = new THREE.BoxGeometry(0.06, 0.32, 0.02);

  // ── Materials (vertexColors=true so each instance picks its own color) ──
  const matSkin    = new THREE.MeshStandardMaterial({ roughness: 0.8, vertexColors: false });
  applyPBR(matSkin, 'skin');
  if (!matSkin.emissive || matSkin.emissive.getHex() === 0x000000) {
    matSkin.emissive = new rt.THREE.Color(0x2a1410);
    matSkin.emissiveIntensity = 0.06;
  }
  const matClothes = new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.05, vertexColors: false });
  applyPBR(matClothes, 'cloth');
  const matHair    = new THREE.MeshStandardMaterial({ roughness: 0.9, vertexColors: false });
  applyPBR(matHair, 'cloth');
  const matPants   = new THREE.MeshStandardMaterial({ roughness: 0.8, vertexColors: false });
  applyPBR(matPants, 'cloth');
  const matShoe    = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, vertexColors: false });
  const matEye     = new THREE.MeshBasicMaterial({ color: 0x1a1a1a, vertexColors: false });
  const matTie     = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.1, vertexColors: false });
  applyPBR(matTie, 'cloth');

  // ── Build the 13 InstancedMesh slots ──────────────────────────────────
  const inst = instanceFactory(THREE, scene, capacity);
  const torsoIM = inst(torsoGeo, matClothes);
  const headIM  = inst(headGeo,  matSkin);
  const hairIM  = inst(hairGeo,  matHair);
  const neckIM  = inst(neckGeo,  matSkin);
  const lArmIM  = inst(armGeo,   matClothes);
  const rArmIM  = inst(armGeo,   matClothes);
  const lHandIM = inst(handGeo,  matSkin);
  const rHandIM = inst(handGeo,  matSkin);
  const pantsIM = inst(pantsGeo, matPants);
  const lLegIM  = inst(legGeo,   matPants);
  const rLegIM  = inst(legGeo,   matPants);
  const lShoeIM = inst(shoeGeo,  matShoe, false);
  const rShoeIM = inst(shoeGeo,  matShoe, false);
  // New parts: eyes (no per-instance color — all dark) + tie (tinted to clothes).
  const lEyeIM  = inst(eyeGeo,   matEye, false);
  const rEyeIM  = inst(eyeGeo,   matEye, false);
  const tieIM   = inst(tieGeo,   matTie);

  return createSeatedPool(THREE, scene, capacity, {
    offsets: O,
    torsoIM, headIM, neckIM, lArmIM, rArmIM, lHandIM, rHandIM, pantsIM, lLegIM, rLegIM, lShoeIM, rShoeIM, lEyeIM, rEyeIM,
    fullError: 'humanoid pool full',
    pantsColor: 0x2a2d3a,
    fixedExtras: [[hairIM, O.hair], [tieIM, O.tie]],
    headExtras: [],
    paintExtras(slot, clothes, hairColor) {
      paint(hairIM, slot, hairColor === undefined ? clothes.clone().multiplyScalar(0.3) : new THREE.Color(hairColor));
      paint(tieIM, slot, clothes.clone().multiplyScalar(0.45));
    },
  });
}
