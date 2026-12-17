import { describe, it, expect } from 'bun:test';
import { compact, flows, inboxHref, money, relative, resultText, type Stage } from './panel.js';

const NOW = Date.parse('2026-10-05T12:00:00Z');

describe('office panel helpers', () => {
  it('relative time reads both ways and tolerates bad input', () => {
    expect(relative('2026-10-05T11:55:00Z', NOW, 'en')).toContain('5 min');
    expect(relative('2026-10-05T14:00:00Z', NOW, 'es')).toContain('2 h');
    expect(relative('2026-10-03T12:00:00Z', NOW, 'en')).toBe('2 days ago');
    expect(relative('2026-10-05T11:59:40Z', NOW, 'en')).not.toBe('');
    expect(relative(null, NOW, 'en')).toBe('');
    expect(relative('nope', NOW, 'en')).toBe('');
  });

  it('numbers fit a tile', () => {
    expect([999, 1234, 15_600, 2_500_000, 25_000_000].map(compact)).toEqual(['999', '1.2k', '16k', '2.5M', '25M']);
    expect([0.4, 12.345, 250.7].map(money)).toEqual(['$0.40', '$12.35', '$251']);
  });

  it('a result without data prints nothing', () => {
    expect(resultText({ id: 'a', label: 'A', value: null })).toBeNull();
    expect(resultText({ id: 'a', label: 'A', value: 0 })).toBe('0');
    expect(resultText({ id: 'a', label: 'A', value: 60, unit: '%' })).toBe('60%');
    expect(resultText({ id: 'a', label: 'A', value: 1500, unit: 'EUR' })).toBe('1.5k EUR');
  });

  it('work flows out of a stage that holds something, except the one waiting for the operator and the last', () => {
    const s: Stage[] = [{ id: 'a', label: 'A', count: 2 }, { id: 'b', label: 'B', count: 0 }, { id: 'c', label: 'C', count: 1, tone: 'wait' }, { id: 'd', label: 'D', count: 4 }];
    expect(s.map((_, i) => flows(s, i))).toEqual([true, false, false, false]);
  });

  it('the inbox link carries the office, the project and the draft', () => {
    expect(inboxHref('marketing-office')).toBe('/inbox?kind=approve&office=marketing-office');
    expect(inboxHref('m', 'P1', 'o1')).toBe('/inbox?kind=approve&office=m&project=P1&item=o1');
  });
});
