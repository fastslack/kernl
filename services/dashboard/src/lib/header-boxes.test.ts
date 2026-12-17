import { describe, it, expect } from "bun:test";
import { agentsAtWork, boxTitle, elapsed, parseBox } from "./header-boxes.js";

describe("header boxes", () => {
	it("an extension's answer keeps plain rows and local links only", () => {
		const b = parseBox({ count: 3, rows: [
			{ title: "acme.example", sub: "/precios · Google", value: 2, tone: "live", href: "/growth?office=analytics", group: "Ahora" },
			{ title: "evil", href: "https://phish.example" }, { title: "" }, { title: "x", tone: "rainbow", href: "//other" },
		], more_href: "/growth", more_label: "Ver todo" });
		expect(b.count).toBe(3);
		expect(b.rows).toEqual([
			{ title: "acme.example", sub: "/precios · Google", value: "2", tone: "live", href: "/growth?office=analytics", group: "Ahora" },
			{ title: "evil", sub: "", value: "", tone: "", href: "", group: "" },
			{ title: "x", sub: "", value: "", tone: "", href: "", group: "" },
		]);
		expect(parseBox(null)).toEqual({ count: 0, rows: [], empty: "", more_href: "", more_label: "" });
	});
	it("a title in the operator's language, else English", () => {
		expect(boxTitle({ es: "En vivo", en: "Live" }, "es")).toBe("En vivo");
		expect(boxTitle({ en: "Live" }, "nl")).toBe("Live");
		expect(boxTitle("Live", "es")).toBe("Live");
	});
	it("one row per agent, its latest run, the longest at work first", () => {
		const list = agentsAtWork({ runs: [
			{ id: "r2", agent_id: "a", agent_name: "Coder", started_at: "2026-12-17T10:05:00Z", color: "#22d3ee", steps: 4 },
			{ id: "r1", agent_id: "a", agent_name: "Coder", started_at: "2026-12-17T10:00:00Z" },
			{ id: "r3", agent_id: "b", agent_name: "Writer", started_at: "2026-12-17T09:00:00Z", color: "red" },
		] });
		expect(list.map((r) => [r.id, r.color])).toEqual([["r3", ""], ["r2", "#22d3ee"]]);
	});
	it("time at work reads short", () => {
		const t0 = Date.parse("2026-12-17T10:00:00Z");
		expect(elapsed("2026-12-17T10:00:00Z", t0 + 42_000)).toBe("42 s");
		expect(elapsed("2026-12-17T10:00:00Z", t0 + 12 * 60_000)).toBe("12 min");
		expect(elapsed("2026-12-17T10:00:00Z", t0 + 65 * 60_000)).toBe("1 h 05");
	});
});
