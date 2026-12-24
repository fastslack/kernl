import { expect, test } from 'bun:test';
const THREE = require('three');
import { DemandFrames, prepareBloom, RenderChanges } from '../../../../../kernel/assets/extensions/_shared/render3d.js';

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
