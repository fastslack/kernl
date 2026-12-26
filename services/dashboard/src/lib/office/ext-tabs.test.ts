import { describe, it, expect } from "bun:test";
import { get } from "svelte/store";
import { extOfficeTabs, officeTabKey, setExtOfficeTabs, tabsForKind } from "./ext-tabs.js";

const tab = (over: Record<string, unknown> = {}) => ({ slug: "acme", id: "work", icon: "branch", title: { es: "Trabajo", en: "Work" }, entry: "entry.js", version: "1", export: "mountOfficeTab", kinds: ["dev"], ...over });

describe("extension office tabs", () => {
	it("keeps well-formed tabs from the manifest only", () => {
		setExtOfficeTabs([tab(), { slug: "x" }, null, tab({ kinds: "dev" })]);
		expect(get(extOfficeTabs)).toHaveLength(1);
		setExtOfficeTabs(undefined);
		expect(get(extOfficeTabs)).toEqual([]);
	});
	it("an office of a kind gets that kind's tabs, titled in the operator's language", () => {
		const list = [tab(), tab({ id: "e2e", title: "E2E", kinds: ["dev", "ops"] }), tab({ slug: "other", id: "x", kinds: ["ops"] })] as never;
		expect(tabsForKind(list, "dev", "es").map((t) => [t.key, t.label])).toEqual([["ext:acme:work", "Trabajo"], ["ext:acme:e2e", "E2E"]]);
		expect(tabsForKind(list, "dev", "nl")[0].label).toBe("Work");
		expect(tabsForKind(list, "general", "es")).toEqual([]);
		expect(officeTabKey({ slug: "acme", id: "work" })).toBe("ext:acme:work");
	});
});

describe('tabs of the extension that created the office', () => {
	const own = { slug: 'career', extensionId: 'com.kernl.career', id: 'work', icon: 'grid', title: 'Work', entry: 'frontend/entry.js', version: '1', export: 'mountOfficeTab', kinds: ['own-office'] };
	it('shows on its own office only, whatever the kind', () => {
		expect(tabsForKind([own], 'general', 'en', 'com.kernl.career').map((t) => t.key)).toEqual(['ext:career:work']);
		expect(tabsForKind([own], 'general', 'en', 'com.kernl.sales')).toEqual([]);
		expect(tabsForKind([own], 'general', 'en', '')).toEqual([]);
	});
	it('a tab without an extension id never matches by owner', () => {
		expect(tabsForKind([{ ...own, extensionId: undefined }], 'general', 'en', '')).toEqual([]);
	});
});
