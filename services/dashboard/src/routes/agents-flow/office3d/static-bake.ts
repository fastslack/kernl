// office3d/static-bake.ts
//
// The static world is built one small mesh at a time (a window mullion, a
// pavement joint, a lane dash…), and every mesh is a draw call in each pass
// that sees it. The frame is bound by that count, not by pixels or triangles.
// This pass runs once after the builders: meshes that share a material are
// baked into a single geometry, so a few hundred draws replace a few thousand.
//
// Only meshes nobody can be holding on to are merged — see `mergeable()`.
// Anything a builder animates, hides, recolours per mesh or makes clickable
// must stay out: give it (or a parent) any `userData` key, or
// `userData.noMerge = true` when there is nothing else to say about it.
//
//   /agents-flow?merge=0   → skip the pass (to compare, or to rule it out)

import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const STORAGE_KEY = 'kernl.office3d.merge';
let enabledCache: boolean | null = null;

/** Whether the pass runs. Reads ?merge= once and remembers it, like ?realism. */
export function staticBakeEnabled(): boolean {
  if (enabledCache !== null) return enabledCache;
  let on = true;
  try {
    const q = new URLSearchParams(window.location.search).get('merge');
    if (q === '0' || q === '1') localStorage.setItem(STORAGE_KEY, q);
    on = localStorage.getItem(STORAGE_KEY) !== '0';
  } catch { /* no window / storage: keep the default */ }
  enabledCache = on;
  return on;
}

export interface StaticBakeResult {
  /** Meshes folded away. */
  merged: number;
  /** Meshes that replaced them. */
  into: number;
}

function hasOwnData(o: any): boolean {
  const u = o.userData;
  if (!u) return false;
  for (const _ in u) return true;
  return false;
}

/**
 * A mesh is merged only when nothing can tell it apart from the outside:
 * a plain visible Mesh with one visible material, no name, no userData and no
 * children. Transparent materials qualify only without depth writes — once
 * merged, the panes are no longer sorted back to front among themselves.
 */
function mergeable(m: any): boolean {
  if (!m.isMesh || m.isInstancedMesh || m.isSkinnedMesh || m.isBatchedMesh) return false;
  if (!m.visible || m.children.length > 0 || m.name || hasOwnData(m)) return false;
  if (m.morphTargetInfluences) return false;
  const mat = m.material;
  if (!mat || Array.isArray(mat) || !mat.visible) return false;
  if (mat.transparent && (mat.depthWrite || mat.opacity <= 0)) return false;
  const g = m.geometry;
  if (!g?.attributes?.position || g.morphAttributes?.position) return false;
  return true;
}

/**
 * Merge the direct child meshes of `root` across materials: each piece's
 * material colour is written into a vertex-colour attribute, and the pieces
 * are regrouped under the material `materialFor` returns for theirs (one with
 * `vertexColors` on; null leaves the piece alone). For figures built from
 * dozens of small flat-coloured parts, where a rigid group — a forearm, a
 * head — can be one mesh. Same rule as above for what is left untouched.
 * Returns how many meshes were folded away.
 */
