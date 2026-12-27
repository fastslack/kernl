import type { RoomInfo } from './types.js';
import type { WorldAgent, PendingQuestion } from '../world-types.js';
import { canvasPanel, fitText, tagProp } from './wall-screen.js';
import { rt } from './runtime.js';
import { RoomPieces } from './office/room-decor.js';

export function roomAt(rooms: Map<string, RoomInfo>, x: number, z: number, distance: number) {
  for (const [id, room] of rooms) {
    if (distance <= Math.max(24, 2.1 * Math.max(room.w, room.d)) &&
      Math.abs(x - room.cx) <= room.w / 2 && Math.abs(z - room.cz) <= room.d / 2) return id;
  }
  return '';
}

export function deskState(agent: WorldAgent, running: Set<string>, questions: PendingQuestion[]) {
  if (questions.some(q => q.from_agent_id === agent.id)) return 'question';
  if (agent.auto_paused_at) return 'blocked';
  if (running.has(agent.id)) return 'running';
  return agent.active ? 'ready' : 'off';
}

export interface Metrics { title: string; values: { label: string; count: number; color: string }[] }

// A single canvas for the wall and one instanced height chart for the table.
export function workstation(scene: any, room: RoomInfo, open: () => void, tip: string) {
  const T = rt.THREE;
  const group = new T.Group();
  const side = room.doorDir === 'bottom';
  const width = Math.min(5.2, (side ? room.d : room.w) * 0.48);
  group.rotation.y = side ? Math.PI / 2 : 0;
  const offset = Math.max(0, ((side ? room.d : room.w) - width) / 2 - 2.4);
  group.position.set(room.cx - (side ? room.w / 2 - 0.29 : offset), 0, room.cz - (side ? offset : room.d / 2 - 0.29));
  const pieces = new RoomPieces();
  const graphite = new T.Color(0x182534), metal = new T.Color(0x63788a), light = new T.Color(0x54e0bb);
  const h = width * 0.39;
  pieces.box(graphite, width + 0.22, h + 0.22, 0.12, 0, 2.32, 0);
  pieces.box(light, width, 0.035, 0.08, 0, 2.32 - h / 2 - 0.06, 0.08);
  for (const x of [-1, 1]) {
    pieces.box(metal, 0.12, 0.93, 0.78, x * width * 0.31, 0.48, 0.78);
    for (let i = 0; i < 4; i++) pieces.box(metal, 0.055, h, 0.11, x * (width / 2 + 0.24 + i * 0.12), 2.32, 0);
  }
  pieces.box(graphite, width * 0.8, 0.14, 1.15, 0, 1, 0.78);
  pieces.box(light, width * 0.76, 0.035, 0.04, 0, 1, 1.37);
  const chassis = pieces.mesh(new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 }));
  const panel = canvasPanel(width, h, 1024, 400);
  panel.mesh.position.set(0, 2.32, 0.07);
  const table = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial({ toneMapped: false }), 32);
  table.frustumCulled = false;
  table.count = 0;
  for (const mesh of [chassis, panel.mesh, table]) {
    tagProp(mesh, { click: open, tip: () => tip });
    group.add(mesh);
  }
  scene.add(group);
  let previous = '';
  return {
    group,
    paint(metrics: Metrics, lanes: { color: string; count: number }[]) {
      const g = panel.g;
      const key = JSON.stringify([metrics, lanes]);
      if (!g || previous === key) return;
      previous = key;
      g.fillStyle = '#0a1521'; g.fillRect(0, 0, 1024, 400);
      g.fillStyle = '#ebf6ff'; g.font = '600 52px sans-serif';
      g.fillText(fitText(g, metrics.title, 930), 42, 78);
      const step = 960 / metrics.values.length;
      metrics.values.forEach(({ label, count, color }, i) => {
        const x = 40 + i * step;
        g.fillStyle = color; g.fillRect(x, 122, step - 22, 8);
        g.font = 'bold 114px sans-serif'; g.fillText(String(count), x, 270, step - 24);
        g.fillStyle = '#cfdeec'; g.font = '500 40px sans-serif'; g.fillText(label, x, 344, step - 16);
      });
      const columns = lanes.slice(0, 32);
      const pitch = width * 0.71 / columns.length;
      const max = Math.log1p(Math.max(1, ...columns.map(l => l.count)));
      const matrix = new T.Matrix4();
      table.count = columns.length;
      columns.forEach((lane, i) => {
        const height = 0.04 + 0.48 * Math.log1p(lane.count) / max;
        matrix.makeScale(pitch * 0.78, height, 0.45);
        matrix.setPosition((i - (columns.length - 1) / 2) * pitch, 1.08 + height / 2, 0.85);
        table.setMatrixAt(i, matrix);
        table.setColorAt(i, new T.Color(lane.count ? lane.color : '#293c54'));
      });
      table.instanceMatrix.needsUpdate = true;
      if (table.instanceColor) table.instanceColor.needsUpdate = true;
      table.computeBoundingSphere();
      panel.refresh();
    },
    dispose() {
      group.removeFromParent();
      for (const mesh of group.children) mesh.geometry.dispose();
      table.dispose();
      table.material.dispose();
      chassis.material.dispose();
      panel.mat.map.dispose();
      panel.mat.dispose();
    }
  };
}

// Recolour only the flat rug faces in the merged furnishings. Keep the
// original vertex colours for a lossless switch back to the standard view.
export function styleRooms(root: any, preview: boolean, lots: boolean) {
  root.traverse((o: any) => {
    if (o.userData.lotMarkers && o.isMesh) o.visible = !preview || lots;
    if (!o.userData.officeRug || !!o.userData.originalRug === preview) return;
    const { position, color, uv } = o.geometry.attributes, plain = o.userData.rugPlain;
    if (preview) {
      o.userData.originalRug = color.array.slice();
      if (plain) o.userData.originalRugUv = uv.array.slice();
      const slate = new rt.THREE.Color(0x394955);
      for (let i = 0; i < position.count; i++) {
        if (Math.abs(position.getY(i) - 0.03) > 0.0001) continue;
        // An office's own rug is a picture: show the plain wool of its colour instead.
        const c = plain ? new rt.THREE.Color(plain.color) : new rt.THREE.Color().fromBufferAttribute(color, i);
        c.lerp(slate, 0.87);
        color.setXYZ(i, c.r, c.g, c.b);
        if (plain) uv.setXY(i, plain.u, plain.v);
      }
    } else {
      color.array.set(o.userData.originalRug);
      delete o.userData.originalRug;
      if (plain) { uv.array.set(o.userData.originalRugUv); delete o.userData.originalRugUv; }
    }
    if (plain) uv.needsUpdate = true;
    color.needsUpdate = true;
  });
}
