import { describe, expect, it } from 'bun:test';
import { eventName, isQuiet, lasted, linkOf, stateName, stepsOf } from './resolved.js';

const t = ((k: string, v?: Record<string, unknown>) => (v ? `${v.n}${k.split('.').pop()}` : k)) as never;
const ev = (at: string, kind: string, state = '', text = '') => ({ at: `2026-01-01T${at}:00.000Z`, kind, state, text });

describe('stepsOf', () => {
  it('times each state up to the next one and keeps what happened inside it', () => {
    const s = stepsOf([ev('10:00', 'intake', '', '#4 arrived'), ev('10:01', 'state', 'ready'), ev('10:31', 'state', 'coding'),
      ev('10:40', 'comment', '', '@ana commented — «falta el pie» — hoy'), ev('12:31', 'state', 'done')]);
    expect(s.map((x) => [x.state, x.ms && x.ms / 60_000])).toEqual([['', 1], ['ready', 30], ['coding', 120], ['done', null]]);
    expect(s[2].notes[0].said).toBe('«falta el pie» — hoy');
  });
  it('folds a line that repeats with another run id into one', () => {
    const s = stepsOf([ev('10:00', 'state', 'proving'), ...[1, 2, 3].map((n) => ev(`10:0${n}`, 'host', '', `tests started (run-ab${n}x)`)), ev('10:05', 'host', '', 'tests failed')]);
    expect(s[0].notes.map((n) => n.times)).toEqual([3, 1]);
    expect(s[0].notes[0].technical).toBe(true);
  });
  it('has nothing to say of a ticket without events', () => expect(stepsOf([])).toEqual([]));
});

it('says a length of time in two units at most', () => {
  expect([20_000, 5 * 60_000, 125 * 60_000, 120 * 60_000, 1505 * 60_000].map((x) => lasted(x, t))).toEqual(['20s', '5min', '2h 5min', '2h', '1d 1h']);
});
it('names what it does not know without breaking', () => {
  expect(stateName('some_new_state', t)).toBe('some new state');
  expect(eventName('brand_new', t)).toBe('inbox.resolved.ev.note');
  expect(linkOf('javascript:alert(1)')).toBe('');
});

it('keeps timing the last state of an open ticket, and leaves a closed one as it ended', () => {
  const now = Date.parse('2026-01-01T12:00:00.000Z');
  expect(stepsOf([ev('10:00', 'state', 'ready'), ev('11:00', 'state', 'coding')], now).map((x) => [x.ms! / 60_000, !!x.running])).toEqual([[60, false], [60, true]]);
  expect(stepsOf([ev('10:00', 'state', 'done')], now)[0]).toMatchObject({ ms: null });
});
it('calls quiet only what the office has had for over a day', () => {
  const now = Date.parse('2026-01-03T00:00:00.000Z');
  expect(isQuiet({ group: 'moving', now_since: '2026-01-01T00:00:00.000Z' }, now)).toBe(true);
  expect(isQuiet({ group: 'moving', now_since: '2026-01-02T12:00:00.000Z' }, now)).toBe(false);
  expect(isQuiet({ group: 'waiting', now_since: '2026-01-01T00:00:00.000Z' }, now)).toBe(false);
});
