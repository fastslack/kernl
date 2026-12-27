import { expect, test } from 'bun:test';
import { activity, latestByAgent } from './today';

test('the office filter applies to live and finished work without cross-office rows or duplicate previews', () => {
  const r = { id: 'r', agent_id: 'a', status: 'completed', completed_at: '2026-12-17' };
  const summary = {
    agents: [{ id: 'a', name: 'A', flow_id: '1' }, { id: 'b', name: 'B', flow_id: '2' }], flows: [],
    recentRuns: [r, { ...r, id: 'live', status: 'running', agent_id: 'b' }, { ...r, id: 'gone', agent_id: 'missing' }],
    overviewRuns: [r, { ...r, id: 'failed', status: 'failed', completed_at: '2026-12-18' }],
  };
  expect(activity(summary, '').running).toHaveLength(1);
  expect(activity(summary, '1').running).toHaveLength(0);
  expect(activity(summary, '1').recent.map(x => x.id)).toEqual(['failed', 'r']);
  expect(activity(summary, '2').recent).toHaveLength(0);
});

test('an agent that ran many times takes one row, with its latest result', () => {
  const run = (id: string, agent_id: string) => ({ id, agent_id });
  const rows = latestByAgent([run('3', 'mail'), run('2', 'web'), run('1', 'mail'), run('0', 'mail')]);
  expect(rows.map((r) => [r.run.id, r.times])).toEqual([['3', 3], ['2', 1]]);
  expect(latestByAgent([run('a', 'a'), run('b', 'b')], 1)).toHaveLength(1);
});
