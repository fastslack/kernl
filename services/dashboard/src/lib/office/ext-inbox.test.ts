import { describe, it, expect } from "bun:test";
import { get } from "svelte/store";
import { extOfficeInbox, setExtOfficeInbox, inboxSourcesFor, fetchExtInbox, actExtInbox } from "./ext-inbox.js";

const src = (over: Record<string, unknown> = {}) => ({ slug: "acme", list: "acme.inbox", act: "acme.inboxAct", kinds: ["dev"], ...over });
const good = { id: "t1", kind: "approval", title: "Ship it", at: "2026-01-01T00:00:00Z", actions: [{ id: "approve", label: "OK", tone: "primary", note: "none" }] };

describe("setExtOfficeInbox", () => {
  it("keeps valid sources and drops bad ones", () => {
    setExtOfficeInbox([src(), { slug: "x" }, null, src({ kinds: "dev" }), src({ slug: "beta", list: "beta.l", act: "beta.a" })]);
    expect(get(extOfficeInbox).map((s) => s.slug)).toEqual(["acme", "beta"]);
  });
  it("treats anything but a list as none", () => {
    setExtOfficeInbox(undefined);
    expect(get(extOfficeInbox)).toEqual([]);
  });
});

describe("inboxSourcesFor", () => {
  it("keeps the sources of the office's kind", () => {
    expect(inboxSourcesFor([src(), src({ slug: "b", kinds: ["sales"] })], "dev").map((s) => s.slug)).toEqual(["acme"]);
  });
});

describe("fetchExtInbox", () => {
  it("asks the list action for the office and stamps each item with its source", async () => {
    let asked: unknown[] = [];
    const rpc = async (action: string, params: Record<string, unknown>) => { asked = [action, params]; return { items: [good] }; };
    const items = await fetchExtInbox(src(), "flow-1", rpc);
    expect(asked).toEqual(["acme.inbox", { flow_id: "flow-1" }]);
    expect(items[0].source).toBe("acme");
  });
  it("drops malformed items and actions", async () => {
    const rpc = async () => ({ items: [good, { kind: "x", title: "no id", at: "", actions: [] }, { ...good, id: "t2", actions: [{ id: "x" }] }] });
    const items = await fetchExtInbox(src(), "f", rpc);
    expect(items.map((i) => i.id)).toEqual(["t1", "t2"]);
    expect(items[1].actions).toEqual([]);
  });
  it("accepts a bare array as the answer", async () => {
    expect((await fetchExtInbox(src(), "f", async () => [good])).length).toBe(1);
  });
});

describe("actExtInbox", () => {
  it("calls the act action with the item, the action and the note", async () => {
    let asked: unknown[] = [];
    await actExtInbox(src(), "t1", "requestChanges", "fix the title", async (a, p) => { asked = [a, p]; return { ok: true }; });
    expect(asked).toEqual(["acme.inboxAct", { id: "t1", action: "requestChanges", note: "fix the title" }]);
  });
});
