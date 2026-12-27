import { expect, test } from 'bun:test';
import { fade, RugWear } from './rug-wear.js';

const DAY = 86_400_000;
const rooms = [{ id: 'a', cx: 20, cz: -5, w: 10, d: 8 }, { id: 'b', cx: 40, cz: -5, w: 10, d: 8 }];
function world(kept: Record<string, string> = {}, now = 0) {
  const cells = new Map([['a', { x: 20, y: 4, w: 280, d: 224 }], ['b', { x: 308, y: 4, w: 280, d: 224 }]]);
  const wear: any = { image: { data: new Uint8Array(256 * 256) }, needsUpdate: false };
  const store = { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v; } };
  const w = new RugWear(rooms, { size: 1024, cells, wear }, store, () => now);
  const sum = (x0: number, x1: number) => { let s = 0; for (let y = 0; y < 256; y++) for (let x = x0; x < x1; x++) s += wear.image.data[y * 256 + x]; return s; };
  return { w, wear, kept, a: () => sum(0, 76), b: () => sum(77, 256) };
}
const walk = (w: RugWear, times: number) => { for (let i = 0; i < times; i++) for (let x = 16; x < 24; x += 0.1) w.step(x, -5, 0.02); };

test('a rug wears where people walk, and only there', () => {
  const { w, wear, a, b } = world();
  walk(w, 40); w.tick(5);
  expect(a()).toBeGreaterThan(0); expect(b()).toBe(0);
  const row = Math.round((4 + 112) / 4), centre = Math.round((20 + 140) / 4);
  expect(wear.image.data[row * 256 + centre]).toBeGreaterThan(40);
  expect(wear.image.data[(row + 12) * 256 + centre]).toBe(0);
});

test('nothing is uploaded while nobody walks, nor every frame while somebody does', () => {
  const { w, wear } = world();
  wear.needsUpdate = false;
  for (let i = 0; i < 600; i++) w.tick(1 / 60);
  expect(wear.needsUpdate).toBe(false);
  w.step(20, -5, 0.016); w.tick(1 / 60);
  expect(wear.needsUpdate).toBe(false);
  w.tick(4);
  expect(wear.needsUpdate).toBe(true);
});

test('steps outside every rug leave no trace', () => {
  const { w, a, b } = world();
  for (let i = 0; i < 100; i++) w.step(30, 30, 0.1);
  w.tick(10);
  expect(a() + b()).toBe(0);
});

test('it is there the next day and fades without steps', () => {
  const first = world(); walk(first.w, 40); first.w.save();
  const same = world(first.kept, DAY).a(), later = world(first.kept, 60 * DAY).a();
  expect(same).toBeGreaterThan(0);
  expect(later).toBeLessThan(same * 0.25);
  expect(fade(21)).toBeCloseTo(0.5);
});

test('unreadable storage means a new rug', () => {
  expect(world({ 'agentworld:rugwear:a': '{"at":0,"worn":"@@"}' }).a()).toBe(0);
});
