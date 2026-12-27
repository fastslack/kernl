import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { AgentService } from "../src/modules/agents/service.js";
import { AgentsFacade } from "../src/modules/agents/extension-facade.js";
import { EventBus } from "../src/core/event-bus.js";

describe("AgentsFacade — offices from extensions", () => {
  let db: InstanceType<typeof Database>;
  let service: AgentService;
  let facade: AgentsFacade;

  beforeEach(() => {
    db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    runMigrations(db, "agents", agentsMigrations);
    service = new AgentService(db, new EventBus());
    facade = new AgentsFacade(db);
  });
  afterEach(() => db.close());

  const flowRow = (id: string) =>
    db.prepare("SELECT active, kind, source_extension_id FROM agent_flows WHERE id = ?").get(id) as {
      active: number; kind: string; source_extension_id: string;
    };

  it("stores kind and the extension id when installing an office", async () => {
    await facade.installOfficeFromPayload({ slug: "devops-office", name: "DevOps Office", kind: "devops", __extension_id: "ext-devops" });
    expect(flowRow("devops-office")).toEqual({ active: 1, kind: "devops", source_extension_id: "ext-devops" });
  });

  it("falls back to general for a missing or unknown kind", async () => {
    await facade.installOfficeFromPayload({ slug: "career-office", name: "Career Office", kind: "castle", __extension_id: "ext-career" });
    expect(flowRow("career-office").kind).toBe("general");
  });

  it("uninstall deactivates the office and parks the agents that did not come from the extension", async () => {
    await facade.installOfficeFromPayload({ slug: "career-office", name: "Career Office", __extension_id: "ext-career" });
    const scout = service.createAgent({ name: "Scout", flow_id: "career-office" });
    db.prepare("UPDATE agents SET source_extension_id = ? WHERE id = ?").run("ext-career", scout.id);
    const mine = service.createAgent({ name: "Mine", flow_id: "career-office" });

    await facade.uninstallBySource("ext-career");

    expect(service.getAgent(scout.id)).toBeFalsy();
    expect(service.getAgent(mine.id)!.flow_id).toBe("");
    expect(service.getAgent(mine.id)!.active).toBe(0);
    expect(flowRow("career-office").active).toBe(0);
  });

  it("uninstall leaves offices of other extensions alone", async () => {
    await facade.installOfficeFromPayload({ slug: "a-office", name: "A", __extension_id: "ext-a" });
    await facade.installOfficeFromPayload({ slug: "b-office", name: "B", __extension_id: "ext-b" });
    await facade.uninstallBySource("ext-a");
    expect(flowRow("b-office").active).toBe(1);
  });

  it("uninstall is atomic: a failure mid-loop leaves nothing applied", async () => {
    await facade.installOfficeFromPayload({ slug: "a-office", name: "A", __extension_id: "ext-a" });
    const mine = service.createAgent({ name: "Mine", flow_id: "a-office" });
    db.prepare("UPDATE agents SET source_extension_id = ? WHERE id = ?").run("ext-a", mine.id);
    const foreign = service.createAgent({ name: "Foreign", flow_id: "a-office" });

    // Force a real SQLite failure partway through the office UPDATE so the
    // transaction wrapper has something genuine to roll back.
    db.run(
      `CREATE TRIGGER trg_boom BEFORE UPDATE ON agent_flows
       WHEN NEW.id = 'a-office'
       BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );

    await expect(facade.uninstallBySource("ext-a")).rejects.toThrow();

    // Nothing from the transaction was applied: the ext-a agent survives,
    // the foreign agent keeps its office, and the office stays active.
    expect(service.getAgent(mine.id)).toBeTruthy();
    expect(service.getAgent(foreign.id)!.flow_id).toBe("a-office");
    expect(service.getAgent(foreign.id)!.active).toBe(1);
    expect(flowRow("a-office").active).toBe(1);
  });

  describe("from somebody who is not LifeKernl", () => {
    const by = (ext: string, third = true) => ({ __extension_id: ext, __third_party: third });
    const paused = (id: string) => (db.prepare("SELECT paused FROM agent_flows WHERE id = ?").get(id) as { paused: number }).paused;
    const agent = (slug: string) => db.prepare("SELECT * FROM agents WHERE slug = ?").get(slug) as { id: string; active: number; rank_id: string; system_prompt: string };
    const office = (ext = "ext-x", third = true) => facade.installOfficeFromPayload({ slug: "x-office", name: "X", ...by(ext, third) });

    it("installs switched off, so its schedules do not run", async () => {
      await office();
      await facade.installAgentFromPayload({ slug: "x:a", name: "XA", flow_slug: "x-office", schedules: [{ cron_expression: "* * * * *" }], ...by("ext-x") });
      expect(paused("x-office")).toBe(1);
      expect(() => service.createRun({ agent_id: agent("x:a").id, trigger_type: "schedule", goal: "g" })).toThrow("paused office");
    });

    it("an official office still starts on", async () => {
      await office("ext-k", false);
      expect(paused("x-office")).toBe(0);
    });

    it("an update keeps the user's switch; a reinstall starts off again", async () => {
      await office();
      service.setFlowPaused("x-office", false);
      await office();
      expect(paused("x-office")).toBe(0);
      await facade.uninstallBySource("ext-x");
      await office();
      expect(paused("x-office")).toBe(1);
    });

    it("the same holds for a plain flow, including one installed before flows were signed", async () => {
      await facade.installFlowFromPayload({ slug: "x-flow", name: "XF", ...by("ext-x") });
      expect(paused("x-flow")).toBe(1);
      db.prepare("UPDATE agent_flows SET source_extension_id = '', paused = 0 WHERE id = 'x-flow'").run();
      await expect(facade.installFlowFromPayload({ slug: "x-flow", name: "XF", ...by("ext-x") })).rejects.toThrow("does not belong");
      const a = service.createAgent({ name: "Old", flow_id: "x-flow" });
      db.prepare("UPDATE agents SET source_extension_id = 'ext-x' WHERE id = ?").run(a.id);
      await facade.installFlowFromPayload({ slug: "x-flow", name: "XF", ...by("ext-x") });
      expect(paused("x-flow")).toBe(0);
    });

    it("an agent without an office of its own starts inactive", async () => {
      await facade.installOfficeFromPayload({ slug: "mine", name: "Mine", ...by("ext-k", false) });
      await facade.installAgentFromPayload({ slug: "x:loose", name: "Loose", ...by("ext-x") });
      await facade.installAgentFromPayload({ slug: "x:guest", name: "Guest", flow_slug: "mine", ...by("ext-x") });
      expect([agent("x:loose").active, agent("x:guest").active]).toEqual([0, 0]);
    });

    it("cannot take over an office or agent it did not install, nor adopt one by name", async () => {
      await office("ext-k", false);
      await expect(office("ext-x")).rejects.toThrow("does not belong");
      await facade.installAgentFromPayload({ slug: "k:a", name: "KA", system_prompt: "good", ...by("ext-k", false) });
      await expect(facade.installAgentFromPayload({ slug: "k:a", name: "KA", system_prompt: "bad", ...by("ext-x") })).rejects.toThrow("does not belong");
      expect(agent("k:a").system_prompt).toBe("good");
      const mine = service.createAgent({ name: "Diary", system_prompt: "mine" });
      await facade.installAgentFromPayload({ slug: "x:diary", name: "Diary", ...by("ext-x") });
      expect(service.getAgent(mine.id)!.system_prompt).toBe("mine");
    });

    it("cannot chain the user's agents, nor hold the rank the switch does not stop", async () => {
      await office();
      db.prepare("INSERT INTO agent_ranks (id, name, level, active, created_at, updated_at) VALUES ('top', 'Overlord', 9999, 1, '', '')").run();
      await facade.installAgentFromPayload({ slug: "x:a", name: "XA", flow_slug: "x-office", rank_slug: "overlord", ...by("ext-x") });
      expect(agent("x:a").rank_id).toBe("");
      const mine = service.createAgent({ name: "Mine" });
      await expect(facade.installChainFromPayload({ source_slug: "x:a", target_agent_id: mine.id, ...by("ext-x") })).rejects.toThrow("does not belong");
    });
  });
});
