import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { projectsMigrations } from "../src/modules/projects/migrations.js";
import { OfficeBoardRegistry } from "../src/modules/projects/office-board.js";
import { officeReports, officeSummary, officesOverview } from "../src/modules/projects/office-summary.js";

const NOW = Date.parse("2026-10-05T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

function setup() {
  const db = new Database(":memory:");
  runMigrations(db, "agents", agentsMigrations);
  runMigrations(db, "projects", projectsMigrations);
  db.exec("CREATE TABLE llm_call_log (id INTEGER PRIMARY KEY, caller TEXT, cost_usd REAL, started_at INTEGER)");
  db.prepare("INSERT INTO agent_flows (id, name, description, color, created_at, updated_at) VALUES ('mk','Marketing','d','#fff','x','x')").run();
  const agent = (id: string, name: string, extra: Record<string, unknown> = {}) => {
    db.prepare("INSERT INTO agents (id, name, flow_id, role, created_at, updated_at) VALUES (?,?,?,?, 'x','x')").run(id, name, "mk", (extra.role as string) ?? "member");
    for (const [k, v] of Object.entries(extra)) if (k !== "role") db.prepare(`UPDATE agents SET ${k} = ? WHERE id = ?`).run(v as never, id);
  };
  const run = (id: string, agentId: string, status: string, hoursAgo: number, extra: { tokens?: number; project?: string; error?: string } = {}) =>
    db.prepare("INSERT INTO agent_runs (id, agent_id, status, tokens_used, error, project_id, created_at, completed_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(id, agentId, status, extra.tokens ?? 0, extra.error ?? "", extra.project ?? null, ago(hoursAgo), status === "running" ? null : ago(hoursAgo));
  const boards = new OfficeBoardRegistry();
  return { db, agent, run, boards, sum: (o: { projectId?: string; language?: string } = {}) => officeSummary(db, "mk", { boards }, { now: NOW, ...o })! };
}

describe("office summary", () => {
  it("an unknown office is null", () => {
    const { db, boards } = setup();
    expect(officeSummary(db, "nope", { boards })).toBeNull();
  });

  it("puts the lead first and reads each agent's state from what the kernel already keeps", () => {
    const { db, agent, run, sum } = setup();
    agent("a1", "Writer"); agent("a2", "Lead", { role: "manager" }); agent("a3", "Analyst", { active: 0, auto_paused_at: ago(2), auto_pause_reason: "3 failures in a row" });
    agent("a4", "Intel", { active: 0 }); agent("a5", "Content"); agent("a6", "Zed", { auto_paused_at: ago(50), auto_pause_reason: "old" });
    run("r1", "a1", "running", 0.1); run("r2", "a2", "completed", 5, { tokens: 1000 }); run("r3", "a2", "failed", 30, { tokens: 500, error: "boom" });
    run("old", "a2", "failed", 24 * 9);
    db.prepare("INSERT INTO agent_questions (id, from_agent_id, flow_id, question, status, created_at) VALUES ('q1','a5','mk','?','pending','x')").run();
    db.prepare("INSERT INTO agent_schedules (id, agent_id, interval_ms, next_run_at, active, created_at) VALUES ('s1','a2',1,'2026-10-06T09:00:00.000Z',1,'x')").run();
    const s = sum();
    expect(s.team.map((a) => [a.name, a.state])).toEqual([["Lead", "ready"], ["Analyst", "blocked"], ["Content", "question"], ["Intel", "off"], ["Writer", "running"], ["Zed", "ready"]]);
    expect(s.team.find((a) => a.name === "Zed")!.pause_reason).toBe("");
    const lead = s.team[0];
    expect(lead).toMatchObject({ runs_7d: 2, failed_7d: 1, tokens_7d: 1500, next_run_at: "2026-10-06T09:00:00.000Z" });
    expect(lead.last_run).toMatchObject({ status: "completed" });
    expect(s.activity).toMatchObject({ running: 1, runs_24h: 2, failed_24h: 0, runs_7d: 3, failed_7d: 1, tokens_7d: 1500 });
    expect(s.health.state).toBe("attention");
    expect(s.health.needs.map((n) => n.id)).toEqual(["agent_paused:a3"]);
    expect(s.health.needs[0].label).toContain("3 failures in a row");
    expect(s.inbox.questions).toBe(1);
    expect(s.waiting).toBe(1);
  });

  it("cost comes from the model log by agent name; without priced calls it is null, never zero", () => {
    const { db, agent, sum } = setup();
    agent("a1", "Writer"); agent("a2", "Lead");
    expect(sum().activity.cost_7d).toBeNull();
    db.prepare("INSERT INTO llm_call_log (caller, cost_usd, started_at) VALUES ('agent:Writer', 0.25, ?), ('agent:Writer', 0.5, ?), ('agent:Other', 9, ?), ('agent:Writer', 7, ?)")
      .run(NOW - 1000, NOW - 2000, NOW - 1000, NOW - 9 * 86_400_000);
    const s = sum();
    expect(s.team.find((a) => a.name === "Writer")!.cost_7d).toBe(0.75);
    expect(s.team.find((a) => a.name === "Lead")!.cost_7d).toBeNull();
    expect(s.activity.cost_7d).toBe(0.75);
    // A second agent called Writer in another office: the bill cannot be split, so nobody gets it.
    db.prepare("INSERT INTO agents (id, name, flow_id, created_at, updated_at) VALUES ('z9','Writer','other','x','x')").run();
    expect(sum().team.find((a) => a.name === "Writer")!.cost_7d).toBeNull();
    db.prepare("DELETE FROM agents WHERE id = 'z9'").run();
    // The log has no project: a project view shows no cost instead of the whole office's.
    expect(sum({ projectId: "P1" }).activity.cost_7d).toBeNull();
  });

  it("counts what waits in the inbox for this office only, oldest draft first, and narrows to a project", () => {
    const { db, agent, sum, boards } = setup();
    agent("a1", "Writer");
    const ob = (id: string, flow: string, status: string, project: string | null, h: number, payload: unknown) =>
      db.prepare("INSERT INTO outbox_items (id, project_id, flow_id, channel, account_ref, payload, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(id, project, flow, "x_post", "twitter:A", JSON.stringify(payload), status, ago(h), ago(h));
    ob("o1", "mk", "draft", "P1", 1, { text: "newer\nsecond line" }); ob("o2", "mk", "draft", "P2", 5, { subject: "older" });
    ob("o3", "mk", "failed", "P1", 2, {}); ob("o4", "other", "draft", "P1", 1, {}); ob("o5", "mk", "sent", "P1", 1, {});
    const s = sum();
    expect(s.inbox).toMatchObject({ drafts: 2, failed: 1 });
    expect(s.inbox.items.map((i) => i.title)).toEqual(["older", "newer"]);
    expect(s.health.needs.map((n) => n.id)).toEqual(["failed_sends"]);
    expect(sum({ projectId: "P2" }).inbox).toMatchObject({ drafts: 1, failed: 0 });
    const titled = officeSummary(db, "mk", { boards, previewTitle: (id) => (id === "o1" ? "From the channel" : (() => { throw new Error("off"); })()) }, { now: NOW })!;
    expect(titled.inbox.items.map((i) => i.title)).toEqual(["older", "From the channel"]);
  });

  it("the office's board supplies stages, needs and results; a paused office or a missing piece blocks", () => {
    const { db, agent, sum, boards } = setup();
    agent("a1", "Writer");
    expect(sum().flow).toBeNull();
    expect(sum().health.state).toBe("ok");
    boards.register("mk", (ctx) => ({
      stages: [{ id: "idea", label: ctx.language === "es" ? "Ideas" : "Ideas", count: 3 }, { id: "review", label: "Review", count: 2, tone: "wait" }, { id: "bad", label: "x", count: -4, tone: "nope" as never }],
      side: [{ id: "discarded", label: "Discarded", count: 1 }],
      needs: [{ id: "pillars", label: "Pick pillars", severity: "block", href: "/projects" }, { id: "ext", label: "Outside", href: "https://evil.example" }],
      results: [{ id: "imp", label: "Impressions", value: 109 }, { id: "nan", label: "Rate", value: Number.NaN }],
      page: "/marketing",
    }));
    const s = sum({ language: "es" });
    expect(s.flow!.stages).toEqual([{ id: "idea", label: "Ideas", count: 3 }, { id: "review", label: "Review", count: 2, tone: "wait" }, { id: "bad", label: "x", count: 0 }]);
    expect(s.flow!.side).toEqual([{ id: "discarded", label: "Discarded", count: 1 }]);
    expect(s.health.state).toBe("blocked");
    expect(s.health.needs).toEqual([{ id: "pillars", label: "Pick pillars", severity: "block", href: "/projects" }, { id: "ext", label: "Outside", severity: "warn" }]);
    expect(s.results).toEqual([{ id: "imp", label: "Impressions", value: 109 }, { id: "nan", label: "Rate", value: null }]);
    expect(s.page).toBe("/marketing");
    // Two pieces wait on the office's own page: they count although the inbox holds no draft.
    expect(s.waiting).toBe(2);
    db.prepare("UPDATE agent_flows SET paused = 1 WHERE id = 'mk'").run();
    expect(sum({ language: "es" }).health.needs[0]).toMatchObject({ id: "office_paused", severity: "block" });
  });

  it("a board that throws costs the office its flow, not the panel", () => {
    const { agent, sum, boards } = setup();
    agent("a1", "Writer");
    boards.register("mk", () => { throw new Error("no such table"); });
    const s = sum();
    expect(s.flow).toBeNull();
    expect(s.team.length).toBe(1);
    expect(s.health.needs[0]).toMatchObject({ id: "board_error", severity: "warn" });
    boards.unregister("mk");
    expect(sum().health.needs).toEqual([]);
  });

  it("an office built by hand gets the board of the extension whose tools most of its agents use", () => {
    const { agent, sum, boards } = setup();
    const board = () => ({ stages: [{ id: "found", label: "Found", count: 3 }] });
    agent("a1", "Scout", { allowed_tools: '["kernel_jobs_list","kernel_memory_get"]' });
    agent("a2", "Analyst", { allowed_tools: '["kernel_jobs_get"]' });
    agent("a3", "Helper", { allowed_tools: '["kernel_tasks_list"]' });
    boards.register("jobs-office", board, { toolPrefix: "kernel_jobs_" });
    expect(sum().flow!.stages[0]).toMatchObject({ id: "found", count: 3 });
    // A second board that fits just as well: no guessing.
    boards.register("other-office", board, { toolPrefix: "kernel_" });
    expect(sum().flow).toBeNull();
    boards.unregister("other-office");
    // A board registered without a match answers for its own id only.
    boards.register("jobs-office", board);
    expect(sum().flow).toBeNull();
    // The office's own board always wins.
    boards.register("jobs-office", board, { toolPrefix: "kernel_jobs_" });
    boards.register("mk", () => ({ stages: [{ id: "own", label: "Own", count: 1 }] }));
    expect(sum().flow!.stages[0].id).toBe("own");
  });

  it("an office where only a minority uses the tools keeps no board", () => {
    const { agent, sum, boards } = setup();
    agent("a1", "Scout", { allowed_tools: '["kernel_jobs_list"]' });
    agent("a2", "Writer", { allowed_tools: '["kernel_tasks_list"]' });
    boards.register("jobs-office", () => ({ stages: [{ id: "found", label: "Found", count: 3 }] }), { toolPrefix: "kernel_jobs_" });
    expect(sum().flow).toBeNull();
  });

  it("runs of another project stay out of a project view", () => {
    const { agent, run, sum } = setup();
    agent("a1", "Writer");
    run("r1", "a1", "completed", 2, { project: "P1", tokens: 10 }); run("r2", "a1", "failed", 1, { project: "P2", tokens: 99 });
    expect(sum({ projectId: "P1" }).team[0]).toMatchObject({ runs_7d: 1, failed_7d: 0, tokens_7d: 10, last_run: { status: "completed" } });
    expect(sum().team[0]).toMatchObject({ runs_7d: 2, last_run: { status: "failed" } });
  });

  it("the overview lists offices that have a team", () => {
    const { db, agent, boards } = setup();
    agent("a1", "Writer");
    db.prepare("INSERT INTO agent_flows (id, name, created_at, updated_at) VALUES ('empty','Empty','x','x')").run();
    expect(officesOverview(db, { boards }, { now: NOW })).toEqual([
      { id: "mk", name: "Marketing", kind: "general", color: "#fff", paused: false, state: "ok", needs: 0, waiting: 0, running: 0, agents: 1, has_flow: false, page: null },
    ]);
  });
});

describe("office reports", () => {
  it("an unknown office is null", () => {
    const { db } = setup();
    expect(officeReports(db, "nope")).toBeNull();
  });

  it("lists what finished runs wrote, newest first, and pages without skipping ties", () => {
    const { db, agent, run } = setup();
    agent("a1", "Writer"); agent("a2", "Analyst");
    const say = (id: string, text: string) => db.prepare("UPDATE agent_runs SET result = ? WHERE id = ?").run(text, id);
    run("r1", "a1", "completed", 5); say("r1", "old report");
    run("r2", "a2", "completed", 2); say("r2", "tie one");
    run("r3", "a2", "completed", 2); say("r3", "tie two");
    run("r4", "a1", "failed", 1, { error: "boom" });
    run("r5", "a1", "completed", 1);
    run("r6", "a1", "running", 0.1); say("r6", "not finished");
    const first = officeReports(db, "mk", { limit: 2 })!;
    expect(first.reports.map((r) => r.id)).toEqual(["r4", "r3"]);
    expect(first.reports[0]).toMatchObject({ status: "failed", text: "boom", agent_name: "Writer" });
    const second = officeReports(db, "mk", { limit: 2, before: first.next! })!;
    expect(second.reports.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(second.next).toBeNull();
    expect(first.agents).toEqual([{ id: "a2", name: "Analyst", count: 2 }, { id: "a1", name: "Writer", count: 2 }]);
  });

  it("narrows to an agent or a project and caps a huge report", () => {
    const { db, agent, run } = setup();
    agent("a1", "Writer"); agent("a2", "Analyst");
    run("r1", "a1", "completed", 2, { project: "P1" }); run("r2", "a2", "completed", 1, { project: "P2" });
    db.prepare("UPDATE agent_runs SET result = ?").run("x".repeat(25_000));
    expect(officeReports(db, "mk", { agentId: "a1" })!.reports.map((r) => r.id)).toEqual(["r1"]);
    expect(officeReports(db, "mk", { projectId: "P2" })!.reports.map((r) => r.id)).toEqual(["r2"]);
    const r = officeReports(db, "mk")!.reports[0];
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(20_000);
  });
});
