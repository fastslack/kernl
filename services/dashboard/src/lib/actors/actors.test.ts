import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as THREE from 'three';
import CAST from './cast.json';
import { unpack } from './load.js';
import { newPose, pose, SEATED, type Move } from './poses.js';
import { BUILD, J, JOINTS, jointRows, rig, skeleton } from './rig.js';
import { createPerformer, perform, Troupe } from './troupe.js';
import { CAST as SKINS } from '../../routes/agents-flow/office3d/skins/cast.js';

const file = (id: string) => Bun.file(`${import.meta.dir}/../../../static/office3d/actors/${id}.bin`);
const MOVES: Move[] = ['idle', 'walk', 'run', 'sit', 'type', 'talk', 'listen', 'stretch', 'wave', 'clap', 'dance', 'stroll', 'carry', 'hammer', 'hear', 'meet'];

test('every skin has a sculpted body, and the ids agents already chose still exist', async () => {
  const ids = SKINS.map((s) => s.manifest.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ['office-worker', 'ra-soldier', 'retro-worker', 'adventure-worker', 'adventure-3d', 'life-sim', 'toon-face-3d', 'arcade-brawler', 'inventor-2d', 'detective-2d', 'robot-2d']) expect(ids).toContain(id);
  for (const id of [...ids, 'builder', 'postman', 'receptionist']) {
    const info = (CAST as any[]).find((c) => c.id === id);
    expect(info).toBeDefined();
    const a = unpack(info, await file(id).arrayBuffer());
    for (const b of [a.near, a.far]) {
      const points = b.position.length / 3;
      expect(b.index.length % 3).toBe(0);
      expect(b.index.reduce((m, v) => Math.max(m, v), 0)).toBeLessThan(points);
      expect(b.bones.length).toBe(points * 4);
      for (let i = 0; i < b.bones.length; i += 4) expect(Math.max(b.bones[i], b.bones[i + 1])).toBeLessThan(JOINTS.length);
    }
    expect(a.far.index.length).toBeLessThan(a.near.index.length / 3);
  }
});

test('no move bends a knee or an elbow backwards, or puts a foot far under the floor', () => {
  const r = rig(BUILD), out = new Float32Array(JOINTS.length * 12), p = newPose();
  for (const move of MOVES) for (let i = 0; i < 40; i++) {
    pose(p, move, i * 0.37, move === 'hammer' ? i / 40 : i * 0.5, 1.3);
    for (const k of [J.shinL, J.shinR]) expect(p[k * 3]).toBeGreaterThanOrEqual(0);
    for (const k of [J.foreL, J.foreR]) expect(p[k * 3]).toBeLessThanOrEqual(0);
    skeleton(r, p, out, 0, 0, 0, 0, 0, 1);
    if (!SEATED.has(move)) for (const k of [J.footL, J.footR]) expect(jointRows(k)[7]).toBeGreaterThan(-0.02);
  }
});

const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (async (u: string) => new Response(file(String(u).split('/').pop()!.replace('.bin', '')))) as any; });
afterEach(() => { globalThis.fetch = realFetch; });

test('a troupe draws who is in its scene and visible, and what they hold follows the hand', async () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.set(0, 2, 5); camera.updateMatrixWorld();
  const troupe = new Troupe(scene), a = createPerformer('office-worker'), b = createPerformer('office-worker'), outside = createPerformer('robot-2d');
  const desk = new THREE.Group(); desk.add(b.group); scene.add(a.group, desk);
  const cup = new THREE.Object3D(); cup.position.y = -0.52; a.rightArm.add(cup);
  perform(a, 'idle');
  for (let i = 0; i < 100 && troupe.drawn === 0; i++) { troupe.update(camera, i / 60); await Bun.sleep(5); }
  expect(troupe.drawn).toBe(2);
  const height = () => { scene.updateMatrixWorld(true); return cup.getWorldPosition(new THREE.Vector3()).y; };
  const low = height();
  perform(a, 'stretch'); troupe.update(camera, 10); troupe.update(camera, 12);
  expect(height()).toBeGreaterThan(low + 0.5);
  desk.visible = false; troupe.update(camera, 13); expect(troupe.drawn).toBe(1);
  // Faded out completely: nobody there.
  a.group.traverse((o: any) => { if (o.material) o.material.opacity = 0; }); troupe.update(camera, 14); expect(troupe.drawn).toBe(0);
  expect(outside.group.parent).toBeNull();
  troupe.dispose(); expect(scene.children).not.toContain(troupe.root);
});
