import { afterEach, expect, test } from 'bun:test';
import { isTown, lamp, loadLook, saveLook } from './look.js';

const g = globalThis as any;
const before = { window: g.window, localStorage: g.localStorage };
afterEach(() => { g.window = before.window; g.localStorage = before.localStorage; });

function browser(search: string, saved: Record<string, string> = {}): Record<string, string> {
  g.window = { location: { search } };
  g.localStorage = { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => { saved[k] = v; } };
  return saved;
}

test('day unless the reader chose the night, and a link may ask for either', () => {
  const saved = browser('');
  expect(loadLook()).toBe('day');
  saveLook('night');
  expect(loadLook()).toBe('night');
  browser('?look=day', saved);
  expect(loadLook()).toBe('day');
  browser('?look=evening', saved);
  expect(loadLook()).toBe('evening');
  browser('?look=noon', saved);
  expect(loadLook()).toBe('night');
});

test('without storage the world still has a look', () => {
  g.window = undefined; g.localStorage = undefined;
  expect(loadLook()).toBe('day');
  expect(() => saveLook('night')).not.toThrow();
});

test('lamps are off by day', () => {
  expect(isTown as boolean).toBe(true);
  const light: { visible: boolean } = { visible: true };
  expect(lamp(light).visible).toBe(false);
});
