import { expect, test } from 'bun:test';
import * as THREE from 'three';
import { bakeStaticMeshes } from './static-bake.js';

function box(mat: THREE.Material, x: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  m.position.set(x, 0.5, 0);
  return m;
}

test('meshes sharing a material become one mesh that covers the same space', () => {
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial();
  root.add(box(mat, 0), box(mat, 4), box(mat, 10));
  const before = new THREE.Box3().setFromObject(root);

  const res = bakeStaticMeshes(root, THREE);

  expect(res).toEqual({ merged: 3, into: 1 });
  expect(root.children.length).toBe(1);
  const merged = root.children[0] as THREE.Mesh;
  expect(merged.material).toBe(mat);
  expect(merged.geometry.attributes.position.count).toBe(24 * 3);
  const after = new THREE.Box3().setFromObject(root);
  expect(after.min.distanceTo(before.min)).toBeLessThan(1e-6);
  expect(after.max.distanceTo(before.max)).toBeLessThan(1e-6);
  // Pivot sits in the middle of the pieces, not on the root's origin.
  expect(merged.position.x).toBeCloseTo(5, 6);
});

test('anything a builder may still be holding is left alone', () => {
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial();
  const tagged = box(mat, 0); tagged.userData.part = 'wall';
  const named = box(mat, 1); named.name = 'lever';
  const parent = box(mat, 2); parent.add(new THREE.Object3D());
  const hidden = box(mat, 3); hidden.visible = false;
  const inGroup = new THREE.Group(); inGroup.add(box(mat, 4), box(mat, 5));
  const alone = box(new THREE.MeshStandardMaterial(), 6);
  root.add(tagged, named, parent, hidden, inGroup, alone, box(mat, 7), box(mat, 8));

  const res = bakeStaticMeshes(root, THREE);

  expect(res).toEqual({ merged: 2, into: 1 });
  for (const kept of [tagged, named, parent, hidden, inGroup, alone]) expect(kept.parent).toBe(root);
  expect(inGroup.children.length).toBe(2);
});

test('shadow flags and transparency keep meshes apart', () => {
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial();
  const caster = box(mat, 0); caster.castShadow = true;
  const sorted = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const unsorted = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.2, depthWrite: false });
  const hitbox = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  root.add(caster, box(mat, 1), box(sorted, 2), box(sorted, 3), box(unsorted, 4), box(unsorted, 5), box(hitbox, 6), box(hitbox, 7));

  const res = bakeStaticMeshes(root, THREE);

  // Only the two panes without depth writes merge.
  expect(res).toEqual({ merged: 2, into: 1 });
  expect(caster.parent).toBe(root);
});

test('a geometry still drawn by a kept mesh is not disposed', () => {
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial();
  const shared = new THREE.BoxGeometry(1, 1, 1);
  let disposed = 0;
  shared.addEventListener('dispose', () => { disposed++; });
  const kept = new THREE.Mesh(shared, mat); kept.userData.prop = {};
  root.add(new THREE.Mesh(shared, mat), new THREE.Mesh(shared, mat), kept);

  bakeStaticMeshes(root, THREE);

  expect(disposed).toBe(0);
});
