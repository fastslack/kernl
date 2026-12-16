/**
 * Red Alert Infantry skin — self-contained M1-helmet / canvas-backpack /
 * rifle-toting soldier. Mirrors the office-worker structure (same animation
 * surface: head/torso/leftArm/rightArm/leftLeg/rightLeg) so the shared pose
 * functions in anim/poses still drive the limbs.
 *
 * Geometry diffs vs office-worker:
 *   - "hair" → helmet dome (tighter half-sphere) + flat brim (head-child)
 *   - "tie" → wide leather belt at the waist
 *   - +backpack (Box behind torso)
 *   - chunkier combat boots
 *   - walkers carry a rifle slung diagonally across the chest
 *   - military palette (olive drab / khaki / steel / sage)
 *
 * Performance vs office-worker pool: same 13 base IMs + 2 eye IMs + 3 new
 * (helmet brim, belt, backpack), for 18 IMs total (vs 16 in office-worker).
 */

import { createSeatedPool, instanceFactory, paint } from '../seated-pool.js';
import type { SkinDefinition, SkinPalette, SkinCreateOpts } from './skin-types.js';
import type { HumanoidParts } from '../types.js';
import type { SittingHumanoidPool } from '../humanoid-pool.js';
import { applyPBR } from '../office/_materials.js';
import { rt } from '../runtime.js';

let THREE: any = null;

// ── Military palette ─────────────────────────────────────────────────
const SOLDIER_SKIN_TONES = [0xf5e0cc, 0xe8d5c0, 0xd4a87c, 0xa67c5b, 0x6b4a2e];
const HELMET_TONES = [
  0x3d4a2c, // olive drab (Allied)
  0x2a3540, // dark steel (Soviet SSh-40)
  0x4a4030, // dusty brown
  0x5a5d3a, // sage green
  0x3a3a30, // dark khaki
];
const PANTS_TONES = [0x3d4a2c, 0x4a4530, 0x3a3a3a, 0x2a2d2a];

function djb2(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (((h << 5) + h) ^ s.charCodeAt(i)) >>> 0;
  return h;
}

function pickPalette(seed: string): SkinPalette {
  const h = djb2(seed || 'default');
  return {
    skin:  SOLDIER_SKIN_TONES[h % SOLDIER_SKIN_TONES.length],
    hair:  HELMET_TONES[(h >>> 8)  % HELMET_TONES.length],
    pants: PANTS_TONES[(h >>> 16) % PANTS_TONES.length],
  };
}

// ── Geometry + offsets ──────────────────────────────────────────────
const G = {
  torso:   { w: 0.5,  h: 0.6, d: 0.3 },
  head:    { r: 0.18, segs: 10 },
  helmet:  { r: 0.20, ws: 12, hs: 6 },
  brim:    { r: 0.225, h: 0.025, segs: 12 },
  neck:    { rTop: 0.06, rBot: 0.08, h: 0.15, segs: 6 },
  arm:     { r: 0.06, h: 0.45, caps: 4, rad: 8 },
  hand:    { r: 0.05, segs: 6 },
  pants:   { w: 0.5,  h: 0.2, d: 0.3 },
  leg:     { r: 0.07, h: 0.5, caps: 4, rad: 8 },
  shoe:    { w: 0.12, h: 0.10, d: 0.20 },
  belt:    { w: 0.52, h: 0.08, d: 0.32 },
  pack:    { w: 0.34, h: 0.40, d: 0.16 },
};

const O = {
  torso:    [0, 1.05, 0],
  belt:     [0, 0.83, 0],
  pack:     [0, 1.05, -0.22],
  head:     [0, 1.55, 0],
  neck:     [0, 1.38, 0],
  leftArmPivot:  [-0.32, 1.28, 0],
  rightArmPivot: [ 0.32, 1.28, 0],
  arm:      [0, -0.28, 0],
  hand:     [0, -0.52, 0],
  pants:    [0, 0.7, 0],
  leftLegPivot:  [-0.12, 0.62, 0],
  rightLegPivot: [ 0.12, 0.62, 0],
  leg:      [0, -0.30, 0],
  shoe:     [0, -0.56, 0.03],
  // Head-local
  leftEye:  [-0.06, 0.0, 0.155],
  rightEye: [ 0.06, 0.0, 0.155],
  brim:     [0, 0.04, 0],
  dome:     [0, 0.06, 0],
} as const;

function meshAt(geo: any, mat: any, x: number, y: number, z: number): any {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  return m;
}

