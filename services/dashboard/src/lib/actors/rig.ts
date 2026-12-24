/**
 * The skeleton every actor shares: the city, the 3D Flow, any look. Metres,
 * y up, facing +z; the actor's left is +x. Arms rest a little away from the
 * body, but a zero pose hangs them straight down.
 */
export const JOINTS = ["hips", "chest", "head", "armL", "foreL", "handL", "armR", "foreR", "handR", "thighL", "shinL", "footL", "thighR", "shinR", "footR"] as const;
export type Joint = (typeof JOINTS)[number];
export const J = Object.fromEntries(JOINTS.map((n, i) => [n, i])) as Record<Joint, number>;
export const PARENT = [-1, 0, 1, 1, 3, 4, 1, 6, 7, 0, 9, 10, 0, 12, 13];
export type V3 = [number, number, number];

/** Proportions. 1 is an average adult of 1.78 m. */
export interface Build { shoulders: number; hips: number; arms: number; legs: number; head: number; bulk: number }
export const BUILD: Build = { shoulders: 1, hips: 1, arms: 1, legs: 1, head: 1, bulk: 1 };

/** How far the arms stand away from the body while the figure is sculpted. */
export const SPREAD = 0.62;
export interface Rig { build: Build; at: V3[]; offset: V3[]; tilt: number[] }

export function rig(b: Build): Rig {
  const L = b.legs, A = b.arms, sx = 0.17 * b.shoulders, hx = 0.092 * b.hips, hip = 0.94 * L, s = Math.sin(SPREAD), c = Math.cos(SPREAD);
  const at: V3[] = [];
  const hips: V3 = [0, hip + 0.03, 0], chest: V3 = [0, hip + 0.2, -0.005], head: V3 = [0, hip + 0.55, -0.004];
  const sho = hip + 0.482, el = 0.285 * A, fo = 0.25 * A;
  at[J.hips] = hips; at[J.chest] = chest; at[J.head] = head;
  for (const [q, a, f, h, t, sh, ft] of [[1, J.armL, J.foreL, J.handL, J.thighL, J.shinL, J.footL], [-1, J.armR, J.foreR, J.handR, J.thighR, J.shinR, J.footR]] as const) {
    at[a] = [q * sx, sho, -0.012]; at[f] = [q * (sx + s * el), sho - c * el, -0.012]; at[h] = [q * (sx + s * (el + fo)), sho - c * (el + fo), -0.012];
    at[t] = [q * hx, hip, 0]; at[sh] = [q * hx * 1.04, hip - 0.43 * L, 0.004]; at[ft] = [q * hx * 1.08, 0.085, -0.012];
  }
  const tilt = JOINTS.map((n) => (/^(arm|fore|hand)/.test(n) ? (n.endsWith("L") ? SPREAD : -SPREAD) : 0));
  // Offsets are given in the parent's own frame, which hangs straight down.
  const offset = at.map((p, i): V3 => {
    const k = PARENT[i]!; if (k < 0) return p; const d: V3 = [p[0] - at[k]![0], p[1] - at[k]![1], p[2] - at[k]![2]], r = -tilt[k]!;
    return [d[0] * Math.cos(r) - d[1] * Math.sin(r), d[0] * Math.sin(r) + d[1] * Math.cos(r), d[2]];
  });
  return { build: b, at, offset, tilt };
}

/**
 * Pose → matrices. `pose` holds an x, y, z turn per joint and then the lift of
 * the hips (y) and their push (z). Writes three rows per joint (affine, row
 * major) that take a sculpted point straight to its place in the actor.
 */
export const POSE = JOINTS.length * 3 + 2;
const W = new Float64Array(JOINTS.length * 12);
/** Where joint `j` ended up in the last `skeleton` call: three affine rows, its origin in the last column. */
export const jointRows = (j: number): Float64Array => W.subarray(j * 12, j * 12 + 12);
export function skeleton(r: Rig, pose: ArrayLike<number>, out: Float32Array, o: number, x: number, y: number, z: number, dir: number, scale: number): void {
  const cd = Math.cos(dir) * scale, sd = Math.sin(dir) * scale;
  for (let j = 0; j < JOINTS.length; j++) {
    const ax = pose[j * 3]!, ay = pose[j * 3 + 1]!, az = pose[j * 3 + 2]!, p = PARENT[j]!, q = p * 12, w = j * 12, f = r.offset[j]!;
    const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay), cz = Math.cos(az), sz = Math.sin(az);
    // Ry · Rx · Rz: swing first, then turn, so a raised arm twists naturally.
    const m0 = cy * cz + sy * sx * sz, m1 = -cy * sz + sy * sx * cz, m2 = sy * cx, m3 = cx * sz, m4 = cx * cz, m5 = -sx, m6 = -sy * cz + cy * sx * sz, m7 = sy * sz + cy * sx * cz, m8 = cy * cx;
    if (p < 0) {
      const tx = f[0], ty = f[1] + pose[POSE - 2]!, tz = f[2] + pose[POSE - 1]!;
      const row = (k: number, a: number, b: number, c: number, t: number) => { W[w + k] = a * m0 + b * m3 + c * m6; W[w + k + 1] = a * m1 + b * m4 + c * m7; W[w + k + 2] = a * m2 + b * m5 + c * m8; W[w + k + 3] = a * tx + b * ty + c * tz + t; };
      row(0, cd, 0, sd, x); row(4, 0, scale, 0, y); row(8, -sd, 0, cd, z);
    } else for (let k = 0; k < 12; k += 4) {
      const a = W[q + k]!, b = W[q + k + 1]!, c = W[q + k + 2]!;
      W[w + k] = a * m0 + b * m3 + c * m6; W[w + k + 1] = a * m1 + b * m4 + c * m7; W[w + k + 2] = a * m2 + b * m5 + c * m8; W[w + k + 3] = a * f[0] + b * f[1] + c * f[2] + W[q + k + 3]!;
    }
    // Take away the sculpting stance: un-tilt around the joint.
    const t = -r.tilt[j]!, c = Math.cos(t), s = Math.sin(t), g = r.at[j]!, ix = -(c * g[0] - s * g[1]), iy = -(s * g[0] + c * g[1]);
    for (let k = 0; k < 12; k += 4) {
      const a = W[w + k]!, b = W[w + k + 1]!, d = W[w + k + 2]!, e = o + w + k;
      out[e] = a * c + b * s; out[e + 1] = -a * s + b * c; out[e + 2] = d; out[e + 3] = a * ix + b * iy - d * g[2] + W[w + k + 3]!;
    }
  }
}
