import { describe, it, expect } from 'bun:test';
import {
  weekKey, lastWeeks, knowledgeByWeek, qualityOn, allLessons, overviewKpis, knowledgeByAgent, topLessons, typeOf,
} from './learning-overview.js';
import type { LibraryShelf } from './learning-library.js';

const book = (id: string, created_at: string, over: Partial<LibraryShelf['books'][number]> = {}) => ({
  id, type: 'prefer', content: `[auto] ${id}`, confidence: 0.6, active: true, created_at, last_used: null, uses: 0, shared_uses: 0, ...over,
});

const agents: LibraryShelf[] = [
  { id: 'a', name: 'Ana', flow_id: 'f', books: [
    book('l1', '2026-11-17T10:00:00Z', { uses: 10, shared_uses: 6, confidence: 0.9 }),
    book('l2', '2026-11-24T10:00:00Z', { type: 'avoid', active: false, uses: 2 }),
  ] },
  { id: 'b', name: 'Beto', flow_id: 'f', books: [book('l3', '2026-11-25T10:00:00Z', { type: 'weird', uses: 4, shared_uses: 1 })] },
];
const timelines = { l2: { points: [] as Array<[string, number]>, retired_at: '2026-11-26T00:00:00Z' } };

describe('learning overview', () => {
  it('keys weeks by Monday and lists the last n', () => {
    expect(weekKey(Date.parse('2026-12-01T12:00:00Z'))).toBe('2026-11-30');
    expect(lastWeeks(Date.parse('2026-12-01T12:00:00Z'), 3)).toEqual(['2026-11-16', '2026-11-23', '2026-11-30']);
  });

  it('counts learned, retired and the stock at each week end', () => {
    const k = knowledgeByWeek(agents, timelines, ['2026-11-16', '2026-11-23', '2026-11-30']);
    expect(k.map((w) => w.learned)).toEqual([1, 2, 0]);
    expect(k.map((w) => w.retired)).toEqual([0, 1, 0]);
    expect(k.map((w) => w.active)).toEqual([1, 2, 2]);
    expect(k[1].byType).toEqual({ pattern: 0, avoid: 1, prefer: 0, insight: 1 });
  });

  it('aligns quality on the weeks, empty weeks without a score', () => {
    const q = qualityOn([{ week: '2026-11-23', runs: 4, ok: 3, graded: 2, score: 4 }], ['2026-11-16', '2026-11-23']);
    expect(q[0]).toEqual({ week: '2026-11-16', runs: 0, ok: 0, graded: 0, score: null });
    expect(q[1].score).toBe(4);
  });

  it('sums the headline numbers', () => {
    const lessons = allLessons(agents);
    const weeks = ['2026-11-16', '2026-11-23', '2026-11-30'];
    const quality = [
      { week: '2026-11-23', runs: 10, ok: 9, graded: 4, score: 4 },
      { week: '2026-11-30', runs: 10, ok: 10, graded: 1, score: 2 },
    ];
    const kp = overviewKpis(lessons, knowledgeByWeek(agents, timelines, weeks), qualityOn(quality, weeks));
    expect(kp.active).toBe(2);
    expect(kp.retired).toBe(1);
    expect(kp.uses).toBe(16);
    expect(kp.sharedShare).toBeCloseTo(7 / 16);
    expect(kp.score4w).toBeCloseTo(18 / 5);
    expect(kp.okRate4w).toBeCloseTo(19 / 20);
    expect(kp.scorePrev4w).toBeNull();
  });

  it('ranks agents and lessons', () => {
    const by = knowledgeByAgent(agents);
    // Same active count: more uses first.
    expect(by[0]).toMatchObject({ name: 'Ana', active: 1, retired: 1, uses: 12, taught: 6 });
    expect(by[1]).toMatchObject({ name: 'Beto', active: 1, retired: 0, taught: 1 });
    expect(topLessons(allLessons(agents), 5).map((l) => l.id)).toEqual(['l1', 'l3']);
    expect(typeOf('weird')).toBe('insight');
  });
});