// ── Per-mesh soldier (walkers + fallback) ───────────────────────────
function createSoldier(opts: SkinCreateOpts): HumanoidParts {
  if (!THREE) throw new Error('[ra-soldier] init(THREE) must be called first');
  const col = new THREE.Color(opts.flowColor);
  const group = new THREE.Group();
  group.scale.setScalar(opts.scale ?? 1);

  const helmetCol = new THREE.Color(opts.palette.hair);
  const pantsCol  = new THREE.Color(opts.palette.pants);

  // Torso — flow color keeps team identity readable.
  const torsoMat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.7, metalness: 0.0 });
  applyPBR(torsoMat, 'cloth');
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(G.torso.w, G.torso.h, G.torso.d),
    torsoMat,
  );
  torso.position.y = O.torso[1];
  group.add(torso);

  // Belt — wide leather strap at the waist (hard accessory: left as-is).
  const belt = new THREE.Mesh(
    new THREE.BoxGeometry(G.belt.w, G.belt.h, G.belt.d),
    new THREE.MeshStandardMaterial({ color: 0x3a2810, roughness: 0.55, metalness: 0.1 }),
  );
  belt.position.y = O.belt[1];
  group.add(belt);

  // Backpack — canvas pack on the back.
  const packMat = new THREE.MeshStandardMaterial({ color: 0x4a4520, roughness: 0.95 });
  applyPBR(packMat, 'cloth');
  const backpack = new THREE.Mesh(
    new THREE.BoxGeometry(G.pack.w, G.pack.h, G.pack.d),
    packMat,
  );
  backpack.position.set(O.pack[0], O.pack[1], O.pack[2]);
  group.add(backpack);

  // Head + eyes + helmet
  const headGeo = new THREE.SphereGeometry(G.head.r, G.head.segs, G.head.segs);
  headGeo.scale(1, 1.08, 1);
  const headMat = new THREE.MeshStandardMaterial({ color: opts.palette.skin, roughness: 0.8 });
  applyPBR(headMat, 'skin');
  if (!headMat.emissive || headMat.emissive.getHex() === 0x000000) {
    headMat.emissive = new rt.THREE.Color(0x2a1410);
    headMat.emissiveIntensity = 0.06;
  }
  const head = new THREE.Mesh(headGeo, headMat);
  head.position.y = O.head[1];
  group.add(head);

  const eyeGeo = new THREE.SphereGeometry(0.022, 5, 5);
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
  head.add(meshAt(eyeGeo, eyeMat, O.leftEye[0], O.leftEye[1], O.leftEye[2]));
  head.add(meshAt(eyeGeo, eyeMat, O.rightEye[0], O.rightEye[1], O.rightEye[2]));

  const helmetMat = new THREE.MeshStandardMaterial({ color: helmetCol, roughness: 0.6, metalness: 0.25 });
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(G.helmet.r, G.helmet.ws, G.helmet.hs, 0, Math.PI * 2, 0, Math.PI * 0.5),
    helmetMat,
  );
  dome.position.y = O.dome[1];
  head.add(dome);
  const brim = new THREE.Mesh(
    new THREE.CylinderGeometry(G.brim.r, G.brim.r, G.brim.h, G.brim.segs),
    helmetMat,
  );
  brim.position.y = O.brim[1];
  head.add(brim);

  // Neck
  const neckMat = new THREE.MeshStandardMaterial({ color: opts.palette.skin });
  applyPBR(neckMat, 'skin');
  if (!neckMat.emissive || neckMat.emissive.getHex() === 0x000000) {
    neckMat.emissive = new rt.THREE.Color(0x2a1410);
    neckMat.emissiveIntensity = 0.06;
  }
  const neck = new THREE.Mesh(
    new THREE.CylinderGeometry(G.neck.rTop, G.neck.rBot, G.neck.h, G.neck.segs),
    neckMat,
  );
  neck.position.y = O.neck[1];
  group.add(neck);

  // Arms
  const armGeo = new THREE.CapsuleGeometry(G.arm.r, G.arm.h, G.arm.caps, G.arm.rad);
  const armMat = new THREE.MeshStandardMaterial({ color: col.clone().multiplyScalar(0.8), roughness: 0.7 });
  applyPBR(armMat, 'cloth');
  const handGeo = new THREE.SphereGeometry(G.hand.r, G.hand.segs, G.hand.segs);
  const handMat = new THREE.MeshStandardMaterial({ color: opts.palette.skin });
  applyPBR(handMat, 'skin');
  if (!handMat.emissive || handMat.emissive.getHex() === 0x000000) {
    handMat.emissive = new rt.THREE.Color(0x2a1410);
    handMat.emissiveIntensity = 0.06;
  }

  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(O.leftArmPivot[0], O.leftArmPivot[1], O.leftArmPivot[2]);
  leftArmPivot.add(meshAt(armGeo, armMat, O.arm[0], O.arm[1], O.arm[2]));
  leftArmPivot.add(meshAt(handGeo, handMat, O.hand[0], O.hand[1], O.hand[2]));
  group.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(O.rightArmPivot[0], O.rightArmPivot[1], O.rightArmPivot[2]);
  rightArmPivot.add(meshAt(armGeo, armMat, O.arm[0], O.arm[1], O.arm[2]));
  rightArmPivot.add(meshAt(handGeo, handMat, O.hand[0], O.hand[1], O.hand[2]));
  group.add(rightArmPivot);

  // Pants
  const pantsMat = new THREE.MeshStandardMaterial({ color: pantsCol, roughness: 0.8 });
  applyPBR(pantsMat, 'cloth');
  const pants = new THREE.Mesh(
    new THREE.BoxGeometry(G.pants.w, G.pants.h, G.pants.d),
    pantsMat,
  );
  pants.position.y = O.pants[1];
  group.add(pants);

  // Legs + combat boots
  const legGeo = new THREE.CapsuleGeometry(G.leg.r, G.leg.h, G.leg.caps, G.leg.rad);
  const legMat = new THREE.MeshStandardMaterial({ color: pantsCol, roughness: 0.8 });
  applyPBR(legMat, 'cloth');
  const shoeGeo = new THREE.BoxGeometry(G.shoe.w, G.shoe.h, G.shoe.d);
  const shoeMat = new THREE.MeshStandardMaterial({ color: 0x2a1a0e, roughness: 0.85 });

  const leftLegPivot = new THREE.Group();
  leftLegPivot.position.set(O.leftLegPivot[0], O.leftLegPivot[1], O.leftLegPivot[2]);
  leftLegPivot.add(meshAt(legGeo, legMat, O.leg[0], O.leg[1], O.leg[2]));
  leftLegPivot.add(meshAt(shoeGeo, shoeMat, O.shoe[0], O.shoe[1], O.shoe[2]));
  group.add(leftLegPivot);

  const rightLegPivot = new THREE.Group();
  rightLegPivot.position.set(O.rightLegPivot[0], O.rightLegPivot[1], O.rightLegPivot[2]);
  rightLegPivot.add(meshAt(legGeo, legMat, O.leg[0], O.leg[1], O.leg[2]));
  rightLegPivot.add(meshAt(shoeGeo, shoeMat, O.shoe[0], O.shoe[1], O.shoe[2]));
  group.add(rightLegPivot);

  // Rifle — walkers only. Attached to the torso so arms stay free to swing.
  if (opts.walker) {
    const rifleMat = new THREE.MeshStandardMaterial({ color: 0x2a1f12, roughness: 0.55, metalness: 0.3 });
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.05, 0.6), rifleMat);
    rifle.position.set(0.04, -0.02, 0.18);
    rifle.rotation.x = 0.35;
    rifle.rotation.y = -0.4;
    torso.add(rifle);
    const stock = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, 0.07, 0.12),
      new THREE.MeshStandardMaterial({ color: 0x1a1208, roughness: 0.8 }),
    );
    stock.position.z = -0.22;
    rifle.add(stock);
  }

  return {
    group, head, torso,
    leftArm: leftArmPivot, rightArm: rightArmPivot,
    leftLeg: leftLegPivot, rightLeg: rightLegPivot,
  };
}

