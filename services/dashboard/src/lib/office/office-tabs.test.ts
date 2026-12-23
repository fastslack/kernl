import { describe, it, expect } from "bun:test";
import { normalizeTab, officeTabList, resolveTab } from "./office-tabs.js";

const tr = (k: string) => k;
const base = { hasWork: false, workLabel: "Work", ext: [], inboxCount: 0, agents: 3, working: 0, hostBroken: false };

describe("normalizeTab", () => {
  it("maps old tab ids", () => {
    expect(normalizeTab("panels")).toBe("work");
    expect(normalizeTab("questions")).toBe("today");
    expect(normalizeTab("general")).toBe("settings");
    expect(normalizeTab("repo")).toBe("settings");
    expect(normalizeTab("projects")).toBe("settings");
    expect(normalizeTab("environment")).toBe("settings");
  });
  it("keeps current ids and extension tabs", () => {
    expect(normalizeTab("today")).toBe("today");
    expect(normalizeTab("team")).toBe("team");
    expect(normalizeTab("ext:devops:repos")).toBe("ext:devops:repos");
  });
  it("drops unknown ids", () => {
    expect(normalizeTab("bogus")).toBeNull();
    expect(normalizeTab(null)).toBeNull();
  });
});

describe("officeTabList", () => {
  it("hides work for an office without work views", () => {
    expect(officeTabList(base, tr).map((t) => t.id)).toEqual(["today", "reports", "team", "settings"]);
  });
  it("puts extension tabs between work and team", () => {
    const ids = officeTabList({ ...base, hasWork: true, workLabel: "Issues", ext: [{ key: "ext:acme:repos", label: "Repos", icon: "branch" }], inboxCount: 2, working: 1 }, tr).map((t) => t.id);
    expect(ids).toEqual(["today", "reports", "work", "ext:acme:repos", "team", "settings"]);
  });
  it("labels work with the office's own title and flags waiting items on today", () => {
    const list = officeTabList({ ...base, hasWork: true, workLabel: "Issues", inboxCount: 4 }, tr);
    expect(list.find((t) => t.id === "work")?.label).toBe("Issues");
    const today = list.find((t) => t.id === "today");
    expect(today?.count).toBe(4);
    expect(today?.warn).toBe(true);
  });
  it("shows no count on today when nothing waits", () => {
    const today = officeTabList(base, tr).find((t) => t.id === "today");
    expect(today?.count).toBeUndefined();
    expect(today?.warn).toBe(false);
  });
});

describe('resolveTab', () => {
	const ids = ['today', 'ext:devops:repos', 'team', 'settings'];
	it('keeps a tab the office has', () => {
		expect(resolveTab('team', ids)).toBe('team');
		expect(resolveTab('ext:devops:repos', ids)).toBe('ext:devops:repos');
	});
	it('a tab the office lacks lands on Today, so the body is never blank', () => {
		expect(resolveTab('work', ids)).toBe('today');
		expect(resolveTab('ext:devops:approvals', ids)).toBe('today');
	});
	it('a bare word names an extension tab by its id (?tab=repos)', () => {
		expect(resolveTab('today', ids, 'repos')).toBe('ext:devops:repos');
		expect(resolveTab('today', ids, 'nothing')).toBe('today');
	});
});
