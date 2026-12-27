// office3d/relief.ts
// Relief for the painted surfaces. A surface draws its colour and its height
// in the same strokes, so a stone's shading always sits on that stone. The
// height becomes a normal map once, at load: per pixel it costs one more
// texture read, and no extra geometry or draw call.

/**
 * Normal map of a tiling height picture, as RGBA bytes in canvas order (row 0
 * is the top, v grows upwards). `height` is 0..1, `deep` metres from its lowest
 * to its highest point, `tile` metres across the whole picture.
 */
export function normalPixels(height: Float32Array, size: number, deep: number, tile: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  const k = (deep * size) / tile / 2, last = size - 1;
  for (let y = 0; y < size; y++) {
    const up = (y === 0 ? last : y - 1) * size, down = (y === last ? 0 : y + 1) * size, row = y * size;
    for (let x = 0; x < size; x++) {
      const nx = (height[row + (x === 0 ? last : x - 1)] - height[row + (x === last ? 0 : x + 1)]) * k;
      const ny = (height[down + x] - height[up + x]) * k;
      const s = 127.5 / Math.sqrt(nx * nx + ny * ny + 1), i = (row + x) * 4;
      out[i] = nx * s + 127.5; out[i + 1] = ny * s + 127.5; out[i + 2] = s + 127.5; out[i + 3] = 255;
    }
  }
  return out;
}

/** Heights 0..1 from the red of a drawn picture, smoothed so its 256 steps don't show as terraces. */
export function heightFrom(rgba: ArrayLike<number>, size: number): Float32Array {
  const last = size - 1;
  let from = new Float32Array(size * size), to = new Float32Array(size * size);
  for (let i = 0; i < from.length; i++) from[i] = rgba[i * 4] / 255;
  for (const step of [1, size]) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = y * size + x, at = step === 1 ? x : y;
      const a = at === 0 ? i + last * step : i - step, b = at === last ? i - last * step : i + step;
      to[i] = (from[a] + 2 * from[i] + from[b]) / 4;
    }
    [from, to] = [to, from];
  }
  return from;
}
