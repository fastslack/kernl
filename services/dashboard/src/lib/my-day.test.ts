import { describe, expect, test } from 'bun:test';
import { daysTo, myDay } from './my-day';

const now = new Date(2026, 11, 27, 9, 0);
const task = (id: string, extra: object = {}) => ({ id, title: id, status: 'todo', ...extra });
const ids = (l: { id: string }[]) => l.map((i) => i.id);

describe('myDay', () => {
  test('puts each open task where its date says, and counts all of the late ones', () => {
    const late = Array.from({ length: 30 }, (_, i) => task(`late${i}`, { due_date: '2026-12-01' }));
    const d = myDay([
      ...late,
      task('today', { due_date: '2026-12-27' }), task('soon', { due_date: '2026-12-30' }), task('far', { due_date: '2027-02-01' }),
      task('undated'), task('doing', { status: 'in_progress' }), task('done', { status: 'done', due_date: '2026-12-01' }),
    ], null, now);
    expect(d.overdue).toHaveLength(30);
    expect(ids(d.today)).toEqual(['today']);
    expect(ids(d.doing)).toEqual(['doing']);
    expect(ids(d.next)).toEqual(['soon']);
  });

  test('late work: the most pressing first, then the oldest', () => {
    const d = myDay([
      task('m', { priority: 'medium', due_date: '2026-12-01' }), task('h2', { priority: 'high', due_date: '2026-12-20' }),
      task('h1', { priority: 'high', due_date: '2026-12-10' }), task('u', { priority: 'urgent', due_date: '2026-12-26' }),
    ], null, now);
    expect(ids(d.overdue)).toEqual(['u', 'h1', 'h2', 'm']);
  });

  test('reminders and events come from the agenda, once each; its tasks and visits do not', () => {
    const rang = { type: 'reminder', id: 'rang', title: 'rang', date: '2026-12-27', time: '08:00' };
    const d = myDay([task('all-day', { due_date: '2026-12-27' })], {
      overdue: [rang, { type: 'task', id: 'x', title: 'x', date: '2026-12-01' }],
      days: [
        { date: '2026-12-27', items: [rang, { type: 'event', id: 'pm', title: 'pm', date: '2026-12-27', time: '15:00' }, { type: 'event', id: 'am', title: 'am', date: '2026-12-27', time: '10:00' }, { type: 'purchase', id: 'p', title: 'p', date: '2026-12-27' }] },
        { date: '2026-12-29', items: [{ type: 'reminder', id: 'tue', title: 'tue', date: '2026-12-29', time: '09:00' }] },
        { date: '2027-01-08', items: [{ type: 'event', id: 'later', title: 'later', date: '2027-01-08' }] },
      ],
    }, now);
    expect(ids(d.overdue)).toEqual(['rang']);
    expect(ids(d.today)).toEqual(['am', 'pm', 'all-day']);
    expect(ids(d.next)).toEqual(['tue']);
  });
});

test('daysTo counts calendar days whatever the hour', () => {
  expect(daysTo('2026-12-28', new Date(2026, 11, 27, 23, 59))).toBe(1);
  expect(daysTo('2026-12-14', now)).toBe(-13);
  expect(daysTo('2026-12-27', new Date(2026, 11, 27, 0, 1))).toBe(0);
});
