/**
 * Where a sent request is now: the issue it opened, matched with the development engine's tickets
 * (`devops.engineTickets`), as one line of steps. Only what the board says is claimed: with no board, or an old issue
 * it no longer lists, there is nothing to show but the link.
 */
import type { Translate } from '../i18n/index.js';

export interface EngineTicket {
  id: string; title?: string; parent_id: string; state: string; external_url: string; pr_url: string; question: string; last_error: string; state_since?: string;
}
export type TrackTone = 'wait' | 'live' | 'stuck' | 'done' | 'closed';
export interface Track { step: number; tone: TrackTone; now: string; reason: string; parts: string; prs: string[]; since: string; /** The tickets it is worked as: its own and its parts'. */ ids: string[] }

/** The stages, as keys of the inbox dictionary. */
export const STEPS = ['inbox.track.step.created', 'inbox.track.step.taken', 'inbox.track.step.coding', 'inbox.track.step.review', 'inbox.track.step.merging', 'inbox.track.step.done'] as const;

const STEP_OF: Record<string, number> = {
  triage: 1, ready: 1, needs_input: 1, blocked: 1, split: 2, coding: 2, proving: 2,
  pr_open: 3, checking: 3, verifying: 3, reviewing: 3, awaiting_approval: 3, queued_merge: 3,
  merging: 4, ci_watch: 4, post_merge: 4, post_merge_red: 4, commenting: 4, done: 5, failed: 2,
};
/** The states with a line of their own (`inbox.track.now.<state>`). */
const NOW_OF = new Set(['triage', 'ready', 'coding', 'proving', 'pr_open', 'checking', 'verifying', 'reviewing', 'awaiting_approval', 'queued_merge', 'merging', 'ci_watch', 'post_merge', 'commenting', 'done', 'needs_input', 'blocked', 'post_merge_red', 'failed', 'discarded', 'reverted']);
const nowOf = (state: string, t: Translate) => (NOW_OF.has(state) ? t(`inbox.track.now.${state}`) : '');
const STUCK = new Set(['needs_input', 'blocked', 'post_merge_red', 'failed']);
const CLOSED = new Set(['discarded', 'reverted']);
/** How long an issue the board does not list still reads as «waiting to be taken». */
const FRESH_MS = 24 * 3_600_000;

/** The issue a sent item opened (its `sent_ref`), as a link with a short name. */
export function issueOf(ref: string | null | undefined): { url: string; label: string } | null {
  const m = /^https?:\/\/[^/]+\/(?:.+?\/)?([^/]+?)(?:\/-)?\/(?:issues|work_items)\/(\d+)\/?$/.exec(ref ?? '');
  return m ? { url: ref!, label: `${m[1]}#${m[2]}` } : null;
}

const stepOf = (t: Pick<EngineTicket, 'state' | 'pr_url'>) => (STUCK.has(t.state) && t.pr_url ? Math.max(3, STEP_OF[t.state]) : STEP_OF[t.state] ?? 1);

/** The progress of a sent item; `tickets` is null when the board could not be read. */
export function trackOf(ref: string, sentAt: string | null | undefined, tickets: EngineTicket[] | null, tr: Translate, now = Date.now()): Track | null {
  const issue = issueOf(ref);
  if (!issue || !tickets) return null;
  const t = tickets.find((x) => x.external_url === issue.url && !x.parent_id);
  if (!t) {
    const age = now - Date.parse(sentAt ?? '');
    return age < FRESH_MS ? { step: 0, tone: 'wait', now: tr('inbox.track.waiting'), reason: '', parts: '', prs: [], since: sentAt ?? '', ids: [] } : null;
  }
  return trackOfTicket(t, tickets.filter((x) => x.parent_id === t.id), tr);
}

/** The progress of an issue the engine has, by itself and its parts. */
export function trackOfTicket(t: Omit<EngineTicket, 'external_url' | 'parent_id'>, parts: Array<Omit<EngineTicket, 'external_url' | 'parent_id'>>, tr: Translate): Track {
  const prs = [...new Set([t, ...parts].map((x) => x.pr_url).filter(Boolean))];
  const base = { reason: '', parts: '', prs, since: t.state_since ?? '', ids: [t.id, ...parts.map((x) => x.id)] };
  if (t.state === 'split' && parts.length) {
    const open = parts.filter((x) => x.state !== 'done' && !CLOSED.has(x.state));
    const label = tr('inbox.track.parts', { done: parts.length - open.length, n: parts.length });
    if (!open.length) return { ...base, step: 4, tone: 'live', now: tr('inbox.track.closing'), parts: label };
    const stuck = open.find((x) => STUCK.has(x.state));
    const slow = stuck ?? open.reduce((a, b) => (stepOf(b) < stepOf(a) ? b : a));
    return { ...base, step: stepOf(slow), tone: stuck ? 'stuck' : 'live', now: nowOf(slow.state, tr) || slow.state,
      reason: stuck ? stuck.question || stuck.last_error : '', parts: label, since: slow.state_since ?? base.since };
  }
  const tone: TrackTone = t.state === 'done' ? 'done' : CLOSED.has(t.state) ? 'closed' : STUCK.has(t.state) ? 'stuck' : 'live';
  return { ...base, step: CLOSED.has(t.state) ? (t.pr_url ? 3 : 1) : stepOf(t), tone, now: nowOf(t.state, tr) || tr('inbox.track.running'), reason: tone === 'stuck' ? t.question || t.last_error : tone === 'closed' ? t.last_error : '' };
}