// ── InstancedMesh pool for seated soldiers ──────────────────────────
function createSoldierPool(scene: any, capacity: number): SittingHumanoidPool {
  if (!THREE) throw new Error('[ra-soldier] init(THREE) must be called first');

  // Geometries
  const torsoGeo  = new THREE.BoxGeometry(G.torso.w, G.torso.h, G.torso.d);
  const headGeo   = new THREE.SphereGeometry(G.head.r, G.head.segs, G.head.segs);
  headGeo.scale(1, 1.08, 1);
  const helmetGeo = new THREE.SphereGeometry(G.helmet.r, G.helmet.ws, G.helmet.hs, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const brimGeo   = new THREE.CylinderGeometry(G.brim.r, G.brim.r, G.brim.h, G.brim.segs);
  const neckGeo   = new THREE.CylinderGeometry(G.neck.rTop, G.neck.rBot, G.neck.h, G.neck.segs);
  const armGeo    = new THREE.CapsuleGeometry(G.arm.r, G.arm.h, G.arm.caps, G.arm.rad);
  const handGeo   = new THREE.SphereGeometry(G.hand.r, G.hand.segs, G.hand.segs);
  const pantsGeo  = new THREE.BoxGeometry(G.pants.w, G.pants.h, G.pants.d);
  const legGeo    = new THREE.CapsuleGeometry(G.leg.r, G.leg.h, G.leg.caps, G.leg.rad);
  const shoeGeo   = new THREE.BoxGeometry(G.shoe.w, G.shoe.h, G.shoe.d);
  const eyeGeo    = new THREE.SphereGeometry(0.022, 5, 5);
  const beltGeo   = new THREE.BoxGeometry(G.belt.w, G.belt.h, G.belt.d);
  const packGeo   = new THREE.BoxGeometry(G.pack.w, G.pack.h, G.pack.d);

  // Materials
  const matSkin    = new THREE.MeshStandardMaterial({ roughness: 0.8 });
  applyPBR(matSkin, 'skin');
  if (!matSkin.emissive || matSkin.emissive.getHex() === 0x000000) {
    matSkin.emissive = new rt.THREE.Color(0x2a1410);
    matSkin.emissiveIntensity = 0.06;
  }
  const matClothes = new THREE.MeshStandardMaterial({ roughness: 0.7 });
  applyPBR(matClothes, 'cloth');
  const matHelmet  = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.25 });
  const matPants   = new THREE.MeshStandardMaterial({ roughness: 0.8 });
  applyPBR(matPants, 'cloth');
  const matShoe    = new THREE.MeshStandardMaterial({ color: 0x2a1a0e, roughness: 0.85 });
  const matEye     = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
  const matBelt    = new THREE.MeshStandardMaterial({ color: 0x3a2810, roughness: 0.55, metalness: 0.1 });
  const matPack    = new THREE.MeshStandardMaterial({ color: 0x4a4520, roughness: 0.95 });
  applyPBR(matPack, 'cloth');

  const inst = instanceFactory(THREE, scene, capacity);
  const torsoIM  = inst(torsoGeo,  matClothes);
  const headIM   = inst(headGeo,   matSkin);
  const helmetIM = inst(helmetGeo, matHelmet);
  const brimIM   = inst(brimGeo,   matHelmet);
  const neckIM   = inst(neckGeo,   matSkin);
  const lArmIM   = inst(armGeo,    matClothes);
  const rArmIM   = inst(armGeo,    matClothes);
  const lHandIM  = inst(handGeo,   matSkin);
  const rHandIM  = inst(handGeo,   matSkin);
  const pantsIM  = inst(pantsGeo,  matPants);
  const lLegIM   = inst(legGeo,    matPants);
  const rLegIM   = inst(legGeo,    matPants);
  const lShoeIM  = inst(shoeGeo,   matShoe, false);
  const rShoeIM  = inst(shoeGeo,   matShoe, false);
  const lEyeIM   = inst(eyeGeo,    matEye,  false);
  const rEyeIM   = inst(eyeGeo,    matEye,  false);
  const beltIM   = inst(beltGeo,   matBelt, false);
  const packIM   = inst(packGeo,   matPack, false);

  return createSeatedPool(THREE, scene, capacity, {
    offsets: O,
    torsoIM, headIM, neckIM, lArmIM, rArmIM, lHandIM, rHandIM, pantsIM, lLegIM, rLegIM, lShoeIM, rShoeIM, lEyeIM, rEyeIM,
    fullError: 'soldier pool full',
    pantsColor: 0x3d4a2c,
    fixedExtras: [[beltIM, O.belt], [packIM, O.pack]],
    headExtras: [[helmetIM, O.dome], [brimIM, O.brim]],
    paintExtras(slot, _clothes, hairColor) {
      const helmet = new THREE.Color(hairColor ?? 0x3d4a2c);
      paint(helmetIM, slot, helmet);
      paint(brimIM, slot, helmet);
    },
  });
}

export const raSoldierSkin: SkinDefinition = {
  manifest: {
    id: 'ra-soldier',
    name: 'Red Alert Infantry',
    description: 'M1 helmet, leather belt, canvas backpack, rifle slung across the chest.',
    author: 'core',
    version: '1.0.0',
    category: 'humanoid',
  },

  init(three: any) {
    THREE = three;
  },

  createHumanoid: createSoldier,
  createPool: createSoldierPool,
  pickPalette,
};
