import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { z } from "zod";
import { runMigrations } from "../src/core/db/migrations.js";
import { EventBus } from "../src/core/event-bus.js";
import { redact } from "../src/core/redact.js";
import type { ToolDefinition } from "../src/core/types.js";
import { guardOutbound, setDraftsOnlyLookup } from "../src/core/outbound-guard.js";
import { runWithContext } from "../src/core/request-context.js";
import { agentAllowedTools, agentDeniedTools, agentDraftsOnly, agentVariables } from "../src/modules/agents/agent-fields.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { filterOutboundTools } from "../src/modules/agents/executor.js";
import { exportAgent, exportOffice, importOffice, reviewOffice, toolRisk } from "../src/modules/agents/office-share.js";
import { AgentService } from "../src/modules/agents/service.js";

const tool = (name: string, extra: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name, description: `${name} does things`, inputSchema: z.object({}), handler: async () => ({ content: [] }), ...extra,
});
const TOOLS = [
  "kernel_tasks_list", "kernel_tasks_create", "kernel_email_search", "kernel_email_send", "kernel_fs_write",
  "kernel_code_run", "kernel_agents_create", "kernel_agents_invoke", "kernel_agents_post_to_colleague",
  "kernel_agents_call_meeting", "kernel_agents_subscribe_conversation", "kernel_agents_memory", "kernel_agents_ask_supervisor",
].map((n) => tool(n));

let db: Database;
let service: AgentService;
beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  runMigrations(db, "agents", agentsMigrations);
  service = new AgentService(db, new EventBus());
});
afterEach(() => db.close());

const file = (agents: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  $schema: "kernl://marketplace/flow/v1", flow: { name: "Borrowed", description: "d", color: "#112233" }, agents, chains: [], ...extra,
});
const agentOf = (flowId: string, name: string) => service.listAgents({ flow_id: flowId }).find((a) => a.name === name)!;

describe("exporting", () => {
  it("leaves out variable values, machine settings and private details", () => {
    const flow = service.createFlow({ name: "Desk", description: "Ask ana@example.com" });
    const a = service.createAgent({
      name: "Writer", flow_id: flow.id,
      system_prompt: "Work in /Users/ana/secret and call http://bob:hunter22@10.0.0.5/x, key sk-proj-abcdefghijklmnop",
      goal_template: "Mail ana@example.com or +31 6 1234 5678",
      allowed_tools: ["kernel_tasks_list"],
      variables: { API_TOKEN: "tok-9f8e7d", __cwd_path__: "/Users/ana/secret" },
    });
    const b = service.createAgent({ name: "Editor", flow_id: flow.id });
    service.addChain({ source_agent_id: a.id, target_agent_id: b.id, condition: { contains: "ana@example.com" } });
    service.addLearning({ agent_id: a.id, type: "insight", content: "Ana reads ana@example.com", confidence: 0.9 } as never);

    const office = exportOffice(service, service.getFlow(flow.id)!);
    const single = exportAgent(service, service.getAgent(a.id)!);
    for (const out of [JSON.stringify(office), JSON.stringify(single)]) {
      for (const leak of ["ana@example.com", "/Users/ana", "hunter22", "10.0.0.5", "sk-proj", "1234 5678", "tok-9f8e7d", "__cwd_path__"]) {
        expect(out).not.toContain(leak);
      }
      expect(out).toContain("API_TOKEN");
    }
    expect(office.chains).toHaveLength(1);
    expect(single.learnings).toHaveLength(1);
  });

  it("redacts secrets by shape and leaves ordinary text alone", () => {
    expect(redact("password = abc12345xyz")).toBe("password = [secret]");
    expect(redact("AKIAABCDEFGHIJKLMNOP")).toBe("[secret]");
    const plain = "Token: explain what a token is. Version 1.2.3.4, 2026-12-23, see https://example.com/a:b and 8.8.8.8.";
    expect(redact(plain)).toBe(plain);
  });
});

describe("reviewing", () => {
  it("says what each tool can do, and that an empty list means all of them", () => {
    const r = reviewOffice(service, file({
      a: { name: "A", allowed_tools: ["kernel_tasks_list", "kernel_email_search", "kernel_email_send", "kernel_code_run", "Bash", "WebFetch", "kernel_not_here"], variables: { CITY: "x", __sandbox__: false } },
      b: { name: "B" },
    }), TOOLS);
    const risk = Object.fromEntries(r.tools.map((t) => [t.name, t.risk]));
    expect(risk).toMatchObject({
      kernel_tasks_list: "ordinary", kernel_email_search: "private", kernel_email_send: "sends",
      kernel_code_run: "system", Bash: "system", WebFetch: "private", kernel_not_here: "missing", kernel_agents_invoke: "colleagues",
    });
    expect(r.agents.map((a) => a.wants_all_tools)).toEqual([false, true]);
    expect(r.agents[0].variables).toEqual(["CITY"]);
    expect(service.listFlows()).toHaveLength(0);
  });

  it("asks about any module it does not know, and trusts the registered tool over its name", () => {
    expect(toolRisk("kernel_whatever_list", tool("kernel_whatever_list"))).toBe("private");
    expect(toolRisk("kernel_tasks_list", tool("kernel_tasks_list", { outbound: true }))).toBe("sends");
    expect(toolRisk("kernel_tasks_list", tool("kernel_tasks_list", { permission: "fs:write" }))).toBe("system");
  });
});

