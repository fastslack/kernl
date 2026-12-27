/**
 * «My day» on the Today page: what is late, what falls today, what is under way and what comes in the next week, in
 * one list. Tasks come from the whole task list, so the counts are real (the dashboard channel caps its overdue list
 * at 20); reminders and events come from the agenda.
 */
export type DayKind = 'task' | 'reminder' | 'event';

export interface DayItem {
  key: string;
  id: string;
  kind: DayKind;
  title: string;
  /** Local day it falls on, `YYYY-MM-DD`; empty when it has none. */
  date: string;
  /** `HH:MM`, or null for a whole-day item. */
  time: string | null;
  priority: string;
  doing: boolean;
}

export interface MyDay { overdue: DayItem[]; today: DayItem[]; doing: DayItem[]; next: DayItem[] }

interface TaskRow { id: string; title: string; status: string; priority?: string; due_date?: string | null }
interface AgendaRow { type: string; id: string; title: string; date: string; time?: string | null }
export interface AgendaData { overdue?: AgendaRow[]; days?: { date: string; items: AgendaRow[] }[] }

const NEXT_DAYS = 7;
const RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
const rank = (i: DayItem) => RANK[i.priority] ?? 2;

export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole days from `now` to a `YYYY-MM-DD`: negative when it is past. */
export function daysTo(date: string, now: Date): number {
  return Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${localDay(now)}T12:00:00Z`)) / 86_400_000);
}

/** A due date is a day of the operator's calendar; one with a time is moved to their zone first. */
function dueDay(due: string | null | undefined): string {
  if (!due) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) return due;
  const t = new Date(due);
  return Number.isNaN(t.getTime()) ? '' : localDay(t);
}

export function myDay(tasks: TaskRow[], agenda: AgendaData | null, now: Date): MyDay {
  const day: MyDay = { overdue: [], today: [], doing: [], next: [] };
  const seen = new Set<string>();
  const put = (list: DayItem[], item: DayItem) => {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    list.push(item);
  };

  for (const t of tasks) {
    if (t.status === 'done') continue;
    const date = dueDay(t.due_date);
    const doing = t.status === 'in_progress';
    const item: DayItem = { key: `task:${t.id}`, id: t.id, kind: 'task', title: t.title, date, time: null, priority: t.priority ?? '', doing };
    const left = date ? daysTo(date, now) : Infinity;
    if (left < 0) put(day.overdue, item);
    else if (left === 0) put(day.today, item);
    else if (doing) put(day.doing, item);
    else if (left <= NEXT_DAYS) put(day.next, item);
  }

  const fromAgenda = (a: AgendaRow): DayItem | null => a.type === 'reminder' || a.type === 'event'
    ? { key: `${a.type}:${a.id}`, id: a.id, kind: a.type, title: a.title, date: a.date, time: a.time || null, priority: '', doing: false }
    : null;
  // The agenda lists a reminder that rang earlier today both as overdue and on its day: overdue comes first and wins.
  for (const a of agenda?.overdue ?? []) { const i = fromAgenda(a); if (i) put(day.overdue, i); }
  for (const d of agenda?.days ?? []) {
    const left = daysTo(d.date, now);
    if (left < 0 || left > NEXT_DAYS) continue;
    for (const a of d.items) { const i = fromAgenda(a); if (i) put(left === 0 ? day.today : day.next, i); }
  }

  const byDate = (a: DayItem, b: DayItem) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '');
  day.overdue.sort((a, b) => rank(a) - rank(b) || byDate(a, b));
  // What has an hour first, in order; then the whole-day work, most pressing first.
  day.today.sort((a, b) => Number(!a.time) - Number(!b.time) || byDate(a, b) || rank(a) - rank(b));
  day.doing.sort((a, b) => rank(a) - rank(b));
  day.next.sort((a, b) => byDate(a, b) || rank(a) - rank(b));
  return day;
}