export function bakeToVertexColors(root: any, T: any, materialFor: (source: any) => any): number {
  const buckets = new Map<string, { target: any; list: any[] }>();
  for (const m of root.children) {
    if (!mergeable(m) || m.geometry.attributes.color) continue;
    const target = materialFor(m.material);
    if (!target) continue;
    if (m.matrixAutoUpdate) m.updateMatrix();
    if (m.matrix.determinant() < 0) continue;
    const key = `${target.uuid}|${m.castShadow ? 1 : 0}${m.receiveShadow ? 1 : 0}|${m.renderOrder}|${attrSignature(m.geometry)}`;
    const b = buckets.get(key);
    if (b) b.list.push(m); else buckets.set(key, { target, list: [m] });
  }
  let folded = 0;
  const dropped = new Set<any>();
  for (const { target, list } of buckets.values()) {
    const mixed = list.some((m) => !!m.geometry.index) && list.some((m) => !m.geometry.index);
    const parts: any[] = [];
    for (const m of list) {
      let g = m.geometry.clone();
      if (mixed && g.index) { const flat = g.toNonIndexed(); g.dispose(); g = flat; }
      const n = g.attributes.position.count;
      const colors = new Float32Array(n * 3);
      const c = m.material.color;
      for (let i = 0; i < n; i++) { colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b; }
      g.setAttribute('color', new T.BufferAttribute(colors, 3));
      g.applyMatrix4(m.matrix);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    if (!geo) continue;
    const first = list[0];
    const mesh = new T.Mesh(geo, target);
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    mesh.userData.mergedFrom = list.length;
    for (const m of list) { root.remove(m); dropped.add(m.geometry); }
    root.add(mesh);
    folded += list.length - 1;
  }
  if (dropped.size) {
    root.traverse((o: any) => { if (o.geometry) dropped.delete(o.geometry); });
    for (const g of dropped) g.dispose();
  }
  return folded;
}

function attrSignature(g: any): string {
  const names = Object.keys(g.attributes).sort();
  return names.map((n) => `${n}${g.attributes[n].itemSize}${g.attributes[n].normalized ? 'n' : ''}`).join(',');
}

/**
 * Merge the direct child meshes of `root` that share a material; the merged
 * meshes are added to `root`, in its own space. Children that are groups are
 * left alone: a group is how a builder says "this moves, or belongs to
 * something" (an office, a prop, an extension's building). An office group
 * whose pieces are plain static meshes can be passed as `root` itself.
 */
export function bakeStaticMeshes(root: any, T: any): StaticBakeResult {
  const buckets = new Map<string, any[]>();
  for (const m of root.children) {
    if (!mergeable(m)) continue;
    if (m.matrixAutoUpdate) m.updateMatrix();
    // A mirrored mesh would come out inside-out once baked.
    if (m.matrix.determinant() < 0) continue;
    const key = `${m.material.uuid}|${m.castShadow ? 1 : 0}${m.receiveShadow ? 1 : 0}|${m.renderOrder}|${m.layers.mask}|${attrSignature(m.geometry)}`;
    const list = buckets.get(key);
    if (list) list.push(m); else buckets.set(key, [m]);
  }

  let merged = 0;
  let into = 0;
  const dropped = new Set<any>();
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    // mergeGeometries wants all indexed or none.
    const mixed = list.some((m) => !!m.geometry.index) && list.some((m) => !m.geometry.index);
    const parts: any[] = [];
    for (const m of list) {
      let g = m.geometry.clone();
      if (mixed && g.index) { const flat = g.toNonIndexed(); g.dispose(); g = flat; }
      g.applyMatrix4(m.matrix);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    if (!geo) continue; // incompatible after all — leave these as they were
    // Pivot on the centre of what was merged, not on the root's origin: the
    // transparent sort and anything that scales the mesh (a construction crew
    // popping an office's decor in) then act where the pieces actually are.
    geo.computeBoundingBox();
    const centre = geo.boundingBox.getCenter(new T.Vector3());
    geo.translate(-centre.x, -centre.y, -centre.z);
    const first = list[0];
    const mesh = new T.Mesh(geo, first.material);
    mesh.position.copy(centre);
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    mesh.layers.mask = first.layers.mask;
    mesh.userData.mergedFrom = list.length;
    for (const m of list) { root.remove(m); dropped.add(m.geometry); }
    root.add(mesh);
    merged += list.length;
    into++;
  }

  // Free the source geometries, except those a surviving mesh still draws.
  if (dropped.size) {
    root.traverse((o: any) => { if (o.geometry) dropped.delete(o.geometry); });
    for (const g of dropped) g.dispose();
  }
  return { merged, into };
}
