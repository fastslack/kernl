/**
 * What the people of the office are doing. The bodies and the moves live in
 * lib/actors; these helpers translate the office's own vocabulary.
 */

import type { HumanoidParts, Walker } from './types.js';
import { perform, seatAt } from '../../../lib/actors/troupe.js';

type Who = Pick<HumanoidParts, 'head'>;

/** Steps follow the walker's clock, so the feet keep pace with the ground. */
export function animateWalk(w: Walker, _deltaSec?: number) { perform(w, 'stroll', (w.timeSec ?? w.age) * 10); }
export function animateRun(w: Walker, _deltaSec?: number) { perform(w, 'run', (w.timeSec ?? w.age) * 11); }

/** A worker at the desk (priority: spoken-to > stretching > running > idle). */
export function animateSitting(who: Who, isRunning: boolean, isBeingSpokenTo = false, isStretching = false) {
  perform(who, isBeingSpokenTo ? 'hear' : isStretching ? 'stretch' : isRunning ? 'type' : 'sit');
}

export function animateTalking(who: Who) { perform(who, 'talk'); }
export function standStill(who: Who) { perform(who, 'idle'); }

/** Around a meeting table; `seat` is the height of the chair in the figure's own metres. */
export function joinTable(who: Who, seat: number) { seatAt(who, seat); perform(who, 'meet'); }
