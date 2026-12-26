/**
 * Tabs extensions add to the office modal (`frontend.officeTabs`, listed by the kernel in /api/manifest as
 * `extOfficeTabs`): an office of one of a tab's kinds shows it next to the core tabs. Contract:
 * assets/extensions/_shared/office-tab.ts. This is the pure part; office/ext-tab-loader.ts imports the bundles.
 */
import { writable } from 'svelte/store';

export interface ExtOfficeTabInfo {
	slug: string; extensionId?: string; id: string; icon: string; title: string | Record<string, string>;
	entry: string; version: string; export: string; kinds: string[];
}

export const extOfficeTabs = writable<ExtOfficeTabInfo[]>([]);

/** Publish the manifest's tabs (the layout calls it when /api/manifest arrives). */
export function setExtOfficeTabs(list: unknown): void {
	extOfficeTabs.set((Array.isArray(list) ? list : []).filter(
		(t): t is ExtOfficeTabInfo => !!t && typeof t.slug === 'string' && typeof t.id === 'string' && typeof t.entry === 'string'
			&& typeof t.export === 'string' && Array.isArray(t.kinds) && (typeof t.title === 'string' || (!!t.title && typeof t.title === 'object'))
	));
}

/** The modal's id for a tab: never the same as a core tab's. */
export const officeTabKey = (t: { slug: string; id: string }) => `ext:${t.slug}:${t.id}`;

const titleIn = (title: ExtOfficeTabInfo['title'], locale: string) =>
	typeof title === 'string' ? title : title[locale] ?? title.en ?? Object.values(title)[0] ?? '';

/** The kind a tab names to mean "the offices my extension created". */
export const OWN_OFFICE = 'own-office';

/**
 * The tabs an office shows, in manifest order, with their label in `locale`: those naming its kind, and those of the
 * extension that created it (`owner`, its source_extension_id) that ask for their own offices.
 */
export function tabsForKind(list: ExtOfficeTabInfo[], kind: string, locale: string, owner = ''): Array<ExtOfficeTabInfo & { key: string; label: string }> {
	return list.filter((t) => t.kinds.includes(kind) || (!!owner && t.extensionId === owner && t.kinds.includes(OWN_OFFICE))).map((t) => ({ ...t, key: officeTabKey(t), label: titleIn(t.title, locale) }));
}
