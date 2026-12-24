/**
 * The rhythm of a hammer: a slow wind-up, a fast strike and a short recoil.
 * The crew raises the arm with it and the sparks fly on its beat.
 */

/** Strikes per second. A strike lands each time `hammerStrikeIndex` ticks over. */
export const HAMMER_HZ = 1.6;

/** How high the hammer is, 0 (on the wall) to 1. */
export function hammerLift(timeSec: number, phase = 0): number {
  const x = timeSec * HAMMER_HZ + phase, s = x - Math.floor(x);
  if (s < 0.65) return s / 0.65;
  if (s < 0.8) return 1 - (s - 0.65) / 0.15;
  return ((s - 0.8) / 0.2) * 0.15;
}

/** Counts strikes: changes value exactly when a swing lands. */
export function hammerStrikeIndex(timeSec: number, phase = 0): number {
  return Math.floor(timeSec * HAMMER_HZ + phase - 0.8);
}
