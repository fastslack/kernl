/** What an actor does with their body. Every move is a full pose, so any two can be blended. */
import { J, JOINTS, POSE } from "./rig.js";

export type Move = "idle" | "walk" | "run" | "sit" | "type" | "talk" | "listen" | "stretch" | "wave" | "clap" | "dance" | "stroll" | "carry" | "hammer" | "hear" | "meet";
/** Moves made on a chair. */
export const SEATED: ReadonlySet<Move> = new Set<Move>(["sit", "type", "stretch", "hear", "meet"]);
export type Pose = Float32Array;
export const newPose = (): Pose => new Float32Array(POSE);
const BRISK = newPose();
const set = (p: Pose, j: number, x: number, y = 0, z = 0) => { p[j * 3] = x; p[j * 3 + 1] = y; p[j * 3 + 2] = z; };
const { sin, cos, max, abs, PI } = Math;
const ease = (v: number) => { const k = v < 0 ? 0 : v > 1 ? 1 : v; return k * k * (3 - 2 * k); };

/** `t` seconds, `phase` the step cycle in radians, `seed` keeps people out of step. */
export function pose(out: Pose, move: Move, t: number, phase = 0, seed = 0): Pose {
  out.fill(0);
  const breath = sin(t * 1.7 + seed), slow = sin(t * 0.43 + seed * 2.1), look = sin(t * 0.31 + seed * 1.3) * max(0, sin(t * 0.17 + seed)) * 0.55;
  const arms = (s: number, x: number, y: number, z: number, e: number, w = 0) => { const L = s > 0; set(out, L ? J.armL : J.armR, x, y * s, z * s); set(out, L ? J.foreL : J.foreR, -e); set(out, L ? J.handL : J.handR, w, 0, 0); };
  const LIFT = JOINTS.length * 3, PUSH = LIFT + 1;
  const stand = () => {
    // Weight on one leg, and it changes over time.
    const side = Math.tanh(slow * 3), k = side * 0.045;
    set(out, J.hips, 0, k * 0.8, k); set(out, J.chest, 0.02 + breath * 0.008, -k * 0.6, -k * 1.5); set(out, J.head, 0.03 - breath * 0.006, look, k * 0.4);
    set(out, J.thighL, -0.03 - max(0, -side) * 0.13, 0.12, 0.035 - k); set(out, J.shinL, max(0, -side) * 0.24); set(out, J.footL, -max(0, -side) * 0.1);
    set(out, J.thighR, -0.03 - max(0, side) * 0.13, -0.12, -0.035 - k); set(out, J.shinR, max(0, side) * 0.24); set(out, J.footR, -max(0, side) * 0.1);
    arms(1, 0.03 + breath * 0.012, 0.1, 0.13, 0.2 + breath * 0.02); arms(-1, 0.02 + breath * 0.012, 0.1, 0.13, 0.24 + breath * 0.02); out[LIFT] = -0.006;
  };
  const seat = () => {
    set(out, J.hips, 0.02, 0, 0); set(out, J.chest, 0.06 + breath * 0.01, 0, 0); set(out, J.head, 0.02, look * 0.8, 0);
    set(out, J.thighL, -1.5, 0.09, 0); set(out, J.shinL, 1.42); set(out, J.footL, 0.06); set(out, J.thighR, -1.46, -0.09, 0); set(out, J.shinR, 1.5); set(out, J.footR, -0.05);
  };
  switch (move) {
    case "walk": case "run": {
      const run = move === "run", a = phase, amp = run ? 0.78 : 0.44;
      const leg = (s: number, f: number) => {
        // Forward swing with the knee folded, then a long straight push back.
        const sw = sin(f), up = max(0, cos(f)), L = s > 0;
        set(out, L ? J.thighL : J.thighR, -sw * amp - (run ? 0.22 : 0.06) - up * (run ? 0.3 : 0.1), s * 0.05, s * 0.015);
        const knee = up ** 1.3 * (run ? 1.55 : 0.95) + (run ? 0.3 : 0.1) + max(0, -sw) * (run ? 0.35 : 0.12);
        set(out, L ? J.shinL : J.shinR, knee); set(out, L ? J.footL : J.footR, (sw > 0 ? -0.18 * sw : -0.42 * sw) - up * 0.12);
      };
      leg(1, a); leg(-1, a + PI);
      const sw = sin(a);
      set(out, J.hips, run ? 0.1 : 0.02, sw * (run ? 0.16 : 0.1), cos(a) * 0.035); set(out, J.chest, run ? 0.13 : 0.035, -sw * (run ? 0.3 : 0.19), -cos(a) * 0.04); set(out, J.head, run ? -0.14 : -0.01, sw * (run ? 0.14 : 0.09) + (run ? 0 : look * 0.5), 0);
      arms(1, sw * (run ? 0.85 : 0.42) + 0.04, 0.05, run ? 0.16 : 0.1, run ? 1.5 : 0.28 + max(0, -sw) * 0.3); arms(-1, -sw * (run ? 0.85 : 0.42) + 0.04, 0.05, run ? 0.16 : 0.1, run ? 1.5 : 0.28 + max(0, sw) * 0.3);
      out[LIFT] = run ? -0.035 + abs(cos(a)) * 0.07 : -0.022 + abs(cos(a)) * 0.024; break;
    }
    // At a desk or a table: the forearms rest on it.
    case "sit": seat(); arms(1, -0.76, -0.1, 0.1, 0.56); arms(-1, -0.72, -0.22, 0.1, 0.62); break;
    case "type": {
      seat(); set(out, J.chest, 0.1 + breath * 0.01, 0, 0); set(out, J.head, 0.13 + sin(t * 0.6 + seed) * 0.05, sin(t * 0.37 + seed) * 0.22, 0);
      const k = t * 13 + seed; arms(1, -0.84, -0.1, 0.06, 0.52, sin(k) * 0.13 - 0.05); arms(-1, -0.84 + sin(t * 0.8) * 0.03, -0.1, 0.06, 0.52, sin(k * 1.13 + 2) * 0.13 - 0.05); break;
    }
    // Attentive to someone standing by the chair: hands down, eyes up, a nod now and then.
    case "hear": seat(); set(out, J.chest, 0.01, 0, 0); set(out, J.head, -0.2 + max(0, sin(t * 2.8 + seed)) * 0.1, 0, 0.04); arms(1, -0.76, -0.1, 0.1, 0.56); arms(-1, -0.72, -0.2, 0.1, 0.6); break;
    // Around a table people take turns: the hands speak for a while, then rest.
    case "meet": {
      seat(); const on = ease(sin(t * 0.55 + seed * 2.3) * 3 - 0.6), a = sin(t * 2.4 + seed), b = sin(t * 3.6 + seed * 1.7);
      set(out, J.chest, 0.1 - on * 0.05, on * a * 0.06, 0); set(out, J.head, 0.04 + b * 0.05 * on + max(0, sin(t * 2.2 + seed)) * 0.07 * (1 - on), look * 0.9 + a * 0.08 * on, 0.02);
      arms(1, -0.55 + on * b * 0.1, -0.05, 0.12, 0.85 + on * (0.35 - a * 0.2)); arms(-1, -0.55 - on * (0.12 + a * 0.12), -0.05 + on * 0.25, 0.12, 0.85 + on * (0.45 + b * 0.25), on * b * 0.2); break;
    }
    // An office errand: quicker than a walk, not yet a run.
    case "stroll": pose(BRISK, "run", t, phase, seed); pose(out, "walk", t, phase, seed); blend(out, BRISK, 0.34); break;
    case "carry": pose(out, "stroll", t, phase, seed); set(out, J.chest, -0.04, out[J.chest * 3 + 1]! * 0.4, 0); arms(1, -0.62, -0.12, 0.04, 0.95); arms(-1, -0.62, -0.12, 0.04, 0.95); break;
    // `phase` is how high the hammer is, 0 at the blow.
    case "hammer": stand(); set(out, J.thighL, -0.3, 0.12, 0.03); set(out, J.shinL, 0.36); set(out, J.thighR, 0.14, -0.12, -0.03); set(out, J.shinR, 0.14); set(out, J.chest, 0.14 - phase * 0.12, -0.12 - phase * 0.2, 0); set(out, J.head, 0.12 - phase * 0.1, 0.14, 0); arms(1, -0.95, -0.1, 0.05, 0.7); arms(-1, -1.0 - phase * 1.35, 0.05, 0.1, 0.45 + phase * 1.15, -0.2 + phase * 0.35); out[LIFT] = -0.03; break;
    case "stretch": seat(); set(out, J.chest, -0.16, 0, slow * 0.08); set(out, J.head, -0.3, 0, 0); arms(1, -2.75, 0, 0.25, 0.5 + breath * 0.1); arms(-1, -2.75, 0, 0.25, 0.6 + breath * 0.1); break;
    case "talk": {
      stand(); const a = sin(t * 2.3 + seed), b = sin(t * 3.7 + seed * 1.7); set(out, J.head, 0.02 + b * 0.05, look * 0.6 + a * 0.08, a * 0.03); set(out, J.chest, 0.03, a * 0.07, 0);
      arms(-1, -0.42 - a * 0.16, 0.25 + b * 0.2, 0.16, 1.35 + b * 0.3, b * 0.2); arms(1, -0.2 + b * 0.12, 0.25, 0.14, 1.05 - a * 0.28, a * 0.2); break;
    }
    case "listen": stand(); set(out, J.head, 0.05 + max(0, sin(t * 2.6 + seed)) * 0.1, 0, 0.06); arms(1, -0.3, -0.75, 0.1, 1.55); arms(-1, -0.36, -0.75, 0.1, 1.5); break;
    case "wave": stand(); set(out, J.head, -0.04, -0.12, -0.05); set(out, J.armR, -0.25, 0, -2.35); set(out, J.foreR, -0.35, 0, -0.35 + sin(t * 9) * 0.42); set(out, J.handR, 0, 0, sin(t * 9 - 0.7) * 0.25); break;
    case "clap": { stand(); const c = abs(sin(t * 8.5)); arms(1, -0.72, -0.5 + c * 0.32, 0.1, 1.12); arms(-1, -0.72, -0.5 + c * 0.32, 0.1, 1.12); set(out, J.head, 0.02 + c * 0.04, look, 0); break; }
    case "dance": {
      const b = t * 6.2, s = sin(b), c = cos(b), bounce = abs(c); set(out, J.hips, 0, s * 0.3, s * 0.13); set(out, J.chest, 0.05, -s * 0.38, -s * 0.16); set(out, J.head, bounce * 0.1, s * 0.2, s * 0.08);
      set(out, J.thighL, -0.25 - max(0, s) * 0.5, 0.25, 0.1); set(out, J.shinL, 0.4 + max(0, s) * 0.75); set(out, J.footL, -0.14); set(out, J.thighR, -0.25 - max(0, -s) * 0.5, -0.25, -0.1); set(out, J.shinR, 0.4 + max(0, -s) * 0.75); set(out, J.footR, -0.14);
      arms(1, -0.55 + s * 0.6, 0.1, 0.55 + bounce * 0.3, 1.5 + c * 0.3); arms(-1, -0.55 - s * 0.6, 0.1, 0.55 + bounce * 0.3, 1.5 - c * 0.3); out[LIFT] = -0.05 + bounce * 0.05; break;
    }
    default: stand();
  }
  // Sitting drops the hips onto the seat (0.48 m to the thighs).
  if (SEATED.has(move)) { out[LIFT] = -0.4; out[PUSH] = -0.02; }
  return out;
}

/** Fits a seated pose to a chair whose seat is `seat` high, for legs `legs` long: hips on it, feet on the floor. */
export function sitAt(p: Pose, seat: number, legs: number): void {
  const hip = seat + 0.075, d = (hip - 0.425 * legs - 0.085) / (0.43 * legs), a = Math.acos(d < -0.35 ? -0.35 : d > 0.75 ? 0.75 : d);
  p[JOINTS.length * 3] = hip - 0.94 * legs;
  for (const [thigh, shin, by] of [[J.thighL, J.shinL, 0.05], [J.thighR, J.shinR, -0.04]] as const) { p[thigh * 3] = -a; p[shin * 3] = a - by; }
}

/** Eases `from` towards `to`: changing what you do never snaps. */
export function blend(from: Pose, to: Pose, k: number): void { for (let i = 0; i < POSE; i++) from[i]! += (to[i]! - from[i]!) * k; }
