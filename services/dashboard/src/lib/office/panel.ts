/**
 * The office control panel's data (GET /api/offices/:id/summary) and the few
 * pure decisions the page makes with it.
 */
export type AgentState = 'question' | 'blocked' | 'running' | 'ready' | 'off';
export type Tone = 'idle' | 'work' | 'wait' | 'done' | 'bad';

export interface Stage { id: string; label: string; count: number; hint?: string; tone?: Tone; href?: string }
export interface Need { id: string; label: string; severity?: 'block' | 'warn'; href?: string }
export interface Result { id: string; label: string; value: number | string | null; unit?: string; hint?: string }
export interface Agent {
  id: string; name: string; role: string; state: AgentState; pause_reason: string;
  last_run: { status: string; at: string; error: string } | null;
  next_run_at: string | null; runs_7d: number; failed_7d: number; tokens_7d: number; cost_7d: number | null;
}
export interface Summary {
  office: { id: string; name: string; description: string; kind: string; color: string; paused: boolean; source_extension_id: string };
  project_id: string | null;
  health: { state: 'ok' | 'attention' | 'blocked'; needs: Need[] };
  waiting: number;
  flow: { stages: Stage[]; side: Stage[] } | null;
  team: Agent[];
  inbox: { drafts: number; failed: number; questions: number; letters: number; items: Array<{ id: string; channel: string; title: string; created_at: string; project_id: string | null }> };
  activity: { running: number; runs_24h: number; failed_24h: number; runs_7d: number; failed_7d: number; tokens_7d: number; cost_7d: number | null };
  results: Result[];
  page: string | null;
  projects: number;
  generated_at: string;
}
export interface OfficeCard {
  id: string; name: string; kind: string; color: string; paused: boolean; state: 'ok' | 'attention' | 'blocked';
  needs: number; waiting: number; running: number; agents: number; has_flow: boolean; page: string | null;
}

export const TONE_COLOR: Record<Tone, string> = { idle: '#94A3B8', work: '#22D3EE', wait: '#FBBF24', done: '#34D399', bad: '#F43F5E' };
export const STATE_COLOR: Record<AgentState, string> = { question: '#FBBF24', blocked: '#F43F5E', running: '#22D3EE', ready: '#34D399', off: '#64748B' };
export const HEALTH_COLOR = { ok: '#34D399', attention: '#FBBF24', blocked: '#F43F5E' } as const;

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000]];

/** "5 minutes ago" / "in 2 hours", in the reader's language. Under a minute is "now". */
export function relative(iso: string | null | undefined, now: number, locale: string): string {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const diff = at - now;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  for (const [unit, ms] of UNITS) {
    if (Math.abs(diff) >= ms) return rtf.format(Math.round(diff / ms), unit);
  }
  return rtf.format(0, 'minute');
}

/** 1234 → "1.2k", 2500000 → "2.5M": a tile has room for five characters. */
export function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function money(usd: number): string {
  return usd >= 100 ? `$${Math.round(usd)}` : `$${usd.toFixed(2)}`;
}

/** A result as the page prints it; null when there is no data to print. */
export function resultText(r: Result): string | null {
  if (r.value == null) return null;
  const v = typeof r.value === 'number' ? compact(r.value) : r.value;
  if (!r.unit) return v;
  return r.unit === '%' ? `${v}%` : `${v} ${r.unit}`;
}

/** Whether work moves from this stage to the next: something is in it and it is not the operator's turn. */
export function flows(stages: Stage[], i: number): boolean {
  return i < stages.length - 1 && stages[i].count > 0 && stages[i].tone !== 'wait';
}

/** The inbox, narrowed to what this office (and project) put in it. */
export function inboxHref(officeId: string, projectId?: string | null, item?: string): string {
  const q = new URLSearchParams({ kind: 'approve', office: officeId });
  if (projectId) q.set('project', projectId);
  if (item) q.set('item', item);
  return `/inbox?${q.toString()}`;
}
