/**
 * The office modal's tabs: Today, Reports, Work (the office's own panel views), the tabs extensions add, Team and Settings.
 * Older links name tabs that were folded into these; they still land somewhere sensible.
 */
export type CoreTab = 'today' | 'reports' | 'work' | 'team' | 'settings';
export type OfficeTabId = CoreTab | `ext:${string}`;

export interface TabItem {
	id: OfficeTabId;
	icon: string;
	label: string;
	count?: number;
	live?: boolean;
	warn?: boolean;
}

const CORE: readonly string[] = ['today', 'reports', 'work', 'team', 'settings'];
const LEGACY: Record<string, CoreTab> = {
	panels: 'work',
	questions: 'today',
	general: 'settings',
	repo: 'settings',
	projects: 'settings',
	environment: 'settings',
};

/** A tab id from a link or an old caller, as one of today's tabs; null when it names nothing. */
export function normalizeTab(requested: string | null | undefined): OfficeTabId | null {
	if (!requested) return null;
	if (CORE.includes(requested)) return requested as CoreTab;
	if (requested.startsWith('ext:')) return requested as OfficeTabId;
	return LEGACY[requested] ?? null;
}

export interface TabListInput {
	hasWork: boolean;
	workLabel: string;
	ext: Array<{ key: string; label: string; icon: string }>;
	inboxCount: number;
	agents: number;
	working: number;
	hostBroken: boolean;
}

/** The tabs in order: today, reports, work (only when the office declares work views), extension tabs, team, settings. */
export function officeTabList(o: TabListInput, tr: (key: string) => string): TabItem[] {
	return [
		{ id: 'today', icon: 'grid', label: tr('office.panel.tab_today'), count: o.inboxCount || undefined, warn: o.inboxCount > 0, live: o.working > 0 },
		{ id: 'reports', icon: 'folder', label: tr('office.panel.tab_reports') },
		...(o.hasWork ? [{ id: 'work', icon: 'activity', label: o.workLabel } as TabItem] : []),
		...o.ext.map((e) => ({ id: e.key as OfficeTabId, icon: e.icon, label: e.label })),
		{ id: 'team', icon: 'users', label: tr('office.panel.tab_team'), count: o.agents, live: o.working > 0 },
		{ id: 'settings', icon: 'sliders', label: tr('office.panel.tab_settings'), warn: o.hostBroken },
	];
}

/**
 * The tab to show, once the office's tabs are known: the one asked for when the office has it, else an extension tab
 * a bare word names (`?tab=repos`), else Today — a link to a tab the office lacks never opens on an empty body.
 */
export function resolveTab(current: string, ids: readonly string[], word = ''): OfficeTabId {
	if (word) {
		const named = ids.find((id) => id.startsWith('ext:') && id.endsWith(`:${word}`));
		if (named) return named as OfficeTabId;
	}
	return (ids.includes(current) ? current : 'today') as OfficeTabId;
}
