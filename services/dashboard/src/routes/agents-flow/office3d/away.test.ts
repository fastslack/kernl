import { expect, test } from 'bun:test';
import { placeText, whoIsAway } from './away.js';

const city = { en: 'in the city', es: 'en la ciudad' };

test('the place is told in the reader\'s language, English when it is missing', () => {
  expect(placeText(city, 'es')).toBe('en la ciudad');
  expect(placeText(city, 'es-AR')).toBe('en la ciudad');
  expect(placeText(city, 'nl')).toBe('in the city');
  expect(placeText('at the gym', 'es')).toBe('at the gym');
  expect(placeText({ en: 3 }, 'en')).toBe('');
  expect(placeText(null, 'en')).toBe('');
  expect(placeText('x'.repeat(200), 'en').length).toBe(40);
});

test('whoever has a run is at their desk, wherever the extension says they are', () => {
  const list = [{ agent_id: 'a', place: city }, { agent_id: 'b', place: city }, { agent_id: 'c' }, null];
  expect([...whoIsAway(list, new Set(['b']), 'en')]).toEqual([['a', 'in the city']]);
  expect(whoIsAway(undefined, new Set(), 'en').size).toBe(0);
});
