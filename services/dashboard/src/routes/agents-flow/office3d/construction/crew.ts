/** The construction crew: builders who walk in with a hammer and use it. */

import { rt } from '../runtime.js';
import { createPerformer, perform, type Performer } from '../../../../lib/actors/troupe.js';
import { hammerLift } from '../anim/poses/hammer.js';
import { WALKER_SCALE } from '../walkers/spawn.js';

const SKIN_TONES = [0xe8d5c0, 0xc89f7a, 0x9a6b4a, 0xf0dccb];

export interface Builder {
  parts: Performer;
  /** Per-builder offset so the crew doesn't swing in unison. */
  phase: number;
}

export function createBuilder(index: number): Builder {
  const T = rt.THREE;
  // Same size as the agents walking the floor.
  const parts = createPerformer('builder', { skin: SKIN_TONES[index % SKIN_TONES.length] }, WALKER_SCALE);
  // The hand sits at y = -0.52 of the arm.
  const handle = new T.Mesh(new T.CylinderGeometry(0.013, 0.016, 0.34, 8), new T.MeshStandardMaterial({ color: 0x7a5230, roughness: 0.9 }));
  handle.position.set(0, -0.53, 0.12);
  handle.rotation.x = Math.PI / 2;
  const headMesh = new T.Mesh(new T.BoxGeometry(0.042, 0.13, 0.045), new T.MeshStandardMaterial({ color: 0x8892a0, roughness: 0.3, metalness: 0.8 }));
  headMesh.position.set(0, -0.53, 0.28);
  parts.rightArm.add(handle, headMesh);
  return { parts, phase: index * 0.37 };
}

export function poseWalking(b: Builder, timeSec: number): void { perform(b.parts, 'stroll', (timeSec + b.phase) * 10); }
export function poseHammering(b: Builder, timeSec: number): void { perform(b.parts, 'hammer', hammerLift(timeSec, b.phase)); }

export function disposeBuilder(b: Builder): void {
  b.parts.group.parent?.remove(b.parts.group);
  b.parts.group.traverse((c: any) => {
    c.geometry?.dispose?.();
    if (c.material) (Array.isArray(c.material) ? c.material : [c.material]).forEach((m: any) => m.dispose?.());
  });
}
