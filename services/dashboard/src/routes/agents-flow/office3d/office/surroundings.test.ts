import { describe, expect, it } from 'bun:test';
import { hiddenFrom, housePlan, pavementPlan, SIDES, siteGround, without, woodsPlan, type Block } from './surroundings.js';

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

  it('leaves the ground of other buildings free, on any side', () => {
    const plain = block(60, 50), S = plain.street;
    const sites = [
      { x: 0, z: S.z0 - 16, way: { x1: 0, z1: -50, x2: 0, z2: S.z0 } },
      { x: 0, z: S.z1 + 16, way: { x1: 20, z1: 50, x2: 20, z2: S.z1 } },
      { x: S.x0 - 26, z: 0, way: { x1: -60, z1: 0, x2: S.x0, z2: 0 } },
      { x: S.x1 + 26, z: 0, way: { x1: 60, z1: 0, x2: S.x1, z2: 0 } },
    ].map(({ x, z, way }) => ({
      extent: { minX: x - 26, maxX: x + 26, minZ: z - 16, maxZ: z + 16 },
      extraSegments: [{ ...way, width: 4, outdoor: true }, { x1: x, z1: z, x2: x + 5, z2: z, width: 4 }],
    }));
    for (const site of sites) {
      const { taken, ways } = siteGround([site]);
      expect(ways.length).toBe(1);
      const b: Block = { ...plain, taken, ways };
      const houses = SIDES.flatMap((s) => housePlan(b, s)), woods = SIDES.flatMap((s) => woodsPlan(b, s));
      for (const h of houses) expect(inside(h, taken[0], h.d / 2)).toBe(false);
      for (const t of woods) expect(inside(t, taken[0], 2)).toBe(false);
      expect(houses.length).toBeLessThan(SIDES.flatMap((s) => housePlan(plain, s)).length);
      expect(houses.length).toBeGreaterThan(10);
      const p = pavementPlan(b);
      for (const it of [...p.trees, ...p.lamps, ...p.benches]) expect(inside(it, ways[0], 1.5)).toBe(false);
    }
  });

  it('cuts a pavement where another building stands', () => {
    expect(without(0, 10, [])).toEqual([[0, 10]]);
    expect(without(0, 10, [[7, 12], [2, 4]])).toEqual([[0, 2], [4, 7]]);
    expect(without(0, 10, [[-1, 5], [3, 20]])).toEqual([]);
  });

  it('steps aside only for a camera looking in low from that side', () => {
    const b = block(60, 50);
    expect(hiddenFrom(b, 's', { x: 0, y: 10, z: 130 }, 25, 9.5)).toBe(true);
    expect(hiddenFrom(b, 'n', { x: 0, y: 10, z: 130 }, 25, 9.5)).toBe(false);
    expect(hiddenFrom(b, 's', { x: 0, y: 90, z: 130 }, 25, 9.5)).toBe(false);
    expect(hiddenFrom(b, 's', { x: 0, y: 10, z: 20 }, 25, 9.5)).toBe(false);
    expect(hiddenFrom(b, 's', { x: 0, y: 13, z: 90 }, 25, 9.5)).toBe(true); // over the roofs
  });
});
