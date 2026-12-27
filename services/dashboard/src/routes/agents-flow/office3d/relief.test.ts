import { expect, test } from 'bun:test';
import { heightFrom, normalPixels } from './relief.js';

const N = 16;
const at = (px: Uint8ClampedArray, x: number, y: number) => [...px.slice((y * N + x) * 4, (y * N + x) * 4 + 3)].map((v) => v - 127.5);

test('flat ground points straight up', () => {
  const [x, y, z] = at(normalPixels(new Float32Array(N * N).fill(0.4), N, 0.05, 1), 3, 3);
  expect(Math.abs(x)).toBeLessThan(1); expect(Math.abs(y)).toBeLessThan(1); expect(z).toBeGreaterThan(126);
});

test('a slope leans away from its high side, with v growing up the canvas', () => {
  const east = Float32Array.from({ length: N * N }, (_, i) => (i % N) / N);
  expect(at(normalPixels(east, N, 1, 1), 8, 8)[0]).toBeLessThan(-40); // higher to the right: leans left
  const south = Float32Array.from({ length: N * N }, (_, i) => Math.floor(i / N) / N);
  expect(at(normalPixels(south, N, 1, 1), 8, 8)[1]).toBeGreaterThan(40); // higher down the canvas: leans up
});

test('the edges carry on from the other side, so the relief tiles', () => {
  const wave = Float32Array.from({ length: N * N }, (_, i) => 0.5 + 0.5 * Math.sin(((i % N) / N) * Math.PI * 2));
  const rgba = new Uint8ClampedArray(N * N * 4);
  wave.forEach((v, i) => { rgba[i * 4] = v * 255; });
  const px = normalPixels(heightFrom(rgba, N), N, 0.2, 1);
  // Half a turn apart the slopes of a sine are opposite, at the edge as in the middle.
  expect(Math.abs(at(px, 0, 5)[0] + at(px, N / 2, 5)[0])).toBeLessThan(3);
});
