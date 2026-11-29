import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { z } from "zod";
import { createMetaModule } from "../src/modules/meta/index.js";
import { setCodeSkillStore } from "../src/modules/meta/code-skills.js";
import { readContextMetrics, recordContextMetric, resetContextMetrics } from "../src/core/llm/context-metrics.js";
import type { ModuleContext, ToolDefinition, ToolResult } from "../src/core/types.js";

function catalog(): ToolDefinition[] {
  return [
    {
      name: "kernel_tasks_list",
      description: "List tasks.",
      inputSchema: z.object({}),
      async handler() {
        const tasks = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, title: `task number ${i}`, done: i % 4 === 0 }));
        return { content: [{ type: "text" as const, text: "" }], structuredContent: { tasks } };
      },
    },
  ];
}

async function setup() {
  const db = new Database(":memory:");
  const mod = createMetaModule({ getCatalog: catalog });
  await mod.initialize({ sqlite: db } as unknown as ModuleContext);
  const tools = new Map(mod.getTools().map((t) => [t.name, t]));
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const t = tools.get(name)!;
    return t.handler(t.inputSchema.parse(args));
  };
  return { db, call };
}

describe("code skills", () => {
  beforeEach(() => resetContextMetrics());
  afterEach(() => {
    setCodeSkillStore(null);
    resetContextMetrics();
  });

  it("saves a script and runs it again by name with new vars", async () => {
    const { call } = await setup();
    const script = "const r = await tool('kernel_tasks_list', {}); return r.tasks.filter((t) => t.done === input.done).length;";
    const saved = await call("kernel_code_skill_save", {
      name: "count-tasks",
      description: "Count tasks by done flag",
      script,
      params: { done: "boolean" },
    });
    expect(saved.structuredContent).toMatchObject({ name: "count-tasks", created: true });

    const done = await call("kernel_code_run", { skill: "count-tasks", vars: { done: true } });
    expect(done.structuredContent).toMatchObject({ result: 10 });
    const open = await call("kernel_code_run", { skill: "count-tasks", vars: { done: false } });
    expect(open.structuredContent).toMatchObject({ result: 30 });
    // Stats stay out of what the model reads.
    expect(open.structuredContent).not.toHaveProperty("stats");

    const list = await call("kernel_code_skill_list", { query: "count done" });
    expect(list.structuredContent).toMatchObject({ total: 1, skills: [{ name: "count-tasks", uses: 2, failures: 0 }] });
    const got = await call("kernel_code_skill_get", { name: "count-tasks" });
    expect(got.structuredContent).toMatchObject({ script });

    // Saving the same name replaces the script.
    const again = await call("kernel_code_skill_save", { name: "count-tasks", description: "Count all", script: "return 1;" });
    expect(again.structuredContent).toMatchObject({ created: false });
    expect((await call("kernel_code_run", { skill: "count-tasks" })).structuredContent).toMatchObject({ result: 1 });

    expect((await call("kernel_code_skill_delete", { name: "count-tasks" })).isError).toBeFalsy();
    expect((await call("kernel_code_run", { skill: "count-tasks" })).isError).toBe(true);
  });

  it("refuses scripts the sandbox would refuse, and script plus skill together", async () => {
    const { call } = await setup();
    const bad = await call("kernel_code_skill_save", { name: "bad", description: "x", script: "return process.env" });
    expect(bad.isError).toBe(true);
    expect((await call("kernel_code_skill_save", { name: "Bad Name", description: "x", script: "return 1" }).catch(() => ({ isError: true }))).isError).toBe(true);
    await call("kernel_code_skill_save", { name: "one", description: "x", script: "return 1" });
    expect((await call("kernel_code_run", { skill: "one", script: "return 2" })).isError).toBe(true);
    expect((await call("kernel_code_run", {})).isError).toBe(true);
  });

  it("records what a script kept out of the context", async () => {
    const { call } = await setup();
    await call("kernel_code_run", { script: "const r = await tool('kernel_tasks_list', {}); return r.tasks.length;" });
    const rows = readContextMetrics("2000-01-01");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "code_run", subject: "inline", events: 1 });
    expect(rows[0].baseline).toBeGreaterThan(300);
    expect(rows[0].sent).toBeLessThan(5);

    const report = await call("kernel_meta_context_report", {});
    expect(report.structuredContent).toMatchObject({ codeRun: { runs: 1 } });
  });
});

describe("kernel_meta_context_report", () => {
  afterEach(() => {
    setCodeSkillStore(null);
    resetContextMetrics();
  });

  it("nets discovery lookups against the catalog it did not send", async () => {
    const { call } = await setup();
    recordContextMetric({ kind: "tool_defs", subject: "scout", events: 4, sent: 2_000, baseline: 40_000 });
    recordContextMetric({ kind: "discovery", subject: "scout", events: 1, sent: 1_000, baseline: 0 });
    recordContextMetric({ kind: "tool_defs", subject: "small", events: 2, sent: 600, baseline: 600 });
    recordContextMetric({ kind: "pii", subject: "scout", events: 1, sent: 7, baseline: 3 });
    const report = (await call("kernel_meta_context_report", { days: 7 })).structuredContent as {
      progressiveDiscovery: { savedTokens: number; savedPct: number; agents: Array<{ agent: string; savedTokens: number }> };
      piiMarkers: { substitutions: number; distinctValues: number };
    };
    expect(report.progressiveDiscovery.savedTokens).toBe(37_000);
    expect(report.progressiveDiscovery.savedPct).toBe(91.1);
    expect(report.progressiveDiscovery.agents.map((a) => [a.agent, a.savedTokens])).toEqual([["scout", 37_000], ["small", 0]]);
    expect(report.piiMarkers).toMatchObject({ substitutions: 7, distinctValues: 3 });
  });
});
