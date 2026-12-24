import { byLook, isTown, lamp } from '../look.js';
import { applyDaySurface } from '../day-textures.js';
import { rt } from '../runtime.js';
import {
  WALL, WALL_BRIGHT, WALL_H, WALL_T,
  makeSignClickable, addWall, addWallWithDoor,
} from './_shared.js';
import { applyPBR } from './_materials.js';
import { applyWorldTexture, scaleUV } from '../textures.js';
import { furnishingMaterial, furnishRoom, plankFloorMaterial, RoomPieces, shadedFloor, woodenChair, type DoorDir } from './room-decor.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** Build meeting rooms in empty grid cells — conference table, chairs, whiteboard.
 *  hallCenter is the position of the Central Hall — doors face toward it. */
/** Handle for the wall display inside a meeting room, so the host can write
 *  the live meeting onto it instead of floating a billboard over the table. */
export interface MeetingScreenHandle {
  /** Index into the meetingRooms array this screen belongs to. */
  index: number;
  mesh: any;
  material: any;
  /** Pixel size of the canvas we paint, matched to the screen's aspect. */
  px: { w: number; h: number };
}

export function buildMeetingRooms(
  scene: any,
  meetingRooms: Array<{ cx: number; cz: number; w: number; d: number }>,
  hallCenter?: { x: number; z: number },
): MeetingScreenHandle[] {
  const screens: MeetingScreenHandle[] = [];
  const names = ['MEETING ROOM A', 'MEETING ROOM B', 'MEETING ROOM C', 'MEETING ROOM D', 'WAR ROOM', 'STRATEGY'];

  const floorMat = plankFloorMaterial();
  // One material of each kind for every room: what is the same in all of them
  // can then be drawn together.
  const wallMat = new rt.THREE.MeshStandardMaterial({ color: WALL, roughness: 0.8, metalness: 0 });
  if (isTown) applyDaySurface(wallMat, 'plaster', WALL); else applyWorldTexture(wallMat, 'wall');
  const wallBright = new rt.THREE.MeshStandardMaterial({ color: WALL_BRIGHT, roughness: 0.7 });
  const tableMat = new rt.THREE.MeshStandardMaterial({ color: byLook(0x6b5746, 0x3a2818), roughness: 0.4, metalness: 0.05 });
  if (isTown) applyWorldTexture(tableMat, 'wood', { normalScale: 0.12 });
  const tLegMat = new rt.THREE.MeshStandardMaterial({ color: 0x2a1a0a });
  applyPBR(tLegMat, 'metal'); // table legs + chair leg posts — structural metal
  const chairMat = new rt.THREE.MeshStandardMaterial({ color: byLook(0x4f6a5c, 0x2a4060), roughness: 0.6 });
  applyPBR(chairMat, 'cloth'); // upholstered meeting chairs — soft cloth role
  const bezelMat = new rt.THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.4 });
  applyPBR(bezelMat, 'plastic'); // screen bezel — dark plastic casing
  const decorMat = furnishingMaterial();
  // Each room gets its own rug colour, so they can be told apart from above.
  const accents = ['#4a6fd8', '#2fae7a', '#c9843a', '#8a5cf0', '#c94f6a', '#3aa7c9'];
  for (let i = 0; i < meetingRooms.length; i++) {
    const { cx, cz, w, d } = meetingRooms[i];
    const roomName = names[i % names.length];

    // Find which of the 4 walls is closest to the hall center → put door there.
    // Walls: top (+Z), bottom (-Z), left (-X), right (+X)
    const hx = hallCenter?.x ?? cx;
    const hz = hallCenter?.z ?? (cz - 1);
    const wallCenters = [
      { id: 'top',    x: cx,         z: cz + d / 2, len: w, isX: true  },
      { id: 'bottom', x: cx,         z: cz - d / 2, len: w, isX: true  },
      { id: 'left',   x: cx - w / 2, z: cz,         len: d, isX: false },
      { id: 'right',  x: cx + w / 2, z: cz,         len: d, isX: false },
    ];
    let doorWall = wallCenters[1]; // default: bottom
    let minDist = Infinity;
    for (const wc of wallCenters) {
      const dist = (wc.x - hx) ** 2 + (wc.z - hz) ** 2;
      if (dist < minDist) { minDist = dist; doorWall = wc; }
    }

    // Floor
    const rf = new rt.THREE.Mesh(shadedFloor(w, d), floorMat);
    rf.rotation.x = -Math.PI / 2; rf.position.set(cx, 0.02, cz);
    rf.receiveShadow = true;
    scene.add(rf);

    // 4 walls — door on the wall closest to the hall
    const doorDW = 2.5;
    const mCol = new rt.THREE.Color(0x8899bb);
    for (const wc of wallCenters) {
      if (wc.id === doorWall.id) {
        addWallWithDoor(scene, wc.x, wc.z, wc.len, wc.isX, doorDW, wallMat, wallBright, mCol);
      } else {
        addWall(scene, wc.x, wc.z, wc.len, wc.isX, wallMat, wallBright);
      }
    }

    // ── Conference table (long oval/rectangular) ──
    const tableW = Math.min(w * 0.5, 6);
    const tableD = Math.min(d * 0.3, 3);
    // Conference table top — most prominent camera-facing solid → subtle
    // RoundedBox chamfer (radius 0.025 ≈ 30% of the 0.08 top thickness, the
    // smallest dim, segments=2) rounds the slab edge. Bevel only, no
    // vertexColors; sits on legs so no contact AO.
    const table = new rt.THREE.Mesh(new RoundedBoxGeometry(tableW, 0.08, tableD, 2, 0.025), tableMat);
    table.position.set(cx, 0.78, cz);
    table.castShadow = true;
    scene.add(table);
    if (isTown) scaleUV(table.geometry, 1, 2);
    // Table legs
    const tLegGeo = new rt.THREE.CylinderGeometry(0.06, 0.06, 0.75, 6);
    for (const [lx, lz] of [[-tableW/2+0.3, -tableD/2+0.2], [tableW/2-0.3, -tableD/2+0.2], [-tableW/2+0.3, tableD/2-0.2], [tableW/2-0.3, tableD/2-0.2]]) {
      const leg = new rt.THREE.Mesh(tLegGeo, tLegMat);
      leg.position.set(cx + lx, 0.375, cz + lz);
      scene.add(leg);
    }

    // ── Chairs around the table ──
    const numChairsSide = Math.max(2, Math.floor(tableW / 1.5));
    // Chairs along both long sides (by day they are wooden, and go with the furnishings below)
    if (!isTown) for (let ci = 0; ci < numChairsSide; ci++) {
      const chairX = cx - tableW / 2 + (tableW / (numChairsSide + 1)) * (ci + 1);
      for (const zSide of [-1, 1]) {
        const chairZ = cz + zSide * (tableD / 2 + 0.6);
        // Seat
        const seat = new rt.THREE.Mesh(new rt.THREE.BoxGeometry(0.5, 0.05, 0.5), chairMat);
        seat.position.set(chairX, 0.47, chairZ);
        scene.add(seat);
        // Back
        const back = new rt.THREE.Mesh(new rt.THREE.BoxGeometry(0.5, 0.45, 0.06), chairMat);
        back.position.set(chairX, 0.72, chairZ + zSide * 0.25);
        scene.add(back);
        // Leg post
        const cLeg = new rt.THREE.Mesh(new rt.THREE.CylinderGeometry(0.03, 0.03, 0.45, 6), tLegMat);
        cLeg.position.set(chairX, 0.225, chairZ);
        scene.add(cLeg);
      }
    }
    // Chairs at head/foot of table
    if (!isTown) for (const xSide of [-1, 1]) {
      const hx = cx + xSide * (tableW / 2 + 0.6);
      const seat = new rt.THREE.Mesh(new rt.THREE.BoxGeometry(0.5, 0.05, 0.5), chairMat);
      seat.position.set(hx, 0.47, cz);
      scene.add(seat);
      const back = new rt.THREE.Mesh(new rt.THREE.BoxGeometry(0.06, 0.45, 0.5), chairMat);
      back.position.set(hx + xSide * 0.25, 0.72, cz);
      scene.add(back);
    }

    // ── Large screen/TV on wall opposite the door ──
    const oppWall = wallCenters.find(wc => {
      if (doorWall.id === 'top') return wc.id === 'bottom';
      if (doorWall.id === 'bottom') return wc.id === 'top';
      if (doorWall.id === 'left') return wc.id === 'right';
      return wc.id === 'left';
    })!;
    // Bigger panel: it is the room's headline now, not decoration. Walls are
    // WALL_H (3.5) tall and the screen is centred at 2.05, so 2.1 of height
    // spans 1.0 → 3.1 and still clears the ceiling.
    const screenW2 = Math.min(oppWall.isX ? w * 0.62 : d * 0.62, 5.5);
    const screenH2 = 2.1;
    const screenMat = new rt.THREE.MeshStandardMaterial({
      color: 0x080810, emissive: new rt.THREE.Color(0x2255aa), emissiveIntensity: 0.2,
      roughness: 0.1,
    });
    applyPBR(screenMat, 'screen'); // wall display — emissive screen surface
    const screenGeo = oppWall.isX
      ? new rt.THREE.BoxGeometry(screenW2, screenH2, 0.06)
      : new rt.THREE.BoxGeometry(0.06, screenH2, screenW2);
    const screen = new rt.THREE.Mesh(screenGeo, screenMat);
    const sOff = WALL_T / 2 + 0.02;
    screen.position.set(
      oppWall.isX ? cx : oppWall.x + (oppWall.id === 'left' ? sOff : -sOff),
      2.05,
      oppWall.isX ? oppWall.z + (oppWall.id === 'bottom' ? sOff : -sOff) : cz,
    );
    scene.add(screen);
    screens.push({ index: i, mesh: screen, material: screenMat, px: { w: 512, h: 192 } });
    const bezelGeo = oppWall.isX
      ? new rt.THREE.BoxGeometry(screenW2 + 0.15, screenH2 + 0.12, 0.04)
      : new rt.THREE.BoxGeometry(0.04, screenH2 + 0.12, screenW2 + 0.15);
    const bezel = new rt.THREE.Mesh(bezelGeo, bezelMat);
    bezel.position.copy(screen.position);
    scene.add(bezel);

    // ── Rug, plants, a piece against the side wall and what lies on the table: one mesh ──
    const pieces = new RoomPieces();
    // The rug only under the table and its chairs: the wood shows round it.
    furnishRoom(pieces, w, d, doorWall.id as DoorDir, accents[i % accents.length], i,
      { w: Math.min(w - 2.4, tableW + 3.4), d: Math.min(d - 2.4, tableD + 3.6) });
    if (isTown) {
      const cushion = new rt.THREE.Color(accents[i % accents.length]).lerp(new rt.THREE.Color(0x8a6f4c), 0.45);
      for (let ci = 0; ci < numChairsSide; ci++) {
        const px = -tableW / 2 + (tableW / (numChairsSide + 1)) * (ci + 1);
        for (const s of [-1, 1]) woodenChair(pieces, px, s * (tableD / 2 + 0.6), s > 0 ? 0 : Math.PI, cushion);
      }
      for (const s of [-1, 1]) woodenChair(pieces, s * (tableW / 2 + 0.6), 0, s * Math.PI / 2, cushion);
    }
    const paper = new rt.THREE.Color(0xe9e6dd), slate = new rt.THREE.Color(0x1c1f27);
    const TOP = 0.825;
    for (let ci = 0; ci < numChairsSide; ci++) {
      const px = -tableW / 2 + (tableW / (numChairsSide + 1)) * (ci + 1);
      for (const zSide of [-1, 1]) {
        // A sheet at one seat, a closed laptop at the next.
        if ((ci + (zSide > 0 ? 1 : 0)) % 2 === 0) pieces.flat(paper, 0.3, 0.21, px, TOP, zSide * (tableD / 2 - 0.3));
        else pieces.box(slate, 0.36, 0.025, 0.25, px, TOP + 0.012, zSide * (tableD / 2 - 0.32));
      }
    }
    pieces.cyl(slate, 0.16, 0.19, 0.05, 12, 0, TOP + 0.025, 0); // conference speaker
    const furnishings = pieces.mesh(decorMat);
    furnishings.position.set(cx, 0, cz);
    scene.add(furnishings);

    // ── Room name sign (above the door wall) ──
    const signDiv = document.createElement('div');
    signDiv.textContent = roomName;
    signDiv.className = 'meeting-sign';
    signDiv.style.cssText = `font:700 10px 'Syne',sans-serif;color:#8899bb;letter-spacing:2px;
      text-shadow:0 0 8px #445588;background:rgba(0,0,8,0.7);padding:3px 12px;border-radius:2px;`;
    makeSignClickable(signDiv, { cx, cz, w, d, name: roomName });
    const lbl = new rt.CSS2DObject(signDiv);
    lbl.position.set(doorWall.x, WALL_H + 0.4, doorWall.z);
    scene.add(lbl);

    // Ceiling light — single moderate PointLight per meeting room (needed for table/chair shadowing)
    const roomLight = lamp(new rt.THREE.PointLight(0xffeedd, 1.2, Math.max(w, d) * 1.2));
    roomLight.position.set(cx, WALL_H - 0.3, cz);
    roomLight.decay = 2;
    roomLight.matrixAutoUpdate = false; roomLight.updateMatrix();
    scene.add(roomLight);
  }
  return screens;
}

