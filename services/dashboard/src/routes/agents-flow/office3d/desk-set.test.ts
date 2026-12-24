import { expect, test } from 'bun:test';
import * as THREE from 'three';
import { setRuntime } from './runtime.js';
import { deskDetail, deskThings, keyLayout, keyboardCaps, keyboardSlab, updateDeskDetail } from './desk-set.js';

setRuntime(THREE);

test('the keys fill the board without touching each other or the edge', () => {
  const keys = keyLayout();
  expect(keys.length).toBe(78);
  for (const k of keys) {
    expect(Math.abs(k.x) + k.w / 2).toBeLessThan(0.25);
    expect(Math.abs(k.z) + k.d / 2).toBeLessThan(0.091);
    for (const o of keys) if (o !== k) expect(Math.abs(k.x - o.x) >= (k.w + o.w) / 2 || Math.abs(k.z - o.z) >= (k.d + o.d) / 2).toBe(true);
  }
});

test('nothing on a desk shows a face level with the desk top, which would flicker', () => {
  for (const g of [deskThings(), keyboardSlab(), keyboardCaps()]) {
    const flat = g.index ? g.toNonIndexed() : g, p = flat.attributes.position, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
      const top = Math.max(a.y, b.y, c.y), up = b.clone().sub(a).cross(c.clone().sub(a)).normalize().y;
      expect(Math.min(a.y, b.y, c.y)).toBeGreaterThan(-1e-6);
      if (up > 0.5) expect(top).toBeGreaterThan(0.003);
    }
  }
});

test('only the desks near the camera get keycaps, however many there are', () => {
  const desks = Array.from({ length: 200 }, (_, i) => ({ x: (i % 20) * 4.5, y: 1.1, z: Math.floor(i / 20) * 4.5, scale: 1.3 }));
  const detail = deskDetail(desks, new THREE.MeshBasicMaterial()), camera = new THREE.PerspectiveCamera();
  camera.position.set(40, 60, 20); updateDeskDetail(detail, camera);
  expect(detail.mesh.visible).toBe(false);
  camera.position.set(45, 2, 20); updateDeskDetail(detail, camera);
  expect(detail.mesh.visible).toBe(true);
  expect(detail.mesh.count).toBeGreaterThan(0);
  expect(detail.mesh.count).toBeLessThanOrEqual(24);
});
