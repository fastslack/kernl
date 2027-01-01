/** How a draft reads on screen: its channel, its text, its title, and the one-line glance a row and a detail share. */
import { get } from 'svelte/store';
import { dateLocale, type Translate } from '../i18n/index.js';
import { requesterOf, cleanTitle, intentOf } from './review.js';

export type OutboxStatus = 'draft' | 'approved' | 'sending' | 'sent' | 'rejected' | 'failed';
export interface OutboxItem {
  id: string; project_id: string; flow_id: string; agent_id: string; channel: string; account_ref: string;
  payload: Record<string, unknown>; scheduled_for: string | null; status: OutboxStatus; review_note: string;
  sent_ref: string; error: string; created_at: string; sent_at?: string | null;
  preview: { title: string; body: string; meta?: Record<string, string>;
    /** A decision on the draft before approving it (where a request goes): written to payload[field]. */
    choice?: { field: string; label: string; value: string; options: Array<{ value: string; label: string; hint?: string; ready?: boolean }> } };
}
export interface OutboxProject { id: string; slug: string; name: string; home_flow_id?: string | null; offices?: Array<{ flow_id: string; name: string; active?: number | boolean }> }

/** A draft made for a project its agent named only in the request (a run with no project of its own) belongs to it all the same. */
export const withProject = (it: OutboxItem): OutboxItem =>
  it.project_id || typeof it.payload?.project_id !== 'string' ? it : { ...it, project_id: it.payload.project_id };

export type ChannelKind = 'post' | 'mail' | 'chat';
const CHANNELS: Record<string, ChannelKind> = {
  x_post: 'post', linkedin_post: 'post', tiktok_post: 'post', reddit_post: 'post', social_post: 'post', web_change: 'post', site_publish: 'post',
  email: 'mail', email_campaign: 'mail', whatsapp: 'chat',
};
export const channel = (c: string, t: Translate): { label: string; kind: ChannelKind } =>
  CHANNELS[c]
    ? { label: c === 'whatsapp' ? 'WhatsApp' : t(`inbox.channel.${c}`), kind: CHANNELS[c] }
    : { label: c.replace(/_/g, ' '), kind: c.includes('mail') ? 'mail' : c.includes('whatsapp') ? 'chat' : 'post' };
export const CHANNEL_HUE: Record<ChannelKind, string> = { mail: '#FBBF24', chat: '#34D399', post: '#38BDF8' };

/** A draft whose payload carries its own text; a request with none (a publish) shows its preview instead of an empty box. */
export const hasOwnText = (it: OutboxItem) => typeof it.payload.text === 'string' || typeof it.payload.body === 'string';

/** What the draft says: its own text, else the channel's preview. */
export function bodyOf(it: OutboxItem): string {
  const own = typeof it.payload.text === 'string' ? it.payload.text : typeof it.payload.body === 'string' ? it.payload.body : '';
  return own || it.preview?.body || it.preview?.title || '';
}
const firstLine = (it: OutboxItem, t: Translate) => bodyOf(it).split('\n').find((l) => l.trim()) ?? t('inbox.draft.no_text');

/** A mail reads by its subject, a draft with a title of its own by it, the rest by the first line of its text. */
export function rowTitle(it: OutboxItem, t: Translate): string {
  if (typeof it.payload.title === 'string' && it.payload.title.trim()) return it.payload.title.trim();
  // A publish says the site and what changes in its preview's title.
  if (it.channel === 'site_publish' && it.preview?.title) return it.preview.title;
  return channel(it.channel, t).kind === 'mail' && it.preview?.title && it.preview.title !== it.channel ? it.preview.title : firstLine(it, t);
}

/** Who asks, what (without the requester's tag) and what approving it does. */
export function glance(it: OutboxItem, agent: string, t: Translate) {
  const who = requesterOf(it, agent, t);
  const ch = channel(it.channel, t);
  return { who, title: cleanTitle(rowTitle(it, t), who), intent: intentOf(it, ch.label, ch.kind, t), ch };
}

/** The label in front of a draft's intent, by its status (the status is never shown: only this label). */
const INTENT_STATUSES = ['draft', 'failed', 'approved', 'sending', 'sent', 'rejected'] as const;
export const intentLabel = (status: string, t: Translate): string =>
  t(`inbox.outcome.${INTENT_STATUSES.find((s) => s === status) ?? 'draft'}`);

export function ago(iso: string, t: Translate): string {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (Number.isNaN(m)) return '';
  const n = Math.abs(m);
  if (n < 1) return t('inbox.ago.now');
  const when = m < 0 ? 'future' : 'past';
  return n < 60 ? t(`inbox.ago.${when}.min`, { n }) : n < 1440 ? t(`inbox.ago.${when}.h`, { n: Math.round(n / 60) }) : t(`inbox.ago.${when}.d`, { n: Math.round(n / 1440) });
}
export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString(get(dateLocale), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * A translated sentence cut at its `{placeholders}`, so the markup can set the values in bold:
 * `{#each rich($t('key'), { n }) as p}{#if p.b}<b>{p.s}</b>{:else}{p.s}{/if}{/each}`.
 */
export function rich(text: string, vals: Record<string, string | number>): Array<{ s: string; b: boolean }> {
  return text.split(/(\{\w+\})/).filter(Boolean).map((p) => {
    const m = /^\{(\w+)\}$/.exec(p);
    return m && m[1] in vals ? { s: String(vals[m[1]]), b: true } : { s: p, b: false };
  });
}

export const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·';

/** Each project keeps its own color across the Bandeja. */
const HUES = ['#22D3EE', '#A78BFA', '#F472B6', '#34D399', '#FBBF24', '#60A5FA', '#FB923C'];
export const projectHue = (projects: Array<{ id: string }>, id: string | null | undefined) =>
  HUES[Math.max(0, projects.findIndex((p) => p.id === id)) % HUES.length];
