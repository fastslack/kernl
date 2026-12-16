import { markMatrices } from './matrix-updates.js';
import { computeSittingPose, SITTING_LEG_FLEX, type SittingMode } from './anim/poses/sitting.js';
import type { SittingHumanoidPool } from './humanoid-pool.js';

interface SlotState {
  inUse: boolean;
  hidden: boolean;     // walker checked-out: matrix is zero-scale
  worldX: number;
  worldY: number;
  worldZ: number;
  rotY: number;        // facing direction
  scale: number;
  phase: number;       // animation desync per slot
  // Anim state — drives idle / running / spoken-to / stretching vs sitting still
  isRunning: boolean;
  isBeingSpokenTo: boolean;
  isStretching: boolean;
}

type Offset = readonly [number, number, number];
type Joint = 'torso' | 'neck' | 'head' | 'pants' | 'leftEye' | 'rightEye'
  | 'leftArmPivot' | 'rightArmPivot' | 'arm' | 'hand'
  | 'leftLegPivot' | 'rightLegPivot' | 'leg' | 'shoe';
type Attachment = [mesh: any, offset: Offset];

interface SeatedRig {
  offsets: Record<Joint, Offset>;
  fullError: string;
  fixedExtras: Attachment[];
  headExtras: Attachment[];
  pantsColor: number;
  paintExtras(slot: number, clothes: any, hairColor?: number): void;
  torsoIM: any;
  headIM: any;
  neckIM: any;
  lArmIM: any;
  rArmIM: any;
  lHandIM: any;
  rHandIM: any;
  pantsIM: any;
  lLegIM: any;
  rLegIM: any;
  lShoeIM: any;
  rShoeIM: any;
  lEyeIM: any;
  rEyeIM: any;
}

export function instanceFactory(THREE: any, scene: any, capacity: number) {
  return function inst(geo: any, mat: any, withColor = true) {
    const m = new THREE.InstancedMesh(geo, mat, capacity);
    m.frustumCulled = false;          // we manage visibility ourselves
    m.castShadow = true;
    m.receiveShadow = false;          // bodies don't need to receive their own shadows
    if (withColor) {
      // Per-instance color attribute. THREE handles vertexColors-aware shading
      // when the material can use it; with InstancedMesh + setColorAt, the
      // color buffer wins for instance tinting on Standard materials.
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    }
    scene.add(m);
    return m;
  };
}

export function paint(im: any, slot: number, color: any) {
  if (!im.instanceColor) return;
  color.toArray(im.instanceColor.array, slot * 3);
  im.instanceColor.needsUpdate = true;
}

