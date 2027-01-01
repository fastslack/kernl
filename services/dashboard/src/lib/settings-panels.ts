/**
 * Sections extensions draw in Settings (`frontend.settingsPanel`, listed by the kernel in /api/manifest as
 * `extSettingsPanels`). Contract: assets/extensions/_shared/settings-panel.ts.
 */
import { writable } from 'svelte/store';

export interface ExtSettingsPanelInfo {
	slug: string; title: string | Record<string, string>; icon: string; entry: string; version: string; export: string;
}

export const extSettingsPanels = writable<ExtSettingsPanelInfo[]>([]);

/** Publish the manifest's panels (the layout calls it when /api/manifest arrives). */
export function setExtSettingsPanels(list: unknown): void {
	extSettingsPanels.set((Array.isArray(list) ? list : []).filter(
		(p): p is ExtSettingsPanelInfo => !!p && typeof p.slug === 'string' && typeof p.entry === 'string' && typeof p.export === 'string'
			&& (typeof p.title === 'string' || (!!p.title && typeof p.title === 'object'))
	));
}

/**
 * The section each panel shows in: its extension's own, when it also declares plain settings, or `ext-<slug>`.
 * `own` says the panel brings a section of its own, so Settings has to add it to the menu.
 */
export function placePanels<P extends { slug: string }>(panels: P[], sections: Array<{ extension: string; id: string }>): Array<P & { section: string; own: boolean }> {
	return panels.map((p) => {
		const s = sections.find((x) => x.extension === p.slug);
		return { ...p, section: `ext-${s?.id ?? p.slug}`, own: !s };
	});
}
