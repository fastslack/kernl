/**
 * The «In progress» and «Resolved» views of the Inbox: a ticket's events (`devops.ticketHistory`) as the states it went through,
 * how long it stayed in each, and what happened meanwhile.
 */
import type { Translate } from '../i18n/index.js';

export interface ResolvedTicket {
  id: string; repo_id: string; repo: string; title: string; state: string; state_since: string; created_at: string;
  external_id: string; external_url: string; pr_url: string; project_id: string; parts: number;
}
/** Whose move an open ticket is (`devops.openTickets`). */
export type OpenGroup = 'waiting' | 'stuck' | 'moving';
/** An open one. `now` is where it is: its own state, or for a split issue the one of the part that holds it back. */
export interface OpenTicket extends ResolvedTicket { parts_done: number; now: string; now_since: string; group: OpenGroup }
/** With the engine for longer than this in one state, it reads as not moving. */
const QUIET_MS = 24 * 3_600_000;
export const isQuiet = (x: Pick<OpenTicket, 'group' | 'now_since'>, now = Date.now()) => x.group === 'moving' && now - Date.parse(x.now_since) > QUIET_MS;
export interface TicketEvent { at: string; kind: string; state: string; text: string }
export interface TicketFull extends ResolvedTicket {
  part: string; body: string; branch: string; merged_sha: string; coder_slug: string; attempts: number; question: string; last_error: string;
  events: TicketEvent[]; more_events: boolean;
}
export interface TicketHistory { ticket: TicketFull; parts: TicketFull[] }

/** The engine's event kinds that have a label (`inbox.resolved.ev.<kind>`); the rest read as «Note». */
const EVENTS = new Set(['intake', 'ticket', 'approve', 'comment', 'error', 'host', 'skip', 'works', 'refused', 'wait', 'env', 'step', 'rebase', 'held', 'auto', 'red', 'close', 'part', 'fix', 'moved', 'stop', 'ask', 'reconcile', 'loop', 'left', 'check', 'hold', 'edited', 'send_back', 'revert']);
/** Housekeeping: only shown with the technical detail. */
const TECHNICAL = new Set(['ticket', 'host', 'skip', 'reconcile', 'step', 'rebase', 'env', 'error', 'suite', 'e2e', 'queue']);
/** The states with a name of their own (`inbox.resolved.st.<state>`). */
const STATES = new Set(['triage', 'ready', 'split', 'coding', 'proving', 'pr_open', 'checking', 'verifying', 'reviewing', 'awaiting_approval', 'queued_merge', 'merging', 'ci_watch', 'post_merge', 'post_merge_red', 'commenting', 'done', 'needs_input', 'blocked', 'failed', 'discarded', 'reverted']);

export const stateName = (s: string, t: Translate) => (STATES.has(s) ? t(`inbox.resolved.st.${s}`) : s.replace(/_/g, ' '));
export const eventName = (k: string, t: Translate) => t(`inbox.resolved.ev.${EVENTS.has(k) ? k : 'note'}`);

export type Tone = 'done' | 'stuck' | 'closed' | 'wait' | 'live';
export const toneOf = (s: string): Tone =>
  s === 'done' ? 'done' : s === 'discarded' || s === 'reverted' ? 'closed' : s === 'awaiting_approval' ? 'wait' : ['needs_input', 'blocked', 'failed', 'post_merge_red'].includes(s) ? 'stuck' : 'live';

export interface Note { at: string; kind: string; /** What a person or an agent wrote, when the event quotes it. */ said: string; text: string; times: number; technical: boolean }
/** One state: when it began, how long it lasted (null for the last one) and what was logged while in it. */
export interface Step { state: string; at: string; ms: number | null; notes: Note[]; /** The state it is in now, of a ticket still open. */ running?: boolean }

/** The events as steps. What came before the first state (its arrival) is a step with no state. `now` times the last one. */
export function stepsOf(events: TicketEvent[], now = 0): Step[] {
  const steps: Step[] = [];
  for (const e of events) {
    if (e.state) {
      const prev = steps[steps.length - 1];
      if (prev) prev.ms = Math.max(0, Date.parse(e.at) - Date.parse(prev.at));
      steps.push({ state: e.state, at: e.at, ms: null, notes: [] });
      continue;
    }
    if (!steps.length) steps.push({ state: '', at: e.at, ms: null, notes: [] });
    const notes = steps[steps.length - 1].notes;
    const same = notes[notes.length - 1];
    // A retry logs the same line every minute, with another run id: one note that says how many times.
    if (same && same.kind === e.kind && shape(same.text) === shape(e.text)) { same.times++; continue; }
    const quoted = ['comment', 'refused', 'works', 'ask', 'part'].includes(e.kind) ? e.text.split(' — ').slice(1).join(' — ') : '';
    notes.push({ at: e.at, kind: e.kind, said: quoted.trim(), text: e.text, times: 1, technical: TECHNICAL.has(e.kind) });
  }
  const last = steps[steps.length - 1];
  if (now && last && !['done', 'closed'].includes(toneOf(last.state))) { last.ms = Math.max(0, now - Date.parse(last.at)); last.running = true; }
  return steps;
}
const shape = (s: string) => s.replace(/[\w-]*\d[\w-]*/g, '#');

/** A length of time in its two largest units: «3 d 4 h», «12 min», «40 s». */
export function lasted(ms: number, t: Translate): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return t('inbox.resolved.time.s', { n: Math.round(ms / 1000) });
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  const parts = d ? [t('inbox.resolved.time.d', { n: d }), h ? t('inbox.resolved.time.h', { n: h }) : ''] : h ? [t('inbox.resolved.time.h', { n: h }), m ? t('inbox.resolved.time.min', { n: m }) : ''] : [t('inbox.resolved.time.min', { n: m })];
  return parts.filter(Boolean).join(' ');
}

/** `repo#12`, or just the repo for a ticket with no issue. */
export const numberOf = (x: { repo: string; external_id: string }) => (x.external_id ? `${x.repo}#${x.external_id}` : x.repo);
/** A link only when it is one: a local forge may keep a path there. */
export const linkOf = (u: string) => (/^https?:\/\//.test(u) ? u : '');
export const mrOf = (u: string) => `MR !${/(\d+)\/?$/.exec(u)?.[1] ?? ''}`;
