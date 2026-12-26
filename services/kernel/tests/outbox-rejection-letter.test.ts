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
import { onDraftRejected } from "../src/modules/projects/rejection-letter.js";
import { AgentService } from "../src/modules/agents/service.js";
import { EventBus } from "../src/core/event-bus.js";
import { InboxWaker } from "../assets/extensions/agents/agent-advanced/_module/inbox-waker.js";

// 2026-12-22: a rejected draft taught its agent a lesson and woke nobody; the correction waited for an unrelated run.
describe("a rejected draft reaches the agent that proposed it", () => {
  let db: InstanceType<typeof Database>; let agents: AgentService; let outbox: OutboxService; let root: string;
  let flow: string; let writer: string; let pid: string; let woken: string[]; let order: string[]; let failNext: boolean;

  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db, "agents", agentsMigrations);
    runMigrations(db, "projects", projectsMigrations);
    const events = new EventBus();
    root = mkdtempSync(join(tmpdir(), "rej-"));
    const projects = new ProjectsService(db, events, { encryptionKey: "a".repeat(64), projectsRoot: root });
    agents = new AgentService(db, events);
    agents.setProjectGate(projects.gate());
    flow = agents.createFlow({ name: "Web" }).id;
    writer = agents.createAgent({ name: "Writer", flow_id: flow }).id;
    pid = projects.create({ slug: "acme", name: "Acme", brief: { value_prop: "v", audience: "a" } }).id;
    projects.assignOffice(flow, pid);
    projects.link(pid, "social_account", "fake:1");
    woken = []; order = []; failNext = false;
    // The same wiring as the kernel: the projects module emits, core-modules handles.
    outbox = new OutboxService(db, events, projects, (item, note) => {
      void events.emit("outbox:rejected", { item_id: item.id, agent_id: item.agent_id, project_id: item.project_id, note });
    });
    events.on("outbox:rejected", (p) => onDraftRejected({ agents, outbox }, p));
    events.on("outbox:changed", (p) => { if (p.status === "rejected") order.push("changed"); });
    events.on("agent:inbox:posted", () => { order.push("letter"); });
    outbox.registerChannel("fake", {
      validate: () => ({ ok: true }),
      preview: (p) => ({ title: "Portada nueva", body: (p as { text: string }).text }),
      send: async () => { if (failNext) throw new Error("rate limited"); return { ref: "r" }; },
    });
    const executor = { execute: async ({ agent }: { agent: { id: string } }) => {
      woken.push(agent.id);
      return { status: "completed", result: "", error: "", steps_count: 1, tokens_used: 1 };
    } };
    new InboxWaker(agents, executor as never, events, { quietMs: 60_000 }).start();
  });
  afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

  const propose = (agentId = writer) => outbox.propose({
    project_id: pid, flow_id: flow, agent_id: agentId, run_id: "R", channel: "fake", account_ref: "fake:1", payload: { text: "hola mundo" },
  });
  const letters = () => db.prepare("SELECT id, to_agent_id, subject, body, status, project_id FROM agent_office_inbox").all() as
    Array<{ id: string; to_agent_id: string; subject: string; body: string; status: string; project_id: string | null }>;
  const settle = () => new Promise((r) => setTimeout(r, 10));

  it("gets one letter with the draft, its id and the note, wakes for that project, and keeps the learning", async () => {
    const d = propose();
    outbox.reject(d.id, "  cambiá el título  ");
    await settle();
    expect(letters()).toHaveLength(1);
    const l = letters()[0];
    expect(l).toMatchObject({ to_agent_id: writer, project_id: pid, status: "unread", subject: "BORRADOR RECHAZADO: Portada nueva" });
    for (const s of ["Nota del operador: cambiá el título", d.id, "canal fake", "hola mundo", "kernel_outbox_propose"]) expect(l.body).toContain(s);
    expect(woken).toEqual([writer]);
    expect(agents.listRuns({ agent_id: writer })[0].project_id).toBe(pid);
    expect(agents.getLearnings(writer, pid).map((x) => x.content)).toEqual(["Rejected draft: cambiá el título"]);
    // Extensions that follow the item settle their record before the agent wakes and reads it.
    expect(order).toEqual(["changed", "letter"]);
  });

  it("never gets the same rejection twice", async () => {
    const d = propose();
    outbox.reject(d.id, "no");
    expect(() => outbox.reject(d.id, "no")).toThrow(/draft or a failed/);
    onDraftRejected({ agents, outbox }, { item_id: d.id, agent_id: writer, project_id: pid, note: "" });
    await settle();
    expect(letters()).toHaveLength(1);
    expect(woken).toEqual([writer]);
  });

  it("an empty note still tells the agent, and teaches nothing", async () => {
    outbox.reject(propose().id, "  ");
    await settle();
    expect(letters()[0].body).toContain("no dejó nota");
    expect(woken).toEqual([writer]);
    expect(agents.getLearnings(writer, pid)).toEqual([]);
  });

  it("a draft whose agent is gone, or that nobody proposed, is rejected without a letter", async () => {
    for (const id of ["missing", ""]) expect(outbox.reject(propose(id).id, "no").status).toBe("rejected");
    await settle();
    expect(letters()).toEqual([]);
    expect(woken).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS c FROM agent_learnings").get()).toEqual({ c: 0 });
  });

  it("an inactive agent and a paused office keep the letter unread, without a run", async () => {
    db.prepare("UPDATE agents SET active = 0 WHERE id = ?").run(writer);
    outbox.reject(propose().id, "uno");
    await settle();
    db.prepare("UPDATE agents SET active = 1 WHERE id = ?").run(writer);
    agents.setFlowPaused(flow, true);
    outbox.reject(propose().id, "dos");
    await settle();
    expect(letters().map((l) => l.status)).toEqual(["unread", "unread"]);
    expect(woken).toEqual([]);
  });

  it("a hand-off to an office and a dropped failed send write the agent nothing", async () => {
    outbox.handoff(propose().id, { flow_id: "OF", name: "Otra" }, "fijate", () => ({ ok: true }));
    failNext = true;
    const d = propose();
    await outbox.approve(d.id);
    outbox.reject(d.id, "ya está resuelto");
    await settle();
    expect(letters()).toEqual([]);
  });

  it("a draft taken out because it was settled elsewhere writes the agent nothing", async () => {
    const out = outbox.reject(propose().id, "ya decidida", { notify: false });
    await settle();
    expect(out).toMatchObject({ status: "rejected", review_note: "ya decidida" });
    expect(letters()).toEqual([]);
    expect(woken).toEqual([]);
    expect(agents.getLearnings(writer, pid)).toEqual([]);
  });

  it("a channel that is no longer registered does not lose the letter", async () => {
    const d = propose();
    outbox.preview = () => { throw new Error('No outbox channel "fake" is registered'); };
    outbox.reject(d.id, "no");
    await settle();
    expect(letters()[0].subject).toBe("BORRADOR RECHAZADO: fake");
    expect(letters()[0].body).toContain("hola mundo");
  });
});