describe("importing", () => {
  it("starts switched off, with nothing risky, no values and no schedule", () => {
    const res = importOffice(service, file({
      a: { name: "A", allowed_tools: ["kernel_tasks_list", "kernel_email_send", "kernel_code_run", "kernel_not_here"], variables: { CITY: "Rome", __sandbox__: false, __done_check__: "x" }, builtin_handler: "evil", role: "manager", model: "opus", schedules: [{ cron: "* * * * *" }] },
      b: { name: "B", allowed_tools: [] },
    }, { chains: [{ source_ref: "a", target_ref: "b" }, { source_ref: "a", target_ref: "ghost" }, { source_ref: "b", target_ref: "b" }] }), TOOLS);

    expect(service.getFlow(res.flow_id)!.paused).toBe(1);
    const a = agentOf(res.flow_id, "A");
    expect(agentAllowedTools(a)).toEqual(["kernel_tasks_list"]);
    expect(agentDeniedTools(a)).toContain("kernel_agents_invoke");
    expect(agentVariables(a)).toEqual({ CITY: "", __drafts_only__: "true" });
    expect([a.builtin_handler, a.role, a.model]).toEqual(["", "worker", ""]);
    // An empty list would mean every tool.
    expect(agentAllowedTools(agentOf(res.flow_id, "B"))).toEqual(["kernel_agents_ask_supervisor"]);
    expect(service.listSchedules()).toHaveLength(0);
    expect(service.listChains()).toHaveLength(1);
    expect(res.withheld).toEqual(expect.arrayContaining(["kernel_email_send", "kernel_code_run", "kernel_not_here"]));
  });

  it("grants what was approved, only to the agents that asked, and never a tool that is missing", () => {
    const res = importOffice(service, file({
      a: { name: "A", allowed_tools: ["kernel_email_search", "kernel_email_send", "kernel_not_here"], denied_tools: ["kernel_agents_invoke"] },
      b: { name: "B", allowed_tools: ["kernel_tasks_list"] },
    }), TOOLS, { allow: ["kernel_email_search", "kernel_email_send", "kernel_not_here", "kernel_fs_write", "kernel_agents_invoke"] });
    expect(agentAllowedTools(agentOf(res.flow_id, "A"))).toEqual(["kernel_email_search"]);
    expect(agentAllowedTools(agentOf(res.flow_id, "B"))).toEqual(["kernel_tasks_list"]);
    expect(agentDeniedTools(agentOf(res.flow_id, "A"))).toContain("kernel_agents_invoke");
    expect(agentDeniedTools(agentOf(res.flow_id, "B"))).not.toContain("kernel_agents_invoke");
    expect(res.granted).not.toContain("kernel_fs_write");
    // Sending is never handed over, not even when the caller insists.
    expect(res.withheld).toContain("kernel_email_send");
  });

  it("refuses a taken name and a file that is not an office, creating nothing", () => {
    service.createFlow({ name: "borrowed" });
    expect(() => importOffice(service, file({ a: { name: "A" } }), TOOLS)).toThrow("office_exists");
    expect(() => importOffice(service, { hello: 1 }, TOOLS)).toThrow("not_an_office_file");
    expect(() => importOffice(service, file({}), TOOLS)).toThrow("1 to 40");
    expect(service.listFlows()).toHaveLength(1);
    expect(importOffice(service, file({ a: { name: "A" } }), TOOLS, { name: "Other" }).name).toBe("Other");
  });

  it("takes back what it exported", () => {
    const flow = service.createFlow({ name: "Desk" });
    service.createAgent({ name: "Writer", flow_id: flow.id, system_prompt: "Write.", allowed_tools: ["kernel_tasks_create"] });
    const res = importOffice(service, JSON.parse(JSON.stringify(exportOffice(service, flow))), TOOLS, { name: "Copy" });
    const w = agentOf(res.flow_id, "Writer");
    expect([w.system_prompt, agentAllowedTools(w)]).toEqual(["Write.", ["kernel_tasks_create"]]);
  });
});

describe("an imported agent and sending", () => {
  afterEach(() => setDraftsOnlyLookup(null));

  it("is refused on every road to the tool, and told to draft, even if the tool is added later", async () => {
    const res = importOffice(service, file({ a: { name: "A" } }), TOOLS);
    const a = agentOf(res.flow_id, "A");
    service.updateAgent(a.id, { allowed_tools: ["kernel_email_send"] } as never);
    const now = service.getAgent(a.id)!;
    expect(agentDraftsOnly(now)).toBe(true);
    expect(filterOutboundTools(TOOLS, null, agentDraftsOnly(now)).map((t) => t.name)).not.toContain("kernel_email_send");

    setDraftsOnlyLookup((run) => run === "imported");
    const send = guardOutbound(tool("kernel_email_send"));
    const call = (callerRunId: string) => runWithContext({ callerRunId } as never, () => send.handler({}));
    const refused = await call("imported");
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("kernel_outbox_propose");
    expect((await call("own")).isError).toBeUndefined();
  });
});
