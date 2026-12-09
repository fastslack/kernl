import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { projectsMigrations } from "../src/modules/projects/migrations.js";
import { ProjectsService } from "../src/modules/projects/projects-service.js";
import { OutboxService } from "../src/modules/projects/outbox-service.js";
import { EventBus } from "../src/core/event-bus.js";
import { outboxTools } from "../src/modules/projects/tools.js";
import { runWithContext } from "../src/core/request-context.js";

describe("OutboxService", () => {
  let db: InstanceType<typeof Database>; let projects: ProjectsService; let outbox: OutboxService; let root: string;
  let pid: string; let sent: string[]; let rejections: string[]; let failNext: boolean;
  const base = () => ({ project_id: pid, flow_id: "F", agent_id: "A", run_id: "R", channel: "fake", account_ref: "fake:1", payload: { text: "hola" } });

  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db, "agents", agentsMigrations);
    runMigrations(db, "projects", projectsMigrations);
    const events = new EventBus();
    root = mkdtempSync(join(tmpdir(), "ob-"));
    projects = new ProjectsService(db, events, { encryptionKey: "a".repeat(64), projectsRoot: root });
    pid = projects.create({ slug: "acme", name: "Acme", brief: { value_prop: "v", audience: "a" } }).id;
    projects.link(pid, "social_account", "fake:1");
    sent = []; rejections = []; failNext = false;
    outbox = new OutboxService(db, events, projects, (_item, note) => rejections.push(note));
    outbox.registerChannel("fake", {
      validate: (p) => (typeof (p as { text?: unknown }).text === "string" && (p as { text: string }).text.length > 0 ? { ok: true } : { ok: false, error: "text required" }),
      preview: (p) => ({ title: "post", body: (p as { text: string }).text }),
      send: async (p) => {
        await new Promise((r) => setTimeout(r, 5));
        if (failNext) { failNext = false; throw new Error("rate limited"); }
        sent.push((p as { text: string }).text);
        return { ref: `ref-${sent.length}` };
      },
    });
  });
  afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

  it("proposes a draft and rejects unlinked accounts, unknown channels and invalid payloads", () => {
    expect(outbox.propose(base()).status).toBe("draft");
    expect(() => outbox.propose({ ...base(), account_ref: "fake:999" })).toThrow(/not linked/);
    expect(() => outbox.propose({ ...base(), channel: "nope" })).toThrow(/channel/);
    expect(() => outbox.propose({ ...base(), payload: { text: "" } })).toThrow(/text required/);
  });

  it("an unknown channel error lists the registered channels", () => {
    outbox.registerChannel("social_post", { validate: () => ({ ok: true }), preview: () => ({ title: "", body: "" }), send: async () => ({ ref: "" }) });
    expect(() => outbox.propose({ ...base(), channel: "x_post" })).toThrow(/Registered channels: fake, social_post/);
  });

  it("kernel_outbox_propose describes the social_post contract and lists channels live", () => {
    const [propose] = outboxTools(outbox, () => undefined, () => "");
    for (const s of ['"social_post"', '"social:self"', "text: string", "reply_to?", "forum_id?", "tags?: string[]"]) {
      expect(propose.description).toContain(s);
    }
    expect(propose.description).toContain("Registered channels right now: fake.");
    outbox.registerChannel("social_post", { validate: () => ({ ok: true }), preview: () => ({ title: "", body: "" }), send: async () => ({ ref: "" }) });
    expect(propose.description).toContain("Registered channels right now: fake, social_post.");
    const payloadDesc = (propose.inputSchema as unknown as { shape: Record<string, { description?: string }> }).shape.payload.description ?? "";
    expect(payloadDesc).not.toMatch(/^Channel payload: text/);
  });

  it("edit → approve sends the edited payload once", async () => {
    const d = outbox.propose(base());
    outbox.edit(d.id, { text: "editado" });
    const done = await outbox.approve(d.id);
    expect(done.status).toBe("sent");
    expect(done.sent_ref).toBe("ref-1");
    expect(sent).toEqual(["editado"]);
  });

  it("approve twice sends once", async () => {
    const d = outbox.propose(base());
    await Promise.all([outbox.approve(d.id), outbox.approve(d.id).catch(() => null)]);
    expect(sent.length).toBe(1);
  });

  it("a tick racing an approve sends once", async () => {
    const d = outbox.propose(base());
    await Promise.all([outbox.approve(d.id), outbox.tick("2099-01-01T00:00:00Z")]);
    expect(sent.length).toBe(1);
  });

  it("scheduled approval waits for the tick", async () => {
    const d = outbox.propose(base());
    await outbox.approve(d.id, { scheduled_for: "2099-01-01T00:00:00Z" });
    expect(await outbox.tick("2098-12-31T23:59:00Z")).toBe(0);
    expect(await outbox.tick("2099-01-01T00:00:01Z")).toBe(1);
    expect(outbox.get(d.id)!.status).toBe("sent");
  });

  it("failure stays failed until a manual retry", async () => {
    failNext = true;
    const d = outbox.propose(base());
    expect((await outbox.approve(d.id)).status).toBe("failed");
    expect(outbox.get(d.id)!.error).toContain("rate limited");
    expect(await outbox.tick("2099-01-01T00:00:00Z")).toBe(0);
    expect((await outbox.retry(d.id)).status).toBe("sent");
  });

  // 07/11: a failed web_change (GitLab 403) could only be retried; the operator could neither drop it nor pass it on.
  it("a failed item can be discarded, and the agent learns nothing from it (the channel failed, not the draft)", async () => {
    failNext = true;
    const d = outbox.propose(base());
    await outbox.approve(d.id);
    const out = outbox.reject(d.id, "ya está resuelto");
    expect(out.status).toBe("rejected");
    expect(out.review_note).toBe("ya está resuelto");
    expect(rejections).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("a failed or draft item can be handed to an office: the letter goes first, then it leaves the queue", async () => {
    failNext = true;
    const d = outbox.propose(base());
    await outbox.approve(d.id);
    const letters: Array<{ flow_id: string; subject: string; body: string; project_id: string | null; agent_id: string }> = [];
    const out = outbox.handoff(d.id, { flow_id: "OF", name: "Desarrollo" }, "fijate el token", (l) => { letters.push(l); return { ok: true }; });
    expect(out.status).toBe("rejected");
    expect(out.review_note).toBe("Pasado a Desarrollo: fijate el token");
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({ flow_id: "OF", project_id: pid, agent_id: "A" });
    expect(letters[0].subject).toContain("post");
    for (const s of ["fijate el token", "rate limited", "hola", d.id]) expect(letters[0].body).toContain(s);
    expect(rejections).toEqual([]);

    const draft = outbox.propose(base());
    expect(outbox.handoff(draft.id, { flow_id: "OF", name: "Desarrollo" }, "", () => ({ ok: true })).review_note).toBe("Pasado a Desarrollo");
  });

  it("a hand-off to another project carries that project on the letter and in the note", () => {
    const d = outbox.propose(base());
    const letters: Array<{ project_id: string | null; body: string }> = [];
    const out = outbox.handoff(d.id, { flow_id: "OF", name: "DevOps" }, "", (l) => { letters.push(l); return { ok: true }; }, { id: "P2", name: "Otro" });
    expect(out.review_note).toBe("Pasado a DevOps (proyecto Otro)");
    expect(letters[0].project_id).toBe("P2");
    expect(letters[0].body).toContain("proyecto Otro");
    // Its own project changes nothing in what it says.
    const own = outbox.propose(base());
    expect(outbox.handoff(own.id, { flow_id: "OF", name: "DevOps" }, "", () => ({ ok: true }), { id: pid, name: "Mismo" }).review_note).toBe("Pasado a DevOps");
  });

  it("a hand-off whose letter does not go out leaves the item where it was; a sent item cannot be handed off", async () => {
    failNext = true;
    const d = outbox.propose(base());
    await outbox.approve(d.id);
    expect(() => outbox.handoff(d.id, { flow_id: "OF", name: "X" }, "", () => ({ ok: false, error: "la oficina no tiene líder" }))).toThrow(/no tiene líder/);
    expect(outbox.get(d.id)!.status).toBe("failed");
    const s = outbox.propose(base());
    await outbox.approve(s.id);
    expect(() => outbox.handoff(s.id, { flow_id: "OF", name: "X" }, "", () => ({ ok: true }))).toThrow(/draft or a failed/);
  });

  it("reject with a note feeds the agent and freezes the draft", () => {
    const d = outbox.propose(base());
    expect(outbox.reject(d.id, "no prometer obras sociales").status).toBe("rejected");
    expect(rejections).toEqual(["no prometer obras sociales"]);
    expect(() => outbox.edit(d.id, { text: "x" })).toThrow(/draft/);
  });

  it("an item interrupted while sending becomes failed, never re-sent", async () => {
    const d = outbox.propose(base());
    db.prepare("UPDATE outbox_items SET status = 'sending' WHERE id = ?").run(d.id);
    outbox.recoverInterrupted();
    expect(outbox.get(d.id)!.status).toBe("failed");
    expect(outbox.get(d.id)!.error).toMatch(/interrupted/);
    expect(await outbox.tick("2099-01-01T00:00:00Z")).toBe(0);
  });

  it("counts pending drafts per project", () => {
    outbox.propose(base()); outbox.propose(base());
    expect(outbox.pendingCount(pid)).toBe(2);
    expect(outbox.pendingCount()).toBe(2);
  });

  it("kernel_outbox_propose drafts for the caller run's project and drafts unscoped outside one", async () => {
    const runs: Record<string, { project_id: string | null; agent_id: string }> = {
      "R-P": { project_id: pid, agent_id: "A1" }, "R-N": { project_id: null, agent_id: "A1" },
    };
    const tool = outboxTools(outbox, (id) => runs[id], () => "F-1").find((t) => t.name === "kernel_outbox_propose")!;
    const args = { channel: "fake", account_ref: "fake:1", payload: { text: "post" } };
    const ok = await runWithContext({ callerAgentId: "A1", callerRunId: "R-P", callerDepth: 0 }, () => tool.handler(args));
    expect(ok.isError).toBeFalsy();
    const item = outbox.list({ project_id: pid })[0];
    expect(item).toMatchObject({ status: "draft", flow_id: "F-1", agent_id: "A1", run_id: "R-P" });
    const no = await runWithContext({ callerAgentId: "A1", callerRunId: "R-N", callerDepth: 0 }, () => tool.handler(args));
    expect(no.isError).toBeFalsy();
    expect(outbox.list().some((i) => i.run_id === "R-N" && i.project_id === null)).toBe(true);
    const bad = await runWithContext({ callerAgentId: "A1", callerRunId: "R-P", callerDepth: 0 },
      () => tool.handler({ ...args, account_ref: "twitter:999" }));
    expect(JSON.stringify(bad)).toContain("not linked");
    expect(sent).toEqual([]);
  });
});

