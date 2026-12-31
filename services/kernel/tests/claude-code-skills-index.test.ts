import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMigrations } from "../src/core/db/migrations.js";
import { EventBus } from "../src/core/event-bus.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { AgentService } from "../src/modules/agents/service.js";
import { SkillBodyResolver } from "../src/modules/agents/skill-resolver.js";
import { ClaudeCodeExecutor, impliedTools } from "../assets/extensions/agents/agent-advanced/_module/claude-code-executor.js";

const ASK = "mcp__kernel__kernel_agents_ask_supervisor";
const LOAD = "mcp__kernel__kernel_skill_load";

describe("Claude Code agents know the skills attached to them", () => {
  let db: Database;
  let dir: string;
  let service: AgentService;
  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db as any, "agents", agentsMigrations);
    db.exec("CREATE TABLE IF NOT EXISTS installed_extensions (slug TEXT, type TEXT, status TEXT, install_path TEXT, manifest_json TEXT)");
    dir = mkdtempSync(join(tmpdir(), "skill-"));
    writeFileSync(join(dir, "SKILL.md"), "---\nname: customs\n---\nFULL PLAYBOOK BODY");
    db.prepare("INSERT INTO installed_extensions (slug, type, status, install_path, manifest_json) VALUES (?,?,?,?,?)")
      .run("customs", "skill", "active", dir, JSON.stringify({ version: "1.0.0", description: "Use when classifying goods" }));
    service = new AgentService(db as any, new EventBus());
  });
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const promptFor = async (skills: string[], extra: Record<string, unknown> = {}) => {
    const { id } = service.createAgent({ name: "Buyer", description: "x", ...extra } as any);
    db.prepare("UPDATE agents SET skills_json = ? WHERE id = ?").run(JSON.stringify(skills), id);
    const ex = new ClaudeCodeExecutor() as any;
    const resolver = new SkillBodyResolver(db as any);
    ex.nativeExecutor = { getSkillResolver: () => resolver };
    return (await ex.buildSystemPrompt(service.getAgent(id), "quote", service, null)) as string;
  };

  it("lists slug and trigger, and leaves the body to kernel_skill_load", async () => {
    const prompt = await promptFor(["customs", "not-installed"]);
    expect(prompt).toContain("- **customs** — Use when classifying goods");
    expect(prompt).toContain("kernel_skill_load");
    expect(prompt).not.toContain("FULL PLAYBOOK BODY");
    expect(prompt).not.toContain("not-installed");
  });

  it("says nothing with no skills, or when the agent may not load them", async () => {
    expect(await promptFor([])).not.toContain("Available skills");
    expect(await promptFor(["customs"], { denied_tools: ["kernel_skill_load"] })).not.toContain("Available skills");
  });

  it("an explicit allow-list does not hide the loader from an agent with skills", () => {
    expect(impliedTools(["Read"], [], true)).toEqual([ASK, LOAD]);
    expect(impliedTools(["Read"], [], false)).toEqual([ASK]);
    expect(impliedTools(["Read", ASK, LOAD], [], true)).toEqual([]);
    expect(impliedTools(["Read"], [ASK, LOAD], true)).toEqual([]);
    expect(impliedTools([], [], true)).toEqual([]);
  });
});
