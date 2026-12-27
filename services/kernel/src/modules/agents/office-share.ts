/**
 * An office as a file for other people.
 *
 * Out: `exportOffice` / `exportAgent` write the team without what is the
 * owner's. Variable values never leave (only their names do), and everything
 * written goes through `redact`.
 *
 * In: somebody else's file is untrusted text that wants to run with tools.
 * `reviewOffice` says in advance what each agent would get, and `importOffice`
 * creates only that: the office starts switched off, tools that run commands,
 * touch the system, read private data or act on the owner's other agents stay
 * out unless named in `allow`, and nothing is scheduled. Sending is not even
 * offered: whatever its agents want to send waits as a draft for the owner to approve.
 */
import { z } from "zod";
import { isOutboundTool } from "../../core/outbound-guard.js";
import { requirementForTool, RESERVED_MODULES, SYSTEM_MODULES } from "../../core/permissions.js";
import { redact, redactDeep } from "../../core/redact.js";
import type { ToolDefinition } from "../../core/types.js";
import { HttpError } from "../../sdk/http-error.js";
import { agentAllowedTools, agentDeniedTools, agentVariables, DRAFTS_ONLY_VAR } from "./agent-fields.js";
import type { AgentService } from "./service.js";
import { isFlowKind, type Agent, type AgentFlow } from "./types.js";

export const FLOW_SCHEMA = "kernl://marketplace/flow/v1";
export const AGENT_SCHEMA = "kernl://marketplace/agent/v1";

// ── Out ──────────────────────────────────────────────────────

const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const parseJson = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Names only: a value may be a token, a path or a person. `__x__` ones configure this machine. */
function variableNames(agent: Agent): Record<string, string> {
  return Object.fromEntries(Object.keys(agentVariables(agent)).filter((k) => !k.startsWith("__")).map((k) => [k, ""]));
}

const agentDef = (agent: Agent) => ({
  system_prompt: redact(agent.system_prompt ?? ""),
  goal_template: redact(agent.goal_template ?? ""),
  allowed_tools: agentAllowedTools(agent),
  denied_tools: agentDeniedTools(agent),
  provider: agent.provider,
  model: agent.model,
  max_iterations: agent.max_iterations,
  timeout_ms: agent.timeout_ms,
  variables: variableNames(agent),
});

const header = (schema: string, name: string, description: string, kind: "agent" | "flow", icon: string) => ({
  $schema: schema,
  slug: slugOf(name),
  name: redact(name),
  version: "1.0.0",
  description: redact(description ?? ""),
  author: "LifeKernl",
  icon,
  category: kind,
  tags: [kind],
});

export function exportAgent(service: AgentService, agent: Agent) {
  return {
    ...header(AGENT_SCHEMA, agent.name, agent.description, "agent", "🤖"),
    agent: agentDef(agent),
    learnings: service.getLearnings(agent.id).map((l) => ({ type: l.type, content: redact(l.content), confidence: l.confidence })),
    triggers: service.listEventTriggers(agent.id).map((t) => ({
      event_name: t.event_name,
      filter: redactDeep(parseJson(t.filter)),
      cooldown_ms: t.cooldown_ms,
    })),
  };
}

export function exportOffice(service: AgentService, flow: AgentFlow) {
  const agents = service.listAgents({ active: true, flow_id: flow.id });
  const refs = new Map(agents.map((a, i) => [a.id, `agent_${i}`]));
  return {
    ...header(FLOW_SCHEMA, flow.name, flow.description, "flow", "⬡"),
    flow: { name: redact(flow.name), description: redact(flow.description ?? ""), color: flow.color, kind: flow.kind ?? "general" },
    agents: Object.fromEntries(
      agents.map((a) => [refs.get(a.id)!, { name: redact(a.name), description: redact(a.description ?? ""), ...agentDef(a) }]),
    ),
    chains: service
      .listChains()
      .filter((c) => refs.has(c.source_agent_id) && refs.has(c.target_agent_id))
      .map((c) => ({
        source_ref: refs.get(c.source_agent_id)!,
        target_ref: refs.get(c.target_agent_id)!,
        label: redact(c.label ?? ""),
        condition: redactDeep(parseJson(c.condition)),
        pass_result: c.pass_result === 1,
        delay_ms: c.delay_ms,
      })),
  };
}

// ── In ───────────────────────────────────────────────────────

const toolNames = z.array(z.string().min(1).max(200)).max(500).default([]);
const refName = z.string().min(1).max(100);