describe("pending-draft notice", () => {
  it("tells the operator about new drafts, at most once per project per window", async () => {
    const { DraftNotifier } = await import("../src/modules/projects/draft-notifier.js");
    const sent: Array<{ title: string; body?: string }> = [];
    let now = 0;
    const n = new DraftNotifier(async (msg) => { sent.push(msg); return true; }, (pid) => (pid === "P1" ? "Acme" : pid), () => now, 10 * 60_000);
    n.onChanged({ id: "a", project_id: "P1", status: "draft" });
    n.onChanged({ id: "b", project_id: "P1", status: "draft" });
    n.onChanged({ id: "c", project_id: "P1", status: "sent" });
    n.onChanged({ id: "d", project_id: "P2", status: "draft" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.map((s) => s.title)).toEqual(["Acme: borrador para aprobar", "P2: borrador para aprobar"]);
    now = 11 * 60_000;
    n.onChanged({ id: "e", project_id: "P1", status: "draft" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.length).toBe(3);
  });
});

describe("scheduled_for", () => {
  it("is normalized to UTC and garbage is refused", async () => {
    const db = new Database(":memory:");
    runMigrations(db, "agents", agentsMigrations);
    runMigrations(db, "projects", projectsMigrations);
    const root = mkdtempSync(join(tmpdir(), "sch-"));
    const ev = new EventBus();
    const projects = new ProjectsService(db, ev, { encryptionKey: "a".repeat(64), projectsRoot: root });
    const pid = projects.create({ slug: "acme", name: "Acme", brief: { value_prop: "v", audience: "a" } }).id;
    projects.link(pid, "social_account", "fake:1");
    const outbox = new OutboxService(db, ev, projects, () => {});
    outbox.registerChannel("fake", { validate: () => ({ ok: true }), preview: () => ({ title: "", body: "" }), send: async () => ({ ref: "r" }) });
    const base = { project_id: pid, flow_id: "F", agent_id: "A", run_id: "R", channel: "fake", account_ref: "fake:1", payload: {} };
    expect(outbox.propose({ ...base, scheduled_for: "2099-01-01T09:00:00-03:00" }).scheduled_for).toBe("2099-01-01T12:00:00.000Z");
    expect(() => outbox.propose({ ...base, scheduled_for: "tomorrow" })).toThrow(/scheduled_for/);
    const d = outbox.propose(base);
    await expect(outbox.approve(d.id, { scheduled_for: "mañana" })).rejects.toThrow(/scheduled_for/);
    expect((await outbox.approve(d.id, { scheduled_for: "2099-01-01T00:00:00+01:00" })).scheduled_for).toBe("2098-12-31T23:00:00.000Z");
    db.close(); rmSync(root, { recursive: true, force: true });
  });
});

describe("OutboxService.testSend", () => {
  it("sends a copy to the given address and leaves the draft exactly as it was", async () => {
    const db = new Database(":memory:");
    runMigrations(db, "agents", agentsMigrations);
    runMigrations(db, "projects", projectsMigrations);
    const events = new EventBus();
    const root = mkdtempSync(join(tmpdir(), "ob-"));
    const projects = new ProjectsService(db, events, { encryptionKey: "a".repeat(64), projectsRoot: root });
    const pid = projects.create({ slug: "acme", name: "Acme", brief: { value_prop: "v", audience: "a" } }).id;
    projects.link(pid, "email_account", "mail:1");
    const outbox = new OutboxService(db, events, projects, () => {});
    const sent: unknown[] = [];
    outbox.registerChannel("email", {
      validate: (p) => (Array.isArray((p as { to?: unknown }).to) ? { ok: true } : { ok: false, error: "to" }),
      preview: (p) => ({ title: String((p as { subject: string }).subject), body: "" }),
      send: async (p) => { sent.push(p); return { ref: "comms:t1" }; },
    });
    const changes: string[] = [];
    events.on("outbox:changed", (e) => { changes.push((e as { status: string }).status); });
    const it0 = outbox.propose({ project_id: pid, flow_id: "F", agent_id: "", run_id: "", channel: "email", account_ref: "mail:1",
      payload: { to: ["ana@x.ar"], cc: ["b@x.ar"], subject: "Hola", body: "b", contact_id: "C1", deal_id: "D1" } });
    changes.length = 0;
    const r = await outbox.testSend(it0.id, "operator@example.com");
    expect(r.ref).toBe("comms:t1");
    expect(sent).toEqual([{ to: ["operator@example.com"], subject: "[PRUEBA] Hola", body: "b", deal_id: "D1" }]);
    expect(outbox.get(it0.id)!.status).toBe("draft");
    expect(changes).toEqual([]);
    outbox.edit(it0.id, { to: ["operator@example.com"], subject: "[PRUEBA → ana@x.ar] Hola", body: "b" });
    await outbox.testSend(it0.id, "operator@example.com");
    expect((sent[1] as { subject: string }).subject).toBe("[PRUEBA → ana@x.ar] Hola");
    await expect(outbox.testSend(it0.id, "no-es-mail")).rejects.toThrow(/dirección/);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("OutboxService rehearsal drafts", () => {
  it("a rehearsal draft can never be approved or sent, only test-sent, and its test send is announced", async () => {
    const db = new Database(":memory:");
    runMigrations(db, "agents", agentsMigrations);
    runMigrations(db, "projects", projectsMigrations);
    const events = new EventBus();
    const root = mkdtempSync(join(tmpdir(), "ob-"));
    const projects = new ProjectsService(db, events, { encryptionKey: "a".repeat(64), projectsRoot: root });
    const pid = projects.create({ slug: "acme", name: "Acme", brief: { value_prop: "v", audience: "a" } }).id;
    projects.link(pid, "email_account", "mail:1");
    const outbox = new OutboxService(db, events, projects, () => {});
    const sent: unknown[] = [];
    outbox.registerChannel("email", {
      validate: (p) => (Array.isArray((p as { to?: unknown }).to) ? { ok: true } : { ok: false, error: "to" }),
      preview: (p) => ({ title: String((p as { subject: string }).subject), body: "" }),
      send: async (p) => { sent.push(p); return { ref: "comms:t1" }; },
    });
    const tests: unknown[] = [];
    events.on("outbox:test_sent", (e) => { tests.push(e); });
    const it0 = outbox.propose({ project_id: pid, flow_id: "F", agent_id: "", run_id: "", channel: "email", account_ref: "mail:1",
      payload: { to: ["ana@x.ar"], subject: "Hola", body: "b", rehearsal: true, track_id: "T1" } });
    await expect(outbox.approve(it0.id)).rejects.toThrow(/ensayo/);
    await expect(outbox.approve(it0.id, { scheduled_for: new Date(Date.now() + 3_600_000).toISOString() })).rejects.toThrow(/ensayo/);
    expect(outbox.get(it0.id)!.status).toBe("draft");
    expect(sent).toEqual([]);
    await outbox.testSend(it0.id, "operator@example.com");
    expect(sent).toEqual([{ to: ["operator@example.com"], subject: "[PRUEBA] Hola", body: "b", track_id: "T1" }]);
    expect(tests).toEqual([{ id: it0.id, project_id: pid, to: "operator@example.com", ref: "comms:t1" }]);
    rmSync(root, { recursive: true, force: true });
  });
});
