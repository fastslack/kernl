/** Imports an extension's office tab and builds the context it gets (the same as an extension page's). */
import type { OfficeTabMount } from '$shared/office-tab.js';
import { buildExtPageContext, type ExtPageContext } from '../ext-host.js';
import type { ExtOfficeTabInfo } from './ext-tabs.js';

const cache = new Map<string, Promise<OfficeTabMount>>();

/** The tab's mount function, imported once per bundle version. */
export function loadOfficeTab(info: ExtOfficeTabInfo): Promise<OfficeTabMount> {
	const key = `${info.slug}/${info.entry}@${info.version}#${info.export}`;
	let p = cache.get(key);
	if (!p) {
		const url = `/ext-assets/${info.slug}/${info.entry}?v=${encodeURIComponent(info.version)}`;
		p = import(/* @vite-ignore */ url).then((mod: Record<string, unknown>) => {
			const fn = mod?.[info.export];
			if (typeof fn !== 'function') throw new Error(`${info.slug}/${info.entry} does not export ${info.export}()`);
			return fn as OfficeTabMount;
		});
		p.catch(() => cache.delete(key));
		cache.set(key, p);
	}
	return p;
}

const contexts = new Map<string, ExtPageContext>();

/** The context a tab gets: the same as an extension page of that extension. */
export function officeTabContext(info: ExtOfficeTabInfo): ExtPageContext {
	let c = contexts.get(info.slug);
	if (!c) {
		c = buildExtPageContext({ view: info.slug, slug: info.slug, entry: info.entry, version: info.version });
		contexts.set(info.slug, c);
	}
	return c;
}
