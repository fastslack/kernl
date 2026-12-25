/**
 * The header's live boxes: «agents at work» (the kernel's running runs) and the boxes active extensions declare
 * (manifest `frontend.header`, listed by /api/manifest as `extHeader`). This module holds the extension list and
 * turns the raw answers into what the popovers draw; the components only render.
 */
import { writable } from 'svelte/store';

export type HeaderBoxIcon = 'pulse' | 'globe' | 'chart' | 'bolt' | 'users';
export interface ExtHeaderBox { slug: string; id: string; icon: HeaderBoxIcon; title: string | Record<string, string>; rpc: string }

export const extHeaderBoxes = writable<ExtHeaderBox[]>([]);

/** Publish the manifest's header boxes (called by the layout when /api/manifest arrives). */
export function setExtHeader(list: unknown): void {
	extHeaderBoxes.set((Array.isArray(list) ? list : []).filter(
		(b): b is ExtHeaderBox => !!b && typeof b.slug === 'string' && typeof b.id === 'string' && typeof b.rpc === 'string' && !!b.title
	));
}

/** A localized title: the locale's text, else English, else the first one. */
export function boxTitle(title: ExtHeaderBox['title'], locale: string): string {
	if (typeof title === 'string') return title;
	return title[locale] ?? title.en ?? Object.values(title)[0] ?? '';
}

export type Tone = 'good' | 'bad' | 'warn' | 'live' | 'muted';
export interface BoxRow { title: string; sub: string; value: string; tone: Tone | ''; href: string; group: string }
export interface BoxAnswer { count: number; rows: BoxRow[]; empty: string; more_href: string; more_label: string }

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
/** Only paths inside the dashboard: a box never sends the operator to another site from the header. */
const local = (v: unknown) => { const s = str(v, 500); return /^\/(?!\/)/.test(s) ? s : ''; };
const TONES: Tone[] = ['good', 'bad', 'warn', 'live', 'muted'];

/** An extension's answer, checked: at most 30 rows, plain text, local links only. */
export function parseBox(raw: unknown): BoxAnswer {
	const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
	const rows = (Array.isArray(a.rows) ? a.rows : []).slice(0, 30).flatMap((r): BoxRow[] => {
		const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
		const title = str(o.title, 120);
		if (!title) return [];
		const tone = TONES.includes(o.tone as Tone) ? (o.tone as Tone) : '';
		return [{ title, sub: str(o.sub), value: str(o.value, 24), tone, href: local(o.href), group: str(o.group, 60) }];
	});
	const count = Number(a.count);
	return { count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0, rows, empty: str(a.empty), more_href: local(a.more_href), more_label: str(a.more_label, 60) };
}

export interface ActiveRun {
	id: string; agent_id: string; agent_name: string; goal: string; started_at: string;
	flow_id: string; office: string; color: string; steps: number; focus: string;
}

/** The running runs, one per agent (its latest), the longest-running first. `ended`: ids to leave out. */
export function agentsAtWork(raw: unknown, ended?: ReadonlySet<string>): ActiveRun[] {
	const runs = (raw && typeof raw === 'object' && Array.isArray((raw as { runs?: unknown }).runs) ? (raw as { runs: unknown[] }).runs : []);
	const byAgent = new Map<string, ActiveRun>();
	for (const r of runs) {
		const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
		const run: ActiveRun = {
			id: str(o.id, 80), agent_id: str(o.agent_id, 80), agent_name: str(o.agent_name, 80) || '—', goal: str(o.goal, 300),
			started_at: str(o.started_at, 40), flow_id: str(o.flow_id, 80), office: str(o.office, 80),
			color: /^#[0-9a-f]{3,8}$/i.test(str(o.color)) ? str(o.color) : '', steps: Number(o.steps) || 0, focus: str(o.focus, 200),
		};
		if (!run.id || !run.agent_id || ended?.has(run.id)) continue;
		const had = byAgent.get(run.agent_id);
		if (!had || run.started_at > had.started_at) byAgent.set(run.agent_id, run);
	}
	return [...byAgent.values()].sort((a, b) => a.started_at.localeCompare(b.started_at));
}

/** 42 s · 12 min · 1 h 05 */
export function elapsed(fromIso: string, now: number): string {
	const ms = now - Date.parse(fromIso);
	if (!Number.isFinite(ms) || ms < 0) return '';
	const s = Math.floor(ms / 1000);
	if (s < 60) return `${s} s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m} min`;
	return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
