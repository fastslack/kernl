import { describe, expect, it } from 'bun:test';
import { TINT, drawQuarter, hashId, layoutRugs, paintRugs, type RugOrder } from './rugs.js';
import { setRuntime } from '../runtime.js';

const THREE = require('three');
const office = (i: number, w = 10, d = 8): RugOrder => ({ id: `office-${i}`, w, d, color: '#6366f1' });

describe('layoutRugs', () => {
  for (const n of [0, 1, 6, 30, 120]) it(`finds room for ${n} rugs, none over another or over the plain corner`, () => {
    const orders = Array.from({ length: n }, (_, i) => office(i, 6 + (i % 5) * 4, 5 + (i % 3) * 5));
    const { size, cells } = layoutRugs(orders);
    expect(size).toBeLessThanOrEqual(2048);
    expect(cells.size).toBe(n);
    const all = [{ x: 0, y: 0, w: 16, d: 16 }, ...cells.values()];
    all.forEach((a, i) => {
      expect(a.x + a.w).toBeLessThanOrEqual(size); expect(a.y + a.d).toBeLessThanOrEqual(size);
      for (const b of all.slice(i + 1)) {
        expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.d <= b.y || b.y + b.d <= a.y).toBe(true);
      }
    });
  });
  it('keeps the picture small for a few offices', () => expect(layoutRugs([0, 1, 2, 3, 4, 5].map((i) => office(i))).size).toBeLessThanOrEqual(1024));
});

describe('the drawing', () => {
  it('is the same every time, and differs from office to office', () => {
    const draw = (id: string) => drawQuarter(280, 224, hashId(id), 28).dyes.join('');
    expect(draw('a')).toBe(draw('a'));
    expect(new Set(Array.from({ length: 12 }, (_, i) => draw(`office-${i}`))).size).toBeGreaterThan(6);
  });
  it('holds for any size, down to a doormat', () => {
    for (const [w, d] of [[8, 8], [9, 40], [31, 30], [605, 521]]) for (let seed = 0; seed < 48; seed++) {
      const q = drawQuarter(w, d, seed | ((seed % 3) << 4) | ((seed % 2) << 8), 28);
      expect(q.dyes).toHaveLength(Math.ceil(w / 2) * Math.ceil(d / 2));
      expect(Math.max(...q.dyes)).toBeLessThanOrEqual(TINT);
    }
  });
  it('is painted in place, the plain corner left white', () => {
    setRuntime(THREE);
    const orders = [office(1)], { size, cells } = layoutRugs(orders), px = paintRugs(orders, size, cells), c = cells.get('office-1')!;
    expect([...px.slice(0, 3)]).toEqual([255, 255, 255]);
    const rim = (x: number, y: number) => [...px.slice((y * size + x) * 4, (y * size + x) * 4 + 3)];
    expect(rim(c.x, c.y)).not.toEqual([255, 255, 255]);
    expect(rim(c.x, c.y)).toEqual(rim(c.x + c.w - 1, c.y + c.d - 1));
  });
});