// ── Live meeting on the wall display ──────────────────────────────────────
//
// The "meeting in progress" card used to be a CSS2D billboard floating over
// the table: it always faced the camera, ignored perspective, and sat exactly
// between an isometric viewer and the people it was describing. The room
// already has a display mounted on the inside face of the wall opposite the
// door, pointed at the table — so paint the meeting onto that instead. It
// scales, skews and occludes like the rest of the scene because it IS part of
// the scene.

function wrapLines(
  ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number,
): string[] {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const probe = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(probe).width <= maxW || !cur) {
      cur = probe;
    } else {
      lines.push(cur);
      cur = word;
      if (lines.length === maxLines) break;
    }
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length === maxLines && cur && lines[maxLines - 1] !== cur) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

export interface MeetingScreenContent {
  /** Meeting topic. Wrapped to two lines, ellipsised after that. */
  topic: string;
  /** Status line under the topic ("Turn 3 · Iris (round 1)", "pensando…"). */
  status?: string;
  /** Red header instead of blue — urgent meetings. */
  urgent?: boolean;
}

/** Paint a live meeting onto a room's wall display. */
export function paintMeetingScreen(
  handle: MeetingScreenHandle,
  content: MeetingScreenContent,
): void {
  const THREE = rt.THREE;
  const { w: W, h: H } = handle.px;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return;

  const accent = content.urgent ? "#ff4d6d" : "#ffd166";

  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, W, H);
  // Faint scanlines so it reads as a lit panel, not a printed sign.
  ctx.fillStyle = "rgba(255,255,255,0.028)";
  for (let y = 0; y < H; y += 4) ctx.fillRect(0, y, W, 1);

  // Header bar
  const headH = 40;
  ctx.fillStyle = content.urgent ? "rgba(255,77,109,0.16)" : "rgba(255,209,102,0.13)";
  ctx.fillRect(0, 0, W, headH);
  ctx.fillStyle = accent;
  ctx.fillRect(0, headH - 2, W, 2);
  ctx.beginPath();
  ctx.arc(26, headH / 2, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = "700 20px 'Fira Code', monospace";
  ctx.fillStyle = accent;
  ctx.textBaseline = "middle";
  ctx.fillText(content.urgent ? "REUNIÓN URGENTE" : "REUNIÓN EN CURSO", 44, headH / 2 + 1);

  // Topic
  ctx.font = "700 26px 'Manrope', sans-serif";
  ctx.fillStyle = "#eef2fb";
  const topicLines = wrapLines(ctx, content.topic || "", W - 48, 2);
  let y = headH + 34;
  for (const line of topicLines) { ctx.fillText(line, 24, y); y += 32; }

  // Status
  if (content.status) {
    ctx.font = "600 20px 'Fira Code', monospace";
    ctx.fillStyle = "#9fb0cc";
    const statusLine = wrapLines(ctx, content.status, W - 48, 1)[0] ?? "";
    ctx.fillText(statusLine, 24, H - 26);
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = handle.material;
  mat.map?.dispose?.();
  mat.emissiveMap?.dispose?.();
  mat.map = tex;
  mat.emissiveMap = tex;
  mat.emissive = new THREE.Color(0xffffff);
  mat.emissiveIntensity = 0.75;
  mat.color = new THREE.Color(0xffffff);
  mat.needsUpdate = true;
}

/** Put a screen back to its idle look after the meeting closes. */
export function clearMeetingScreen(handle: MeetingScreenHandle): void {
  const THREE = rt.THREE;
  const mat = handle.material;
  mat.map?.dispose?.();
  mat.emissiveMap?.dispose?.();
  mat.map = null;
  mat.emissiveMap = null;
  mat.color = new THREE.Color(0x080810);
  mat.emissive = new THREE.Color(0x2255aa);
  mat.emissiveIntensity = 0.2;
  mat.needsUpdate = true;
}
