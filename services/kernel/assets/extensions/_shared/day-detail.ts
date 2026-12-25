// What the agenda's day sheet says about one item: every fact with a label, its value in words and, where a bare
// value would not say enough, a hint of what it means ("Alta · conviene hacerlo esta semana", "vencida hace 13 días").
// Pure: the sheet loads the record (a task, a reminder, an event) and renders what this returns.

export type Fact = {
  key: string;
  label: string;
  value: string;
  hint?: string;
  /** rose: late or failing · amber: needs attention · green: settled · cyan: live */
  tone?: 'rose' | 'amber' | 'green' | 'cyan' | '';
  kind?: 'text' | 'tags' | 'progress' | 'link' | 'mono';
  /** kind tags: the tags; kind progress: 0–100; kind link: the href. */
  tags?: string[];
  progress?: number;
  href?: string;
};

export type Detail = {
  /** One sentence that says what this item is and what it asks of you. */
  summary: string;
  status: { label: string; tone: Fact['tone'] } | null;
  late: string;
  facts: Fact[];
  /** The long text: a task's description, a reminder's body, an event's description. */
  text: string;
  textLabel: string;
};

type Tr = (key: string, vars?: Record<string, string | number>) => string;
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DAY = 86_400_000;
const parse = (s: unknown): number => {
  if (typeof s !== 'string' || !s) return NaN;
  // A bare date is a day in the operator's own calendar, not midnight UTC.
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : s);
};

/** "en 3 días", "hace 13 días", "hoy", "mañana", "ayer". */
export function relDays(t: number, now: number, tr: Tr): string {
  const a = new Date(t); a.setHours(0, 0, 0, 0);
  const b = new Date(now); b.setHours(0, 0, 0, 0);
  const d = Math.round((a.getTime() - b.getTime()) / DAY);
  if (d === 0) return tr('rel.today');
  if (d === 1) return tr('rel.tomorrow');
  if (d === -1) return tr('rel.yesterday');
  return d > 0 ? tr('rel.in', { n: d }) : tr('rel.ago', { n: -d });
}