const officeFile = z.object({
  $schema: z.literal(FLOW_SCHEMA),
  flow: z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(4000).default(""),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().catch(undefined),
    kind: z.string().max(60).optional().catch(undefined),
  }),
  agents: z.record(refName, z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(4000).default(""),
    system_prompt: z.string().max(100_000).default(""),
    goal_template: z.string().max(20_000).default(""),
    allowed_tools: toolNames,
    denied_tools: toolNames,
    max_iterations: z.number().int().min(1).max(100).optional().catch(undefined),
    timeout_ms: z.number().int().min(10_000).max(3_600_000).optional().catch(undefined),
    variables: z.record(z.string().max(100), z.unknown()).default({}),
  })),
  chains: z.array(z.object({
    source_ref: refName,
    target_ref: refName,
    label: z.string().max(200).default(""),
    condition: z.record(z.string(), z.unknown()).default({}),
    pass_result: z.boolean().default(true),
    delay_ms: z.number().int().min(0).max(86_400_000).default(0),
  })).max(200).default([]),
});
type OfficeFile = z.infer<typeof officeFile>;

/**
 * What a tool can do to the owner, worst first. `sends` is never granted: the
 * agent drafts for approval instead. `missing`: this LifeKernl does not have it.
 */
export type ToolRisk = "sends" | "system" | "colleagues" | "private" | "ordinary" | "missing";

export interface ReviewTool { name: string; description: string; risk: ToolRisk; agents: string[] }

export interface OfficeReview {
  name: string;
  description: string;
  name_taken: boolean;
  agents: Array<{
    ref: string; name: string; description: string; system_prompt: string; goal_template: string;
    /** The file asks for every tool. It gets none of them until they are picked by hand. */
    wants_all_tools: boolean;
    /** Variables to fill in after importing. */
    variables: string[];
  }>;
  tools: ReviewTool[];
  chains: number;
}

/**
 * Tools every agent gets without asking (executor's baseline) that reach the
 * owner's other agents. An imported agent could borrow through them the tools
 * it was refused, so they are asked for like any other.
 */
const COLLEAGUE_TOOLS = [
  "kernel_agents_invoke", "kernel_agents_post_to_colleague", "kernel_agents_call_meeting",
  "kernel_agents_subscribe_conversation", "kernel_agents_memory",
] as const;
const COLLEAGUES: ReadonlySet<string> = new Set(COLLEAGUE_TOOLS);

/** Always in the baseline: keeps a tool list from being empty, which would mean "every tool". */
const HARMLESS_TOOL = "kernel_agents_ask_supervisor";

/** Built into the Claude Code runner, so no module registers them. */
const CLI_TOOLS: Readonly<Record<string, ToolRisk>> = {
  Bash: "system", Edit: "system", Write: "system", MultiEdit: "system", NotebookEdit: "system", Task: "system", Agent: "system",
  Read: "private", Glob: "private", Grep: "private",
  // Not a message anyone could approve, but a URL can carry data out: asked for like private data.
  WebFetch: "private", WebSearch: "private",
};

/** The only modules handed over without a tick. Any other one, known or not, is asked for. */
const ORDINARY_MODULES: ReadonlySet<string> = new Set(["tasks", "notes", "goals", "time", "learning"]);

export function toolRisk(name: string, tool: ToolDefinition | undefined): ToolRisk {
  if (COLLEAGUES.has(name)) return "colleagues";
  if (!tool) return CLI_TOOLS[name] ?? "missing";
  if (name === HARMLESS_TOOL || name === "kernel_outbox_propose") return "ordinary";
  if (isOutboundTool(tool)) return "sends";
  const need = requirementForTool(name, tool);
  if (SYSTEM_MODULES.has(need.module) || RESERVED_MODULES.has(need.module)) return "system";
  if (need.module === "agents") return need.level === "write" ? "system" : "private";
  return ORDINARY_MODULES.has(need.module) ? "ordinary" : "private";
}

function parseOffice(input: unknown): OfficeFile {
  const parsed = officeFile.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new HttpError(400, `not_an_office_file: ${issue ? `${issue.path.join(".") || "file"}: ${issue.message}` : "unreadable"}`);
  }
  const n = Object.keys(parsed.data.agents).length;
  if (n === 0 || n > 40) throw new HttpError(400, "not_an_office_file: agents: an office has 1 to 40 agents");
  return parsed.data;
}

