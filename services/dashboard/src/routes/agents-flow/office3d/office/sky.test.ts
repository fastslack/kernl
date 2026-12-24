import { expect, test } from 'bun:test';
import { REACH, skyRow } from './sky.js';

test('the picture starts at the horizon and stays plain above its reach', () => {
  expect(skyRow(-20)).toBe(0);
  expect(skyRow(0)).toBe(0);
  expect(skyRow(REACH / 2)).toBeCloseTo(0.5);
  expect(skyRow(80)).toBe(1);
});
