import { expect, test } from 'bun:test';
import { isSoftwareRenderer } from './scene.js';
import { realismPart, setSoftwareRendering } from './realism.js';

test('only known software renderers select the lighter office', () => {
  for (const [name, software] of [
    ['ANGLE (Google, Vulkan SwiftShader Device (Subzero))', true],
    ['llvmpipe (LLVM 18)', true],
    ['ANGLE (NVIDIA GeForce)', false],
    ['WebKit WebGL', false],
  ] as const) {
    const gl = { getExtension: () => null, getParameter: () => name };
    expect(isSoftwareRenderer(gl as unknown as WebGLRenderingContext)).toBe(software);
  }
  expect(isSoftwareRenderer({} as WebGLRenderingContext)).toBe(false);
});

test('software uses baked lighting and procedural textures without hiding models', () => {
  try {
    setSoftwareRendering(true);
    expect(realismPart('env')).toBe(false);
    expect(realismPart('tex')).toBe(false);
    expect(realismPart('models')).toBe(true);
  } finally {
    setSoftwareRendering(false);
  }
  expect(realismPart('tex')).toBe(true);
  expect(realismPart('env')).toBe(true);
});