const nameTaken = (service: AgentService, name: string) =>
  service.listFlows().some((f) => f.name.trim().toLowerCase() === name.trim().toLowerCase());

function review(service: AgentService, file: OfficeFile, tools: readonly ToolDefinition[]): OfficeReview {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const asked = new Map<string, string[]>();
  for (const a of Object.values(file.agents)) {
    const denied = new Set(a.denied_tools);
    for (const name of new Set([...a.allowed_tools, ...COLLEAGUE_TOOLS])) {
      if (!denied.has(name)) asked.set(name, [...(asked.get(name) ?? []), a.name]);
    }
  }
  const order: ToolRisk[] = ["sends", "system", "colleagues", "private", "ordinary", "missing"];
  return {
    name: file.flow.name,
    description: file.flow.description,
    name_taken: nameTaken(service, file.flow.name),
    agents: Object.entries(file.agents).map(([ref, a]) => ({
      ref, name: a.name, description: a.description, system_prompt: a.system_prompt, goal_template: a.goal_template,
      wants_all_tools: a.allowed_tools.length === 0,
      variables: Object.keys(a.variables).filter((k) => !k.startsWith("__")),
    })),
    tools: [...asked]
      .map(([name, agents]) => ({ name, agents, description: (byName.get(name)?.description ?? "").slice(0, 300), risk: toolRisk(name, byName.get(name)) }))
      .sort((x, y) => order.indexOf(x.risk) - order.indexOf(y.risk) || x.name.localeCompare(y.name)),
    chains: file.chains.length,
  };
}

export const reviewOffice = (service: AgentService, input: unknown, tools: readonly ToolDefinition[]): OfficeReview =>
  review(service, parseOffice(input), tools);

export interface ImportResult { flow_id: string; name: string; agents: number; granted: string[]; withheld: string[] }

export function importOffice(
  service: AgentService,
  input: unknown,
  tools: readonly ToolDefinition[],
  opts: { name?: string; allow?: readonly string[] } = {},
): ImportResult {
  const file = parseOffice(input);
  const name = (opts.name ?? file.flow.name).trim().slice(0, 120) || file.flow.name;
  if (nameTaken(service, name)) throw new HttpError(409, "office_exists");

  const allow = new Set(opts.allow ?? []);
  const granted = new Set<string>();
  const withheld = new Set<string>();
  for (const t of review(service, file, tools).tools) {
    // Never, even if allowed: sending is drafted, and a missing tool would switch
    // itself on the day something registers that name.
    const never = t.risk === "sends" || t.risk === "missing";
    (t.risk === "ordinary" || (!never && allow.has(t.name)) ? granted : withheld).add(t.name);
  }

  const kind = isFlowKind(file.flow.kind) ? file.flow.kind : "general";
  const flowId = service.getDb().transaction(() => {
    const flow = service.createFlow({ name, description: file.flow.description, color: file.flow.color, kind });
    service.setFlowPaused(flow.id, true);
    const ids = new Map<string, string>();
    for (const [ref, a] of Object.entries(file.agents)) {
      const allowed = [...new Set(a.allowed_tools)].filter((t) => granted.has(t));
      ids.set(ref, service.createAgent({
        name: a.name,
        description: a.description,
        system_prompt: a.system_prompt,
        goal_template: a.goal_template,
        allowed_tools: allowed.length ? allowed : [HARMLESS_TOOL],
        denied_tools: [...new Set([...a.denied_tools, ...COLLEAGUE_TOOLS.filter((t) => !granted.has(t))])],
        max_iterations: a.max_iterations,
        timeout_ms: a.timeout_ms,
        flow_id: flow.id,
        // Values from a stranger's file are not settings; the names tell the owner what to fill in.
        variables: {
          ...Object.fromEntries(Object.keys(a.variables).filter((k) => !k.startsWith("__")).map((k) => [k, ""])),
          [DRAFTS_ONLY_VAR]: "true",
        },
      }).id);
    }
    for (const c of file.chains) {
      const source = ids.get(c.source_ref);
      const target = ids.get(c.target_ref);
      if (!source || !target || source === target) continue;
      service.addChain({
        source_agent_id: source, target_agent_id: target, label: c.label,
        condition: c.condition, pass_result: c.pass_result, delay_ms: c.delay_ms,
      });
    }
    return flow.id;
  })();
  return { flow_id: flowId, name, agents: Object.keys(file.agents).length, granted: [...granted].sort(), withheld: [...withheld].sort() };
}
