import { describe, expect, test } from 'bun:test';
import { buildInbox, countByKind, matches, nextKey, fmtWhen } from './inbox';

const NOW = Date.parse('2026-11-07T12:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const ahead = (h: number) => new Date(NOW + h * 3600_000).toISOString();

const outbox = [
  { id: 'd1', status: 'draft', channel: 'email', created_at: ago(5), preview: { title: 'Mail a Ana' }, project_id: 'p1' },
  { id: 'f1', status: 'failed', channel: 'web_change', created_at: ago(30), preview: { title: 'Pedido a Desarrollo' }, error: '403' },
  { id: 's1', status: 'sent', channel: 'email', created_at: ago(1), preview: { title: 'ya salió' } },
];
const questions = [
  { id: 'q1', status: 'pending', question: '¿Mergeo?', created_at: ago(2), from_agent_id: 'a1', flow_id: 'f' },
  { id: 'q2', status: 'owed', question: 'Lo ves vos', created_at: ago(40), from_agent_id: 'a1', flow_id: 'f' },
];
const tasks = [
  { id: 't1', status: 'todo', title: 'Sin fecha', created_at: ago(100), due_date: null },
  { id: 't2', status: 'todo', title: 'Vence mañana', created_at: ago(3), due_date: ahead(20) },
  { id: 't3', status: 'done', title: 'Hecha', created_at: ago(3), due_date: null },
];
const reminders = { overdue: [{ id: 'r1', title: 'Pagar', trigger_at: ago(1), status: 'active' }], upcoming24h: [{ id: 'r2', title: 'Llamar', trigger_at: ahead(3), status: 'active' }] };

describe('buildInbox', () => {
  const items = buildInbox({ outbox, questions, tasks, reminders }, NOW);

  test('keeps only what waits on the operator', () => {
    expect(items.map((i) => i.key).sort()).toEqual(['answer:q1', 'answer:q2', 'approve:d1', 'approve:f1', 'reminder:r1', 'reminder:r2', 'task:t1', 'task:t2']);
  });

  test('most urgent first: owed, failed, overdue, pending questions, drafts, then dated work, then the rest', () => {
    expect(items.map((i) => i.key)).toEqual(['answer:q2', 'approve:f1', 'reminder:r1', 'answer:q1', 'approve:d1', 'reminder:r2', 'task:t2', 'task:t1']);
  });

  test('says why an item is urgent', () => {
    const byKey = Object.fromEntries(items.map((i) => [i.key, i]));
    expect(byKey['approve:f1'].urgent).toBe(true);
    expect(byKey['reminder:r1'].urgent).toBe(true);
    expect(byKey['answer:q2'].urgent).toBe(true);
    expect(byKey['approve:d1'].urgent).toBe(false);
    expect(byKey['approve:f1'].title).toBe('Pedido a Desarrollo');
  });

  test('a missing source is just empty', () => {
    expect(buildInbox({ outbox: null, questions: undefined, tasks: [], reminders: null }, NOW)).toEqual([]);
  });

  test('counts per kind and text search', () => {
    expect(countByKind(items)).toEqual({ approve: 2, answer: 2, task: 2, reminder: 2 });
    expect(items.filter((i) => matches(i, 'desarrollo')).map((i) => i.key)).toEqual(['approve:f1']);
    expect(items.filter((i) => matches(i, '')).length).toBe(items.length);
  });
});

import { sortInbox, dayBucket, shortAge, type InboxItem as SortItem } from './inbox';
describe('sortInbox', () => {
  const it3 = (key: string, created: string, rank: number, at = created): SortItem =>
    ({ key, kind: 'answer', id: key, title: key, sub: '', at, urgent: false, rank, raw: { created_at: created } });
  const items = [it3('a', '2026-12-01T10:00:00Z', 0), it3('b', '2026-12-20T10:00:00Z', 3), it3('c', '2026-12-10T10:00:00Z', 1)];
  test('puts the newest first by default order', () => {
    expect(sortInbox(items, 'new').map((i) => i.key)).toEqual(['b', 'c', 'a']);
  });
  test('can put the oldest first', () => {
    expect(sortInbox(items, 'old').map((i) => i.key)).toEqual(['a', 'c', 'b']);
  });
  test('keeps the urgency ranks when asked', () => {
    expect(sortInbox(items, 'urgent').map((i) => i.key)).toEqual(['a', 'c', 'b']);
  });
  test('orders a task by when it arrived, not by its due date', () => {
    const task = it3('t', '2026-12-21T10:00:00Z', 5, '2027-01-30T10:00:00Z');
    expect(sortInbox([...items, task], 'new')[0].key).toBe('t');
  });
  test('does not touch the list it was given', () => {
    sortInbox(items, 'new');
    expect(items.map((i) => i.key)).toEqual(['a', 'b', 'c']);
  });
});

describe('dayBucket and shortAge', () => {
  const now = new Date('2026-12-25T18:00:00').getTime();
  test('buckets by calendar day', () => {
    expect(dayBucket(new Date('2026-12-25T08:00:00').getTime(), now)).toBe('today');
    expect(dayBucket(new Date('2026-12-24T23:00:00').getTime(), now)).toBe('yesterday');
    expect(dayBucket(new Date('2026-12-21T10:00:00').getTime(), now)).toBe('week');
    expect(dayBucket(new Date('2026-12-02T10:00:00').getTime(), now)).toBe('month');
    expect(dayBucket(new Date('2026-10-02T10:00:00').getTime(), now)).toBe('older');
  });
  test('says an age in a few characters', () => {
    expect(shortAge(now - 20_000, now)).toBe('ahora');
    expect(shortAge(now - 12 * 60_000, now)).toBe('12 min');
    expect(shortAge(now - 5 * 3_600_000, now)).toBe('5 h');
    expect(shortAge(now - 45 * 86_400_000, now)).toBe('45 d');
    expect(shortAge(now - 70 * 86_400_000, now)).toBe('10 sem');
  });
});

describe('overdue tasks', () => {
  test('rank with overdue reminders, the most pressing priority first', () => {
    const now = Date.parse('2026-12-25T12:00:00Z');
    const list = buildInbox({
      questions: [{ id: 'q', status: 'pending', question: 'q', created_at: '2026-12-25T10:00:00Z' }],
      tasks: [
        { id: 'late-medium', status: 'todo', title: 'm', priority: 'medium', due_date: '2026-12-01', created_at: '2026-11-01T00:00:00Z' },
        { id: 'late-urgent', status: 'todo', title: 'u', priority: 'urgent', due_date: '2026-12-20', created_at: '2026-11-01T00:00:00Z' },
        { id: 'soon', status: 'todo', title: 's', priority: 'high', due_date: '2026-12-30', created_at: '2026-11-01T00:00:00Z' },
      ],
    }, now);
    expect(list.map((i) => i.id)).toEqual(['late-urgent', 'late-medium', 'q', 'soon']);
  });
});

describe('a due date without a time', () => {
  const task = (due_date: string) => ({ tasks: [{ id: 't', status: 'todo', title: 't', due_date, created_at: '2026-11-01T00:00:00Z' }] });
  const late = (due: string, now: Date) => buildInbox(task(due), now.getTime())[0].urgent;

  test('is late once its day is over where the operator is, not during it', () => {
    expect(late('2026-12-27', new Date(2026, 11, 26, 22, 0))).toBe(false);
    expect(late('2026-12-27', new Date(2026, 11, 27, 9, 0))).toBe(false);
    expect(late('2026-12-27', new Date(2026, 11, 27, 23, 59))).toBe(false);
    expect(late('2026-12-27', new Date(2026, 11, 28, 0, 1))).toBe(true);
  });

  test('is shown as that day and no time; one with a time keeps it', () => {
    expect(fmtWhen('2026-12-23', 'es')).toBe('23/12');
    expect(fmtWhen(new Date(2026, 11, 23, 15, 30).toISOString(), 'es')).toMatch(/23\/12.*(15|3):30/);
    expect(fmtWhen('', 'es')).toBe('');
  });
});

describe('nextKey', () => {
  const list = ['a', 'b', 'c', 'd'];
  test('goes to the item after the settled one, or back at the end', () => {
    expect(nextKey(list, 'b', 'b')).toBe('c');
    expect(nextKey(list, 'd', 'd')).toBe('c');
    expect(nextKey(['a'], 'a', 'a')).toBe('');
  });
  test('an operator who already moved on stays where they are', () => {
    expect(nextKey(list, 'a', 'c')).toBe('c');
  });
  test('skips what is still waiting on the server', () => {
    expect(nextKey(list, 'b', 'b', new Set(['b', 'c']))).toBe('d');
    expect(nextKey(list, 'd', 'd', new Set(['c', 'd']))).toBe('b');
  });
});
