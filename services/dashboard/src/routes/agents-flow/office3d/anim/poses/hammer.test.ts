import { describe, it, expect } from 'bun:test';
import { hammerLift, hammerStrikeIndex, HAMMER_HZ } from './hammer.js';

describe('hammer pose', () => {
	it('raises the hammer before the strike and drops it on impact', () => {
		const period = 1 / HAMMER_HZ;
		expect(hammerLift(period * 0.64)).toBeGreaterThan(0.95);
		expect(hammerLift(period * 0.8)).toBeLessThan(0.05);
	});

	it('lands exactly one strike per swing', () => {
		let strikes = 0;
		let last = hammerStrikeIndex(0);
		for (let t = 0; t < 10; t += 1 / 120) {
			const i = hammerStrikeIndex(t);
			if (i !== last) { strikes++; last = i; }
		}
		expect(strikes).toBe(Math.floor(10 * HAMMER_HZ));
	});

	it('stays between the wall and the top of the swing', () => {
		for (let t = 0; t < 3; t += 0.05) {
			const lift = hammerLift(t, 0.3);
			expect(lift).toBeGreaterThanOrEqual(0);
			expect(lift).toBeLessThanOrEqual(1);
		}
	});
});
