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
