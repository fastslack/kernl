import { byLook, isTown } from '../look.js';
import { rt } from '../runtime.js';
import { bakeVertexAO } from './_materials.js';
import { scaleUV } from '../textures.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// D-Generation palette
export const WALL = byLook(0xf6eedd, 0x506294);          // plaster by day, slate blue walls (PBR will shade it down)
export const WALL_BRIGHT = byLook(0xf3e8cf, 0x8fb0ff);   // the lit line along the top of a wall
export const WALL_DARK = byLook(0xc9bda2, 0x3655a0);     // darker wall side
export const FLOOR_CARPET = byLook(0xb5a98c, 0x394a78);  // carpet — lifted so rooms read as lit interiors under the glowing rim
export const CORRIDOR_CARPET = byLook(0xcfc6b0, 0x303f54); // corridor — warm slate (lifted to match)
export const WALL_H = 3.5;
export const WALL_T = 0.45;

/** Make a sign DIV clickable: dispatches 'office:focus' to the window with the office bounds. */
export function makeSignClickable(
  div: HTMLDivElement,
  bounds: { cx: number; cz: number; w: number; d: number; name: string },
): void {
  div.style.cursor = 'pointer';
  div.style.pointerEvents = 'auto';
  div.setAttribute('data-office-focus', 'true');
  div.title = `Click to zoom to ${bounds.name}`;
  div.addEventListener('click', (ev) => {
    ev.stopPropagation();
    window.dispatchEvent(new CustomEvent('office:focus', { detail: bounds }));
  });
}

/** Paint an office sign as on or off: dimmed with an "OFF" line when the
 *  office is switched off. Shared by the first build (rooms.ts) and
 *  AgentWorld3D's live repaint. The switch itself lives in the office panel. */
export function paintOfficePower(sign: HTMLElement, paused: boolean): void {
  sign.style.opacity = paused ? '0.55' : '1';
  sign.style.filter = paused ? 'grayscale(0.8)' : '';
  const off = sign.querySelector('[data-office-off]') as HTMLElement | null;
  if (off) off.style.display = paused ? 'block' : 'none';
}

/** The sign's "OFF" line, hidden until paintOfficePower shows it. */
export function addOfficeOffLine(sign: HTMLDivElement, flowId: string, offLabel: string): void {
  const off = document.createElement('div');
  off.setAttribute('data-office-off', flowId);
  off.textContent = offLabel;
  off.style.cssText = `display:none;font:700 8px 'Fira Code',monospace;letter-spacing:1px;margin-top:2px;color:#8a93ad;text-shadow:none;`;
  sign.appendChild(off);
}

/** Makes the wall's top trim emit a subtle glow in its own colour, boosted by
 *  the existing bloom → the rooms read as outlined (HQ look).
 *  Idempotent on the shared top material (creates no new materials). */
function glowTopTrim(topMat: any): void {
  if (!topMat || topMat.__glow) return;
  topMat.__glow = true;
  if (!isTown && topMat.emissive && topMat.color) {
    topMat.emissive.copy(topMat.color);
    topMat.emissiveIntensity = 0.9;
    topMat.needsUpdate = true;
  }
}

// ── Wall profile ──────────────────────────────────────────────
// A wall is a body with a baseboard and a coping, all one geometry (the two
// trims are darker through vertex colours, so they cost no draw call), a thin
// lit line on the coping, and a soft shadow on the floor along both faces.
const BASE_H = 0.3;       // baseboard height
const TRIM_OUT = 0.08;    // how far baseboard and coping stand out, both faces together
const COPING_H = 0.12;
const LINE_W = 0.2;       // lit line on top
const SHADOW_REACH = 0.8; // floor shadow, from the wall face outwards
const SHADOW_Y = 0.045;   // above the room floors and the door thresholds

function shadeBox(sx: number, sy: number, sz: number, y: number, shade: number): any {
  const g = new rt.THREE.BoxGeometry(sx, sy, sz);
  const n = g.attributes.position.count;
  g.setAttribute('color', new rt.THREE.BufferAttribute(new Float32Array(n * 3).fill(shade), 3));
  g.translate(0, y, 0);
  return g;
}

/** Body + baseboard + coping of a wall run, centred like the plain box was. */
function wallGeometry(length: number, isXWall: boolean): any {
  const box = (len: number, h: number, t: number) =>
    isXWall ? [len, h, t] as const : [t, h, len] as const;
  const body = new rt.THREE.BoxGeometry(...box(length, WALL_H, WALL_T));
  // Contact AO baked into vertex colors (the base sits at -WALL_H/2).
  bakeVertexAO(body, { floorY: -WALL_H / 2, reach: 0.9, strength: byLook(0.24, 0.4) });
  // Constant texel density for the wall texture regardless of wall length.
  scaleUV(body, Math.max(1, length / 4), 1);
  const [bx, , bz] = box(length + TRIM_OUT, 0, WALL_T + TRIM_OUT);
  const base = shadeBox(bx, BASE_H, bz, -WALL_H / 2 + BASE_H / 2, byLook(0.55, 0.42));
  const coping = shadeBox(bx, COPING_H, bz, WALL_H / 2 - COPING_H / 2 + 0.04, byLook(0.78, 0.5));
  const parts = [body, base, coping];
  const geo = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  return geo;
}