export function buildDetail(type: string, rec: Rec | null, ev: Rec, now: number, tr: Tr, fmt: (t: number, withTime: boolean) => string): Detail {
  const r = rec ?? {};
  const facts: Fact[] = [];
  const add = (f: Fact) => { if (f.value || f.kind === 'tags' || f.kind === 'progress') facts.push(f); };
  const when = (key: string, label: string, iso: unknown, withTime: boolean, lateIfPast = false): number => {
    const t = parse(iso);
    if (Number.isNaN(t)) return NaN;
    const past = t < now;
    add({ key, label, value: fmt(t, withTime), hint: relDays(t, now, tr), tone: lateIfPast && past ? 'rose' : '' });
    return t;
  };

  if (type === 'task') {
    const status = String(r.status ?? ev.meta ?? 'todo');
    const due = parse(r.due_date);
    const late = !Number.isNaN(due) && due < now - DAY / 2 && status !== 'done';
    const prio = String(r.priority ?? ev.priority ?? '');
    when('due', tr('f.due'), r.due_date, false, status !== 'done');
    if (prio) add({ key: 'priority', label: tr('f.priority'), value: tr(`prio.${prio}`), hint: tr(`prio.${prio}.hint`), tone: prio === 'urgent' ? 'rose' : prio === 'high' ? 'amber' : '' });
    if (r.context) add({ key: 'context', label: tr('f.context'), value: String(r.context), kind: 'mono' });
    if (Number(r.estimated_minutes) > 0) add({ key: 'estimate', label: tr('f.estimate'), value: tr('min', { n: Number(r.estimated_minutes) }) });
    if (Number(r.progress) > 0) add({ key: 'progress', label: tr('f.progress'), value: `${Number(r.progress)}%`, kind: 'progress', progress: Math.min(100, Number(r.progress)) });
    if (r.source) add({ key: 'source', label: tr('f.source'), value: String(r.source), hint: r.source_ref ? String(r.source_ref) : '' });
    when('created', tr('f.created'), r.created_at, true);
    if (r.started_at) when('started', tr('f.started'), r.started_at, true);
    // Last: the tags take a whole row.
    const tags = String(r.tags ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (tags.length) add({ key: 'tags', label: tr('f.tags'), value: '', kind: 'tags', tags });
    return {
      summary: tr(late ? 'sum.task.late' : status === 'done' ? 'sum.task.done' : 'sum.task', { when: Number.isNaN(due) ? '' : relDays(due, now, tr) }),
      status: { label: tr(`task.${status}`), tone: status === 'done' ? 'green' : status === 'blocked' ? 'rose' : status === 'in_progress' ? 'cyan' : '' },
      late: late ? tr('late', { when: relDays(due, now, tr) }) : '',
      facts, text: String(r.description ?? ''), textLabel: tr('text.task'),
    };
  }

  if (type === 'reminder') {
    const status = String(r.status ?? 'active');
    const at = parse(r.trigger_at);
    when('rings', tr('f.rings'), r.trigger_at, true, status === 'active');
    const rep = String(r.repeat ?? ev.meta ?? 'none');
    add({ key: 'repeat', label: tr('f.repeat'), value: tr(`repeat.${rep}`) });
    if (status === 'snoozed' && r.snoozed_until) when('snoozed', tr('f.snoozed'), r.snoozed_until, true);
    if (r.last_fired_at) when('fired', tr('f.fired'), r.last_fired_at, true);
    const via = [r.notify_telegram ? 'Telegram' : '', r.notify_mattermost ? 'Mattermost' : ''].filter(Boolean);
    if (rec) add({ key: 'via', label: tr('f.via'), value: via.length ? via.join(' · ') : tr('via.none'), hint: via.length ? '' : tr('via.none.hint') });
    if (r.task_id) add({ key: 'task', label: tr('f.linked_task'), value: String(r.task_id).slice(0, 8), kind: 'mono' });
    when('created', tr('f.created'), r.created_at, true);
    const late = !Number.isNaN(at) && at < now && status === 'active';
    return {
      summary: tr(late ? 'sum.reminder.late' : 'sum.reminder', { when: Number.isNaN(at) ? (ev.time ?? '') : `${relDays(at, now, tr)} · ${fmt(at, true).split(' ').pop()}` }),
      status: { label: tr(`reminder.${status}`), tone: status === 'fired' || status === 'dismissed' ? 'green' : status === 'snoozed' ? 'amber' : 'cyan' },
      late: late ? tr('late', { when: relDays(at, now, tr) }) : '',
      facts, text: String(r.body ?? ''), textLabel: tr('text.reminder'),
    };
  }

  if (type === 'event') {
    const status = String(r.status ?? (/draft/.test(String(ev.extra ?? '')) ? 'draft' : ''));
    const start = when('start', tr('f.start'), r.start_at, true);
    if (r.end_at) when('end', tr('f.end'), r.end_at, true);
    else if (Number(r.duration_minutes) > 0) add({ key: 'duration', label: tr('f.duration'), value: tr('min', { n: Number(r.duration_minutes) }) });
    const kind = String(r.type ?? String(ev.extra ?? '').split(' · ')[0] ?? '');
    if (kind) add({ key: 'kind', label: tr('f.kind'), value: tr(`event.kind.${kind}`) === `event.kind.${kind}` ? kind : tr(`event.kind.${kind}`) });
    if (r.location) add({ key: 'where', label: tr('f.where'), value: String(r.location), kind: r.location_url ? 'link' : 'text', href: r.location_url || undefined });
    const s = r.summary as Rec | undefined;
    if (s && (s.yes || s.maybe || s.no || s.pending)) add({ key: 'people', label: tr('f.people'), value: tr('people', { yes: s.yes ?? 0, maybe: s.maybe ?? 0, no: s.no ?? 0, pending: s.pending ?? 0 }), hint: r.min_attendees ? tr('people.min', { n: r.min_attendees }) : '' });
    if (Number(r.cost_per_person_cents) > 0) add({ key: 'cost', label: tr('f.cost'), value: `${(Number(r.cost_per_person_cents) / 100).toFixed(2)} ${r.cost_currency ?? ''}`.trim() });
    when('created', tr('f.created'), r.created_at, true);
    return {
      summary: tr(status === 'draft' ? 'sum.event.draft' : 'sum.event', { when: Number.isNaN(start) ? (ev.time ?? '') : relDays(start, now, tr) }),
      status: status ? { label: tr(`event.${status}`) === `event.${status}` ? status : tr(`event.${status}`), tone: status === 'draft' ? 'amber' : status === 'cancelled' ? 'rose' : status === 'completed' ? 'green' : 'cyan' } : null,
      late: '',
      facts, text: String(r.description ?? ''), textLabel: tr('text.event'),
    };
  }

  // Anything else the calendar shows (automations, renewals…): what the calendar itself says.
  if (ev.time) add({ key: 'time', label: tr('f.time'), value: String(ev.time) });
  if (ev.extra) add({ key: 'extra', label: tr('f.about'), value: String(ev.extra) });
  return { summary: '', status: null, late: '', facts, text: '', textLabel: '' };
}
