/**
 * The Bandeja: everything that waits on the operator, from the sources that already hold it — drafts and failed
 * sends (outbox), the agents' questions, the tasks the mail and the agents leave, and the reminders that are due.
 * One list, most urgent first. Pure: the page fetches, this sorts.
 */

export type InboxKind = 'approve' | 'answer' | 'task' | 'reminder';

export interface InboxItem {
  key: string;
  kind: InboxKind;
  id: string;
  title: string;
  /** Where it comes from, as a person reads it: the channel, the office, the due date. Filled by the page. */
  sub: string;
  /** The time that orders it inside its rank (creation for decisions, due/trigger time for dated work). */
  at: string;
  urgent: boolean;
  rank: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  raw: any;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface InboxSources {
  outbox?: any[] | null;
  questions?: any[] | null;
  tasks?: any[] | null;
  reminders?: { overdue?: any[]; upcoming24h?: any[] } | null;
}

const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The moment a due date runs out. A bare `YYYY-MM-DD` is a day of the operator's calendar, good until that day ends:
 * parsed as it is, it is midnight UTC, and the task was late on its own day (and since the evening before, in America).
 */
export function dueEnd(due: string | null | undefined): number {
  if (!due) return NaN;
  return BARE_DAY.test(due) ? new Date(`${due}T23:59:59.999`).getTime() : Date.parse(due);
}

/** A date as a row shows it: day and time, or only the day when it is a bare one. */
export function fmtWhen(iso: string, locale: string): string {
  const bare = BARE_DAY.test(iso);
  const d = new Date(bare ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return '';
  return bare
    ? d.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' })
    : d.toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/**
 * 0 owed questions (the operator said «lo veo yo») · 1 failed sends · 2 overdue reminders and overdue tasks (the
 * most pressing priority first) · 3 open questions · 4 drafts · 5 dated work (reminders in the next 24 h, tasks with
 * a due date), soonest first · 6 the rest. Until 12/2026 an overdue task ranked with the ones not yet due, so a list
 * of security fixes long past their date sat under every question and draft.
 */
export function buildInbox(src: InboxSources, now = Date.now()): InboxItem[] {
  const out: InboxItem[] = [];
  for (const o of src.outbox ?? []) {
    if (o.status !== 'draft' && o.status !== 'failed') continue;
    out.push({ key: `approve:${o.id}`, kind: 'approve', id: o.id, title: o.preview?.title || o.channel, sub: '', at: o.created_at,
      urgent: o.status === 'failed', rank: o.status === 'failed' ? 1 : 4, raw: o });
  }
  for (const q of src.questions ?? []) {
    if (q.status !== 'pending' && q.status !== 'owed') continue;
    out.push({ key: `answer:${q.id}`, kind: 'answer', id: q.id, title: q.question, sub: '', at: q.created_at,
      urgent: q.status === 'owed', rank: q.status === 'owed' ? 0 : 3, raw: q });
  }
  for (const t of src.tasks ?? []) {
    if (t.status !== 'todo') continue;
    const due = dueEnd(t.due_date);
    const overdue = !Number.isNaN(due) && due < now;
    out.push({ key: `task:${t.id}`, kind: 'task', id: t.id, title: t.title, sub: '', at: Number.isNaN(due) ? t.created_at : t.due_date,
      urgent: overdue, rank: overdue ? 2 : Number.isNaN(due) ? 6 : 5, raw: t });
  }
  const seen = new Set<string>();
  for (const [list, overdue] of [[src.reminders?.overdue, true], [src.reminders?.upcoming24h, false]] as const) {
    for (const r of list ?? []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({ key: `reminder:${r.id}`, kind: 'reminder', id: r.id, title: r.title, sub: '', at: r.trigger_at,
        urgent: overdue, rank: overdue ? 2 : 5, raw: r });
    }
  }
  return out.sort(byUrgency);
}

const PRIORITY: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
/** Rank, then a task's priority, then the time. */
const byUrgency = (a: InboxItem, b: InboxItem) =>
  a.rank - b.rank || (PRIORITY[a.raw?.priority] ?? 2) - (PRIORITY[b.raw?.priority] ?? 2) || Date.parse(a.at) - Date.parse(b.at);
/* eslint-enable @typescript-eslint/no-explicit-any */

export function countByKind(items: InboxItem[]): Record<InboxKind, number> {
  const c: Record<InboxKind, number> = { approve: 0, answer: 0, task: 0, reminder: 0 };
  for (const i of items) c[i.kind]++;
  return c;
}

/** Case- and accent-insensitive search over the title and the source line. */
export function matches(item: InboxItem, q: string): boolean {
  const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const needle = norm(q.trim());
  return !needle || norm(`${item.title} ${item.sub}`).includes(needle);
}

/** How the list is ordered: newest first (the default), oldest first, or most urgent first (buildInbox's ranks). */
export type InboxSort = 'new' | 'old' | 'urgent';
export const INBOX_SORTS: InboxSort[] = ['new', 'old', 'urgent'];

/** When it reached the inbox: its creation, not the due date a task or reminder is ordered by in its rank. */
export const arrivedAt = (i: InboxItem): number => {
  const t = Date.parse(i.raw?.created_at ?? i.at);
  return Number.isNaN(t) ? Date.parse(i.at) || 0 : t;
};

export function sortInbox(items: InboxItem[], by: InboxSort): InboxItem[] {
  if (by === 'urgent') return [...items].sort(byUrgency);
  const dir = by === 'new' ? -1 : 1;
  return [...items].sort((a, b) => dir * (arrivedAt(a) - arrivedAt(b)));
}

/** The stretch of time a row falls in, for the day headers of a list ordered by date. */
export type DayBucket = 'today' | 'yesterday' | 'week' | 'month' | 'older';
export function dayBucket(t: number, now = Date.now()): DayBucket {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  if (t >= start.getTime()) return 'today';
  if (t >= start.getTime() - day) return 'yesterday';
  if (t >= start.getTime() - 6 * day) return 'week';
  if (t >= start.getTime() - 29 * day) return 'month';
  return 'older';
}

/** A row's age in a few characters: "ahora", "12 min", "5 h", "3 d", "8 sem". */
export function shortAge(t: number, now = Date.now(), lang = 'es'): string {
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 1) return lang === 'en' ? 'now' : lang === 'nl' ? 'nu' : 'ahora';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  if (d < 60) return `${d} d`;
  const w = Math.floor(d / 7);
  return lang === 'en' ? `${w} wk` : lang === 'nl' ? `${w} wk` : `${w} sem`;
}

/**
 * Where the selection goes when `settled` leaves the list: the item after it, or the one before at the end. `current`
 * is what the operator has open: if they already moved on, it stays. Items `waiting` on the server are skipped.
 */
export function nextKey(keys: string[], settled: string, current: string, waiting: ReadonlySet<string> = new Set()): string {
  if (current && current !== settled) return current;
  const at = keys.indexOf(settled);
  const free = (k: string) => k !== settled && !waiting.has(k);
  return keys.slice(at + 1).find(free) ?? keys.slice(0, Math.max(at, 0)).reverse().find(free) ?? '';
}
