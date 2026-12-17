import { describe, it, expect } from 'bun:test';
import { cellCost, meteredAt, usageTable, tokenShare } from './provider-usage.js';
import type { UsageRow } from './llm-usage.js';

const row = (key: string, tokens: number, costUsd = 0, costKind: UsageRow['costKind'] = 'estimated'): UsageRow => ({
  key, calls: 1, fails: 0, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, costKind,
});

describe('usageTable', () => {
  it('puts a model in every period it was used in, and nothing in the others', () => {
    const t = usageTable({ today: [], '7d': [row('a', 10)], '30d': [row('a', 10), row('b', 90)] });
    const a = t.rows.find((r) => r.model === 'a')!;
    expect(a.cells.today).toBeNull();
    expect(a.cells['7d']?.inputTokens).toBe(10);
    expect(t.rows.length).toBe(2);
  });
  it('orders by today, then the week, then the month', () => {
    const t = usageTable({ today: [row('now', 1)], '7d': [row('now', 1), row('week', 5)], '30d': [row('now', 1), row('week', 5), row('old', 999)] });
    expect(t.rows.map((r) => r.model)).toEqual(['now', 'week', 'old']);
  });
  it('leaves out a model whose every call failed', () => {
    expect(usageTable({ today: [], '7d': [], '30d': [row('a', 10), row('dead', 0)] }).rows.map((r) => r.model)).toEqual(['a']);
  });
  it('adds up each period, and says when part of it has no price', () => {
    const t = usageTable({ today: [], '7d': [], '30d': [row('a', 10, 2), row('b', 10, 0, 'none')] });
    expect(t.totals['30d'].costUsd).toBe(2);
    expect(t.totals['30d'].costKind).toBe('mixed');
    expect(t.totals.today.costKind).toBe('none');
  });
});

describe('meteredAt', () => {
  it('is one table per provider paid by tokens, under its first link', () => {
    expect(meteredAt(['claude-code', 'openai', 'minimax', 'openai', 'nvidia'])).toEqual({ 1: 'openai', 2: 'minimax' });
    expect(meteredAt(['claude-code', 'nvidia'])).toEqual({});
  });
});

describe('cellCost', () => {
  it('is short, and says nothing it does not know', () => {
    expect(cellCost(row('a', 10, 2.468), 'en')).toBe('$2.47');
    expect(cellCost(row('a', 10, 0.001), 'en')).toBe('<$0.01');
    expect(cellCost(row('a', 10, 0, 'none'), 'en')).toBe('—');
  });
});

describe('tokenShare', () => {
  it('is the part of the period, and 0 with nothing to divide', () => {
    expect(tokenShare(row('a', 25), row('', 100))).toBe(25);
    expect(tokenShare(null, row('', 100))).toBe(0);
    expect(tokenShare(row('a', 0), row('', 0))).toBe(0);
  });
});
