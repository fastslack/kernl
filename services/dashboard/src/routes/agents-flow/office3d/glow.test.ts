import { expect, test } from 'bun:test';
import { addGlow, glowFrame } from './glow.js';

test('the picture covers the building and its margin', () => {
  const [x, z, sx, sz] = glowFrame({ minX: -50, maxX: 30, minZ: -20, maxZ: 40 }, 10);
  expect((-60 - x) * sx).toBeCloseTo(0);
  expect((40 - x) * sx).toBeCloseTo(1);
  expect((50 - z) * sz).toBeCloseTo(1);
});

test('no surface is touched unless the evening is on', () => {
  const shader = { uniforms: {}, fragmentShader: '#include <lights_fragment_begin>' };
  addGlow(shader, {});
  expect(shader).toEqual({ uniforms: {}, fragmentShader: '#include <lights_fragment_begin>' });
});