let shadowMat: any = null;
/** Soft dark band on the floor along both faces of a wall run. */
function wallShadow(length: number, isXWall: boolean): any {
  const inner = WALL_T / 2 - 0.02, mid = inner + SHADOW_REACH * 0.3, outer = inner + SHADOW_REACH;
  const rows: Array<[number, number]> = [[inner, 0.36], [mid, 0.13], [outer, 0]];
  const pos: number[] = [], col: number[] = [];
  const put = (along: number, across: number, alpha: number) => {
    if (isXWall) pos.push(along, 0, across); else pos.push(across, 0, along);
    col.push(0, 0, 0, alpha);
  };
  const h = length / 2;
  for (const side of [-1, 1]) {
    for (let r = 0; r < rows.length - 1; r++) {
      const [a0, al0] = rows[r], [a1, al1] = rows[r + 1];
      put(-h, side * a0, al0); put(h, side * a0, al0); put(h, side * a1, al1);
      put(-h, side * a0, al0); put(h, side * a1, al1); put(-h, side * a1, al1);
    }
  }
  const geo = new rt.THREE.BufferGeometry();
  geo.setAttribute('position', new rt.THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('color', new rt.THREE.BufferAttribute(new Float32Array(col), 4));
  shadowMat ??= new rt.THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, side: rt.THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  return new rt.THREE.Mesh(geo, shadowMat);
}

/** One run of wall at (x, z): the body, its lit line and its floor shadow. */
function addWallRun(scene: any, x: number, z: number, length: number, isXWall: boolean, mat: any, topMat: any): void {
  mat.vertexColors = true; mat.needsUpdate = true;
  const wall = new rt.THREE.Mesh(wallGeometry(length, isXWall), mat);
  wall.position.set(x, WALL_H / 2, z);
  wall.castShadow = true; wall.receiveShadow = true;
  scene.add(wall);

  glowTopTrim(topMat);
  const lineLen = Math.max(0.1, length - 0.1);
  const top = new rt.THREE.Mesh(
    isXWall ? new rt.THREE.BoxGeometry(lineLen, 0.04, LINE_W) : new rt.THREE.BoxGeometry(LINE_W, 0.04, lineLen),
    topMat,
  );
  top.position.set(x, WALL_H + 0.06, z);
  scene.add(top);

  const shadow = wallShadow(length, isXWall);
  shadow.position.set(x, SHADOW_Y, z);
  scene.add(shadow);
}

export function addWall(scene: any, posX: number, posZ: number, length: number, isXWall: boolean, mat: any, topMat: any) {
  addWallRun(scene, posX, posZ, length, isXWall, mat, topMat);
}

/** Add a wall with a door gap in the center */
export function addWallWithDoor(
  scene: any, posX: number, posZ: number, length: number,
  isXWall: boolean, doorW: number, mat: any, topMat: any, doorColor: any,
) {
  const sideLen = (length - doorW) / 2;
  if (sideLen > 0.3) {
    for (const s of [-1, 1]) {
      const off = s * (doorW / 2 + sideLen / 2);
      addWallRun(scene, isXWall ? posX + off : posX, isXWall ? posZ : posZ + off, sideLen, isXWall, mat, topMat);
    }
  }

  // Door frame: the lintel across the top of the opening and the two side
  // posts, one mesh.
  const lintelMat = new rt.THREE.MeshStandardMaterial({
    color: doorColor instanceof rt.THREE.Color ? doorColor.clone().multiplyScalar(0.5) : new rt.THREE.Color(doorColor).multiplyScalar(0.5),
    roughness: 0.5, metalness: 0.1,
  });
  const frameParts: any[] = [];
  const lintelGeo = isXWall
    ? new rt.THREE.BoxGeometry(doorW + 0.3, 0.2, WALL_T + 0.12)
    : new rt.THREE.BoxGeometry(WALL_T + 0.12, 0.2, doorW + 0.3);
  lintelGeo.translate(0, WALL_H - 0.06, 0);
  frameParts.push(lintelGeo);
  for (const ds of [-1, 1]) {
    const postGeo = isXWall
      ? new rt.THREE.BoxGeometry(0.14, WALL_H, WALL_T + 0.12)
      : new rt.THREE.BoxGeometry(WALL_T + 0.12, WALL_H, 0.14);
    postGeo.translate(isXWall ? ds * doorW / 2 : 0, WALL_H / 2, isXWall ? 0 : ds * doorW / 2);
    frameParts.push(postGeo);
  }
  const frame = new rt.THREE.Mesh(mergeGeometries(frameParts, false), lintelMat);
  for (const g of frameParts) g.dispose();
  frame.position.set(posX, 0, posZ);
  frame.castShadow = true;
  scene.add(frame);

  // Threshold strip (colored line on the floor)
  const thGeo = isXWall
    ? new rt.THREE.BoxGeometry(doorW, 0.04, 0.3)
    : new rt.THREE.BoxGeometry(0.3, 0.04, doorW);
  const thMat = new rt.THREE.MeshBasicMaterial({
    color: doorColor instanceof rt.THREE.Color ? doorColor : new rt.THREE.Color(doorColor),
    transparent: true, opacity: 0.3,
  });
  const th = new rt.THREE.Mesh(thGeo, thMat);
  th.position.set(posX, 0.02, posZ);
  scene.add(th);
}
