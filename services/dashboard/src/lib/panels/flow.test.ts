import { describe, it, expect } from "bun:test";
import { flowItems, kindCounts, filterItems, dayOf } from "./flow.js";

const rows = [
  { key: "e1", issue: "app#1", ticket: "app#1", kind: "state", summary: "→ coding", to: "coding", updated_at: "2026-01-02T10:00:00.000Z" },
  { key: "e2", issue: "app#1:api", ticket: "", kind: "host", summary: "tests started", to: "", updated_at: "2026-01-02T11:00:00.000Z" },
  { key: "e3", issue: "web#2", ticket: "web#2", kind: "state", summary: "→ blocked", to: "blocked", updated_at: "2026-01-01T09:00:00.000Z" },
];
const view = { time: "updated_at", card: { title: "{{issue}}", subtitle: "{{summary}}", badges: ["to"] }, columns: "kind", detail: "issue", detailKey: "{{ticket}}" };

describe("panel flow", () => {
  it("lays rows out as cards, newest first, with the key their detail opens", () => {
    const items = flowItems(rows, view);
    expect(items.map((i) => [i.id, i.title, i.subtitle, i.kind, i.open])).toEqual([
      ["e2", "app#1:api", "tests started", "host", ""], ["e1", "app#1", "", "state", "app#1"], ["e3", "web#2", "", "state", "web#2"],
    ]);
    expect(items[1].badges).toEqual([{ key: "to", value: "coding" }]);
    expect(items[0].badges).toEqual([]);
  });
  it("reads the old text template when the view has no card, and opens nothing without a detail", () => {
    const items = flowItems(rows, { time: "updated_at", text: "{{issue}} — {{summary}}" });
    expect(items[0].title).toBe("app#1:api — tests started");
    expect(items[0].open).toBe("");
  });
  it("counts and filters by kind and by every searched word", () => {
    const items = flowItems(rows, view);
    expect(kindCounts(items)).toEqual([{ kind: "state", n: 2 }, { kind: "host", n: 1 }]);
    expect(filterItems(items, new Set(["state"]), "").map((i) => i.id)).toEqual(["e1", "e3"]);
    expect(filterItems(items, new Set(), "APP#1 coding").map((i) => i.id)).toEqual(["e1"]);
  });
  it("names the day as the operator says it", () => {
    const now = new Date(2026, 0, 2, 12);
    expect(dayOf(new Date(2026, 0, 2, 1).toISOString(), now, false)).toBe("Hoy");
    expect(dayOf(new Date(2026, 0, 1, 23).toISOString(), now, true)).toBe("Yesterday");
    expect(dayOf(new Date(2026, 0, 2, 1).toISOString(), now, false, true)).toBe("Vandaag");
    expect(dayOf(new Date(2026, 0, 1, 23).toISOString(), now, false, true)).toBe("Gisteren");
    expect(dayOf("nope", now, false)).toBe("");
  });
});
