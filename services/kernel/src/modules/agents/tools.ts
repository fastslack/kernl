import { saveRunResult } from "./run-result.js";
import { z } from "zod";
import { textResult, errorResult, isoNow, safeJson } from "../../core/helpers.js";
import { agentAllowedTools, agentDeniedTools, agentSkills } from "./agent-fields.js";
import { log } from "../../core/logger.js";
import { setOfficeRepo, OfficeRepoError, type SetOfficeRepoResult } from "./office-repo.js";
import type { ToolDefinition } from "../../core/types.js";
import { normalizeCategory, type AgentService } from "./service.js";
import { AgentConversationsService } from "./services/conversations-service.js";
import type { AgentExecutor } from "./executor.js";
import type { MeetingExecutorLike } from "./advanced-types.js";
import type { EventBus } from "../../core/event-bus.js";
import { resolveGoal, extractRoleFromReply, stripRoleWrapper } from "./executor.js";
import { getRequestContext } from "../../core/request-context.js";
import { focusSkillFile, runFocusQuery } from "../../sdk/skill-file-focus.js";
import { askingRun, formatQuestionContext } from "./question-context.js";
import { defineTool, defineToolNoInput, limitArg } from "../../core/tool-builder.js";
import { answerAndDeliver } from "./question-delivery.js";
import { leavesWorkToOperator } from "./operator-guard.js";
import { resumeRun } from "./run-resume.js";
import { formatTriageQuestion } from "./question-format.js";
import { duplicateReply } from "./question-dedupe.js";

// ─────────────────────────────────────────────────────────────────────────
// Agent-management policy
//
// An agent is allowed to create/update/delete other agents ONLY when it has
// the tool in its allowed_tools list AND passes three runtime checks:
//
//   1. **Role gate** — the caller must be `role='manager'`. Workers can be
//      trusted with lots of things, but self-propagation is not one of them.
//      A named allowlist (`PRIVILEGED_AGENT_NAMES`) covers the few infra
//      agents that legitimately spawn children (Tool Architect, Reflection
//      Optimizer). Human calls (no `__caller_agent_id`) bypass the gate —
//      the dashboard and direct API callers are trusted.
//
//   2. **Inheritance cap** — a child cannot hold a tool its parent doesn't
//      hold. If the caller has a restricted `allowed_tools`, the child must
//      be a subset; `[]` ("all tools") for the child requires the caller to
//      also have `[]`. Prevents trivial privilege escalation via
//      "spawn-and-grant-self-more".
//
//   3. **Approval pending** — agents created by another agent enter with
//      `active=0`. A human activates them from the dashboard. Update/delete
//      of existing agents is not blocked by this, only creation.
// ─────────────────────────────────────────────────────────────────────────

const PRIVILEGED_AGENT_NAMES = new Set<string>([
  "Tool Architect",
  "Reflection Optimizer",
]);

type PolicyOk = { ok: true; caller: ReturnType<AgentService["getAgent"]> | null };
type PolicyErr = { ok: false; error: string };

/**
 * The calling agent's id, from whichever channel carried it: the in-process
 * executor injects `__caller_agent_id` into the args; the MCP path (claude_code
 * agents: stdio bridge → unix socket → server.ts) strips every `__*` arg and
 * carries the caller only in the request context. "" when neither has one
 * (a human call from the dashboard or API).
 */
export function resolveCallerAgentId(input: { __caller_agent_id?: unknown } | null | undefined): string {
  const injected = typeof input?.__caller_agent_id === "string" ? input.__caller_agent_id : "";
  return injected || getRequestContext().callerAgentId || "";
}

function resolveCaller(
  args: Record<string, unknown>,
  service: AgentService,
): ReturnType<AgentService["getAgent"]> | null {
  const id = resolveCallerAgentId(args);
  if (!id) return null;
  return service.getAgent(id) ?? null;
}

function parseAllowedTools(raw: string | undefined): string[] | null {
  // Returns null to mean "all tools" (empty JSON array, blank or unreadable).
  const arr = agentAllowedTools({ allowed_tools: raw });
  if (arr.length === 0) return null;
  return arr.filter((t): t is string => typeof t === "string");
}

/** How long a meeting's outcome stands before the same agents may meet on it again. */
const MEETING_SETTLED_MS = 6 * 3_600_000;

/**
 * The outcome of a recent meeting of exactly these agents on this topic, in
 * the same project: one project never reads what another decided. A meeting
 * that failed left no summary and does not count.
 */
function recentMeetingOn(service: AgentService, topic: string, ids: string[], projectId: string | null): { at: string; summary: string } | null {
  const hash = AgentConversationsService.computeTopicHash(topic);
  if (!hash) return null;
  const since = new Date(Date.now() - MEETING_SETTLED_MS).toISOString();
  const who = [...ids].sort().join();
  for (const m of service.listConversations({ kind: "meeting", status: "closed", agent_id: ids[0], excludeArchived: false })) {
    if (m.topic_hash !== hash || (m.closed_at ?? "") < since) continue;
    if ([...service.parseParticipants(m)].sort().join() !== who) continue;
    const summary = service.listMessages(m.id, { role: "summary" }).at(-1);
    if (!summary || (service.getRun(summary.run_id)?.project_id ?? null) !== projectId) continue;
    return { at: m.closed_at ?? m.created_at, summary: summary.body };
  }
  return null;
}

function enforceAgentMgmtPolicy(
  args: unknown,
  service: AgentService,
  action: "create" | "update" | "delete",
  childTools: string[] | undefined | null,
): PolicyOk | PolicyErr {
  const bag = (args ?? {}) as Record<string, unknown>;
  const caller = resolveCaller(bag, service);

  // Human call (no caller agent id) — trusted. Dashboards, direct API, CLI.
  if (!caller) return { ok: true, caller: null };

  // (1) Role gate.
  const isManager = caller.role === "manager";
  const isPrivilegedByName = PRIVILEGED_AGENT_NAMES.has(caller.name);
  if (!isManager && !isPrivilegedByName) {
    return {
      ok: false,
      error:
        `Agent "${caller.name}" (role=${caller.role || "worker"}) cannot ${action} agents. ` +
        `Only managers or explicitly privileged agents may invoke kernel_agents_${action}.`,
    };
  }

  if (action === "delete") {
    // Delete is manager-only; no inheritance check applies.
    return { ok: true, caller };
  }

  // (2) Inheritance cap (create + update).
  const parentTools = parseAllowedTools(caller.allowed_tools);
  // parentTools === null means caller holds "all tools". No cap needed.
  if (parentTools !== null) {
    if (childTools === null) {
      return {
        ok: false,
        error:
          `Inheritance cap: caller "${caller.name}" has a restricted tool list, ` +
          `so the child cannot be given "[]" (all tools). Supply an explicit allowed_tools list.`,
      };
    }
    if (Array.isArray(childTools) && childTools.length > 0) {
      const parentSet = new Set(parentTools);
      const offenders = childTools.filter((t) => !parentSet.has(t));
      if (offenders.length > 0) {
        return {
          ok: false,
          error:
            `Inheritance cap: child would receive ${offenders.length} tool(s) the caller does not hold: ` +
            `${offenders.slice(0, 5).join(", ")}${offenders.length > 5 ? ", …" : ""}. ` +
            `Agents cannot grant tools beyond their own allowed_tools.`,
        };
      }
    }
  }

  return { ok: true, caller };
}

// Internal field injected by AgentExecutor.executeTool() for every tool call
// an agent makes: `{ ...input, __caller_agent_id: agent.id }`. It never
// reaches this handler via the normal MCP dispatch (server.ts) because
// zod strips unknown keys there — this is a private in-process channel, not
// a documented tool parameter for external callers. A handful of tools below
// declare it explicitly (as an optional field) so it survives the
// defineTool() schema.parse() step; without that, agent-to-agent policy
// enforcement and messaging would silently stop working once wrapped.
// Agents that call tools over MCP (claude_code) carry the caller in the
// request context instead — always read it through resolveCallerAgentId().
const CALLER_AGENT_ID_FIELD = {
  __caller_agent_id: z.string().optional().describe(
    "[internal] injected by the agent executor when this tool is invoked from an agent run. Not meant to be set by external callers.",
  ),
};

