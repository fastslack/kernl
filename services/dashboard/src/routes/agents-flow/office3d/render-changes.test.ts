import { expect, test } from 'bun:test';
const THREE = require('three');
import { DemandFrames, prepareBloom, RenderChanges } from '../../../../../kernel/assets/extensions/_shared/render3d.js';
import { createSittingHumanoidPool, initHumanoidPool } from './humanoid-pool.js';
import { raSoldierSkin } from './skins/ra-soldier.js';
import { setRuntime } from './runtime.js';

test('static labels and shadows refresh independently on movement and removal', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const light = new THREE.DirectionalLight();
  light.castShadow = true;
  const caster = new THREE.Mesh(new THREE.BoxGeometry());
  caster.castShadow = true;
  const label = Object.assign(new THREE.Object3D(), { isCSS2DObject: true, center: new THREE.Vector2() });
  scene.add(light, caster, label);
  const changes = new RenderChanges();
  function check() {
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    return [changes.labelsChanged(scene, camera), changes.shadowsChanged(scene)];
  }
  expect(check()).toEqual([true, true]);
  expect(check()).toEqual([false, false]);
  light.position.x++;
  expect(check()).toEqual([false, true]);
  camera.position.y++;
  expect(check()).toEqual([true, false]);
  label.position.x++;
  expect(check()).toEqual([true, false]);
  caster.visible = false;
  expect(check()).toEqual([false, true]);
  scene.remove(label);
  expect(check()).toEqual([true, false]);
  expect(check()).toEqual([false, false]);
});

for (const soldier of [false, true]) {
  test('seated pool updates only moving parts and restores hidden slots (' + (soldier ? 'soldier' : 'office') + ')', () => {
    setRuntime(THREE);
    initHumanoidPool(THREE);
    raSoldierSkin.init?.(THREE);
    const scene = new THREE.Scene();
    const pool = (soldier ? raSoldierSkin.createPool! : createSittingHumanoidPool)(scene, 10);
    const slot = pool.add({ pos: [2, 0, 0], rotY: 0, color: 0xffffff });
    const parts: any[] = scene.children.map((o: any) => o.instanceMatrix);
    const clear = () => parts.forEach(a => a.clearUpdateRanges());
    const touched = () => parts.filter(a => a.updateRanges.length);
    pool.update(1);
    expect(touched().length).toBe(parts.length);
    clear();
    pool.update(2);
    expect(touched().length).toBe(soldier ? 5 : 3);
    for (const a of touched()) expect(a.updateRanges).toEqual([{ start: 0, count: 16 }]);
    clear();
    pool.setAnimMode(slot, true, false);
    pool.update(3);
    expect(touched().length).toBe(soldier ? 9 : 7);
    pool.setHidden(slot, true);
    pool.update(4);
    expect(touched().length).toBe(parts.length);
    clear();
    pool.update(5);
    expect(touched().length).toBe(0);
    pool.setHidden(slot, false);
    pool.update(6);
    expect(touched().length).toBe(parts.length);
    pool.dispose();
  });
}

test('requests coalesce, wake after cancellation and stop on disposal', () => {
  const saved = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  const queue = new Map<number, FrameRequestCallback>();
  let id = 0, calls = 0;
  globalThis.requestAnimationFrame = callback => { queue.set(id, callback); return id++; };
  globalThis.cancelAnimationFrame = handle => { queue.delete(handle); };
  try {
    const schedule = new DemandFrames(() => {
      calls++;
      if (calls === 1) schedule.request();
    });
    schedule.request();
    schedule.request();
    expect(queue.size).toBe(1);
    schedule.cancel();
    expect(queue.size).toBe(0);
    schedule.request();
    for (const [handle, callback] of queue) {
      queue.delete(handle);
      callback(0);
    }
    expect(calls).toBe(2);
    expect(schedule.pending).toBe(false);
    schedule.request();
    schedule.dispose();
    schedule.request();
    expect(queue.size).toBe(0);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('bloom scratch targets keep dimensions and colour formats without depth', () => {
  const { UnrealBloomPass } = require('three/examples/jsm/postprocessing/UnrealBloomPass.js');
  const pass = new UnrealBloomPass(new THREE.Vector2(640, 360), 0.42, 0.45, 0.85);
  const targets = [pass.renderTargetBright, ...pass.renderTargetsHorizontal, ...pass.renderTargetsVertical];
  const formats = () => targets.map(t => [t.width, t.height, t.texture.type]);
  const before = formats();
  prepareBloom(pass);
  expect(formats()).toEqual(before);
  expect(targets.every(t => !t.depthBuffer)).toBe(true);
  pass.dispose();
});
