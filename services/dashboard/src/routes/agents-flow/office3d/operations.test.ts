import { expect, test } from 'bun:test';
import { roomAt, deskState, styleRooms } from './operations.js';
import { setRuntime } from './runtime.js';
import type { WorldAgent, PendingQuestion } from '../world-types.js';
const THREE = require('three');

test('overview, corridors and empty lots do not open the room console', () => {
  const rooms = new Map([['A', { cx: 30, cz: 2, w: 16, d: 14, color: '#fff', name: 'A', doorZ: 9, side: 1 as const }]]);
  expect(roomAt(rooms, 30, 2, 100)).toBe('');
  expect(roomAt(rooms, 29, 6, 26)).toBe('A');
  expect(roomAt(rooms, 30, 10, 22)).toBe('');
  expect(roomAt(rooms, 48, 2, 12)).toBe('');
});

test('enabled desks stay quiet until a run, a pause or a question', () => {
  const agent = { id: 'A', active: 1 } as WorldAgent;
  const running = new Set<string>();
  expect(deskState(agent, running, [])).toBe('ready');
  expect(deskState({ ...agent, active: 0 }, running, [])).toBe('off');
  expect(deskState({ ...agent, auto_paused_at: '2026-01-01' }, running, [])).toBe('blocked');
  running.add('A');
  expect(deskState(agent, running, [])).toBe('running');
  expect(deskState(agent, running, [{ from_agent_id: 'A' } as PendingQuestion])).toBe('question');
});

test('switching back restores the original rug, trim and building lots', () => {
  setRuntime(THREE);
  const root = new THREE.Group();
  const lots = new THREE.Mesh();
  lots.userData.lotMarkers = true;
  const rug = new THREE.Mesh(new THREE.BufferGeometry());
  rug.userData.officeRug = true;
  rug.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.03, 0, 0, 1, 0], 3));
  const colors = new THREE.Float32BufferAttribute([0, 1, 0, 1, 0, 0], 3);
  rug.geometry.setAttribute('color', colors);
  root.add(lots, rug);
  const original = colors.array.slice();
  styleRooms(root, true, false);
  expect(lots.visible).toBe(false);
  expect(colors.array[1]).toBeLessThan(1);
  expect(colors.array[3]).toBe(1);
  styleRooms(root, true, true);
  expect(lots.visible).toBe(true);
  styleRooms(root, false, false);
  expect(colors.array).toEqual(original);
});

test('an office with a rug of its own shows plain wool in the preview, and gets its rug back', () => {
  setRuntime(THREE);
  const rug = new THREE.Mesh(new THREE.BufferGeometry()), g = rug.geometry;
  rug.userData.officeRug = true;
  rug.userData.rugPlain = { u: 0.25, v: 0.25, color: '#ff0000' };
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.03, 0, 0, 1, 0], 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0.75, 0.5, 0.125, 0.125], 2));
  styleRooms(rug, true, false);
  expect([...g.attributes.uv.array]).toEqual([0.25, 0.25, 0.125, 0.125]);
  expect(g.attributes.color.array[0]).toBeLessThan(0.5);
  styleRooms(rug, false, false);
  expect([...g.attributes.uv.array]).toEqual([0.75, 0.5, 0.125, 0.125]);
  expect([...g.attributes.color.array]).toEqual([1, 1, 1, 1, 1, 1]);
});