export function createSeatedPool(THREE: any, scene: any, capacity: number, rig: SeatedRig): SittingHumanoidPool {
  const { offsets: O, torsoIM, headIM, neckIM, lArmIM, rArmIM, lHandIM, rHandIM, pantsIM, lLegIM, rLegIM, lShoeIM, rShoeIM, lEyeIM, rEyeIM } = rig;
  const heads = [headIM, lEyeIM, rEyeIM, ...rig.headExtras.map(([mesh]) => mesh)];
  const fixed = [torsoIM, neckIM, pantsIM, lLegIM, rLegIM, lShoeIM, rShoeIM, ...rig.fixedExtras.map(([mesh]) => mesh)];
  const arms = [lArmIM, rArmIM, lHandIM, rHandIM];
  const allParts = [...fixed, ...heads, ...arms];
  const clothes = new THREE.Color();
  const skin = new THREE.Color();
  const pants = new THREE.Color();
  const shown = new Uint8Array(capacity);
  const idleArms = new Uint8Array(capacity);

  function hide(slot: number) {
    if (!shown[slot]) return;
    shown[slot] = 0;
    for (const im of allParts) im.setMatrixAt(slot, hidden);
    markMatrices(allParts, slot);
  }

  const slots: SlotState[] = new Array(capacity);
  for (let i = 0; i < capacity; i++) slots[i] = emptySlot();

  // Hide everything to start (scale-zero matrix everywhere).
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  for (const im of allParts) {
    for (let i = 0; i < capacity; i++) im.setMatrixAt(i, hidden);
    im.instanceMatrix.needsUpdate = true;
  }

  // Reusable temporaries — avoid per-frame allocation.
  const m4 = new THREE.Matrix4();
  const m4eye = new THREE.Matrix4();   // eye position composes against the head transform
  const tParent = new THREE.Matrix4();
  const tLocal  = new THREE.Matrix4();
  const tPivot  = new THREE.Matrix4();
  const tArmRot = new THREE.Matrix4();
  const tLegRot = new THREE.Matrix4();
  const tHeadRot= new THREE.Matrix4();
  const tHead   = new THREE.Matrix4();   // composed head transform (translation+rotation)
  const eulHead = new THREE.Euler();
  const v3      = new THREE.Vector3();

  let nextFreeHint = 0;

  function findFreeSlot(): number {
    // Linear scan from nextFreeHint; rolls over once.
    for (let k = 0; k < capacity; k++) {
      const i = (nextFreeHint + k) % capacity;
      if (!slots[i].inUse) {
        nextFreeHint = (i + 1) % capacity;
        return i;
      }
    }
    return -1;
  }

  function emptySlot(): SlotState {
    return {
      inUse: false, hidden: true,
      worldX: 0, worldY: 0, worldZ: 0, rotY: 0, scale: 1, phase: 0,
      isRunning: false, isBeingSpokenTo: false, isStretching: false,
    };
  }

  return {
    capacity,

    add(opts) {
      const slot = findFreeSlot();
      if (slot < 0) throw new Error(rig.fullError);
      const s = slots[slot];
      s.inUse = true; s.hidden = false;
      s.worldX = opts.pos[0]; s.worldY = opts.pos[1]; s.worldZ = opts.pos[2];
      s.rotY = opts.rotY;
      s.scale = opts.scale ?? 1;
      s.phase = opts.phase ?? 0;
      s.isRunning = false;
      s.isBeingSpokenTo = false;
      s.isStretching = false;
      clothes.set(opts.color);
      skin.set(opts.skinColor ?? 0xe8d5c0);
      pants.set(opts.pantsColor ?? rig.pantsColor);
      rig.paintExtras(slot, clothes, opts.hairColor);
      // Static colors: paint once on add. Animation only writes matrices.
      paint(torsoIM, slot, clothes);
      paint(headIM,  slot, skin);
      paint(neckIM,  slot, skin);
      // Arms use clothes×0.8 (matches old logic)
      const armCol = clothes.clone().multiplyScalar(0.8);
      paint(lArmIM, slot, armCol);
      paint(rArmIM, slot, armCol);
      paint(lHandIM, slot, skin);
      paint(rHandIM, slot, skin);
      paint(pantsIM, slot, pants);
      paint(lLegIM,  slot, pants);
      paint(rLegIM,  slot, pants);
      return slot;
    },

    remove(slot) {
      if (slot < 0 || slot >= capacity) return;
      slots[slot].inUse = false;
      slots[slot].hidden = true;
      hide(slot);
    },

    setHidden(slot, isHidden) {
      if (slot < 0 || slot >= capacity) return;
      slots[slot].hidden = isHidden;
    },

    setSlotVisible(slot, visible) {
      this.setHidden(slot, !visible);
    },

    setAnimMode(slot, isRunning, isBeingSpokenTo, isStretching = false) {
      const s = slots[slot];
      if (!s) return;
      s.isRunning = isRunning;
      s.isBeingSpokenTo = isBeingSpokenTo;
      s.isStretching = isStretching;
    },

    update(timeSec, frustum) {
      const tmpV = v3;
      // Per-frame matrix updates for every in-use slot. Hidden slots (or
      // off-frustum slots, when a frustum is provided) get a zero-scale
      // matrix so they consume zero raster cost AND we skip the heavy
      // matrix math below.
      for (let i = 0; i < capacity; i++) {
        const s = slots[i];
        if (!s.inUse || s.hidden) {
          hide(i);
          continue;
        }
        if (frustum) {
          tmpV.set(s.worldX, s.worldY + 1.05, s.worldZ);
          if (!frustum.containsPoint(tmpV)) {
            hide(i);
            continue;
          }
        }

        // Parent transform: position + Y rotation + uniform scale.
        // Rotation Y → cos/sin once.
        const cy = Math.cos(s.rotY), sy = Math.sin(s.rotY);
        // We compose tParent manually instead of compose() to avoid Quaternion
        // allocation — the parent only has Y rotation.
        const sc = s.scale;
        tParent.set(
          cy * sc, 0,        sy * sc, s.worldX,
          0,       sc,       0,       s.worldY,
          -sy * sc, 0,       cy * sc, s.worldZ,
          0,       0,        0,       1,
        );

        // Body part rotations — single source of truth in anim/poses/sitting.ts.
        // Both this pool path and the per-mesh path in humanoid.ts call the
        // same function; tweak the cadence/curve there and both update.
        // Priority: spoken-to > stretching > running > idle.
        const mode: SittingMode =
          s.isBeingSpokenTo ? 'spoken-to' :
          s.isStretching   ? 'stretching' :
          s.isRunning      ? 'running' :
          'idle';
        const pose = computeSittingPose(mode, timeSec, s.phase);
        const armLR = pose.armL;
        const armRR = pose.armR;
        const headRX = pose.headX;
        const headRY = pose.headY;
        // Constant flex for the seated pose (mirrors furniture.ts).
        const legR = SITTING_LEG_FLEX;

        // Seat transforms stay fixed until removal or re-entry.
        if (!shown[i]) {
          // Static parts (no per-frame rotation): torso, neck, pants and accessories
          torsoIM.setMatrixAt(i, m4.makeTranslation(O.torso[0], O.torso[1], O.torso[2]).premultiply(tParent));
          neckIM.setMatrixAt (i, m4.makeTranslation(O.neck[0],  O.neck[1],  O.neck[2]).premultiply(tParent));
          pantsIM.setMatrixAt(i, m4.makeTranslation(O.pants[0], O.pants[1], O.pants[2]).premultiply(tParent));
          for (const [mesh, offset] of rig.fixedExtras) {
            mesh.setMatrixAt(i, m4.makeTranslation(...offset).premultiply(tParent));
          }

          // Leg pivots: same idea but legR is constant for sitting pose
          tLegRot.makeRotationX(legR);
          // Left leg + shoe
          tPivot.makeTranslation(O.leftLegPivot[0], O.leftLegPivot[1], O.leftLegPivot[2]).multiply(tLegRot);
          tLocal.makeTranslation(O.leg[0], O.leg[1], O.leg[2]).premultiply(tPivot);
          lLegIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          tLocal.makeTranslation(O.shoe[0], O.shoe[1], O.shoe[2]).premultiply(tPivot);
          lShoeIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          // Right leg + shoe
          tPivot.makeTranslation(O.rightLegPivot[0], O.rightLegPivot[1], O.rightLegPivot[2]).multiply(tLegRot);
          tLocal.makeTranslation(O.leg[0], O.leg[1], O.leg[2]).premultiply(tPivot);
          rLegIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          tLocal.makeTranslation(O.shoe[0], O.shoe[1], O.shoe[2]).premultiply(tPivot);
          rShoeIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          markMatrices(fixed, i);
        }

        // Head with X+Y rotation. Save the composed head transform so the eyes
        // can compose against it (eyes follow head look-around for free).
        eulHead.set(headRX, headRY, 0);
        tHeadRot.makeRotationFromEuler(eulHead);
        tHead.makeTranslation(O.head[0], O.head[1], O.head[2]).multiply(tHeadRot);
        headIM.setMatrixAt(i, m4.copy(tHead).premultiply(tParent));

        // Eyes — head-local position composed against the head transform,
        // then against the parent. Two tiny dots that turn with the head.
        m4eye.makeTranslation(O.leftEye[0], O.leftEye[1], O.leftEye[2]).premultiply(tHead);
        lEyeIM.setMatrixAt(i, m4eye.premultiply(tParent));
        m4eye.makeTranslation(O.rightEye[0], O.rightEye[1], O.rightEye[2]).premultiply(tHead);
        rEyeIM.setMatrixAt(i, m4eye.premultiply(tParent));

        for (const [mesh, offset] of rig.headExtras) {
          m4eye.makeTranslation(...offset).premultiply(tHead);
          mesh.setMatrixAt(i, m4eye.premultiply(tParent));
        }
        markMatrices(heads, i);
        if (!shown[i] || !idleArms[i] || mode !== 'idle') {
          // Arm pivots: rotate around X, then place arm and hand offsets
          tArmRot.makeRotationX(armLR);
          // Left arm
          tPivot.makeTranslation(O.leftArmPivot[0], O.leftArmPivot[1], O.leftArmPivot[2]).multiply(tArmRot);
          tLocal.makeTranslation(O.arm[0], O.arm[1], O.arm[2]).premultiply(tPivot);
          lArmIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          tLocal.makeTranslation(O.hand[0], O.hand[1], O.hand[2]).premultiply(tPivot);
          lHandIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          // Right arm
          tArmRot.makeRotationX(armRR);
          tPivot.makeTranslation(O.rightArmPivot[0], O.rightArmPivot[1], O.rightArmPivot[2]).multiply(tArmRot);
          tLocal.makeTranslation(O.arm[0], O.arm[1], O.arm[2]).premultiply(tPivot);
          rArmIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          tLocal.makeTranslation(O.hand[0], O.hand[1], O.hand[2]).premultiply(tPivot);
          rHandIM.setMatrixAt(i, m4.copy(tLocal).premultiply(tParent));
          markMatrices(arms, i);
        }
        idleArms[i] = mode === 'idle' ? 1 : 0;
        shown[i] = 1;
      }
    },

    dispose() {
      for (const im of allParts) {
        scene.remove(im);
        im.dispose();
      }
    },
  };
}
