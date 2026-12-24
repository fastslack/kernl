import { describe, expect, it } from 'bun:test';
import { hiddenFrom, housePlan, pavementPlan, SIDES, woodsPlan, type Block } from './surroundings.js';

const rect = (x: number, z: number) => ({ x0: -x, z0: -z, x1: x, z1: z });
const block = (x: number, z: number): Block => ({
  inner: rect(x, z), pavement: rect(x + 5.5, z + 5.5), pavementY: -0.7, street: rect(x + 17.5, z + 17.5), streetY: -0.9,
  entrance: { x: 0, half: 5 },
});
const inside = (p: { x: number; z: number }, r: { x0: number; z0: number; x1: number; z1: number }, by = 0) =>
  p.x > r.x0 - by && p.x < r.x1 + by && p.z > r.z0 - by && p.z < r.z1 + by;

describe('surroundings', () => {
  for (const b of [block(20, 20), block(75, 60)]) {
    it(`keeps a ${b.inner.x1 * 2} m block walkable`, () => {
      const { trees, lamps, benches } = pavementPlan(b);
      expect(trees.length).toBeGreaterThan(4);
      for (const p of [...trees, ...lamps, ...benches]) {
        expect(inside(p, b.pavement)).toBe(true);
        expect(inside(p, b.inner)).toBe(false);
        if (p.z > b.inner.z1) expect(Math.abs(p.x)).toBeGreaterThan(b.entrance.half + 1);
      }
    });
    it(`leaves the streets of a ${b.inner.x1 * 2} m block and the road out of town clear`, () => {
      for (const s of SIDES) {
        for (const h of housePlan(b, s)) expect(inside(h, b.street, h.d / 2)).toBe(false);
        for (const t of woodsPlan(b, s)) {
          expect(inside(t, b.street, 2)).toBe(false);
          expect(t.z > b.pavement.z1 - 2 && t.z < b.street.z1 + 2).toBe(false);
        }
      }
    });
  }

  it('steps aside only for a camera looking in low from that side', () => {
    const b = block(60, 50);
    expect(hiddenFrom(b, 's', { x: 0, y: 10, z: 130 }, 25, 9.5)).toBe(true);
    expect(hiddenFrom(b, 'n', { x: 0, y: 10, z: 130 }, 25, 9.5)).toBe(false);
    expect(hiddenFrom(b, 's', { x: 0, y: 90, z: 130 }, 25, 9.5)).toBe(false);
    expect(hiddenFrom(b, 's', { x: 0, y: 10, z: 20 }, 25, 9.5)).toBe(false);
    expect(hiddenFrom(b, 's', { x: 0, y: 13, z: 90 }, 25, 9.5)).toBe(true); // over the roofs
  });
});
