import { describe, it, expect } from 'bun:test';
import {
  passes, step, indexAtOrAfter, bins, marks, isImportant, agentsOf, around, factChanges, noFilter, msOf, axisTicks,
  type TrackTick,
} from './time-track.js';

const T = (min: number, kind: TrackTick['kind'], extra: Partial<TrackTick> = {}): TrackTick =>
  ({ at: new Date(Date.UTC(2026, 10, 30, 10, min)).toISOString(), kind, label: `${kind} ${min}`, ...extra });

const ticks: TrackTick[] = [
  T(0, 'world'),
  T(1, 'run', { agent_name: 'Ana' }),
  T(2, 'run', { agent_name: 'Ana' }),
  T(3, 'run', { agent_name: 'Beto' }),
  T(30, 'action', { agent_name: 'Ana', verdict: 'wrong_belief', why: 'stale address' }),
  T(31, 'learned'),
  T(40, 'ended'),
  T(50, 'action', { agent_name: 'Beto', verdict: 'consistent' }),
];

describe('time track', () => {
  it('filters by lane, agent and words', () => {
    const f = noFilter();
    f.lanes = new Set(['run']);
    expect(ticks.filter((t) => passes(t, f)).length).toBe(3);
    f.agent = 'Ana';
    expect(ticks.filter((t) => passes(t, f)).length).toBe(2);
    const g = noFilter();
    g.query = 'ACTION 30';
    expect(ticks.filter((t) => passes(t, g)).map((t) => t.label)).toEqual(['action 30']);
    // A fact ending lives in the "LifeKernl learns" lane.
    const h = noFilter(); h.lanes = new Set(['learned']);
    expect(ticks.filter((t) => passes(t, h)).length).toBe(2);
  });

  it('steps through important moments and finds a time', () => {
    expect(isImportant(ticks[4])).toBe(true);
    expect(isImportant(ticks[7])).toBe(false);
    expect(step(ticks, 0, 1, isImportant)).toBe(4);
    expect(step(ticks, 4, 1, isImportant)).toBe(-1);
    expect(step(ticks, 7, -1, isImportant)).toBe(4);
    expect(indexAtOrAfter(ticks, msOf(T(29, 'run').at))).toBe(4);
    expect(indexAtOrAfter(ticks, msOf(T(99, 'run').at))).toBe(7);
  });

  it('counts moments per lane in each span of time', () => {
    const from = msOf(ticks[0].at), to = msOf(ticks[7].at);
    const b = bins(ticks, from, to, 2);
    expect(b[0].counts).toEqual({ world: 1, learned: 0, run: 3, action: 0 });
    expect(b[1].counts).toEqual({ world: 0, learned: 2, run: 0, action: 2 });
    expect(b[1].important).toBe(1);
  });

  it('folds moments too close on screen into one group, keeping lone ones as dots', () => {
    const from = msOf(ticks[0].at), to = msOf(ticks[7].at);
    // 1 px per minute: the runs one minute apart fold (min 6 px), the rest stand alone.
    const m = marks(ticks, from, to, 1 / 60_000, 6, () => true);
    const runs = m.filter((x) => x.lane === 'run');
    expect(runs).toEqual([expect.objectContaining({ kind: 'group', count: 3, first: 1, last: 3, agents: ['Ana', 'Beto'] })]);
    expect(m.filter((x) => x.lane === 'action').map((x) => x.kind)).toEqual(['dot', 'dot']);
    // Zoomed in (20 px per minute) every run is its own dot.
    expect(marks(ticks, from, to, 20 / 60_000, 6, () => true).filter((x) => x.lane === 'run').length).toBe(3);
  });

  it('ranks agents, keeps a view inside the story, and labels the axis', () => {
    expect(agentsOf(ticks)).toEqual([{ name: 'Ana', n: 3 }, { name: 'Beto', n: 2 }]);
    expect(around(0, 10, [5, 100])).toEqual([5, 15]);
    expect(around(100, 10, [5, 100])).toEqual([90, 100]);
    expect(around(50, 1000, [5, 100])).toEqual([5, 100]);
    expect(axisTicks(0, 7 * 86_400_000).length).toBeGreaterThan(2);
  });

  it('says what changed between two moments', () => {
    const a = [{ id: '1', predicate: 'lives in', object: 'X', state: 'known' as const }, { id: '2', predicate: 'works at', object: 'Y', state: 'known' as const }];
    const b = [{ id: '1', predicate: 'lives in', object: 'X', state: 'stale' as const }, { id: '3', predicate: 'email', object: 'z', state: 'unknown' as const }];
    const c = factChanges(a, b);
    expect(c.changed.map((x) => [x.fact.id, x.was])).toEqual([['1', 'known'], ['3', null]]);
    expect(c.gone.map((f) => f.id)).toEqual(['2']);
    expect(factChanges(null, b)).toEqual({ changed: [], gone: [] });
  });
});
