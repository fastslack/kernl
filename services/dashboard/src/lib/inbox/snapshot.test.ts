import { test, expect } from 'bun:test';
import { snapshot, decideBatch } from './snapshot';

test('first failure, outage with cached data, and confirmed empty recovery', async () => {
  const offline = async () => { throw Error('503'); };
  expect(await snapshot(offline, [])).toEqual({ value: [], last: undefined, stale: true });
  const ok = await snapshot(async () => [27], []);
  const lost = await snapshot(offline, ok.value, ok.last);
  expect(lost).toEqual({ ...ok, stale: true });
  expect(await snapshot(async () => [], lost.value, lost.last)).toMatchObject({ value: [], stale: false });
});

test('a lost response is distinct from rejection and does not repeat a success', async () => {
  const seen: number[] = [];
  const result = await decideBatch([1,2,3,4], async id => {
    seen.push(id);
    if (id === 2) throw Error('offline');
    return id !== 3;
  });
  expect(seen).toEqual([1,2,3,4]);
  expect(result).toEqual({ failed: [3], unknown: [2], completed: 2 });
});
