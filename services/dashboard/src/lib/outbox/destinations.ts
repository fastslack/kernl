/**
 * Where a draft can go, as one list the detail shows as cards: its channel's own destinations (the draft's `choice`,
 * e.g. an issue, an office, by hand), or its plain send, and always «another office or project» — the hand-off. One
 * control decides where it goes; the main button does what the chosen card says.
 */
import type { Translate } from '../i18n/index.js';
import type { OutboxItem, OutboxProject } from './view.js';

export type DestKind = 'option' | 'send' | 'retry' | 'handoff';
export interface Dest { id: string; kind: DestKind; value?: string; label: string; hint: string; ready: boolean; /** The office this destination reaches, by name. */ office?: string; /** A letter straight to this office. */ flowId?: string }

const NOT_READY = /\s*\(no disponible\)\s*$/i;

/** A channel option the server says it cannot take now (`ready: false`, or the older «(no disponible)» label). */
export const optionReady = (o: { label: string; ready?: boolean }) => o.ready !== false && !NOT_READY.test(o.label);

/** Confidential, whether the agent sent the flag as a boolean or as the string "true". */
export const isConfidential = (p: Record<string, unknown>) =>
  p.confidential === true || (typeof p.confidential === 'string' && p.confidential.trim().toLowerCase() === 'true');

export const HANDOFF_ID = 'handoff';
export const handoffDest = (t: Translate): Dest => ({
  id: HANDOFF_ID, kind: 'handoff', ready: true, label: t('inbox.dest.handoff.label'), hint: t('inbox.dest.handoff.hint'),
});

/**
 * The office that takes a draft's issue: the one development office of its project that works from the board. The
 * operator picks the office; the issue is how it gets there. Undefined when there is none, or more than one.
 */
export function issueOffice(it: OutboxItem, flows: OfficeFlow[], projects: OutboxProject[]): OfficeFlow | undefined {
  const by = flows.filter((f) => officeRoute(f, projects, it.project_id, it) === 'issue');
  return by.length === 1 ? by[0] : undefined;
}

/** What sending to that office does, in one line: «acme/web» comes from the channel's own hint. */
export function issueHint(it: OutboxItem, t: Translate): string {
  const o = issueOption(it);
  const path = /^[\w.-]+(?:\/[\w.-]+)+(?=[,:]|$)/.exec(o?.hint ?? '')?.[0] ?? '';
  return t('inbox.dest.issue_hint', { what: `${(o?.label ?? 'issue').replace(/^Issue/, 'issue')}${path ? ` (${path})` : ''}` });
}

/** Every destination of a draft (or a failed send), in the order the cards show them. */
export function destinationsOf(it: OutboxItem, intent: string, kind: 'post' | 'mail' | 'chat', t: Translate, viaIssue?: OfficeFlow, flows: OfficeFlow[] = []): Dest[] {
  const out: Dest[] = [];
  if (it.status === 'failed') {
    out.push({ id: 'retry', kind: 'retry', ready: true, label: t('inbox.dest.retry'), hint: intent });
  } else {
    const c = it.preview?.choice;
    if (c?.options.length) {
      for (const o of c.options) {
        if (viaIssue && o.value === 'issue') {
          out.push({ id: 'opt:issue', kind: 'option', value: o.value, label: viaIssue.name, hint: issueHint(it, t), ready: true, office: viaIssue.name });
          continue;
        }
        if (o.value.startsWith('office:')) {
          const label = o.label.replace(NOT_READY, '').replace(/^Oficina\s+/i, '');
          out.push({ id: `opt:${o.value}`, kind: 'option', value: o.value, label, hint: o.hint ?? '', ready: optionReady(o), office: label });
          continue;
        }
        out.push({ id: `opt:${o.value}`, kind: 'option', value: o.value, label: o.label.replace(NOT_READY, ''), hint: o.hint ?? '', ready: optionReady(o) });
      }
    } else {
      const label = kind === 'post' && it.channel === 'web_change' ? t('inbox.dest.send.manual') : t(`inbox.dest.send.${kind}`);
      out.push({ id: 'send', kind: 'send', ready: it.payload.rehearsal !== true, label, hint: it.payload.rehearsal === true ? t('inbox.dest.rehearsal_hint') : intent });
    }
  }
  if (it.channel === 'web_change') {
    // A request for work can go to any office with a lead, one click each; not back to the one that asked.
    const listed = new Set(out.map((d) => d.value ?? ''));
    const offices: Dest[] = flows.filter((f) => f.has_lead && f.id !== it.flow_id && !listed.has(`office:${f.id}`))
      .map((f) => ({ id: `hand:${f.id}`, kind: 'handoff', ready: true, label: f.name, office: f.name, flowId: f.id,
        hint: f.paused ? t('inbox.dest.office.paused') : t('inbox.dest.office.now') }));
    const manual = out.findIndex((d) => d.value === 'manual');
    out.splice(manual < 0 ? out.length : manual, 0, ...offices);
  }
  out.push(handoffDest(t));
  return out;
}

