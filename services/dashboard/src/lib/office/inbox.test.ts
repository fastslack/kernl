import { describe, it, expect } from "bun:test";
import { mergeInbox, type InboxItem } from "./inbox.js";

const q = (subject: string, at: string) => ({ id: "q-" + subject, subject_key: subject, created_at: at, from_agent_id: "a", flow_id: "f", question: subject, context: "", options: [] }) as any;
const item = (subject: string, at: string, repo?: string): InboxItem => ({ id: "i-" + subject, source: "acme", kind: "approval", title: subject, at, subject, repo, actions: [] });
const ids = (out: ReturnType<typeof mergeInbox>) => out.map((e) => (e.kind === "question" ? e.q.id : e.item.id));

describe("mergeInbox", () => {
  it("a question wins over an item on the same subject", () => {
    const out = mergeInbox([q("web#12", "2026-01-02")], [item("web#12", "2026-01-03"), item("web#13", "2026-01-01")], {});
    expect(ids(out)).toEqual(["q-web#12", "i-web#13"]);
  });
  it("sorts newest first across both kinds", () => {
    const out = mergeInbox([q("a", "2026-01-01"), q("b", "2026-01-05")], [item("c", "2026-01-03")], {});
    expect(ids(out)).toEqual(["q-b", "i-c", "q-a"]);
  });
  it("a repo filter drops items of other repos", () => {
    const out = mergeInbox([], [item("a", "2026-01-02", "api"), item("b", "2026-01-03", "web")], { repo: "api" });
    expect(ids(out)).toEqual(["i-a"]);
  });
  it("a repo filter keeps questions with no repo", () => {
    const out = mergeInbox([q("misc", "2026-01-01")], [item("a", "2026-01-02", "api"), item("b", "2026-01-03", "web")], { repo: "api", repoOf: () => undefined });
    expect(ids(out)).toEqual(["i-a", "q-misc"]);
  });
  it("a repo filter matches a question through its subject", () => {
    const out = mergeInbox([q("web#7", "2026-01-01")], [], { repo: "web", repoOf: (s) => (s.startsWith("web#") ? "web" : undefined) });
    expect(out.length).toBe(1);
    const e = out[0];
    expect(e.kind === "question" && e.repo).toBe("web");
    expect(mergeInbox([q("web#7", "2026-01-01")], [], { repo: "api", repoOf: () => "web" }).length).toBe(0);
  });
  it("an item without a subject is never dropped as a duplicate", () => {
    const out = mergeInbox([q("x", "2026-01-01")], [{ ...item("y", "2026-01-02"), subject: undefined }], {});
    expect(out.length).toBe(2);
  });
});
