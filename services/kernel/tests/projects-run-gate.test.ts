import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { projectsMigrations } from "../src/modules/projects/migrations.js";
import { ProjectsService } from "../src/modules/projects/projects-service.js";
import { AgentService } from "../src/modules/agents/service.js";
import { EventBus } from "../src/core/event-bus.js";

describe("createRun project gate", () => {
  let db: InstanceType<typeof Database>; let agents: AgentService; let projects: ProjectsService; let root: string;
  let flowId: string; let agentId: string; let otherAgentId: string; let acme: string; let kernl: string;

  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db, "agents", agentsMigrations);
    runMigrations(db, "projects", projectsMigrations);
    const events = new EventBus();
    root = mkdtempSync(join(tmpdir(), "gate-"));
    projects = new ProjectsService(db, events, { encryptionKey: "a".repeat(64), projectsRoot: root });
    agents = new AgentService(db, events);
    agents.setProjectGate(projects.gate());
    flowId = agents.createFlow({ name: "Ventas" }).id;
    agentId = agents.createAgent({ name: "Closer", flow_id: flowId }).id;
    otherAgentId = agents.createAgent({ name: "Scout", flow_id: flowId }).id;
    const brief = { value_prop: "v", audience: "a" };
    acme = projects.create({ slug: "acme", name: "Acme", brief }).id;
    kernl = projects.create({ slug: "kernl", name: "LifeKernl", brief }).id;
    projects.assignOffice(flowId, acme);
  });
  afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

  it("records the project on the run", () => {
    const run = agents.createRun({ agent_id: agentId, goal: "x", project_id: acme });
    expect(agents.getRun(run.id)!.project_id).toBe(acme);
  });

  it("names the project a question came from, through its run", () => {
    const run = agents.createRun({ agent_id: agentId, goal: "x", project_id: acme });
    expect(agents.projectOfRun(run.id)).toEqual({ id: acme, name: "Acme" });
    const bare = agents.createRun({ agent_id: agentId, goal: "x" });
    expect(agents.projectOfRun(bare.id)).toBeNull();
    expect(agents.projectOfRun("")).toBeNull();
  });

  it("names the office's only project when the question's run has none", () => {
    const bare = agents.createRun({ agent_id: agentId, goal: "x" });
    const ask = (run_id: string) => agents.projectOfQuestion({ run_id, flow_id: flowId });
    expect(ask(bare.id)).toEqual({ id: acme, name: "Acme" });
    expect(ask("")).toEqual({ id: acme, name: "Acme" });
    expect(agents.getRun(bare.id)!.project_id).toBeNull();
    projects.assignOffice(flowId, kernl);
    expect(ask(bare.id)).toBeNull();
    const scoped = agents.createRun({ agent_id: agentId, goal: "x", project_id: kernl });
    expect(ask(scoped.id)).toEqual({ id: kernl, name: "LifeKernl" });
    projects.assignOffice(flowId, acme, { active: false });
    expect(ask(bare.id)).toEqual({ id: kernl, name: "LifeKernl" });
    expect(agents.projectOfQuestion({ run_id: "", flow_id: "" })).toBeNull();
    agents.setProjectGate(null);
    expect(ask(bare.id)).toBeNull();
  });

  it("refuses a project not assigned to the agent's office", () => {
    expect(() => agents.createRun({ agent_id: agentId, goal: "x", project_id: kernl }))
      .toThrow(/kernl is not assigned to office Ventas/);
  });

  it("refuses a paused project and a paused assignment", () => {
    projects.update(acme, { status: "paused" });
    expect(() => agents.createRun({ agent_id: agentId, goal: "x", project_id: acme })).toThrow(/paused/);
    projects.update(acme, { status: "active" });
    projects.assignOffice(flowId, acme, { active: false });
    expect(() => agents.createRun({ agent_id: agentId, goal: "x", project_id: acme })).toThrow(/not assigned/);
  });

  it("inherits the parent's project when project_id is omitted", () => {
    const parent = agents.createRun({ agent_id: agentId, goal: "x", project_id: acme });
    const child = agents.createRun({ agent_id: otherAgentId, goal: "y", parent_run_id: parent.id, parent_agent_id: agentId, depth: 1 });
    expect(child.project_id).toBe(acme);
  });

  it("runs without project exactly as before", () => {
    const run = agents.createRun({ agent_id: agentId, goal: "x" });
    expect(run.project_id).toBeNull();
    expect(agents.getRun(run.id)!.project_id).toBeNull();
  });

  it("fails closed when a project is requested but no gate is registered", () => {
    agents.setProjectGate(null);
    expect(() => agents.createRun({ agent_id: agentId, goal: "x", project_id: acme })).toThrow(/projects module/);
  });
});

describe("shared offices (serves_any)", () => {
  let db: InstanceType<typeof Database>; let agents: AgentService; let projects: ProjectsService; let root: string;
  let ventas: string; let closer: string; let acme: string; let miniatura: string;

  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db, "agents", agentsMigrations);
    runMigrations(db, "projects", projectsMigrations);
    const events = new EventBus();
    root = mkdtempSync(join(tmpdir(), "gate-"));
    projects = new ProjectsService(db, events, { encryptionKey: "a".repeat(64), projectsRoot: root });
    agents = new AgentService(db, events);
    agents.setProjectGate(projects.gate());
    ventas = agents.createFlow({ name: "Ventas" }).id;
    closer = agents.createAgent({ name: "Closer", flow_id: ventas }).id;
    const brief = { value_prop: "v", audience: "a" };
    acme = projects.create({ slug: "acme", name: "Acme", brief }).id;
    miniatura = projects.create({ slug: "miniatura", name: "Miniatura", brief }).id;
    projects.assignOffice(ventas, miniatura);
  });
  afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

  it("lets a shared office run for a project it is not assigned to", () => {
    expect(() => agents.createRun({ agent_id: closer, goal: "x", project_id: acme })).toThrow(/not assigned/);
    projects.setOfficeServesAny(ventas, true);
    expect(agents.createRun({ agent_id: closer, goal: "x", project_id: acme }).project_id).toBe(acme);
  });

  it("still refuses a paused assignment and a paused project", () => {
    projects.setOfficeServesAny(ventas, true);
    projects.assignOffice(ventas, miniatura, { active: false });
    expect(() => agents.createRun({ agent_id: closer, goal: "x", project_id: miniatura })).toThrow(/not assigned/);
    projects.update(acme, { status: "paused" });
    expect(() => agents.createRun({ agent_id: closer, goal: "x", project_id: acme })).toThrow(/paused/);
  });

  it("tells an unscoped run to pin the project down only when there is a choice", () => {
    const gate = projects.gate();
    expect(gate.unscoped(ventas)).toBeNull();
    projects.setOfficeServesAny(ventas, true);
    const notice = gate.unscoped(ventas)!;
    expect(notice).toContain("Acme (`acme`)");
    expect(notice).toContain("Miniatura (`miniatura`)");
    expect(notice).toMatch(/ask the sender which project/);
    projects.setOfficeServesAny(ventas, false);
    projects.assignOffice(ventas, acme);
    expect(gate.unscoped(ventas)).toMatch(/several projects/);
  });
});