/** The card a draft opens on: the destination its choice holds, else its send. */
export function defaultDest(dests: Dest[], it: OutboxItem): string {
  const v = it.preview?.choice?.value;
  return (v !== undefined && dests.find((d) => d.kind === 'option' && d.value === v)?.id) || dests[0]?.id || HANDOFF_ID;
}

/** What the main button says for the chosen card. */
export function primaryLabel(d: Dest | undefined, kind: 'post' | 'mail' | 'chat', t: Translate, office = ''): string {
  if (!d) return t('inbox.main.approve');
  if (d.office) return t('inbox.main.handoff_to', { office: d.office });
  if (d.kind === 'handoff') return office ? t('inbox.main.handoff_to', { office }) : t('inbox.main.handoff');
  if (d.kind === 'retry') return t('inbox.main.retry');
  if (d.kind === 'option') return t('inbox.main.approve_option', { label: d.label });
  return kind === 'mail' || kind === 'chat' ? t('inbox.main.approve_send') : t('inbox.main.approve');
}

/** The office choices for a project: its own active offices first, then every other one. */
export function officeChoices(projects: OutboxProject[], flows: Array<{ id: string; name: string }>, projectId: string, skip = '') {
  const own = (projects.find((p) => p.id === projectId)?.offices ?? [])
    .filter((o) => o.active !== 0 && o.active !== false && o.flow_id !== skip)
    .map((o) => ({ id: o.flow_id, name: flows.find((f) => f.id === o.flow_id)?.name ?? o.name }));
  return { own, rest: flows.filter((f) => !own.some((o) => o.id === f.id)) };
}

/** An office as the pickers need it. `has_lead` is absent on a kernel that does not report it. */
export interface OfficeFlow { id: string; name: string; kind?: string; has_lead?: boolean; paused?: number }

/** Keep only what the pickers use from GET /api/agents/flows, active offices only. */
export const officeFlows = (res: unknown): OfficeFlow[] =>
  ((Array.isArray(res) ? res : (res as { flows?: unknown[] } | null)?.flows) ?? [])
    .filter((f): f is OfficeFlow & { active?: number } => (f as { active?: number }).active !== 0)
    .map((f) => ({ id: f.id, name: f.name, kind: f.kind, has_lead: f.has_lead, paused: f.paused }));

/** The draft's own «open an issue» destination, when it can be used now. */
export const issueOption = (it: OutboxItem | undefined) =>
  it?.status === 'draft' ? it.preview?.choice?.options.find((o) => o.value === 'issue' && optionReady(o)) : undefined;

/**
 * How an item reaches an office: a letter to its lead, or, for a development office with no lead (its engine takes
 * work from the board), the draft's own issue, only when the office serves the draft's project. `none`: nobody there
 * would receive it, so it cannot be picked.
 */
export function officeRoute(f: OfficeFlow, projects: OutboxProject[], projectId: string, it?: OutboxItem): 'lead' | 'issue' | 'none' {
  if (f.has_lead !== false) return 'lead';
  const serves = !!it && it.project_id === projectId && officeChoices(projects, [f], projectId).own.some((o) => o.id === f.id);
  return f.kind === 'devops' && serves && issueOption(it) ? 'issue' : 'none';
}

/** The payload with the operator's note at the end of its text: an issue has no other place for it. Added once, so a retry is safe. */
export function withNote(payload: Record<string, unknown>, note: string, t: Translate): Record<string, unknown> {
  const tail = `\n\n${t('inbox.handoff.msg.note', { note: note.trim() })}`;
  const body = String(payload.body ?? '');
  return note.trim() && !body.endsWith(tail) ? { ...payload, body: body + tail } : payload;
}

/**
 * The office to preselect when the project changes: keep the current one if it serves the project, else the project's
 * first office that is not `avoid` (the office that asked: handing it back to itself is rarely the point). `can` leaves
 * out the offices that cannot take the item; '' when none can.
 */
export function officeFor(choices: { own: Array<{ id: string }>; rest: Array<{ id: string }> }, current: string, avoid = '', can: (id: string) => boolean = () => true): string {
  const mine = choices.own.filter((o) => can(o.id));
  const others = choices.rest.filter((o) => can(o.id));
  if (current && current !== avoid && mine.some((o) => o.id === current)) return current;
  const own = mine.find((o) => o.id !== avoid) ?? mine[0];
  if (own) return own.id;
  return others.some((o) => o.id === current) ? current : (others.find((o) => o.id !== avoid) ?? others[0])?.id ?? '';
}