export function agentsTools(
  service: AgentService,
  executor: AgentExecutor,
  events: EventBus,
  /**
   * Lazy accessor: meeting support is provided by the `agent-advanced`
   * extension, which registers itself AFTER `agents.initialize()` builds
   * this tool list. Reading it per-call lets the meeting tool flip from
   * "not initialized" to live once the extension wires in.
   */
  getMeetingExecutor: () => MeetingExecutorLike | null = () => null,
): ToolDefinition[] {
  return [
    // ── kernel_agents_create ─────────────────────────
    defineTool({
      name: "kernel_agents_create",
      description: "Create a new autonomous agent definition with system prompt, goal template, tool permissions, and LLM config",
      schema: z.object({
        name: z.string().describe("Agent name"),
        description: z.string().optional().describe("What this agent does"),
        system_prompt: z.string().optional().describe("Custom system prompt for the LLM"),
        goal_template: z.string().optional().describe("Goal template with {{variables}} for dynamic goals"),
        allowed_tools: z.array(z.string()).optional().describe("Whitelist of tool names (empty = all tools)"),
        denied_tools: z.array(z.string()).optional().describe("Blacklist of tool names to exclude"),
        provider: z.string().optional().describe("LLM provider: claude, openai, lmstudio (default: system default)"),
        model: z.string().optional().describe("Specific model name (default: provider default)"),
        max_iterations: z.number().optional().describe("Max tool-use loop iterations (default: 15)"),
        timeout_ms: z.number().optional().describe("Execution timeout in ms (default: 300000)"),
        show_on_dashboard: z.boolean().optional().describe("Show last flow result as a widget on dashboard home"),
        flow_id: z.string().optional().describe("Assign agent to a flow/department by ID"),
        role: z.enum(["manager", "worker"]).optional().describe("'manager' to allow this agent to spawn/update/delete other agents; 'worker' (default) cannot."),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        if (!input.name?.trim()) return errorResult("Name is required");

        // Agent-management policy: role gate + inheritance cap + pending-approval.
        const childTools = input.allowed_tools === undefined
          ? null                              // undefined → "all tools"
          : input.allowed_tools.length === 0
            ? null                            // [] → also "all tools"
            : input.allowed_tools;
        const decision = enforceAgentMgmtPolicy(input, service, "create", childTools);
        if (!decision.ok) return errorResult(decision.error);

        const agent = service.createAgent(input);

        // (3) Approval pending — agent-to-agent creations land inactive.
        // Humans (no caller) keep the default `active=1` so the dashboard flow
        // isn't disrupted.
        if (decision.caller) {
          service.updateAgent(agent.id, { active: false });
          log.info(
            `Agent policy: "${decision.caller.name}" created "${agent.name}" (${agent.id}) — pending human approval (active=0)`,
          );
        }

        const pendingNote = decision.caller
          ? "\n- **Status: PENDING APPROVAL** (active=0). A human must activate this agent before it runs."
          : "";
        return textResult(
          `Agent created: **${agent.name}** (id: ${agent.id})\n` +
          `- Max iterations: ${agent.max_iterations}\n` +
          `- Timeout: ${agent.timeout_ms}ms\n` +
          `- Provider: ${agent.provider || "default"}\n` +
          `- Allowed tools: ${agent.allowed_tools === "[]" ? "all" : agent.allowed_tools}` +
          pendingNote,
        );
      },
    }),

    // ── kernel_agents_list ───────────────────────────
    defineTool({
      name: "kernel_agents_list",
      description: "List all agent definitions, optionally filtered by active status",
      schema: z.object({
        active: z.boolean().optional().describe("Filter by active status"),
      }),
      outputSchema: z.object({
        agents: z.array(z.object({
          id: z.string(),
          name: z.string(),
          description: z.string(),
          active: z.boolean(),
          flow_id: z.string(),
          executor_type: z.string(),
          progressive_discovery: z.boolean(),
        })),
        total: z.number().int(),
      }),
      tags: ["agents", "list", "discovery"],
      handler: async (input) => {
        const agents = service.listAgents(input.active !== undefined ? { active: input.active } : undefined);

        const structured = {
          agents: agents.map((a) => ({
            id: a.id,
            name: a.name,
            description: a.description ?? "",
            active: !!a.active,
            flow_id: a.flow_id ?? "",
            executor_type: a.executor_type ?? "native",
            progressive_discovery: !!a.progressive_discovery,
          })),
          total: agents.length,
        };

        if (agents.length === 0) {
          return { ...textResult("No agents found."), structuredContent: structured };
        }

        const lines = agents.map((a) =>
          `- **${a.name}** (${a.id}) — ${a.active ? "active" : "inactive"}` +
          (a.description ? ` — ${a.description}` : ""),
        );
        return {
          ...textResult(`**${agents.length} agent(s):**\n${lines.join("\n")}`),
          structuredContent: structured,
        };
      },
    }),

    // ── kernel_agents_update ─────────────────────────
    defineTool({
      name: "kernel_agents_update",
      description: "Update an agent definition (name, prompt, tools, config, active status)",
      schema: z.object({
        id: z.string().describe("Agent ID"),
        name: z.string().optional(),
        description: z.string().optional(),
        system_prompt: z.string().optional(),
        goal_template: z.string().optional(),
        allowed_tools: z.array(z.string()).optional(),
        denied_tools: z.array(z.string()).optional(),
        provider: z.string().optional(),
        model: z.string().optional(),
        max_iterations: z.number().optional(),
        timeout_ms: z.number().optional(),
        active: z.boolean().optional(),
        show_on_dashboard: z.boolean().optional().describe("Show last flow result as a widget on dashboard home"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const { id } = input;
        // SECURITY: `input` is already zod-parsed and limited to this schema's
        // declared fields, but keep an explicit whitelist as defense-in-depth
        // — if a future edit ever widens the schema (or a field is added for
        // an unrelated reason), this still stops an agent holding this tool
        // from passing `role:"manager"`, `executor_type`, or
        // `builtin_handler` and escalating its own privileges.
        const UPDATABLE_FIELDS = [
          "name", "description", "system_prompt", "goal_template",
          "allowed_tools", "denied_tools", "provider", "model",
          "max_iterations", "timeout_ms", "active", "show_on_dashboard",
        ] as const;
        const bag = input as unknown as Record<string, unknown>;
        const rest: Record<string, unknown> = {};
        for (const k of UPDATABLE_FIELDS) if (k in bag) rest[k] = bag[k];

        // Apply the same inheritance cap on updates — otherwise an agent could
        // bypass the cap by creating a child with minimal tools and then
        // updating it to hold whatever it wants.
        const childTools = input.allowed_tools === undefined
          ? undefined                         // not changing tools → no cap check
          : input.allowed_tools.length === 0
            ? null                             // [] → "all tools"
            : input.allowed_tools;
        const decision = enforceAgentMgmtPolicy(input, service, "update", childTools);
        if (!decision.ok) return errorResult(decision.error);

        const before = service.getAgent(id);
        const updated = service.updateAgent(id, rest as Parameters<AgentService["updateAgent"]>[1]);
        if (!updated) return errorResult("Agent not found");
        if (decision.caller) {
          log.info(
            `Agent policy: "${decision.caller.name}" updated "${updated.name}" (${updated.id})`,
          );
        }
        // Emit a dedicated flow event so the 3D office can show an explicit
        // "manager edited colleague's prompt" beam + log. Only fire when a
        // prompt-level field actually changed (not just active/show flags) so
        // cosmetic updates don't clutter the flow log.
        const promptChanged =
          (rest.system_prompt !== undefined && before && rest.system_prompt !== before.system_prompt) ||
          (rest.goal_template !== undefined && before && rest.goal_template !== before.goal_template);
        const toolsChanged = Array.isArray(rest.allowed_tools) || Array.isArray(rest.denied_tools);
        if (decision.caller && (promptChanged || toolsChanged)) {
          events.emit("agent:flow:agent_edited" as any, {
            manager_id: decision.caller.id,
            manager_name: decision.caller.name,
            target_id: updated.id,
            target_name: updated.name,
            prompt_changed: promptChanged,
            tools_changed: toolsChanged,
            system_prompt_preview: rest.system_prompt
              ? String(rest.system_prompt).slice(0, 240)
              : "",
            ts: new Date().toISOString(),
          });
        }
        return textResult(`Agent **${updated.name}** updated.`);
      },
    }),

    // ── kernel_agents_delete ─────────────────────────
    defineTool({
      name: "kernel_agents_delete",
      description: "Soft-delete an agent (sets active=0, preserves history)",
      schema: z.object({
        id: z.string().describe("Agent ID"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const { id } = input;
        const decision = enforceAgentMgmtPolicy(input, service, "delete", null);
        if (!decision.ok) return errorResult(decision.error);
        const ok = service.deleteAgent(id);
        if (!ok) return errorResult("Agent not found");
        if (decision.caller) {
          log.info(
            `Agent policy: "${decision.caller.name}" deleted agent ${id}`,
          );
        }
        return textResult("Agent deactivated.");
      },
    }),

    // ── kernel_agents_run ────────────────────────────
    defineTool({
      name: "kernel_agents_run",
      description: "Manually trigger an agent run with a specific goal. Returns the run result.",
      schema: z.object({
        agent_id: z.string().describe("Agent ID to run"),
        goal: z.string().optional().describe("Goal override (uses agent's goal_template if not provided)"),
        variables: z.string().optional().describe("JSON object of template variables for {{var}} substitution"),
        project: z.string().optional().describe("Project id or slug this run works for. The agent's office must serve it. Omit to inherit the caller's project."),
      }),
      handler: async (input) => {
        const agent = service.getAgent(input.agent_id);
        if (!agent) return errorResult("Agent not found");
        if (!agent.active) return errorResult("Agent is inactive");

        // undefined → inherit the caller's project via parent_run_id.
        let projectId: string | null | undefined = undefined;
        if (input.project) {
          projectId = service.getProjectGate()?.resolve(input.project) ?? null;
          if (!projectId) return errorResult(`Unknown project "${input.project}".`);
        }

        // Caller context propagated by the MCP HTTP server. If the caller is
        // a subprocess agent (Claude Code SDK), these are populated from
        // X-Caller-Agent-Id / X-Caller-Run-Id / X-Caller-Depth headers.
        const callerCtx = getRequestContext();

        // Self-invocation guard at the handler boundary. Same check exists
        // in service.createRun, but failing here returns a tool-result error
        // (visible to the LLM) instead of throwing, so the agent gets clean
        // feedback that this is forbidden.
        if (callerCtx.callerAgentId && callerCtx.callerAgentId === agent.id) {
          return errorResult(
            `Refused: agent "${agent.name}" cannot invoke itself via kernel_agents_run. ` +
            `Self-recursion causes runaway loops. If you need to do more work, ` +
            `do it in this run instead of spawning a new one.`,
          );
        }

        // Resolve goal
        const vars = safeJson<Record<string, unknown>>(input.variables, {});
        const goal = input.goal || resolveGoal(agent.goal_template, vars) || `Execute agent "${agent.name}"`;

        // Create run — propagate lineage so depth caps and self-recursion
        // checks at deeper layers (and observability) all work.
        let run;
        try {
          run = service.createRun({
            agent_id: agent.id,
            trigger_type: "manual",
            goal,
            parent_run_id: callerCtx.callerRunId,
            parent_agent_id: callerCtx.callerAgentId,
            depth: callerCtx.callerAgentId ? callerCtx.callerDepth + 1 : 0,
            project_id: projectId,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }

        service.updateRun(run.id, { status: "running", started_at: isoNow() });

        events.emit("agent.run.started", {
          run_id: run.id,
          agent_id: agent.id,
          agent_name: agent.name,
          trigger_type: "manual",
        });

        // Execute
        const result = await executor.execute({
          agent,
          goal,
          run,
          service,
          events,
        });

        saveRunResult(service, run.id, result);

        events.emit("agent.run.completed", {
          run_id: run.id,
          agent_id: agent.id,
          status: result.status,
          steps_count: result.steps_count,
          tokens_used: result.tokens_used,
        });

        events.emit("data.changed", { module: "agents", action: "run_completed" });

        if (result.status === "failed") {
          return errorResult(
            `Agent run failed: ${result.error}\n\nRun ID: ${run.id}`,
          );
        }

        return textResult(
          `**Agent "${agent.name}" completed** (run: ${run.id})\n` +
          `- Steps: ${result.steps_count}\n` +
          `- Tokens: ${result.tokens_used}\n\n` +
          `**Result:**\n${result.result}`,
        );
      },
    }),

    // ── kernel_agents_resume ─────────────────────────
    defineTool({
      name: "kernel_agents_resume",
      description:
        "Resume an interrupted agent run from its last checkpoint (native agents only). " +
        "Use it on a run the kernel failed with 'resumable with kernel_agents_resume'. " +
        "Tool calls whose outcome was lost are not repeated — the agent is told their result is unknown.",
      schema: z.object({
        run_id: z.string().describe("Run ID to resume"),
      }),
      handler: async (input) => {
        const outcome = resumeRun({ service, executor, events }, input.run_id, "manual");
        if (!outcome.ok) return errorResult(outcome.error);
        return textResult(
          `Resuming run ${input.run_id} from turn ${outcome.fromTurn}. ` +
          `Follow it with kernel_agents_status.`,
        );
      },
    }),

    // ── kernel_agents_status ─────────────────────────
    defineTool({
      name: "kernel_agents_status",
      description: "Get the status and step-by-step log of an agent run",
      schema: z.object({
        run_id: z.string().describe("Run ID"),
      }),
      handler: async (input) => {
        const { run_id } = input;

        const run = service.getRun(run_id);
        if (!run) return errorResult("Run not found");

        const steps = service.getSteps(run_id);
        const agent = service.getAgent(run.agent_id);

        let md = `**Run ${run.id}** — ${run.status}\n`;
        md += `- Agent: ${agent?.name ?? run.agent_id}\n`;
        md += `- Trigger: ${run.trigger_type}\n`;
        md += `- Goal: ${run.goal}\n`;
        md += `- Steps: ${run.steps_count} | Tokens: ${run.tokens_used}\n`;
        if (run.started_at) md += `- Started: ${run.started_at}\n`;
        if (run.completed_at) md += `- Completed: ${run.completed_at}\n`;
        if (run.error) md += `- Error: ${run.error}\n`;
        const conditions = service.getRunConditions(run_id);
        if (conditions.length > 0) {
          md += `\n**Conditions:**\n`;
          for (const c of conditions) {
            md += `- ${c.type}=${c.status} (${c.reason}) since ${c.last_transition_time}${c.message ? ` — ${c.message}` : ""}\n`;
          }
        }
        if (run.result) md += `\n**Result:**\n${run.result}\n`;

        if (steps.length > 0) {
          md += `\n**Steps (${steps.length}):**\n`;
          for (const s of steps) {
            switch (s.type) {
              case "thought":
                md += `  ${s.step_number}. [thought] ${s.content.slice(0, 200)}\n`;
                break;
              case "tool_call":
                md += `  ${s.step_number}. [tool] ${s.tool_name}(${s.tool_input.slice(0, 100)})\n`;
                break;
              case "tool_result":
                md += `  ${s.step_number}. [result] ${s.tool_output.slice(0, 200)}\n`;
                break;
              case "error":
                md += `  ${s.step_number}. [error] ${s.content}\n`;
                break;
              case "final":
                md += `  ${s.step_number}. [final] ${s.content.slice(0, 200)}\n`;
                break;
            }
          }
        }

        return textResult(md);
      },
    }),

    // ── kernel_agents_history ────────────────────────
    defineTool({
      name: "kernel_agents_history",
      description: "List past runs for an agent",
      schema: z.object({
        agent_id: z.string().describe("Agent ID"),
        limit: limitArg(200, "Max results (default: 20)"),
        status: z.string().optional().describe("Filter by status: pending, running, completed, failed, cancelled"),
      }),
      handler: async (input) => {
        const runs = service.listRuns({
          agent_id: input.agent_id,
          status: input.status,
          limit: input.limit ?? 20,
        });

        if (runs.length === 0) return textResult("No runs found.");

        const lines = runs.map((r) =>
          `- **${r.id}** — ${r.status} (${r.trigger_type}) | ${r.steps_count} steps, ${r.tokens_used} tokens | ${r.created_at}`,
        );
        return textResult(`**${runs.length} run(s):**\n${lines.join("\n")}`);
      },
    }),

    // ── kernel_agents_add_trigger ────────────────────
    defineTool({
      name: "kernel_agents_add_trigger",
      description: "Add an event trigger or schedule to an agent. Event triggers fire when a matching event occurs. Schedules run periodically. A schedule's runs work for `project`; without it they inherit the project of an office that serves exactly one, and otherwise run outside any project (and cannot draft from a project's accounts).",
      schema: z.object({
        agent_id: z.string().describe("Agent ID"),
        type: z.enum(["event", "schedule"]).describe("Trigger type"),
        event_name: z.string().optional().describe("Event name to listen for (required for event type, e.g. 'reminder.fired', 'data.changed')"),
        filter: z.string().optional().describe("JSON filter to match event payload (e.g. '{\"module\":\"crm\"}')"),
        cooldown_ms: z.number().optional().describe("Min time between event triggers in ms (default: 60000)"),
        interval_ms: z.number().optional().describe("Interval in ms for schedule type (e.g. 3600000 = 1h). Use cron instead for time-based scheduling."),
        cron: z.string().optional().describe("Cron expression for schedule type (e.g. '0 7 * * *' = daily at 7am, '0 */6 * * *' = every 6h, '0 9 * * 1' = Monday 9am). Takes precedence over interval_ms."),
        goal_override: z.string().optional().describe("Optional goal override for scheduled runs"),
        project: z.string().optional().describe("Schedule type: project id or slug the scheduled runs work for. The agent's office must serve it. Omit to use the office's only project, if it has exactly one."),
      }),
      handler: async (input) => {
        const agent = service.getAgent(input.agent_id);
        if (!agent) return errorResult("Agent not found");

        if (input.type === "event") {
          if (!input.event_name) return errorResult("event_name is required for event triggers");

          let filterObj: Record<string, unknown> = {};
          if (input.filter) {
            try { filterObj = JSON.parse(input.filter); } catch { return errorResult("Invalid filter JSON"); }
          }

          const trigger = service.addEventTrigger({
            agent_id: input.agent_id,
            event_name: input.event_name,
            filter: filterObj,
            cooldown_ms: input.cooldown_ms,
          });

          return textResult(
            `Event trigger added (${trigger.id})\n` +
            `- Event: ${trigger.event_name}\n` +
            `- Cooldown: ${trigger.cooldown_ms}ms`,
          );
        }

        // Schedule — require either cron or interval_ms
        if (!input.cron && (!input.interval_ms || input.interval_ms < 60_000)) {
          return errorResult("Either cron expression or interval_ms (>= 60000) is required for schedules");
        }

        const gate = service.getProjectGate();
        let projectId: string | null = null;
        if (input.project) {
          projectId = gate?.resolve(input.project) ?? null;
          if (!projectId) return errorResult(`Unknown project "${input.project}".`);
          const verdict = gate!.check(agent.flow_id ?? "", projectId);
          if (!verdict.ok) return errorResult(verdict.error);
        } else {
          projectId = gate?.soleProject?.(agent.flow_id ?? "") ?? null;
        }

        const schedule = service.addSchedule({
          agent_id: input.agent_id,
          interval_ms: input.interval_ms,
          cron_expression: input.cron,
          goal_override: input.goal_override,
          project_id: projectId,
        });

        const scheduleInfo = input.cron
          ? `- Cron: \`${input.cron}\``
          : `- Interval: ${input.interval_ms}ms`;

        return textResult(
          `Schedule added (${schedule.id})\n` +
          `${scheduleInfo}\n` +
          `- Project: ${projectId ? (input.project ?? projectId) + (input.project ? "" : " (the office's only project)") : "none — runs outside any project"}\n` +
          `- Next run: ${schedule.next_run_at}`,
        );
      },
    }),

    // ── kernel_agents_remove_trigger ─────────────────
    defineTool({
      name: "kernel_agents_remove_trigger",
      description: "Remove an event trigger or schedule from an agent",
      schema: z.object({
        trigger_id: z.string().describe("Trigger or schedule ID"),
        type: z.enum(["event", "schedule"]).describe("Type of trigger to remove"),
      }),
      handler: async (input) => {
        const { trigger_id, type } = input;

        const ok = type === "event"
          ? service.removeEventTrigger(trigger_id)
          : service.removeSchedule(trigger_id);

        if (!ok) return errorResult(`${type} trigger not found`);
        return textResult(`${type} trigger removed.`);
      },
    }),

    // ── kernel_agents_feedback ──────────────────────
    defineTool({
      name: "kernel_agents_feedback",
      description: "Rate an agent run and provide feedback. The agent learns from feedback to improve future runs.",
      schema: z.object({
        run_id: z.string().describe("Run ID to provide feedback on"),
        rating: z.number().min(1).max(5).describe("Rating 1-5 (1=terrible, 5=perfect)"),
        outcome: z.enum(["success", "partial", "failure", "neutral"]).optional().describe("Outcome classification"),
        lesson: z.string().optional().describe("What the agent should learn from this run"),
      }),
      handler: async (input) => {
        const run = service.getRun(input.run_id);
        if (!run) return errorResult("Run not found");

        const feedback = service.addFeedback({
          agent_id: run.agent_id,
          run_id: input.run_id,
          rating: input.rating,
          outcome: input.outcome,
          lesson: input.lesson,
        });

        // Auto-generate learning if lesson provided
        if (input.lesson?.trim()) {
          const type = input.outcome === "failure" ? "avoid" : input.outcome === "success" ? "prefer" : "insight";
          service.addLearning({
            agent_id: run.agent_id,
            type,
            content: input.lesson.trim(),
            confidence: input.rating >= 4 ? 0.8 : input.rating >= 3 ? 0.5 : 0.3,
            source_runs: [input.run_id],
            source: "feedback",
          });
        }

        return textResult(
          `Feedback recorded (${feedback.id})\n` +
          `- Rating: ${"★".repeat(input.rating)}${"☆".repeat(5 - input.rating)}\n` +
          `- Outcome: ${feedback.outcome}\n` +
          (input.lesson ? `- Learning saved: "${input.lesson.slice(0, 100)}"` : ""),
        );
      },
    }),

    // ── kernel_agents_stats ──────────────────────
    defineTool({
      name: "kernel_agents_stats",
      description: "Get performance stats for an agent: success rate, avg tokens, top tools, common errors, learnings",
      schema: z.object({
        agent_id: z.string().describe("Agent ID"),
      }),
      handler: async (input) => {
        const { agent_id } = input;
        const agent = service.getAgent(agent_id);
        if (!agent) return errorResult("Agent not found");

        const stats = service.getAgentStats(agent_id);
        const learnings = service.getLearnings(agent_id);

        let md = `# ${agent.name} — Performance\n\n`;
        md += `| Metric | Value |\n|--------|-------|\n`;
        md += `| Total runs | ${stats.total_runs} |\n`;
        md += `| Success rate | ${stats.success_rate}% |\n`;
        md += `| Avg tokens | ${stats.avg_tokens} |\n`;
        md += `| Avg steps | ${stats.avg_steps} |\n`;
        if (stats.avg_rating !== null) md += `| Avg rating | ${stats.avg_rating.toFixed(1)}/5 |\n`;

        if (stats.top_tools.length > 0) {
          md += `\n**Top tools:**\n`;
          stats.top_tools.forEach(t => {
            md += `- \`${t.tool}\` × ${t.count}\n`;
          });
        }

        if (stats.common_errors.length > 0) {
          md += `\n**Common errors:**\n`;
          stats.common_errors.forEach(e => md += `- ${e}\n`);
        }

        if (learnings.length > 0) {
          md += `\n**Learnings (${learnings.length}):**\n`;
          learnings.forEach(l => {
            const icon = l.type === "avoid" ? "🚫" : l.type === "prefer" ? "✅" : l.type === "pattern" ? "🔄" : "💡";
            md += `${icon} (${(l.confidence * 100).toFixed(0)}%) ${l.content}\n`;
          });
        }

        return textResult(md);
      },
    }),

    // ── kernel_agents_add_learning ────────────────
    defineTool({
      name: "kernel_agents_add_learning",
      description: "Manually add a learning/insight to an agent. High-confidence learnings are injected into the agent's system prompt.",
      schema: z.object({
        agent_id: z.string().describe("Agent ID"),
        type: z.enum(["pattern", "avoid", "prefer", "insight"]).describe("Learning type: pattern (observed), avoid (don't do), prefer (do this), insight (general)"),
        content: z.string().describe("The learning content"),
        confidence: z.number().min(0).max(1).optional().describe("Confidence 0-1 (default: 0.7)"),
        scope: z.enum(["general", "project"]).optional().describe("general = applies to every project; project (default when your run has a project) = only this project"),
      }),
      handler: async (input) => {
        const agent = service.getAgent(input.agent_id);
        if (!agent) return errorResult("Agent not found");

        const callerRunId = getRequestContext().callerRunId;
        const callerProject = callerRunId ? service.getRun(callerRunId)?.project_id ?? null : null;
        const learning = service.addLearning({
          agent_id: input.agent_id,
          type: input.type,
          content: input.content,
          confidence: input.confidence ?? 0.7,
          project_id: input.scope === "general" ? null : callerProject,
          source: "tool",
          run_id: callerRunId ?? undefined,
        });

        return textResult(`Learning added (${learning.id}): [${input.type}] ${input.content.slice(0, 100)}`);
      },
    }),

    // ── kernel_agents_learning_audit ──────────────
    defineTool({
      name: "kernel_agents_learning_audit",
      description:
        "Where a lesson came from and how far it went: who learned it and from which run, every run that carried it " +
        "since (agent, outcome, own or shared), and the lessons those runs produced. Use it when a lesson looks wrong, " +
        "to see what it may have influenced before deactivating or correcting it.",
      schema: z.object({
        learning_id: z.string().describe("Lesson id (agent_learnings)"),
        limit: z.number().int().min(1).max(100).optional().describe("Runs to list (default 20)"),
      }),
      handler: async (input) => {
        const graph = service.getExperienceGraph();
        if (!graph?.available) return errorResult("The experience graph is not available (no graph driver).");
        const a = await graph.learningAudit(input.learning_id);
        if (!a) return errorResult("No lesson with that id in the experience graph (it syncs a few minutes after it is learned).");
        const limit = input.limit ?? 20;
        const ok = a.readers.filter((r) => r.status === "completed").length;
        const lines = [
          `## Lesson ${a.learning_id} — ${a.active ? "active" : "inactive"}, confidence ${a.confidence.toFixed(2)}`,
          `[${a.type}] ${a.content}`,
          "",
          `**Learned by** ${a.owner || "?"}${a.created ? ` on ${a.created.slice(0, 16).replace("T", " ")}` : ""}` +
            (a.source ? `, from run ${a.source.run} (${a.source.status}): ${a.source.goal.slice(0, 160).replace(/\s+/g, " ")}` : ", source run unknown"),
          "",
          `**Carried by ${a.readers.length} run(s)** — ${ok} completed, ${a.readers.length - ok} failed` +
            (a.readers.length > limit ? ` (newest ${limit} shown)` : ""),
          ...a.readers.slice(0, limit).map((r) =>
            `- ${r.at.slice(0, 16).replace("T", " ")} · ${r.agent} · ${r.status}${r.shared ? " · shared" : ""} · run ${r.run}`),
          "",
          a.children.length
            ? `**Lessons born from runs that carried it (${a.children.length})** — review them too if this one is wrong:`
            : "**No lesson came out of the runs that carried it.**",
          ...a.children.map((c) => `- ${c.id} ${c.active ? "" : "(inactive) "}${c.content.slice(0, 160).replace(/\s+/g, " ")}`),
        ];
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_agents_list_triggers ──────────────────
    defineTool({
      name: "kernel_agents_list_triggers",
      description: "List event triggers, schedules, and chains for an agent",
      schema: z.object({
        agent_id: z.string().describe("Agent ID"),
      }),
      handler: async (input) => {
        const { agent_id } = input;

        const triggers = service.listEventTriggers(agent_id);
        const schedules = service.listSchedules(agent_id);
        const chains = service.listChains(agent_id);

        let md = "";

        if (triggers.length > 0) {
          md += `**Event Triggers (${triggers.length}):**\n`;
          for (const t of triggers) {
            md += `- ${t.id} — event: \`${t.event_name}\` | cooldown: ${t.cooldown_ms}ms | ${t.active ? "active" : "inactive"}\n`;
          }
        }

        if (schedules.length > 0) {
          md += `\n**Schedules (${schedules.length}):**\n`;
          for (const s of schedules) {
            const timing = s.cron_expression ? `cron: \`${s.cron_expression}\`` : `every ${s.interval_ms}ms`;
            md += `- ${s.id} — ${timing} | next: ${s.next_run_at} | ${s.active ? "active" : "inactive"}\n`;
          }
        }

        if (chains.length > 0) {
          md += `\n**Chains (${chains.length}):**\n`;
          for (const c of chains) {
            const dir = c.source_agent_id === agent_id ? "→ out" : "← in";
            const other = c.source_agent_id === agent_id ? c.target_agent_id : c.source_agent_id;
            md += `- ${c.id} [${dir}] agent: ${other} | label: "${c.label}" | pass_result: ${c.pass_result ? "yes" : "no"} | delay: ${c.delay_ms}ms\n`;
          }
        }

        if (!md) return textResult("No triggers, schedules, or chains found.");
        return textResult(md);
      },
    }),

    // ── kernel_agents_chain ──────────────────────────
    defineTool({
      name: "kernel_agents_chain",
      description: "Create a declarative chain between two agents. When the source agent completes, the target agent is automatically triggered.",
      schema: z.object({
        source_agent_id: z.string().describe("Source agent ID (triggers the chain on completion)"),
        target_agent_id: z.string().describe("Target agent ID (receives the chain)"),
        label: z.string().optional().describe("Label for this chain connection"),
        condition: z.string().optional().describe("JSON condition: {\"status\":\"completed\"}, {\"result_contains\":\"keyword\"}, {} = always"),
        pass_result: z.boolean().optional().describe("Pass source result as context to target (default: true)"),
        delay_ms: z.number().optional().describe("Delay in ms before triggering target (default: 0)"),
      }),
      handler: async (input) => {
        const source = service.getAgent(input.source_agent_id);
        if (!source) return errorResult("Source agent not found");
        const target = service.getAgent(input.target_agent_id);
        if (!target) return errorResult("Target agent not found");

        let condObj: Record<string, unknown> = {};
        if (input.condition) {
          try { condObj = JSON.parse(input.condition); } catch { return errorResult("Invalid condition JSON"); }
        }

        const chain = service.addChain({
          source_agent_id: input.source_agent_id,
          target_agent_id: input.target_agent_id,
          label: input.label,
          condition: condObj,
          pass_result: input.pass_result,
          delay_ms: input.delay_ms,
        });

        return textResult(
          `Chain created (${chain.id})\n` +
          `**${source.name}** → **${target.name}**\n` +
          `- Label: ${chain.label || "(none)"}\n` +
          `- Pass result: ${chain.pass_result ? "yes" : "no"}\n` +
          `- Delay: ${chain.delay_ms}ms\n` +
          `- Condition: ${chain.condition}`,
        );
      },
    }),

    // ── kernel_agents_unchain ────────────────────────
    defineTool({
      name: "kernel_agents_unchain",
      description: "Remove a chain between two agents",
      schema: z.object({
        chain_id: z.string().describe("Chain ID to remove"),
      }),
      handler: async (input) => {
        const { chain_id } = input;
        const ok = service.removeChain(chain_id);
        if (!ok) return errorResult("Chain not found");
        return textResult("Chain removed.");
      },
    }),

    // ── kernel_office_create ────────────────────────
    // Office Kit: one declarative call creates/refreshes a whole office —
    // flow + agents (+ chains + cron + repo registration). Same engine as the
    // dashboard "New Office" wizard and `scripts/seed-office.ts`. Idempotent:
    // flows match on name, agents on slug; operator pauses and hand-edited
    // variables survive re-runs.
    defineTool({
      name: "kernel_office_create",
      description:
        "Create or refresh a whole office (department) in one declarative call: flow + agents + optional chains, cron and home repo. " +
        "Agents get smart defaults — with `repo` set they become claude_code executors with native FS tools jailed to that cwd. " +
        "Idempotent (flow matches by name, agents by slug). The office appears in the 3D agents-flow view immediately.",
      schema: z.object({
        name: z.string().describe("Office name, e.g. 'Marketing'. Idempotency key."),
        description: z.string().optional(),
        color: z.string().optional().describe("Hex color of the 3D room, e.g. '#16a34a'. Default: palette pick."),
        repo: z.string().optional().describe("Host repo path ('~' expands). Implies claude_code agents with cwd there."),
        previewUrl: z.string().optional().describe("URL shown as a clickable preview link in the dashboard."),
        discipline: z.union([z.string(), z.literal(false)]).optional()
          .describe("Shared preamble prepended to every agent prompt. false = none. Default: generic office discipline."),
        agents: z.array(z.object({
          slug: z.string().optional().describe("Stable unique id, e.g. 'marketing-lead'. Auto-derived from name when omitted."),
          name: z.string(),
          role: z.enum(["manager", "worker"]).optional().describe("Default worker."),
          description: z.string().optional(),
          prompt: z.string().describe("System prompt (office discipline is auto-prepended)."),
          goal: z.string().optional().describe("goal_template — supports {{event.message}}."),
          tools: z.array(z.string()).optional().describe("allowed_tools. Omit = all tools."),
          deniedTools: z.array(z.string()).optional(),
          plugins: z.array(z.string()).optional(),
          chainTo: z.array(z.string()).optional().describe("Slugs this agent dispatches to (creates chains)."),
          maxIterations: z.number().optional(),
          timeoutMs: z.number().optional(),
        })).min(1),
        cron: z.object({
          agent: z.string().describe("Slug or name of the agent to schedule (usually the manager)."),
          every: z.union([z.string(), z.number()]).describe("'45m', '6h', '90s' or raw ms. Clamped to the 5-min floor."),
          goal: z.string().optional().describe("goal_override for scheduled runs. Default 'resume'."),
        }).optional(),
      }),
      handler: async (input) => {
        const { officeDefinitionFromJson, materializeOffice, loadRepoServiceBestEffort } =
          await import("./office-kit.js");
        const def = officeDefinitionFromJson(input);
        const db = service.getDb();
        const repoService = def.repo ? await loadRepoServiceBestEffort(db) : null;
        const report = materializeOffice(db, service, def, { repoService });
        const lines = [
          `Office **${report.flowName}** ready (flow ${report.flowId}).`,
          report.created.length ? `- Created agents: ${report.created.join(", ")}` : "",
          report.updated.length ? `- Refreshed agents: ${report.updated.join(", ")}` : "",
          report.chained.length ? `- Chains: ${report.chained.map(([s, t]) => `${s}→${t}`).join(", ")}` : "",
          report.scheduled ? `- Cron: ${report.scheduled.agent} every ${Math.round(report.scheduled.intervalMs / 60000)} min` : "",
          report.repo ? `- Repo: ${report.repo.path} (${report.repo.registered ? "registered" : "NOT registered"})` : "",
          ...report.warnings.map((w) => `- ⚠ ${w}`),
          "",
          "The office is live — open the 3D agents-flow view to see it.",
        ].filter(Boolean);
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_agents_flows_create ──────────────────
    // Mint a new flow (department / office). Counterpart of the dashboard
    // POST /api/agents/flows route — without this, LLM-driven office
    // creation can't make a real flow and ends up writing orphan agents.
    defineTool({
      name: "kernel_agents_flows_create",
      description: "Create a new flow (department / office). Returns the new flow id, which you must pass to subsequent kernel_agents_create calls so the agents show up under this office in the 3D view.",
      schema: z.object({
        name: z.string().describe("Short office name, e.g. 'Ventas' or 'Content Factory'"),
        description: z.string().optional().describe("One-line summary of what this office does"),
        color: z.string().optional().describe("Hex color for the 3D room marker, e.g. '#10b981'"),
      }),
      handler: async (input) => {
        if (!input.name?.trim()) return errorResult("Name is required");
        const flow = service.createFlow({
          name: input.name.trim(),
          description: input.description?.trim(),
          color: input.color?.trim(),
        });
        return textResult(
          `Flow created: **${flow.name}** (id: ${flow.id})\n` +
          `- Color: ${flow.color}\n` +
          `- Description: ${flow.description || "(none)"}\n\n` +
          `Pass \`flow_id: "${flow.id}"\` to \`kernel_agents_create\` so new agents land inside this office.`,
        );
      },
    }),

    // ── kernel_agents_flows_list ────────────────────
    defineToolNoInput({
      name: "kernel_agents_flows_list",
      description: "List active flows (offices / departments). Use this before creating a new one to avoid duplicates.",
      handler: async () => {
        const flows = service.listFlows();
        if (flows.length === 0) return textResult("No flows yet.");
        const lines = flows.map(f => {
          const home = service.resolveFlowHome(f.id);
          const homeStr = home
            ? ` — home: ${home.kind === "git" ? `git \`${home.path}\`` : `workspace \`${home.path}\``}`
            : "";
          return `- **${f.name}** (\`${f.id}\`) — ${f.description || "(no description)"}${homeStr}`;
        });
        return textResult(`Active flows (${flows.length}):\n\n${lines.join("\n")}`);
      },
    }),

    // ── kernel_agents_flows_set_repo ────────────────
    // Promote an office to a host git repo so all its agents work there, or
    // revert it (empty path) back to its kernel workspace home. Seeds the
    // office folder convention (CHARTER / MEMORY / decisions / docs) and, by
    // default, runs `git init` on a fresh directory.
    defineTool({
      name: "kernel_agents_flows_set_repo",
      description: "Promote an office (flow) to a host git repo all its agents work in, or revert it. Pass an absolute path to promote; omit/empty path to revert to the kernel workspace home. Agents without their own __cwd_path__ override will use this directory as cwd.",
      schema: z.object({
        flow_id: z.string().describe("Office/flow id (from kernel_agents_flows_list)"),
        path: z.string().optional().describe("Absolute host path, e.g. /home/you/projects/my-office. Omit or empty to revert to the kernel workspace."),
        git_init: z.boolean().optional().describe("Run `git init` if the directory is not already a git repo. Default true."),
      }),
      handler: async (input) => {
        let result: SetOfficeRepoResult;
        try {
          result = setOfficeRepo(service, {
            flow_id: input.flow_id,
            path: input.path,
            git_init: input.git_init,
            retarget_agents: false,
          });
        } catch (err) {
          if (err instanceof OfficeRepoError) return errorResult(err.message);
          throw err;
        }
        if (!result.path) {
          return textResult(
            `Office **${result.flow.name}** reverted to its kernel workspace home` +
            (result.homePath ? ` (\`${result.homePath}\`).` : "."),
          );
        }
        const gitNote = result.git === "done"
          ? "\n- `git init` ✓"
          : result.git === "missing"
            ? "\n- git init skipped (git is not installed — install Git from https://git-scm.com to version this office)"
            : result.git === "failed"
              ? `\n- git init skipped (${result.gitDetail})`
              : "";
        return textResult(
          `Office **${result.flow.name}** promoted to git repo:\n` +
          `- Path: \`${result.path}\`${gitNote}\n` +
          `- Seeded CHARTER.md / MEMORY.md / decisions/ / docs/ (existing files untouched)\n\n` +
          `Agents in this office without a \`__cwd_path__\` override will now work here.`,
        );
      },
    }),

    // ── kernel_agents_directory ─────────────────────
    defineTool({
      name: "kernel_agents_directory",
      description: "View the full office directory — all departments (flows) with their agents, roles, capabilities, and connections. Use this to find agents you can request help from or delegate work to.",
      schema: z.object({
        flow_id: z.string().optional().describe("Filter to a specific department/flow ID. Omit to see all."),
      }),
      outputSchema: z.object({
        flows: z.array(z.object({
          id: z.string(),
          name: z.string(),
          description: z.string(),
          agents: z.array(z.object({
            id: z.string(),
            name: z.string(),
            description: z.string(),
            kind: z.enum(["LLM", "CLI", "Function"]),
            provider: z.string(),
            chains_in: z.array(z.string()),
            chains_out: z.array(z.string()),
          })),
        })),
        unassigned: z.array(z.object({
          id: z.string(),
          name: z.string(),
          description: z.string(),
          kind: z.enum(["LLM", "CLI", "Function"]),
        })),
      }),
      tags: ["agents", "directory", "discovery"],
      handler: async (input) => {
        const flows = service.listFlows();
        const allAgents = service.listAgents({ active: true });
        const allChains = service.listChains();

        const targetFlows = input.flow_id
          ? flows.filter(f => f.id === input.flow_id)
          : flows;

        const kindOf = (a: typeof allAgents[number]): "LLM" | "CLI" | "Function" =>
          !a.builtin_handler ? "LLM" : a.builtin_handler.startsWith("script:") ? "CLI" : "Function";

        // ── Structured projection (used by code_run and structured-aware clients) ──
        const structuredFlows = targetFlows
          .map((flow) => {
            const flowAgents = allAgents.filter(a => a.flow_id === flow.id);
            return {
              id: flow.id,
              name: flow.name,
              description: flow.description ?? "",
              agents: flowAgents.map((a) => ({
                id: a.id,
                name: a.name,
                description: a.description ?? "",
                kind: kindOf(a),
                provider: a.provider ?? "",
                chains_in: allChains
                  .filter(c => c.target_agent_id === a.id)
                  .map(c => allAgents.find(x => x.id === c.source_agent_id)?.name ?? c.source_agent_id),
                chains_out: allChains
                  .filter(c => c.source_agent_id === a.id)
                  .map(c => allAgents.find(x => x.id === c.target_agent_id)?.name ?? c.target_agent_id),
              })),
            };
          })
          .filter((f) => f.agents.length > 0);

        const unassigned = allAgents.filter(a => !a.flow_id || !flows.some(f => f.id === a.flow_id));
        const structuredUnassigned = !input.flow_id
          ? unassigned.map((a) => ({
              id: a.id,
              name: a.name,
              description: a.description ?? "",
              kind: kindOf(a),
            }))
          : [];

        // ── Markdown rendering (legacy text path) ──
        const sections: string[] = ["# Office Directory\n"];
        for (const f of structuredFlows) {
          sections.push(`## ${f.name} (${f.agents.length} staff)`);
          if (f.description) sections.push(`_${f.description}_`);
          for (const a of f.agents) {
            let line = `- **${a.name}** (id: ${a.id}) [${a.kind}]`;
            if (a.description) line += ` — ${a.description}`;
            if (a.provider) line += ` | provider: ${a.provider}`;
            if (a.chains_in.length > 0) line += ` | receives from: ${a.chains_in.join(", ")}`;
            if (a.chains_out.length > 0) line += ` | sends to: ${a.chains_out.join(", ")}`;
            sections.push(line);
          }
          sections.push("");
        }
        if (structuredUnassigned.length > 0) {
          sections.push(`## General (${structuredUnassigned.length} unassigned)`);
          for (const a of structuredUnassigned) {
            sections.push(`- **${a.name}** (id: ${a.id}) [${a.kind}]${a.description ? ` — ${a.description}` : ""}`);
          }
        }

        return {
          ...textResult(sections.join("\n")),
          structuredContent: { flows: structuredFlows, unassigned: structuredUnassigned },
        };
      },
    }),

    // ── kernel_agents_memory ────────────────────────
    defineTool({
      name: "kernel_agents_memory",
      description: "Read an agent's conversational memory — recent interactions with humans and other agents. Use this to check what another agent has been working on or said recently.",
      schema: z.object({
        agent_id: z.string().describe("Agent ID to read memory from"),
        limit: limitArg(100, "Max messages to return (default: 10)"),
      }),
      handler: async (input) => {
        const memory = service.getMemory(input.agent_id, input.limit ?? 10);
        if (memory.length === 0) return textResult("No conversation history for this agent.");

        const agent = service.getAgent(input.agent_id);
        const name = agent?.name || input.agent_id;
        const lines = [`**${name}'s recent memory** (${memory.length} messages):\n`];
        for (const m of memory.reverse()) {
          const ts = m.created_at.slice(0, 16).replace("T", " ");
          lines.push(`[${ts}] ${m.role === "user" ? "Received" : "Said"}: ${m.content.slice(0, 300)}`);
        }
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_agents_ask_supervisor ──────────────────────
    // The question goes to the chief first (status 'triage'), who answers it
    // or hands it to the human (status 'pending') with a reason. Only what
    // the chief escalates reaches the user's My Office panel with clickable
    // buttons. When the human picks one, the answer gets posted back to the
    // asking agent's inbox.
    ...(() => {
      const askSupervisorSchema = z.object({
        question: z.string().describe("The question, in one sentence."),
        context: z.string().optional().describe("Background the user needs to decide (meeting summary, trade-offs)."),
        options: z.array(z.object({
          label: z.string().describe("Short option label the user sees as a button."),
          value: z.string().optional().describe("Optional internal value; defaults to label."),
          url: z.string().optional().describe("If set, picking this option opens the URL in a new browser tab (e.g. 'Yes — open the link' style options). Must be http(s)://."),
          task: z.boolean().optional().describe("Picking this leaves the operator a task (e.g. 'Lo reviso yo en GitLab'): the question stays open until they mark it done."),
        })).min(2).max(4).describe("2 to 4 options, your preferred one first."),
        meeting_id: z.string().optional().describe("If the question came out of a meeting, reference its id."),
        for_operator: z.boolean().optional().describe("Only the operator can decide or do this (approve a risky MR, set something in an environment, a product decision): skip the chief."),
        subject: z.string().optional().describe("What the question is about, as a key: an issue and its part (`app#2653:a-b`), an MR, a ticket. Taken from the question text when omitted."),
        category: z.string().optional().describe("The kind of question, the same slug every time for the same kind (`approve-mr`, `closer-blocked`, `env-down`). Past decisions are matched within a category."),
        env: z.string().optional().describe("When the question is about the environment being broken (DEV down, a missing credential): its key, e.g. `dev-e2e`. If that problem is already open you join it and nobody is asked again."),
        ...CALLER_AGENT_ID_FIELD,
      });
      const askSupervisorHandler = async (input: z.infer<typeof askSupervisorSchema>) => {
        const callerId = resolveCallerAgentId(input);
        if (!callerId) return errorResult("Caller agent context missing — ask_supervisor is only usable from an agent run.");
        const caller = service.getAgent(callerId);
        if (!caller) return errorResult(`Caller agent not found: ${callerId}`);

        const question = input.question.trim();
        if (!question) return errorResult("`question` is required");
        const options = input.options
          .map((o) => {
            const label = o.label.trim();
            const value = o.value ?? label;
            // Only accept http(s) URLs — defense against agents trying to ship
            // `javascript:` or `file:` payloads that would XSS the dashboard.
            let url: string | undefined;
            if (typeof o.url === "string") {
              const u = o.url.trim();
              if (/^https?:\/\//i.test(u)) url = u;
            }
            return label ? { label, value, ...(url ? { url } : {}), ...(o.task ? { task: true } : {}) } : null;
          })
          .filter((x): x is { label: string; value: string; url?: string; task?: boolean } => x !== null);
        if (options.length < 2 || options.length > 4) return errorResult("Provide 2 to 4 non-empty options, your preferred one first.");

        // An environment problem already open in the office: join it, ask nobody.
        if (input.env?.trim()) {
          const r = service.envFacts.report({
            flow_id: caller.flow_id ?? "", key: input.env, description: question, by: `agent:${caller.id}`,
            blocked: { agent_id: caller.id, subject_key: input.subject, run_id: getRequestContext().callerRunId || "", note: question },
          });
          if (!r.opened) {
            return textResult(
              `«${r.fact.key}» is already open since ${r.fact.valid_from} (${r.blocked} waiting on it) — not asked again. ` +
              `Park this work; you will get a letter when it is fixed.`,
            );
          }
        }

        const dup = await service.findDuplicateQuestion({ from_agent_id: caller.id, flow_id: caller.flow_id ?? "", question, context: input.context });
        if (dup) {
          log.info(`ask_supervisor: ${caller.name} repeated question ${dup.id} (${dup.status}) — not filed`);
          return textResult(duplicateReply(dup, (id) => service.getAgent(id)?.name ?? "another agent"));
        }

        const res = service.createQuestion({
          from_agent_id: caller.id,
          flow_id: caller.flow_id ?? "",
          meeting_id: input.meeting_id ?? "",
          // The run that asked: set for native runs (executor) and claude_code
          // runs (X-Caller-Run-Id). The opinion investigator reads it.
          run_id: getRequestContext().callerRunId || "",
          question,
          context: input.context ?? "",
          options,
          for_operator: input.for_operator === true,
          subject_key: input.subject,
          category: input.category,
        });
        return textResult(
          res.status === "triage"
            ? `Question ${res.id} sent to the chief. The answer will come back to you; keep working on what doesn't depend on it.`
            : `Question ${res.id} escalated to your supervisor. The answer will come back to you; keep working on what doesn't depend on it.`,
        );
      };

      return [
        defineTool({
          name: "kernel_agents_ask_supervisor",
          description:
            "Ask the chief about a doubt you can't resolve alone: unclear requirements, priorities, or a decision you are not authorized to make. " +
            "Give 2 to 4 concrete options, your preferred one first. The chief answers or escalates it to the human. " +
            "Don't wait idle: keep working on what doesn't depend on it. The answer comes back as a new run or an inbox message. " +
            "Never re-ask a question that was already answered.",
          schema: askSupervisorSchema,
          handler: askSupervisorHandler,
        }),
        defineTool({
          name: "kernel_agents_question_context",
          description:
            "Read-only. Everything about an escalated question: the question, the chief's reason, the 4 options, the full context, " +
            "and the asking agent's run (its goal and steps up to the question).",
          schema: z.object({ question_id: z.string().describe("The question's id.") }),
          handler: async ({ question_id }) => {
            const q = service.getQuestion(question_id);
            if (!q) return errorResult(`Question ${question_id} not found.`);
            const agent = service.getAgent(q.from_agent_id);
            const run = askingRun(q, service.listRuns({ agent_id: q.from_agent_id, limit: 30 }));
            return textResult(formatQuestionContext(q, agent ? { name: agent.name, description: agent.description } : undefined,
              run, run ? service.getSteps(run.id) : []));
          },
        }),
      ];
    })(),

    // ── Chief triage of agent questions ─────────────────
    // Questions from office agents land in 'triage'. The chief is woken in
    // batches (QuestionTriager) and resolves each one here: answer it, or
    // hand it to the human with a reason.
    ...(() => {
      const chiefOnly = (input: { __caller_agent_id?: string }) => {
        const callerId = resolveCallerAgentId(input);
        const chief = service.getTopAgent();
        return chief && callerId === chief.id ? chief : null;
      };
      const NOT_CHIEF = "Only the chief can triage questions.";
      return [
        defineTool({
          name: "kernel_agents_questions_triage_list",
          description: "Chief only. List the office agents' questions waiting for your triage, with their 4 options.",
          schema: z.object({ ...CALLER_AGENT_ID_FIELD }),
          handler: async (input) => {
            if (!chiefOnly(input)) return errorResult(NOT_CHIEF);
            const qs = service.listQuestions({ status: "triage", limit: 50 });
            if (qs.length === 0) return textResult("No questions waiting for triage.");
            return textResult(qs.map((q) => formatTriageQuestion(q, service)).join("\n\n"));
          },
        }),
        defineTool({
          name: "kernel_agents_questions_answer",
          description:
            "Chief only. Answer a question in triage: pick one of its options by 0-based `selected_index`, or write `text` when none fits. " +
            "The asking agent gets the answer and resumes.",
          schema: z.object({
            question_id: z.string(),
            selected_index: z.number().int().optional().describe("0-based index of the chosen option (0-3)."),
            text: z.string().optional().describe("Free-text answer, when no option fits."),
            leaves_work_to_operator: z.boolean().describe("true when your answer leaves anything to the operator (they must act, decide, or you are holding until they say so). Then the question is escalated instead of closed."),
            ...CALLER_AGENT_ID_FIELD,
          }),
          handler: async (input) => {
            if (!chiefOnly(input)) return errorResult(NOT_CHIEF);
            const q = service.getQuestion(input.question_id);
            if (!q || q.status !== "triage") return errorResult(`Question ${input.question_id} is not waiting for triage.`);
            const text = input.text?.trim() ?? "";
            let selected_index = -1;
            let selected_option = text;
            if (!text) {
              const i = input.selected_index;
              if (i === undefined || i < 0 || i >= q.options.length) {
                return errorResult(`Give a selected_index between 0 and ${q.options.length - 1}, or a text answer.`);
              }
              selected_index = i;
              selected_option = q.options[i].label;
            }
            if (input.leaves_work_to_operator || leavesWorkToOperator(selected_option)) {
              const escalated = service.escalateQuestion(q.id, `escalada: la respuesta dejaba trabajo al operador — propuesta del Chief: ${selected_option.slice(0, 300)}`);
              if (!escalated) return errorResult(`Question ${q.id} is not waiting for triage.`);
              return textResult(`Escalated ${q.id} to the human: the answer left work to the operator.`);
            }
            const res = answerAndDeliver(service, executor, events, q.id, {
              selected_index, selected_option, note: text || undefined, answered_by: "chief",
              source: { via: "mcp", actor: `agent:${resolveCallerAgentId(input)}` },
            });
            if (!res) return errorResult(`Could not answer ${q.id}.`);
            return textResult(`Answered ${q.id}: ${selected_option}`);
          },
        }),
        defineTool({
          name: "kernel_agents_questions_escalate",
          description:
            "Chief only. Hand a question in triage to the human, with a one-line reason they will read. " +
            "Use for product or business decisions, money, irreversible actions, or anything you are not sure about.",
          schema: z.object({
            question_id: z.string(),
            reason: z.string().describe("Why the human has to decide this. One line."),
            ...CALLER_AGENT_ID_FIELD,
          }),
          handler: async (input) => {
            if (!chiefOnly(input)) return errorResult(NOT_CHIEF);
            if (!service.escalateQuestion(input.question_id, input.reason.trim())) {
              return errorResult(`Question ${input.question_id} is not waiting for triage.`);
            }
            return textResult(`Escalated ${input.question_id} to the human.`);
          },
        }),
      ];
    })(),

    // ── Environment facts and decision policies ─────────────────
    // An environment problem (DEV down, a missing credential) is reported once
    // per office; the agents it stops join it and are woken when it closes.
    // Decision policies say which kinds of question a precedent may answer.
    ...(() => {
      const callerAgent = (input: { __caller_agent_id?: string }) => {
        const id = resolveCallerAgentId(input);
        return id ? service.getAgent(id) : undefined;
      };
      const pct = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);
      return [
        defineTool({
          name: "kernel_agents_env_report",
          description:
            "Report that something in your office's environment blocks your work (DEV down, a missing credential, a broken deploy). " +
            "Use the same short key every time for the same problem (`dev-e2e`, `credential-dev-patient-jwt`). " +
            "If it is already open you just join it — nobody is asked again. You get a letter when it is fixed: park the work until then.",
          schema: z.object({
            key: z.string().describe("Short stable key of the problem, e.g. `dev-e2e`."),
            description: z.string().optional().describe("What is broken, as you saw it (first reporter's text is kept)."),
            subject: z.string().optional().describe("What you parked because of it, e.g. `app#2653:a-b`."),
            ...CALLER_AGENT_ID_FIELD,
          }),
          handler: async (input) => {
            const agent = callerAgent(input);
            if (!agent) return errorResult("Caller agent context missing — only usable from an agent run.");
            const r = service.envFacts.report({
              flow_id: agent.flow_id ?? "", key: input.key, description: input.description, by: `agent:${agent.id}`,
              blocked: { agent_id: agent.id, subject_key: input.subject, run_id: getRequestContext().callerRunId || "", note: input.description },
            });
            return textResult(r.opened
              ? `Opened «${r.fact.key}». You are recorded as blocked by it; you will get a letter when it is closed.`
              : `«${r.fact.key}» is already open since ${r.fact.valid_from} (${r.blocked} waiting on it). You joined it; do not ask the operator about it again — you will get a letter when it is closed.`);
          },
        }),
        defineTool({
          name: "kernel_agents_env_resolve",
          description: "Close an environment problem of your office that is fixed. Everyone who joined it gets a letter to resume.",
          schema: z.object({
            key: z.string(),
            note: z.string().optional().describe("What fixed it, or what changed."),
            ...CALLER_AGENT_ID_FIELD,
          }),
          handler: async (input) => {
            const agent = callerAgent(input);
            if (!agent) return errorResult("Caller agent context missing — only usable from an agent run.");
            const r = service.closeEnvFact({ flow_id: agent.flow_id ?? "", key: input.key, by: `agent:${agent.id}`, note: input.note });
            return r.closed ? textResult(`Closed «${r.fact?.key}»; ${r.woken} agent(s) woken.`) : errorResult(`Nothing open under «${input.key}».`);
          },
        }),
        defineTool({
          name: "kernel_agents_env_list",
          description: "Read-only. The environment problems open in your office, since when, and who is waiting on each.",
          schema: z.object({ ...CALLER_AGENT_ID_FIELD }),
          handler: async (input) => {
            const agent = callerAgent(input);
            const open = service.envFacts.listOpen(agent?.flow_id || undefined);
            if (open.length === 0) return textResult("Nothing open: the environment has no known problem.");
            return textResult(open.map((f) => `- «${f.key}» since ${f.valid_from}: ${f.description || "(no description)"} — ${service.envFacts.blocks(f.id).length} waiting`).join("\n"));
          },
        }),
        defineTool({
          name: "kernel_agents_decision_stats",
          description:
            "Read-only. Per kind of question (category) in an office: the policy (off / suggest / auto), and how often the operator chose " +
            "what past decisions suggested — the measured precision a category needs before a precedent may answer it alone.",
          schema: z.object({ flow_id: z.string().optional().describe("Office id; defaults to yours."), ...CALLER_AGENT_ID_FIELD }),
          handler: async (input) => {
            const flow = input.flow_id ?? callerAgent(input)?.flow_id ?? "";
            const cats = service.decisions.categories(flow);
            if (cats.length === 0) return textResult("No categorized questions in this office yet.");
            return textResult(cats.map((c) => {
              const p = service.decisions.policy(flow, c.category);
              const m = service.decisions.precision(flow, c.category);
              return `- ${c.category}: ${c.questions} questions, policy ${p.mode}, suggestions right ${pct(m.precision)} of ${m.measured} (auto needs ≥ ${pct(p.min_precision)} over ≥ ${p.min_samples})`;
            }).join("\n"));
          },
        }),
        defineTool({
          name: "kernel_agents_subject_history",
          description:
            "Read-only. Everything asked and decided about an issue and all its parts (`app#2653` covers `app#2653:a-b`…), oldest first: " +
            "who asked, the answer, who decided it and through what channel, and which environment problems were open at the time. " +
            "Read it before asking about a subject again.",
          schema: z.object({ subject: z.string().describe("An issue or one of its parts, e.g. `app#2653` or `app#2653:a-b`."), limit: z.number().int().optional() }),
          handler: async ({ subject, limit }) => {
            if (!service.decisionGraph) return errorResult("The decision graph is not available.");
            const rows = await service.decisionGraph.subjectHistory(subject, Math.min(Math.max(limit ?? 100, 1), 500));
            if (rows === null) return errorResult("No graph is active, so the subject's history cannot be read.");
            if (rows.length === 0) return textResult(`Nothing asked about ${subject} yet.`);
            const name = (id: string | null) => (id ? service.getAgent(id)?.name ?? id : "?");
            return textResult(rows.map((r) => {
              const who = r.answer === null ? `(${r.status})` : `→ «${r.answer}» by ${r.answered_by}${r.via ? ` via ${r.via}` : ""}${r.actor ? ` (${r.actor})` : ""}`;
              const env = r.env_open.length ? ` [env: ${r.env_open.join(", ")}]` : "";
              return `- ${r.asked_at.slice(0, 16)} ${r.subject_key}${r.category ? ` [${r.category}]` : ""} ${name(r.asked_by)}: ${r.question.slice(0, 160)} ${who}${env}`;
            }).join("\n"));
          },
        }),
        defineTool({
          name: "kernel_agents_decision_policy_set",
          description:
            "Chief only. Set how a kind of question (category) is handled in an office: off, suggest (show what past decisions suggest), " +
            "or auto (a precedent answers it alone while its measured precision holds). Only turn on auto when the operator asked for it.",
          schema: z.object({
            flow_id: z.string(),
            category: z.string(),
            mode: z.enum(["off", "suggest", "auto"]),
            min_precision: z.number().optional(),
            min_samples: z.number().int().optional(),
            ...CALLER_AGENT_ID_FIELD,
          }),
          handler: async (input) => {
            const chief = service.getTopAgent();
            if (!chief || resolveCallerAgentId(input) !== chief.id) return errorResult("Only the chief can change a decision policy.");
            const p = service.decisions.setPolicy(input.flow_id, normalizeCategory(input.category), {
              mode: input.mode, min_precision: input.min_precision, min_samples: input.min_samples,
            });
            return textResult(`${p.category}: ${p.mode} (auto needs ≥ ${pct(p.min_precision)} over ≥ ${p.min_samples}).`);
          },
        }),
      ];
    })(),

    // ── kernel_agents_post_to_colleague ───────────────
    defineTool({
      name: "kernel_agents_post_to_colleague",
      description:
        "Leave an async message in another agent's inbox. Works ACROSS offices — every agent can reach every other agent. " +
        "The recipient does NOT run immediately — the message appears as a 'PENDING REQUESTS FROM COLLEAGUES' block " +
        "in their system prompt the next time they run, then is marked read. " +
        "Use this for blockers, clarifications and hand-backs between agents. For a doubt that needs a decision from above use " +
        "kernel_agents_ask_supervisor. For blocking one-shot questions use " +
        "kernel_agents_invoke; for a decision that needs several of you, kernel_agents_call_meeting. " +
        "To continue a thread, pass `in_reply_to_message_id` (the conversation-message id of the turn you are replying to) " +
        "or an explicit `conversation_id`. To signal disagreement with something the recipient (or a peer) said, set " +
        "`role: \"counter\"` — 2+ counters from different agents on the same conversation auto-opens a debate.",
      schema: z.object({
        to_agent_id: z.string().optional().describe("UUID of the recipient. Preferred."),
        to_agent_name: z.string().optional().describe("Exact agent name. Your own office is searched first, then the whole fleet (the name must be unique there)."),
        subject: z.string().describe("One-line subject. Max 300 chars."),
        body: z.string().describe("Message body (markdown OK). Include context and what action you want."),
        role: z.enum(["stmt","question","answer","counter","vote","summary"]).optional().describe("Semantic role of this turn. Default 'stmt'. Use 'counter' to disagree."),
        in_reply_to_message_id: z.string().optional().describe("Conversation-message id you are replying to. Keeps the thread together."),
        conversation_id: z.string().optional().describe("Explicit conversation id to append to. Omit to find-or-create by topic+participants."),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const callerId = resolveCallerAgentId(input);
        if (!callerId) {
          return errorResult("Caller agent context missing — kernel_agents_post_to_colleague is only usable from an agent run.");
        }
        const caller = service.getAgent(callerId);
        if (!caller) return errorResult(`Caller agent not found: ${callerId}`);

        const subject = input.subject.trim();
        const rawBody = input.body.trim();
        if (!subject) return errorResult("`subject` is required");
        if (!rawBody) return errorResult("`body` is required");

        // Let the agent wrap its body in <msg role="..."> — we pull the role
        // and strip the wrapper for storage. Explicit `role` in args wins.
        const wrappedRole = extractRoleFromReply(rawBody);
        const body = stripRoleWrapper(rawBody);
        const explicitRole = input.role ?? "";
        const role = (explicitRole || wrappedRole || "stmt") as
          "stmt" | "question" | "answer" | "counter" | "vote" | "summary";

        let toId = input.to_agent_id?.trim() ?? "";
        const toName = input.to_agent_name?.trim() ?? "";
        if (!toId && toName) {
          // Own office first (names repeat across offices: every office has
          // a "Lead"), then the whole fleet when the name is unique there —
          // the fleet directory lists other offices by name only.
          const resolved =
            (caller.flow_id ? service.findAgentByNameInFlow(caller.flow_id, toName) : undefined) ??
            service.findAgentByUniqueName(toName);
          if (!resolved) {
            return errorResult(`No single agent named "${toName}" (none, or several in different offices). Use kernel_agents_directory and pass to_agent_id.`);
          }
          toId = resolved.id;
        }
        if (!toId) {
          return errorResult("Either `to_agent_id` or `to_agent_name` is required.");
        }

        const conversationId = input.conversation_id;
        const inReplyTo = input.in_reply_to_message_id;

        // The letter belongs to the project the caller is working for.
        const callerRunId = getRequestContext().callerRunId;
        const callerProject = callerRunId ? service.getRun(callerRunId)?.project_id ?? null : null;
        const result = service.postToColleague({
          project_id: callerProject,
          from_agent_id: callerId,
          to_agent_id: toId,
          subject,
          body,
          role,
          in_reply_to_message_id: inReplyTo,
          conversation_id: conversationId,
        });
        if (!result.message) return errorResult(result.error ?? "Failed to post message");

        const recipient = service.getAgent(toId);
        // Escalation event for the 3D flow: fire when the sender is a manager
        // (top-down directive) OR the post crosses office boundaries (cross-team
        // coordination). The 3D uses this to draw a distinct beam + bubble so
        // the user can see who is pushing work onto whom in real time.
        const crossOffice = !!(caller.flow_id && recipient?.flow_id && caller.flow_id !== recipient.flow_id);
        const isManager = caller.role === "manager";
        if (isManager || crossOffice) {
          events.emit("agent:flow:escalation" as any, {
            from_agent_id: caller.id,
            from_agent_name: caller.name,
            from_role: caller.role || "worker",
            to_agent_id: toId,
            to_agent_name: recipient?.name ?? toId,
            subject,
            body_preview: body.slice(0, 200),
            // The whole message is in the inbox; this lets a viewer fetch it.
            message_id: result.message.id,
            role,
            cross_office: crossOffice,
            is_manager_directive: isManager,
            ts: new Date().toISOString(),
          });
        }
        const convoLine = result.conversation
          ? `\nConversation: ${result.conversation.id} (turn ${result.conversation_message?.id ?? "?"}, role=${role})`
          : "";
        return textResult(
          `Posted to **${recipient?.name ?? toId}**'s inbox (id: ${result.message.id}).\n` +
          `They will see it at the top of their next run.` +
          convoLine,
        );
      },
    }),

    // ── kernel_agents_inbox ───────────────────────────
    defineTool({
      name: "kernel_agents_inbox",
      description:
        "Read an agent's office inbox (messages from colleagues). Defaults to the caller's own inbox and " +
        "shows unread items only. Useful for the dashboard or to check what's pending before a run.",
      schema: z.object({
        agent_id: z.string().optional().describe("Agent whose inbox to read. Defaults to the caller."),
        status: z.enum(["unread", "read", "archived"]).optional().describe("Filter by status (default: unread)"),
        limit: limitArg(200, "Max messages (default: 20)"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const callerId = resolveCallerAgentId(input);
        const targetId = input.agent_id || callerId;
        if (!targetId) return errorResult("No agent_id provided and no caller context available.");

        const status = input.status ?? "unread";
        const limit = input.limit ?? 20;
        // Read from inside a run → only that run's project letters (and those
        // without one). Read from outside (dashboard) → everything.
        const callerRunId = getRequestContext().callerRunId;
        const callerRun = callerRunId ? service.getRun(callerRunId) : undefined;
        const projectId = callerRunId ? callerRun?.project_id ?? null : undefined;
        // The run's prompt already delivered (and marked read) its letters;
        // the agent's own default view still has to show them.
        const ownDefault = !input.status && !!callerRun && targetId === callerId;
        const messages = service.listInbox(targetId, {
          status, limit, projectId,
          alsoReadSince: ownDefault ? callerRun!.created_at : undefined,
        });
        const target = service.getAgent(targetId);
        // An agent reading a colleague's inbox is almost always a wrong id —
        // a woken Recruiter Desk read Pitch's and concluded it had no letters.
        const notYours = callerId && targetId !== callerId
          ? `⚠ This is ${target?.name ?? targetId}'s inbox, not yours. Call without agent_id to read your own.\n\n`
          : "";
        if (messages.length === 0) return textResult(`${notYours}No ${status} messages.`);

        const lines: string[] = [`${notYours}# ${target?.name ?? targetId} — ${status} inbox (${messages.length})`];
        for (const m of messages) {
          const sender = service.getAgent(m.from_agent_id)?.name ?? m.from_agent_id;
          const ts = m.created_at.slice(0, 16).replace("T", " ");
          lines.push(`\n## [${ts}] From ${sender} — ${m.subject}`);
          lines.push(`_(id: ${m.id}${ownDefault && m.status === "read" ? " · already in your context for this run — acknowledge it once handled" : ""})_`);
          lines.push(m.body);
        }
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_agents_inbox_ack ───────────────────────
    defineTool({
      name: "kernel_agents_inbox_ack",
      description:
        "Acknowledge office-inbox letters you have finished handling. Unacknowledged letters are " +
        "handed to you again by the inbox sweeper (up to 3 times), so ack every letter you completed.",
      schema: z.object({
        // A list written as one string ("a, b") is read as the list it means:
        // agents send it that way often enough to fail the run's last step.
        message_ids: z
          .preprocess((v) => (typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : v), z.array(z.string()))
          .optional()
          .describe("Inbox message ids (from kernel_agents_inbox)"),
        message_id: z.string().optional().describe("A single inbox message id — the same as message_ids: [id]"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const callerId = resolveCallerAgentId(input);
        if (!callerId) return errorResult("Caller agent context missing — kernel_agents_inbox_ack is only usable from an agent run.");
        const ids = [...(input.message_ids ?? []), ...(input.message_id ? [input.message_id] : [])];
        // An answer the agent can act on, not a schema error in the kernel's log.
        if (ids.length === 0) return errorResult("Pass message_ids: the ids of the letters you handled, as kernel_agents_inbox lists them.");
        const acked = service.ackInboxFor(callerId, ids);
        if (acked === 0) return errorResult("None of those ids are open letters addressed to you (wrong ids, someone else's letters, or already archived).");
        return textResult(`Acknowledged ${acked} letter(s).`);
      },
    }),

    // ── kernel_agents_holds_list / hold_place / hold_lift ─
    defineTool({
      name: "kernel_agents_holds_list",
      description:
        "List the work items your office keeps from moving right now: held until someone lifts it, or snoozed until a " +
        "time, each with its reason and who placed it. Leave a held item where it is.",
      schema: z.object({
        subject_key: z.string().optional().describe("Only this item, e.g. app#42"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const caller = service.getAgent(resolveCallerAgentId(input) ?? "");
        if (!caller) return errorResult("Caller agent context missing — kernel_agents_holds_list is only usable from an agent run.");
        const holds = service.holds.active(caller.flow_id ?? "", input.subject_key);
        if (holds.length === 0) return textResult("Nothing is held or snoozed in your office.");
        return textResult(holds.map((h) =>
          `- ${h.subject_key}: ${h.kind}${h.until ? ` until ${h.until}` : ""} — ${h.reason} (by ${h.owner || "?"}, ${h.created_at}; id ${h.id})`).join("\n"));
      },
    }),

    defineTool({
      name: "kernel_agents_hold_place",
      description:
        "Keep a work item of your office from moving: kind 'hold' until someone lifts it, or 'snooze' until a time " +
        "(until, or minutes). Say why. It replaces the item's current hold. The operator sees it and can lift it; " +
        "you get a HOLD-LIFTED letter when someone does.",
      schema: z.object({
        subject_key: z.string().describe("The item, e.g. app#42"),
        kind: z.enum(["hold", "snooze"]),
        reason: z.string().describe("Why it waits, in one sentence the operator understands"),
        until: z.string().optional().describe("Snooze only: ISO time it ends"),
        minutes: z.number().optional().describe("Snooze only: how long, instead of until"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const caller = service.getAgent(resolveCallerAgentId(input) ?? "");
        if (!caller) return errorResult("Caller agent context missing — kernel_agents_hold_place is only usable from an agent run.");
        try {
          const h = service.placeSubjectHold({
            flow_id: caller.flow_id ?? "", subject_key: input.subject_key, kind: input.kind, reason: input.reason,
            owner: caller.name, until: input.until ?? null, minutes: input.minutes, notify_agent_id: caller.id,
          });
          return textResult(`${h.subject_key} is ${h.kind === "hold" ? "held" : `snoozed until ${h.until}`} (id ${h.id}).`);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    }),

    defineTool({
      name: "kernel_agents_hold_lift",
      description: "Lift a hold or snooze of your office (id from kernel_agents_holds_list) once the item can move again.",
      schema: z.object({ hold_id: z.string(), ...CALLER_AGENT_ID_FIELD }),
      handler: async (input) => {
        const caller = service.getAgent(resolveCallerAgentId(input) ?? "");
        if (!caller) return errorResult("Caller agent context missing — kernel_agents_hold_lift is only usable from an agent run.");
        const hold = service.holds.get(input.hold_id);
        if (!hold || hold.flow_id !== (caller.flow_id ?? "")) return errorResult("No hold with that id in your office.");
        const lifted = service.liftSubjectHold(hold.id, caller.name);
        return lifted ? textResult(`Lifted the ${lifted.kind} on ${lifted.subject_key}.`) : errorResult("That hold is no longer active.");
      },
    }),

    // ── kernel_agents_call_meeting ─────────────────────
    defineTool({
      name: "kernel_agents_call_meeting",
      description:
        "Sit down with 1-7 other agents and leave with decisions and action items. Call it when a " +
        "choice needs two or more of you and letters are not settling it: you disagree, one answer " +
        "changes another agent's work, or a shared result is falling and nobody owns the fix. " +
        "Do NOT call it to report status, to confirm a failure others already reported, or for a " +
        "question one agent can answer. Nobody has tools during the meeting: do your reading first and " +
        "put the evidence in `context`. You moderate, unless someone present outranks you. " +
        "Takes 1-4 minutes and returns the summary; everyone present remembers what they owe.",
      schema: z.object({
        topic: z.string().describe("The decision to make, as a question"),
        attendee_ids: z.array(z.string()).describe("Agents to invite, by ID or exact name (you are already in). Only those whose work the decision changes"),
        context: z.string().optional().describe("What everyone must know to decide: numbers, options, the partial result. Every attendee reads it"),
        rounds: z.number().optional().describe("Number of discussion rounds (default: 2, max: 20)"),
        urgency: z.enum(["normal", "urgent"]).optional().describe("'urgent' triggers red alert in the office, and allows a meeting on a topic these agents just settled"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const meetingExecutor = getMeetingExecutor();
        if (!meetingExecutor) {
          return errorResult("Meeting executor not initialized");
        }
        // The calling agent's ID comes from the executor's injected arg or,
        // over MCP, from the request context (resolveCallerAgentId).
        // If missing, the first attendee becomes moderator.
        const caller = resolveCaller(input, service);
        const invited: string[] = [];
        for (const ref of input.attendee_ids) {
          const agent = service.getAgent(ref)
            ?? (caller?.flow_id ? service.findAgentByNameInFlow(caller.flow_id, ref) : undefined)
            ?? service.findAgentByUniqueName(ref);
          if (!agent) return errorResult(`No single agent "${ref}". Use an ID or exact name from kernel_agents_directory.`);
          // An agent kept from writing to colleagues (it reads text by
          // strangers, say) must not reach other offices through a meeting.
          if (caller && agentDeniedTools(caller).includes("kernel_agents_post_to_colleague") && agent.flow_id !== caller.flow_id) {
            return errorResult(`You can only meet with agents of your own office; ${agent.name} is not in it.`);
          }
          invited.push(agent.id);
        }
        const [moderatorId, ...attendeeIds] = [...new Set([...(caller ? [caller.id] : []), ...invited])];
        if (!moderatorId || attendeeIds.length === 0) {
          return errorResult("Need at least one attendee besides the moderator");
        }

        const { callerRunId, reportProgress } = getRequestContext();
        const projectId = callerRunId ? service.getRun(callerRunId)?.project_id ?? null : null;
        const ids = [moderatorId, ...attendeeIds];
        const busy = service.listConversations({ kind: "meeting", status: "open" })
          .flatMap((m) => service.parseParticipants(m)).find((id) => ids.includes(id));
        if (busy) return errorResult(`${service.getAgent(busy)?.name ?? busy} is in another meeting right now. Go on with your work and call it later.`);
        const settled = input.urgency === "urgent" ? null : recentMeetingOn(service, input.topic, ids, projectId);
        if (settled) {
          return textResult(`These agents already met on this at ${settled.at}; no new meeting was held. What they decided:\n\n${settled.summary}`);
        }

        const rounds = Math.min(Math.max(Math.trunc(input.rounds ?? 2), 1), 20);
        const result = await meetingExecutor.run(
          {
            topic: input.topic,
            moderator_id: moderatorId,
            attendee_ids: attendeeIds,
            context: input.context,
            rounds,
            urgency: input.urgency,
            project_id: projectId,
            // The caller is blocked on this. Eight agents take two rounds in
            // about 150 s; past this the moderator closes with what there is.
            budget_ms: Math.max(rounds, 2) * 105_000,
            on_progress: reportProgress,
          },
          service,
          events,
        );

        const lines = [
          `**Meeting completed:** ${result.meeting_id}`,
          `**Topic:** ${input.topic}`,
          `**Rounds:** ${result.rounds_completed} | **Tokens:** ${result.total_tokens}`,
          "",
          "## Summary",
          result.summary,
        ];
        if (result.decisions.length > 0) {
          lines.push("", "## Decisions");
          for (const d of result.decisions) lines.push(`- ${d}`);
        }
        if (result.action_items.length > 0) {
          lines.push("", "## Action Items");
          for (const a of result.action_items) lines.push(`- ${a}`);
        }
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_agents_subscribe_conversation ────────────────────────────
    defineTool({
      name: "kernel_agents_subscribe_conversation",
      description:
        "Subscribe an agent to a conversation. Once subscribed, every new turn in that " +
        "conversation wakes the agent with a run (mode='responder') so it can read and reply " +
        "without being explicitly invoked. Use this to keep an agent engaged in a thread " +
        "after invoke/post/meeting hands the topic over. Idempotent — re-subscribing updates " +
        "the mode/filter. Defaults: subscribe yourself unless agent_id is set.",
      schema: z.object({
        conversation_id: z.string().describe("Conversation to follow"),
        agent_id: z.string().optional().describe("Agent that will follow (defaults to caller)"),
        mode: z.enum(["responder", "observer"]).optional().describe("'responder' (default) wakes the agent; 'observer' just records the link"),
        filter_role: z.enum(["stmt", "question", "answer", "counter", "vote", "summary"]).optional().describe("Only wake on this message role (omit = any)"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const callerId = resolveCallerAgentId(input);
        const targetId = input.agent_id || callerId;
        if (!targetId) return errorResult("agent_id is required (no caller context).");
        const conversationId = input.conversation_id;
        if (!conversationId) return errorResult("conversation_id is required.");

        const sub = service.subscribeAgentToConversation({
          agent_id: targetId,
          conversation_id: conversationId,
          mode: input.mode,
          filter_role: input.filter_role,
        });
        if (!sub) return errorResult("Subscription failed — agent or conversation not found.");

        const agent = service.getAgent(targetId);
        return textResult(
          `Subscribed **${agent?.name ?? targetId}** to conversation ${conversationId}.\n` +
          `- Mode: ${sub.mode}\n` +
          `- Filter role: ${sub.filter_role || "(any)"}\n` +
          `- Subscription id: ${sub.id}`,
        );
      },
    }),

    // ── kernel_agents_unsubscribe_conversation ─────────────────────────
    defineTool({
      name: "kernel_agents_unsubscribe_conversation",
      description:
        "Cancel a conversation subscription so the agent stops being woken by new turns. " +
        "Defaults to the caller unless agent_id is supplied.",
      schema: z.object({
        conversation_id: z.string().describe("Conversation to leave"),
        agent_id: z.string().optional().describe("Agent to unsubscribe (defaults to caller)"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const callerId = resolveCallerAgentId(input);
        const targetId = input.agent_id || callerId;
        if (!targetId) return errorResult("agent_id is required (no caller context).");
        const conversationId = input.conversation_id;
        if (!conversationId) return errorResult("conversation_id is required.");

        const ok = service.unsubscribeAgentFromConversation(targetId, conversationId);
        return ok
          ? textResult(`Unsubscribed from ${conversationId}.`)
          : errorResult("No active subscription found for that pair.");
      },
    }),

    // ── kernel_agents_list_subscriptions ───────────────────────────────
    defineTool({
      name: "kernel_agents_list_subscriptions",
      description:
        "List active conversation subscriptions for an agent. Useful before subscribing " +
        "(to avoid duplicates) or to audit what conversations an agent is watching.",
      schema: z.object({
        agent_id: z.string().optional().describe("Agent whose subscriptions to list (defaults to caller)"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        const callerId = resolveCallerAgentId(input);
        const targetId = input.agent_id || callerId;
        if (!targetId) return errorResult("agent_id is required (no caller context).");

        const subs = service.listSubscriptionsForAgent(targetId);
        if (subs.length === 0) return textResult("No active subscriptions.");

        const agent = service.getAgent(targetId);
        const lines: string[] = [`# ${agent?.name ?? targetId} — ${subs.length} subscription(s)`];
        for (const s of subs) {
          const convo = service.getConversation(s.conversation_id);
          const topic = convo?.topic ? ` "${convo.topic.slice(0, 80)}"` : "";
          lines.push(
            `- ${s.id} → conversation ${s.conversation_id}${topic} | mode: ${s.mode} | filter: ${s.filter_role || "(any)"}`,
          );
        }
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_skill_load ────────────────────────────
    // On-demand loader for procedural skill bodies. The agent's system_prompt
    // already lists every attached skill (slug + description); the model calls
    // this tool when a user request matches a skill's trigger pattern, to read
    // the full step-by-step playbook before acting.
    //
    // Why this exists instead of dumping all bodies into the system_prompt:
    // typical skill body is 500-2000 tokens; loading 40 of them eats 30k+
    // tokens on every call. Lazy-loading keeps the base context cheap.
    defineTool({
      name: "kernel_skill_load",
      description:
        "Load the full body of a procedural skill the agent has attached. " +
        "Call this when a user request matches a skill listed in the system_prompt's " +
        "'Available skills' section, to read the step-by-step playbook before acting.",
      schema: z.object({
        slug: z.string().describe("Skill slug — must be one listed in the agent's Available skills index"),
        file: z
          .string()
          .optional()
          .describe("A reference file the skill ships (a path from its 'Files in this skill' list). Omit to load the playbook itself."),
        query: z
          .string()
          .optional()
          .describe('Only for a long list file (a lessons log): what to look for in it. Omitted: what this run is about. "*": the whole file.'),
      }),
      handler: async (input) => {
        const { slug, file } = input;
        const resolver = executor.getSkillResolver();
        if (!resolver) return errorResult("Skill resolver not initialized");
        const resolved = resolver.resolve(slug);
        if (!resolved) return errorResult(`Skill not installed: ${slug}`);
        if (file) {
          const text = resolver.readFile(slug, file);
          if (text === null) {
            const files = resolver.listFiles(slug);
            return errorResult(
              `No file "${file}" in skill ${slug}.` +
                (files.length ? ` Files: ${files.join(", ")}` : " This skill ships no reference files."),
            );
          }
          // A file grown into a long log (lessons every round appends to) comes focused on this run's task.
          const runId = getRequestContext().callerRunId;
          const goal = runId ? service.getRun(runId)?.goal ?? "" : "";
          const query = input.query ?? (goal ? runFocusQuery(goal, (id) => service.getInboxMessage(id)) : "");
          return textResult(`# Skill ${slug} · ${file}\n\n${query ? focusSkillFile(text, query) : text}`);
        }
        // Skills that lean on profiles or models name them in the body; the
        // list is what makes those names openable instead of dead references.
        const files = resolver.listFiles(slug);
        const index = files.length
          ? `\n\n---\n\n## Files in this skill\nOpen one with kernel_skill_load(slug: "${slug}", file: "<path>") when the playbook refers to it:\n` +
            files.map((f) => `- ${f}`).join("\n")
          : "";
        return textResult(
          `# Skill: ${resolved.slug}\n\n${resolved.description}\n\n---\n\n${resolved.body}${index}`,
        );
      },
    }),

    // ── kernel_agents_set_skills ─────────────────────
    defineTool({
      name: "kernel_agents_set_skills",
      description:
        "Attach (or replace) the procedural skills loaded by an agent. Each slug must reference " +
        "an installed extension with type='skill'. Pass an empty array to detach all.",
      schema: z.object({
        agent_id: z.string().describe("Target agent id"),
        skills: z.array(z.string()).describe("Array of skill slugs"),
      }),
      handler: async (input) => {
        const { agent_id, skills } = input;
        const updated = service.updateAgent(agent_id, { skills });
        if (!updated) return errorResult(`Agent not found: ${agent_id}`);
        const resolver = executor.getSkillResolver();
        if (resolver) resolver.invalidate();
        return textResult(`Agent ${updated.name} now has ${skills.length} skill(s) attached.`);
      },
    }),

    // ── kernel_agents_get_skills ─────────────────────
    defineTool({
      name: "kernel_agents_get_skills",
      description: "List the procedural skills attached to an agent, with descriptions and token estimates.",
      schema: z.object({
        agent_id: z.string().describe("Target agent id"),
      }),
      handler: async (input) => {
        const { agent_id } = input;
        const agent = service.getAgent(agent_id);
        if (!agent) return errorResult(`Agent not found: ${agent_id}`);
        const slugs = agentSkills(agent);
        if (slugs.length === 0) return textResult(`Agent ${agent.name} has no skills attached.`);
        const resolver = executor.getSkillResolver();
        if (!resolver) return textResult(`Slugs (resolver offline): ${slugs.join(", ")}`);
        const resolved = resolver.resolveMany(slugs);
        const totalTokens = resolved.reduce((s, r) => s + r.tokens_estimate, 0);
        const lines = resolved.map((r) => `- **${r.slug}** (~${r.tokens_estimate} tok) — ${r.description.slice(0, 200)}`);
        return textResult(
          `**${agent.name}** has ${resolved.length} skill(s) attached (~${totalTokens} tok if all loaded):\n\n${lines.join("\n")}`,
        );
      },
    }),

    // ── kernel_agents_factory_finalize ───────────────
    // The deterministic barrier of the Agent Factory. The "Agent Factory"
    // meta-agent does the intelligence (deep research → synthesize a system
    // prompt → kernel_tool_search for a verified tool set) and then calls THIS
    // tool to materialize the result safely as an INACTIVE draft. Splitting
    // mechanics out of the LLM loop means the agent can't fumble the DB write,
    // invent tool names, or skip the active=0 review gate.
    defineTool({
      name: "kernel_agents_factory_finalize",
      description:
        "Finalize an Agent Factory draft: validate the proposed tools against the real catalog, resolve/create the target office, guard against duplicates, and create the agent INACTIVE (active=0) for human review. Returns the activation command. Use AFTER you've researched the domain, synthesized the system prompt, and picked tools via kernel_tool_search.",
      schema: z.object({
        name: z.string().describe("Short human agent name, 2-4 words"),
        system_prompt: z.string().describe("Full synthesized system prompt governing the agent"),
        description: z.string().optional().describe("One-line description of what the agent does"),
        goal_template: z.string().optional().describe("Default goal prompt for runs; may use {{variables}}"),
        tool_ids: z.array(z.string()).optional().describe("Candidate tool names from kernel_tool_search. Hallucinated/unknown names are dropped automatically."),
        flow_name: z.string().optional().describe("Target office (flow) name. Resolved case-insensitively; created if missing. Default: 'No office'."),
        brief: z.string().optional().describe("Original domain brief — stored on the agent for provenance."),
        provider: z.string().optional().describe("LLM provider override; default = system default"),
        rationale: z.string().optional().describe("One line: why these tools / this design"),
        ...CALLER_AGENT_ID_FIELD,
      }),
      handler: async (input) => {
        if (!input.name?.trim()) return errorResult("name is required");
        if (!input.system_prompt?.trim()) return errorResult("system_prompt is required");

        // Manager-only when called by an agent (humans bypass). The draft is
        // always active=0 below, so this is safe by construction. Pass the
        // validated tool list as childTools so the inheritance cap applies.
        const requested = input.tool_ids ?? [];
        const validNames = new Set(executor.getToolCatalog().map((t) => t.name));
        const granted = requested.filter((n) => validNames.has(n));
        const dropped = requested.filter((n) => !validNames.has(n));

        const decision = enforceAgentMgmtPolicy(
          input,
          service,
          "create",
          granted.length > 0 ? granted : [],
        );
        if (!decision.ok) return errorResult(decision.error);

        // ── Resolve (or create) the target office ──
        const flowName = (input.flow_name?.trim() || "No office");
        let flow = service.listFlows().find(
          (f) => f.name.toLowerCase() === flowName.toLowerCase(),
        );
        if (!flow) {
          flow = service.createFlow({ name: flowName });
        }

        // ── Anti-duplicate guard: same (normalized) name already in this office ──
        const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
        const dup = service
          .listAgents()
          .find((a) => a.flow_id === flow!.id && norm(a.name) === norm(input.name));
        if (dup) {
          return errorResult(
            `An agent named "${dup.name}" already exists in office "${flow.name}" (id: ${dup.id}). ` +
            `Pick a different name or update the existing agent instead of creating a duplicate.`,
          );
        }

        // ── Create the draft (always inactive, pending human activation) ──
        const brief = input.brief?.trim() ?? "";
        const agent = service.createAgent({
          name: input.name.trim(),
          description: input.description?.trim() ?? "",
          system_prompt: input.system_prompt,
          goal_template: input.goal_template?.trim() ?? "",
          allowed_tools: granted,
          provider: input.provider?.trim() || undefined,
          flow_id: flow.id,
          show_on_dashboard: true,
          role: "worker",
          variables: brief ? ({ __factory_brief: brief } as unknown as Record<string, string>) : undefined,
        });
        // Factory drafts are ALWAYS inactive — the operator reviews the prompt
        // and tools, then activates. This holds regardless of caller (human or
        // the meta-agent).
        service.updateAgent(agent.id, { active: false });

        const toolLine = granted.length > 0
          ? granted.map((t) => `\`${t}\``).join(", ")
          : "⚠️ none verified — review before activating";
        const droppedLine = dropped.length > 0
          ? `\n- **Dropped (not real tools):** ${dropped.map((t) => `\`${t}\``).join(", ")}`
          : "";
        const rationaleLine = input.rationale?.trim()
          ? `\n- **Rationale:** ${input.rationale.trim()}`
          : "";

        return textResult(
          `🏭 **Draft agent created (INACTIVE):** ${agent.name} (id: \`${agent.id}\`)\n` +
          `- **Office:** ${flow.name} (\`${flow.id}\`)\n` +
          `- **Provider:** ${agent.provider || "default"}\n` +
          `- **Tools granted (${granted.length}):** ${toolLine}` +
          droppedLine +
          rationaleLine +
          `\n\n**Review, then activate with:**\n` +
          `\`kernel_agents_update { id: "${agent.id}", active: true }\``,
        );
      },
    }),
  ];
}
