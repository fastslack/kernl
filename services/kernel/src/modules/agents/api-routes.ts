/**
 * Agents HTTP API Routes
 * REST endpoints for the Agent Composer (dashboard)
 */

import { runFocus } from "./run-focus.js";
import { SkillVectorIndex, type SemanticScores } from "./skill-vectors.js";
import { HttpError, type KernelHttpServer, type RouteMethod } from "../../core/http-server.js";
import { agentOperations } from "./operations.js";
import { normalizeCategory, type AgentService, type QuestionOption, type QuestionStatus } from "./service.js";
import type { AgentExecutor } from "./executor.js";
import { resolveGoal } from "./executor.js";
import { resolveHumanChoice, type AnswerSource, type HumanChoice } from "./question-delivery.js";
import { parseLetterSchemas } from "./letter-schemas.js";
import { createQuestionInvestigator, type QuestionInvestigator } from "./question-investigator.js";
import type { EventBus } from "../../core/event-bus.js";
import type { KernelLanguage } from "../../core/config.js";
import { isKernelLanguage } from "../../sdk/lang.js";
import { log } from "../../core/logger.js";
import { getAttachmentService } from "../attachments/index.js";
import { bindAttachmentIdsArg } from "../attachments/bind-arg.js";
import { promptAgentDesigner, promptAgentDesignerFlowHint } from "../../core/i18n/prompts.js";
import type {
  WorkspaceServiceLike,
  ReflectionOptimizerLike,
  WorkspaceEvolverLike,
} from "./advanced-types.js";
import { rankSkillsForAgent, skillRowText, agentRowText } from "./skill-scoring.js";
import { agentAllowedTools, agentDeniedTools, agentSkills, agentVariables } from "./agent-fields.js";
import { qualityByWeek } from "./services/learning-stats.js";
import { registerClaudeConfigRoutes } from "./routes/claude-config-routes.js";
import { registerPrivateAssetRoutes } from "./routes/private-assets-routes.js";
import { registerWorkspaceFileRoutes } from "./routes/workspace-file-routes.js";
import { registerPromptVersionRoutes } from "./routes/prompt-version-routes.js";
import { registerWorkspaceEvolutionRoutes } from "./routes/workspace-evolution-routes.js";
import { registerMarketplaceRoutes } from "./routes/marketplace-routes.js";
import { registerOfficeRoutes } from "./routes/office-routes.js";
import type { ExtensionOfficeSource } from "./office-templates.js";

type ConversationKind = "chat" | "meeting" | "debate";
type ConversationStatus = "open" | "closed";

/** The operator's answer as a `HumanChoice`: the new `{choice}` body, or the old `{selected_index, selected_option}`. */
export function parseAnswerBody(body: unknown): HumanChoice | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const c = b.choice as Record<string, unknown> | undefined;
  if (c && typeof c === "object") {
    switch (c.kind) {
      case "option": return Number.isInteger(c.index) ? { kind: "option", index: c.index as number } : null;
      case "task": return { kind: "task" };
      case "done": return { kind: "done", ...(typeof c.note === "string" && c.note.trim() ? { note: c.note.trim() } : {}) };
      case "dismiss": return { kind: "dismiss" };
      case "free": return typeof c.text === "string" && c.text.trim() ? { kind: "free", text: c.text.trim() } : null;
      default: return null;
    }
  }
  if (typeof b.selected_index === "number" && typeof b.selected_option === "string" && b.selected_option.trim()) {
    return b.selected_index >= 0 ? { kind: "option", index: b.selected_index } : { kind: "free", text: b.selected_option.trim() };
  }
  return null;
}

/**
 * Who is answering through the API. Every client shares one token, so the
 * client says it: `X-Kernl-Via` (the dashboard sends `dashboard`; an office
 * orchestrator its own name, e.g. `host-ops`) and `X-Kernl-Actor`, or the same
 * as `via`/`actor` in the body. Neither given: an unnamed API client.
 */
export function answerSourceOf(headers: Record<string, string | string[] | undefined>, body: unknown): AnswerSource {
  const b = (body ?? {}) as Record<string, unknown>;
  const pick = (h: string, k: string): string => {
    const raw = headers[h];
    const v = (Array.isArray(raw) ? raw[0] : raw) ?? (typeof b[k] === "string" ? (b[k] as string) : "");
    return String(v).trim().slice(0, 120);
  };
  const via = pick("x-kernl-via", "via").toLowerCase().replace(/[^a-z0-9:_.-]+/g, "-") || "api";
  const actor = pick("x-kernl-actor", "actor");
  return actor ? { via, actor } : { via };
}

/** `?limit=` clamped to [1, 500], 50 when absent or not a number. */
function clampLimit(raw: string | null): number {
  return raw ? Math.max(1, Math.min(parseInt(raw, 10) || 50, 500)) : 50;
}

export function registerAgentRoutes(
  server: KernelHttpServer,
  service: AgentService,
  executor: AgentExecutor,
  events?: EventBus,
  wsService?: WorkspaceServiceLike,
  optimizer?: ReflectionOptimizerLike,
  workspaceEvolver?: WorkspaceEvolverLike,
  /** Kernel-wide default language for the agent designer + i18n proposals. */
  defaultLanguage?: KernelLanguage,
  /**
   * Skill candidates from subscribed catalogue repos, for the per-agent
   * suggestions route. Injected rather than imported so the agents module
   * keeps not depending on marketplace: absent → suggestions fall back to
   * installed skills only, which is a degraded answer, not an error.
   */
  catalogSkills?: () => Promise<Array<{ slug: string; name: string; text: string }>>,
  /** Offices shipped by extensions, for the wizard gallery. Absent → built-in templates only. */
  officeSources?: () => Promise<ExtensionOfficeSource[]>,
): void {
  const designerLang: KernelLanguage = defaultLanguage ?? "es";

  const requireAgent = (id: string, message = "Agent not found") => {
    const agent = service.getAgent(id);
    if (!agent) throw new HttpError(404, message);
    return agent;
  };

  // ── Operations shared with the WS RPC (operations.ts) ─────────
  // The dashboard reaches these through rpcOrCall, WS first and HTTP when
  // the bridge is down, so both roads run the same function. A path param
  // is named after the input key the operation reads.
  const op = agentOperations({ service, executor, events });
  // The read-only agent behind "What would the AI answer?" (needs the event bus to see its runs end).
  const investigator: QuestionInvestigator | null = events
    ? createQuestionInvestigator({ service, executor, events, language: designerLang })
    : null;
  const bind = ([method, path, name]: [RouteMethod, string, string]) => server.operation(method, path, op[name]);
  ([
    ["POST", "/api/agents", "agents.create"],
    ["POST", "/api/offices/create", "offices.create"],
    ["GET", "/api/agents/event-log", "agents.eventLog.list"],
    ["DELETE", "/api/agents/event-log", "agents.eventLog.clear"],
    ["GET", "/api/agents/graph", "agents.graph"],
    ["GET", "/api/agents/flows", "agents.flows.list"],
    ["POST", "/api/agents/flows", "agents.flows.create"],
    ["DELETE", "/api/agents/flows/:id", "agents.flows.delete"],
    ["POST", "/api/agents/flows/:flow_id/assign", "agents.flows.assign"],
    ["PUT", "/api/agents/flows/:flow_id/repo", "agents.flows.set_repo"],
    ["POST", "/api/agents/flows/:flow_id/lead", "agents.flows.set_lead"],
    ["PUT", "/api/agents/flows/:flow_id/distribute", "agents.flows.set_distribute"],
    ["PUT", "/api/agents/flows/:flow_id/paused", "agents.flows.set_paused"],
    ["POST", "/api/agents/chain", "agents.chain.create"],
    ["DELETE", "/api/agents/chain/:id", "agents.chain.delete"],
    ["PUT", "/api/agents/schedules/:id", "agents.schedule.update"],
    ["DELETE", "/api/agents/schedules/:id", "agents.schedule.delete"],
    ["POST", "/api/agents/trigger", "agents.trigger"],
    ["POST", "/api/agents/stop", "agents.stop"],
    ["POST", "/api/agents/run", "agents.run"],
    ["POST", "/api/agents/runs/resume", "agents.resume"],
    ["GET", "/api/agents/runs/:id", "agents.runs.detail"],
    ["GET", "/api/agents/:id", "agents.detail"],
    ["PUT", "/api/agents/:id", "agents.update"],
    ["DELETE", "/api/agents/:id", "agents.delete"],
  ] as Array<[RouteMethod, string, string]>).forEach(bind);

  // POST /api/agents/generate-from-prompt — draft an agent from a natural-language
  // description using the global LLM singleton. Does NOT create the agent;
  // returns a proposed spec the UI can preview and confirm.
  server.route<{ prompt: string; flow_id?: string; flow_name?: string; language?: string }>(
    "POST", "/api/agents/generate-from-prompt", async ({ body }) => {
      if (!body.prompt?.trim()) throw new HttpError(400, "prompt is required");

      // Build a trimmed tool catalog — names + description snippets only.
      // Full schemas would blow the context budget; names + 1-line hints
      // are enough for the LLM to pick appropriate tools.
      const catalog = executor.getToolCatalog()
        .map((t) => ({
          name: t.name,
          description: (t.description ?? "").slice(0, 120),
        }))
        .filter((t) => t.name.startsWith("kernel_") || t.name.startsWith("mcp_"));

      // Per-request language override (operator setting on the form) — falls
      // back to the kernel-wide default the route was registered with.
      const reqLang: KernelLanguage = isKernelLanguage(body.language) ? body.language : designerLang;

      const flowHint = body.flow_name
        ? promptAgentDesignerFlowHint(reqLang, body.flow_name)
        : "";

      const systemPrompt = promptAgentDesigner(reqLang, { flowHint, catalog });

      const { llm } = await import("../../core/llm/client.js");
      const spec = await llm().chatJson<{
        name: string;
        description?: string;
        system_prompt?: string;
        goal_template?: string;
        allowed_tools?: string[];
        suggested_cron?: string;
        provider_preference?: string;
        rationale?: string;
      }>({
        system: systemPrompt,
        user: body.prompt.trim(),
        json: true,
        maxTokens: 2048,
        caller: "agents:propose-spec",
      });

      // Validate shape minimally; LLM drift happens.
      if (!spec || typeof spec !== "object" || !spec.name) {
        throw new HttpError(502, "LLM returned malformed spec", { error: "LLM returned malformed spec", spec });
      }

      // Filter allowed_tools against the real catalog — defensive against
      // hallucinations (LLM invents tool names that don't exist).
      const validNames = new Set(executor.getToolCatalog().map((t) => t.name));
      const allowed = (spec.allowed_tools ?? []).filter((n) => validNames.has(n));

      // Seed `*_i18n` with the language the spec was generated in. The other
      // language stays empty until the user (or translate-bundles.ts) fills
      // it — the resolver falls back to the plain field meanwhile.
      const desc = spec.description ?? "";
      const sp = spec.system_prompt ?? "";
      const gt = spec.goal_template ?? "";

      return {
        success: true,
        proposal: {
          name: String(spec.name).trim(),
          description: desc,
          system_prompt: sp,
          goal_template: gt,
          system_prompt_i18n: sp ? { [reqLang]: sp } : undefined,
          description_i18n: desc ? { [reqLang]: desc } : undefined,
          goal_template_i18n: gt ? { [reqLang]: gt } : undefined,
          language_used: reqLang,
          allowed_tools: allowed,
          suggested_cron: spec.suggested_cron?.trim() ?? "",
          provider_preference: spec.provider_preference ?? "",
          rationale: spec.rationale ?? "",
          flow_id: body.flow_id ?? "",
          // Surface if any hallucinated tools were filtered out so the UI
          // can warn the user.
          dropped_tools: (spec.allowed_tools ?? []).filter((n) => !validNames.has(n)),
        },
      };
    },
  );

  // GET /api/agents — list agents
  server.route("GET", "/api/agents", () => {
    const agents = service.listAgents({ active: true });
    return { agents, total: agents.length };
  });

  // ── Event Log endpoints ────────────────────────────

  // ── Escalated questions (human-in-the-loop) ─────────────
  // ── Chief's office: dismissed reports (run ids) ─────────────
  const runIdsOf = (body: unknown): string[] => {
    const ids = (body as { run_ids?: unknown })?.run_ids;
    if (!Array.isArray(ids)) throw new HttpError(400, "run_ids (array) required");
    return ids.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 1000);
  };
  server.route("GET", "/api/agents/inbox/:id", ({ params: { id } }) => {
    const message = service.getInboxMessage(id);
    if (!message) throw new HttpError(404, "message not found");
    return { message };
  });
  // One conversation turn — the "turn" id kernel_agents_post_to_colleague prints.
  server.route("GET", "/api/agents/messages/:id", ({ params: { id } }) => {
    const message = service.getMessage(id);
    if (!message) throw new HttpError(404, "message not found");
    return { message };
  });
  server.route("GET", "/api/agents/office/dismissed", () => ({ run_ids: service.listOfficeDismissed() }));
  server.route("POST", "/api/agents/office/dismiss", ({ body }) => ({ dismissed: service.dismissOfficeRuns(runIdsOf(body)) }));
  server.route("POST", "/api/agents/office/restore", ({ body }) => ({ restored: service.restoreOfficeRuns(runIdsOf(body)) }));

  server.route("GET", "/api/agents/questions", ({ query }) => {
    const status = (query.get("status") as QuestionStatus | null) ?? "pending";
    const answeredBy = query.get("answered_by");
    const limit = parseInt(query.get("limit") ?? "50", 10);
    const questions = service.listQuestions({
      status,
      answered_by: answeredBy === "chief" || answeredBy === "human" ? answeredBy : undefined,
      limit,
    }).map((q) => ({
      ...q,
      // Which project it is about, for offices that serve several.
      project: service.projectOfRun(q.run_id),
      // What past decisions of its kind suggest, and the last one on the same subject.
      suggestion: service.decisions.suggestionFor(q.id),
      previous: service.decisions.previousOnSubject(q),
    }));
    return { questions, total: questions.length };
  });

  server.route("POST", "/api/agents/questions/:id/answer", ({ req, params: { id }, body }) => {
    const choice = parseAnswerBody(body);
    if (!choice) throw new HttpError(400, "choice required");
    const r = resolveHumanChoice(service, executor, events, id, choice, answerSourceOf(req.headers, body));
    if (!r.ok && r.reason === "superseded") throw new HttpError(409, r.detail, { reason: r.reason, detail: r.detail });
    if (!r.ok) throw new HttpError(r.reason === "not_open" ? 409 : 400, r.reason, { reason: r.reason });
    return { success: true, status: r.status };
  });

  // An office orchestrator reports where one of its work items is now. Open questions on it asked in another state
  // are dismissed as stale; later questions remember this state. The office is named by flow_id or by one of its
  // agents (from_agent_slug), as in POST /api/agents/questions.
  server.route<{ flow_id?: string; from_agent_slug?: string; subject_key?: string; state?: string; by?: string }>(
    "PUT", "/api/agents/subjects/state", ({ req, body }) => {
      let flowId = typeof body?.flow_id === "string" ? body.flow_id : undefined;
      if (flowId === undefined && body?.from_agent_slug) {
        const agent = service.getAgentBySlug(body.from_agent_slug);
        if (!agent) throw new HttpError(404, "agent not found");
        flowId = agent.flow_id ?? "";
      }
      if (flowId === undefined) throw new HttpError(400, "flow_id or from_agent_slug required");
      const subjectKey = String(body?.subject_key ?? "").trim();
      const state = String(body?.state ?? "").trim();
      if (!subjectKey || !state) throw new HttpError(400, "subject_key and state required");
      const by = typeof body?.by === "string" && body.by ? body.by : answerSourceOf(req.headers, body).actor ?? "";
      return service.setSubjectState({ flow_id: flowId, subject_key: subjectKey, state, by });
    },
  );

  // The office a host process speaks for: flow_id, or the office of one of its agents.
  const officeOf = (b: { flow_id?: unknown; from_agent_slug?: unknown } | undefined): string => {
    if (typeof b?.flow_id === "string") return b.flow_id;
    if (typeof b?.from_agent_slug === "string" && b.from_agent_slug) {
      const agent = service.getAgentBySlug(b.from_agent_slug);
      if (!agent) throw new HttpError(404, "agent not found");
      return agent.flow_id ?? "";
    }
    throw new HttpError(400, "flow_id or from_agent_slug required");
  };

  // Work items held or snoozed. GET lists the active ones (one office with flow_id, or every office);
  // an orchestrator reads them on each tick and leaves those items where they are.
  server.route("GET", "/api/agents/subjects/holds", ({ query }) => {
    const flowId = query.get("flow_id");
    const holds = flowId !== null ? service.holds.active(flowId, query.get("subject_key") ?? undefined) : service.holds.allActive();
    return { holds, total: holds.length };
  });

  server.route<{
    flow_id?: string; from_agent_slug?: string; subject_key?: string; kind?: string; reason?: string; owner?: string;
    until?: string; minutes?: number; notify_agent_slug?: string;
  }>("POST", "/api/agents/subjects/holds", ({ req, body }) => {
    const flowId = officeOf(body);
    const notify = body?.notify_agent_slug ? service.getAgentBySlug(body.notify_agent_slug) : undefined;
    if (body?.notify_agent_slug && !notify) throw new HttpError(404, "notify agent not found");
    try {
      return service.placeSubjectHold({
        flow_id: flowId, subject_key: String(body?.subject_key ?? ""), kind: body?.kind === "snooze" ? "snooze" : "hold",
        reason: String(body?.reason ?? ""), owner: String(body?.owner ?? answerSourceOf(req.headers, body).actor ?? ""),
        until: typeof body?.until === "string" ? body.until : null,
        minutes: typeof body?.minutes === "number" ? body.minutes : undefined, notify_agent_id: notify?.id,
      });
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  server.route<{ by?: string }>("POST", "/api/agents/subjects/holds/:id/lift", ({ req, params: { id }, body }) => {
    const by = typeof body?.by === "string" && body.by ? body.by : answerSourceOf(req.headers, body).actor || "operator";
    const hold = service.liftSubjectHold(id, by);
    if (!hold) throw new HttpError(409, "hold not found or no longer active", { reason: "not_active" });
    return { hold };
  });

  // The letter types an office's orchestrator reads by code. PUT replaces the office's list; a letter of one of
  // these types posted to an agent of that office without its fields is refused to the sender.
  server.route("GET", "/api/agents/flows/:flow_id/letter-schemas", ({ params: { flow_id } }) => ({
    schemas: service.letterSchemas.list(flow_id),
  }));

  server.route<{ schemas?: unknown }>("PUT", "/api/agents/flows/:flow_id/letter-schemas", ({ params: { flow_id }, body }) => {
    let schemas;
    try { schemas = parseLetterSchemas(body?.schemas); } catch (err) { throw new HttpError(400, err instanceof Error ? err.message : String(err)); }
    service.letterSchemas.replace(flow_id, schemas);
    return { schemas };
  });

  // An office's host process (its own service on the host) files a question for one of its agents:
  // the answer reaches that agent like any other.
  server.route<{
    from_agent_slug: string; question: string; context?: string; options: QuestionOption[]; for_operator?: boolean;
    subject_key?: string; category?: string; subject_state?: string;
  }>(
    "POST", "/api/agents/questions", ({ body }) => {
      const agent = body?.from_agent_slug ? service.getAgentBySlug(body.from_agent_slug) : undefined;
      if (!agent) throw new HttpError(404, "agent not found");
      const question = String(body.question ?? "").trim();
      const options = (Array.isArray(body.options) ? body.options : [])
        .map((o) => {
          const label = String(o?.label ?? "").trim();
          const url = typeof o?.url === "string" && /^https?:\/\//i.test(o.url.trim()) ? o.url.trim() : undefined;
          return label ? { label, ...(url ? { url } : {}), ...(o?.task ? { task: true } : {}) } : null;
        })
        .filter((x): x is QuestionOption => x !== null);
      if (!question || options.length < 2 || options.length > 4) throw new HttpError(400, "question and 2-4 options required");
      // The same question still open in the office is not filed twice: the caller gets the open one's id.
      // Exact text only — a host process words its questions from code, so a reworded one is a different question.
      const open = service.findOpenQuestionByText(agent.flow_id ?? "", question);
      if (open) return { id: open.id, status: open.status, duplicate_of: open.id };
      return service.createQuestion({ from_agent_id: agent.id, flow_id: agent.flow_id ?? "", question,
        context: String(body.context ?? ""), options, for_operator: body.for_operator !== false,
        subject_key: typeof body.subject_key === "string" ? body.subject_key : undefined,
        category: typeof body.category === "string" ? body.category : undefined,
        subject_state: typeof body.subject_state === "string" ? body.subject_state : undefined });
    },
  );

  // A second opinion the operator can take as a fifth option. Answers nothing.
  // POST starts the investigator (or joins the one already running); GET reads
  // where it is. The card follows the run's steps over the agents.flow socket.
  server.route("POST", "/api/agents/questions/:id/opinion", ({ params: { id } }) => {
    if (!investigator) throw new HttpError(503, "The investigator is not wired (no event bus)", { reason: "unavailable" });
    if (!service.getQuestion(id)) throw new HttpError(404, "Question not found");
    try {
      return { state: investigator.start(id) };
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      throw new HttpError(502, detail, { error: detail, reason: "unavailable", detail });
    }
  });

  server.route("GET", "/api/agents/questions/:id/opinion", ({ params: { id } }) => {
    const state = investigator?.state(id);
    if (!state) throw new HttpError(404, "Question not found");
    return { state };
  });

  // A letter to an office's lead from the operator's inbox (a task handed to an office). Signed by the chief.
  server.route<{ subject?: unknown; body?: unknown; project_id?: unknown; request_id?: unknown }>("POST", "/api/agents/flows/:id/handoff", ({ params: { id }, body }) => {
    const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
    const text = typeof body?.body === "string" ? body.body.trim() : "";
    if (!subject || !text) throw new HttpError(400, "subject and body are required");
    const requestId = body?.request_id;
    if (requestId !== undefined && (typeof requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId))) {
      throw new HttpError(400, "Invalid request_id");
    }
    const r = service.postToOffice(id, {
      request_id: requestId,
      agent_id: "", subject: subject.slice(0, 300), body: text.slice(0, 20_000),
      project_id: typeof body?.project_id === "string" && body.project_id ? body.project_id : null,
    });
    if (!r.ok) throw new HttpError(/not found/i.test(r.error ?? "") ? 404 : 409, r.error ?? "The letter did not go out");
    return { success: true, to_agent_id: r.to_agent_id };
  });

  // ── Environment facts and decision policies (decisions-service.ts, env-facts-service.ts) ──
  // An office's host process reports and closes environment problems too.
  server.route("GET", "/api/agents/env-facts", ({ query }) => {
    const flow = query.get("flow_id") ?? undefined;
    const open = service.envFacts.listOpen(flow).map((f) => ({ ...f, waiting: service.envFacts.blocks(f.id).length }));
    return { open, history: flow ? service.envFacts.history(flow, clampLimit(query.get("limit"))) : [] };
  });
  server.route<{ flow_id?: string; key?: string; description?: string; agent_slug?: string; subject_key?: string }>(
    "POST", "/api/agents/env-facts", ({ req, body }) => {
      const flow = String(body?.flow_id ?? "").trim();
      const key = String(body?.key ?? "").trim();
      if (!flow || !key) throw new HttpError(400, "flow_id and key are required");
      const agent = body.agent_slug ? service.getAgentBySlug(body.agent_slug) : undefined;
      const src = answerSourceOf(req.headers, body);
      const r = service.envFacts.report({
        flow_id: flow, key, description: body.description, by: src.actor ?? src.via,
        blocked: agent ? { agent_id: agent.id, subject_key: body.subject_key } : undefined,
      });
      return { fact: r.fact, opened: r.opened, waiting: r.blocked };
    },
  );
  server.route<{ flow_id?: string; note?: string }>("POST", "/api/agents/env-facts/:key/close", ({ req, params: { key }, body }) => {
    const flow = String(body?.flow_id ?? "").trim();
    if (!flow) throw new HttpError(400, "flow_id is required");
    const src = answerSourceOf(req.headers, body);
    const r = service.closeEnvFact({ flow_id: flow, key, by: src.actor ?? src.via, note: body?.note });
    if (!r.closed) throw new HttpError(404, `Nothing open under ${key}`);
    return { fact: r.fact, woken: r.woken };
  });
  server.route("GET", "/api/agents/decisions/:flow", ({ params: { flow } }) => ({
    categories: service.decisions.categories(flow).map((c) => ({
      ...c, policy: service.decisions.policy(flow, c.category), ...service.decisions.precision(flow, c.category),
    })),
  }));
  server.route<{ mode?: string; min_precision?: number; min_samples?: number }>(
    "PUT", "/api/agents/decisions/:flow/:category", ({ params: { flow, category }, body }) => {
      try {
        return {
          policy: service.decisions.setPolicy(flow, normalizeCategory(category), {
            ...(body?.mode ? { mode: body.mode as "off" | "suggest" | "auto" } : {}),
            ...(typeof body?.min_precision === "number" ? { min_precision: body.min_precision } : {}),
            ...(typeof body?.min_samples === "number" ? { min_samples: body.min_samples } : {}),
          }),
        };
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    },
  );

  server.route("POST", "/api/agents/questions/:id/dismiss", ({ req, params: { id }, body }) => {
    const r = resolveHumanChoice(service, executor, events, id, { kind: "dismiss" }, answerSourceOf(req.headers, body));
    if (!r.ok) throw new HttpError(404, "Question not found or already handled");
    return { success: true };
  });

  // ── Conversations (chats, meetings, debates) ─────────────────

  // GET /api/agents/conversations — list recent conversations
  //   query params: agent_id, kind (chat|meeting|debate), status (open|closed), limit
  // GET /api/agents/learnings/:id/impact — did this lesson help? The runs that
  // carried it against the same agents' runs without it (one graph traversal),
  // and its confidence history (SQLite). The graph part is null without one.
  server.route("GET", "/api/agents/learnings/:id/impact", async ({ params: { id } }) => {
    const graph = service.getExperienceGraph();
    let impact = null;
    try {
      impact = graph?.available ? await graph.learningImpact(id) : null;
    } catch (err) {
      log.debug(`Learning impact failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { impact, history: service.getConfidenceHistory(id) };
  });

  // GET /api/agents/learnings/library?flow= — every agent's lessons (one office
  // or all) with how often runs carried them (graph), and how each one's
  // confidence moved over time (SQLite), for the library and its time slider.
  server.route("GET", "/api/agents/learnings/library", async ({ query }) => {
    const graph = service.getExperienceGraph();
    const flow = query.get("flow") ?? "";
    let lib = null;
    try {
      lib = graph?.available ? await graph.learningLibrary(flow) : null;
    } catch (err) {
      log.debug(`Learning library failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!lib) return { agents: [], timelines: {}, query_ms: null, cypher: "", graph: false };
    const ids = lib.agents.flatMap((a) => a.books.map((b) => b.id));
    return { ...lib, timelines: service.getConfidenceTimelines(ids), graph: true };
  });

  // GET /api/agents/learnings/overview?flow=&weeks= — the whole picture of what
  // the agents learned, on one screen: every lesson (graph) with its confidence
  // timeline (SQLite), who taught whom (graph), and the office's work week by
  // week — runs, completed, the grader's mean score — to set the knowledge
  // against. The graph parts are empty without one; the quality series is not.
  server.route("GET", "/api/agents/learnings/overview", async ({ query }) => {
    const graph = service.getExperienceGraph();
    const flow = query.get("flow") ?? "";
    const weeks = Math.min(52, Math.max(4, Number(query.get("weeks")) || 16));
    const since = new Date(Date.now() - weeks * 7 * 86_400_000).toISOString();
    // The two graph reads are independent: run them side by side.
    const [lib, teaching] = graph?.available
      ? await Promise.all([
          graph.learningLibrary(flow).catch((err) => {
            log.debug(`Learning overview (library) failed: ${err instanceof Error ? err.message : String(err)}`);
            return null;
          }),
          graph.learningTeaching(flow).catch((err) => {
            log.debug(`Learning overview (teaching) failed: ${err instanceof Error ? err.message : String(err)}`);
            return null;
          }),
        ])
      : [null, null];
    const ids = lib ? lib.agents.flatMap((a) => a.books.map((b) => b.id)) : [];
    return {
      graph: !!lib,
      agents: lib?.agents ?? [],
      timelines: service.getConfidenceTimelines(ids),
      teaching: teaching?.pairs ?? [],
      quality: qualityByWeek(service.getDb(), flow, since),
      since,
      query_ms: { library: lib?.query_ms ?? null, teaching: teaching?.query_ms ?? null },
      cypher: { library: lib?.cypher ?? "", teaching: teaching?.cypher ?? "" },
    };
  });

  // GET /api/agents/learnings/constellation — every lesson as a star placed by
  // meaning: Relate compares them pairwise by embedding, Kernl projects and groups.
  server.route("GET", "/api/agents/learnings/constellation", async () => {
    const graph = service.getExperienceGraph();
    if (!graph?.available) return { stars: [], links: [], groups: [], query_ms: null, pairs: 0, cypher: "", graph: false };
    try {
      const c = await graph.learningConstellation();
      return c ? { ...c, graph: true } : { stars: [], links: [], groups: [], query_ms: null, pairs: 0, cypher: "", graph: false };
    } catch (err) {
      log.debug(`Constellation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { stars: [], links: [], groups: [], query_ms: null, pairs: 0, cypher: "", graph: true };
    }
  });

  // GET /api/agents/learnings/:id/lineage — where a lesson came from and what
  // came out of it: one quantified-path traversal on the experience graph.
  server.route("GET", "/api/agents/learnings/:id/lineage", async ({ params: { id } }) => {
    const graph = service.getExperienceGraph();
    if (!graph?.available) return { lineage: null, graph: false };
    try {
      return { lineage: await graph.learningLineage(id), graph: true };
    } catch (err) {
      log.debug(`Learning lineage failed: ${err instanceof Error ? err.message : String(err)}`);
      return { lineage: null, graph: true };
    }
  });

  server.route("GET", "/api/agents/conversations", ({ query }) => {
    const conversations = service.listConversations({
      agent_id: query.get("agent_id") || undefined,
      kind: (query.get("kind") as ConversationKind | null) || undefined,
      status: (query.get("status") as ConversationStatus | null) || undefined,
      limit: clampLimit(query.get("limit")),
    });
    return { conversations, total: conversations.length };
  });

  // GET /api/agents/conversations/:id — full transcript
  server.route("GET", "/api/agents/conversations/:id", ({ params: { id } }) => {
    const conversation = service.getConversation(id);
    if (!conversation) throw new HttpError(404, "Conversation not found");
    const messages = service.listMessages(id, { limit: 500 });
    const participants = service.parseParticipants(conversation)
      .map(pid => {
        const a = service.getAgent(pid);
        return a ? { id: a.id, name: a.name, flow_id: a.flow_id } : { id: pid, name: pid, flow_id: "" };
      });
    return { conversation, messages, participants };
  });

  // POST /api/agents/conversations/:id/archive — soft-hide a single
  // conversation. Used by the meeting history "✕" button to dismiss read
  // meetings so they stop reappearing on hydrate.
  server.route("POST", "/api/agents/conversations/:id/archive", ({ params: { id } }) => {
    if (!service.archiveConversation(id)) throw new HttpError(404, "Conversation not found");
    return { archived: true, id };
  });

  // POST /api/agents/conversations/archive-all-closed — bulk dismiss every
  // closed (and not-yet-archived) conversation. Optional ?kind= filter.
  server.route("POST", "/api/agents/conversations/archive-all-closed", ({ query }) => ({
    archived: service.archiveClosedConversations({
      kind: (query.get("kind") as ConversationKind | null) || undefined,
    }),
  }));

  // GET /api/agents/debates — debates only (convenience over /conversations?kind=debate)
  server.route("GET", "/api/agents/debates", ({ query }) => {
    const debates = service.listConversations({
      kind: "debate",
      status: (query.get("status") as ConversationStatus | null) || undefined,
      limit: clampLimit(query.get("limit")),
    });
    return { debates, total: debates.length };
  });

  // ── Flow endpoints ──────────────────────────────

  // PUT /api/agents/flows/:id — update a flow. The service rejects bad input
  // with an "Invalid …" error, which is the caller's fault, so a 400.
  server.route<Parameters<AgentService["updateFlow"]>[1]>(
    "PUT", "/api/agents/flows/:id", ({ params: { id }, body }) => {
      let flow;
      try {
        flow = service.updateFlow(id, body);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new HttpError(message.startsWith("Invalid") ? 400 : 500, message);
      }
      if (!flow) throw new HttpError(404, "Flow not found");
      return { success: true, flow };
    },
  );

  // ── Rank endpoints ──────────────────────────────

  // GET /api/agents/ranks — list ranks (ordered by level asc)
  server.route("GET", "/api/agents/ranks", () => ({ ranks: service.listRanks() }));

  // POST /api/agents/ranks — create a rank
  server.route<{ name: string; level: number; insignia?: string; color?: string; description?: string }>(
    "POST", "/api/agents/ranks", ({ body }) => {
      if (!body.name?.trim()) throw new HttpError(400, "name is required");
      if (typeof body.level !== "number") throw new HttpError(400, "level (number) is required");
      const rank = service.createRank({
        name: body.name.trim(),
        level: body.level,
        insignia: body.insignia,
        color: body.color,
        description: body.description,
      });
      return { success: true, rank };
    },
  );

  // PUT /api/agents/ranks/:id — update a rank
  server.route<{ name?: string; level?: number; insignia?: string; color?: string; description?: string }>(
    "PUT", "/api/agents/ranks/:id", ({ params: { id }, body }) => {
      const rank = service.updateRank(id, body);
      if (!rank) throw new HttpError(404, "Rank not found");
      return { success: true, rank };
    },
  );

  // DELETE /api/agents/ranks/:id — soft-delete + unassign agents
  server.route("DELETE", "/api/agents/ranks/:id", ({ params: { id } }) => {
    if (!service.deleteRank(id)) throw new HttpError(404, "Rank not found");
    return { success: true };
  });

  // POST /api/agents/:id/model-chain — set the agent's fallback model chain
  //
  // Special case: when the primary slot is `claude_code`, the agent switches to
  // executor del SDK (Anthropic-only, sin fallback). El model chain se borra
  // and store the chosen model in `agents.model`. To go back to the native
  // engine, just pick any other provider as the primary.
  server.route<{ chain: Array<{ provider: string; model: string }> }>(
    "POST", "/api/agents/:id/model-chain", ({ params: { id }, body }) => {
      if (!Array.isArray(body.chain)) throw new HttpError(400, "chain must be an array");
      const clean = body.chain
        .filter(e => e && typeof e === "object")
        .map(e => ({ provider: String(e.provider ?? ""), model: String(e.model ?? "") }))
        .filter(e => e.provider || e.model);

      if (clean.length > 0 && clean[0].provider === "claude_code") {
        // SDK engine: persist the model + clear the chain + mark the executor.
        const model = clean[0].model || "claude-opus-4-6";
        if (!service.setExecutorType(id, "claude_code")) throw new HttpError(404, "Agent not found");
        service.updateAgent(id, { model, provider: "claude" });
        service.setModelChain(id, []);
        return { success: true, executor_type: "claude_code", model, chain: [] };
      }

      // Native engine — revert it if the agent was on claude_code.
      service.setExecutorType(id, "native");
      if (!service.setModelChain(id, clean)) throw new HttpError(404, "Agent not found");
      return { success: true, executor_type: "native", chain: clean };
    },
  );

  // POST /api/agents/:id/executor-type — switch engine: 'native' or 'claude_code'
  server.route<{ executor_type: "native" | "claude_code" }>(
    "POST", "/api/agents/:id/executor-type", ({ params: { id }, body }) => {
      if (body.executor_type !== "native" && body.executor_type !== "claude_code") {
        throw new HttpError(400, "executor_type must be 'native' or 'claude_code'");
      }
      if (!service.setExecutorType(id, body.executor_type)) throw new HttpError(404, "Agent not found");
      return { success: true, executor_type: body.executor_type };
    },
  );

  // POST /api/agents/:id/rank — assign (or clear) an agent's rank
  // A missing rank_id clears the rank, so an empty body must not reach it:
  // only an explicit `{}` / `{ "rank_id": "" }` clears it.
  server.route<{ rank_id: string }>("POST", "/api/agents/:id/rank", ({ params: { id }, body }) => {
    if (!service.assignRankToAgent(id, body.rank_id ?? "")) throw new HttpError(404, "Agent not found or rank_id invalid");
    return { success: true };
  }, { requireBody: true });

  // POST /api/agents/:id/preview-prompt — dry-run of the prompt build. Assembles
  // the blocks the executor would inject for a hypothetical goal (directory,
  // learnings, memory, similar past runs) SIN invocar al LLM. Soporta force_mode
  // so you can A/B lexical vs semantic from the dashboard without spending tokens.
  // Side effects: none. Creates NO run, marks NO inbox as read, emits NO events.
  server.route<{
    goal?: string;
    force_mode?: "auto" | "semantic" | "lexical";
    memory_pool?: number;
    memory_limit?: number;
    learnings_limit?: number;
    similar_runs_limit?: number;
  }>("POST", "/api/agents/:id/preview-prompt", async ({ params: { id }, body }) => {
    const agent = requireAgent(id);

    const resolvedTemplate = agent.goal_template
      ? resolveGoal(agent.goal_template, {}).trim()
      : "";
    const goal = (body.goal || resolvedTemplate || `Execute the agent: ${agent.name}`).trim();
    if (!goal) throw new HttpError(400, "goal required (and goal_template empty)");

    const memPool = Math.min(500, Math.max(10, body.memory_pool ?? 100));
    const memLimit = Math.min(memPool, Math.max(1, body.memory_limit ?? 50));
    const learnLimit = Math.min(50, Math.max(1, body.learnings_limit ?? 15));
    const similarLimit = Math.min(20, Math.max(1, body.similar_runs_limit ?? 3));

    const mode: "auto" | "semantic" | "lexical" = body.force_mode ?? "auto";
    const embedClient = service.getEmbeddingsClient();
    const wantSemantic = mode === "semantic" || (mode === "auto" && !!embedClient);

    // Embed the goal once (semantic mode); on failure transparently fall back.
    let goalVector: number[] | null = null;
    let embedMs = 0;
    let embedError: string | null = null;
    if (wantSemantic) {
      if (!embedClient) {
        embedError = "embeddings client not wired";
      } else {
        const t0 = Date.now();
        try {
          const [vec] = await embedClient.embed([goal]);
          goalVector = vec ?? null;
          embedMs = Date.now() - t0;
        } catch (err) {
          embedError = err instanceof Error ? err.message : String(err);
        }
      }
    }
    const effectiveMode: "semantic" | "lexical" = goalVector ? "semantic" : "lexical";

    const directory = service.buildDirectoryBlock(agent.id);
    const hierarchy = service.buildHierarchyBlock(agent.id);

    const learnings = goalVector
      ? service.getRelevantLearningsByEmbedding(agent.id, goal, goalVector, learnLimit)
      : service.getRelevantLearnings(agent.id, goal, learnLimit);
    const memory = goalVector
      ? service.getRelevantMemoryByEmbedding(agent.id, goal, goalVector, memLimit, memPool)
      : service.getRelevantMemory(agent.id, goal, memLimit, memPool);
    const similar = goalVector
      ? service.findSimilarPastRunsByEmbedding(agent.id, goal, goalVector, similarLimit)
      : service.findSimilarPastRuns(agent.id, goal, similarLimit);

    const inbox = service.getUnreadInbox(agent.id).map(m => ({
      from_agent_name: service.getAgent(m.from_agent_id)?.name ?? m.from_agent_id,
      subject: m.subject,
      body: m.body,
      created_at: m.created_at,
    }));

    return {
      agent: { id: agent.id, name: agent.name, role: agent.role, flow_id: agent.flow_id },
      goal,
      mode: effectiveMode,
      requested_mode: mode,
      embeddings: embedClient
        ? { provider: embedClient.provider, model: embedClient.model, dim: embedClient.dim, embed_ms: embedMs, error: embedError }
        : { provider: null, model: null, dim: null, embed_ms: 0, error: embedError ?? "no embeddings client" },
      blocks: {
        directory,
        hierarchy,
        learnings: learnings.map(l => ({
          id: l.id, type: l.type, content: l.content, confidence: l.confidence,
        })),
        memory: memory.map(m => ({
          role: m.role, content: m.content, created_at: m.created_at,
        })),
        similar_runs: similar.map(r => ({
          id: r.id, status: r.status, goal: r.goal,
          result_preview: (r.result || r.error || "").slice(0, 300),
        })),
        inbox,
      },
      counts: {
        learnings: learnings.length,
        memory: memory.length,
        similar_runs: similar.length,
        inbox: inbox.length,
      },
    };
  });

  // GET /api/agents/runs/active — runs currently in flight (to re-hydrate
  // la vista 3D al F5). Devuelve lista mínima: id, agent_id, agent_name,
  // started_at. Returns no steps and no results — just who is working: with its office (name, colour), how many
  // steps so far and what it is on right now (the header's «agents at work» list).
  server.route("GET", "/api/agents/runs/active", () => ({
    runs: service.listRuns({ status: "running", limit: 100 }).map((r) => {
      const agent = service.getAgent(r.agent_id);
      const flow = agent?.flow_id ? service.getFlow(agent.flow_id) : undefined;
      return {
        id: r.id,
        agent_id: r.agent_id,
        agent_name: agent?.name ?? "Unknown",
        goal: r.goal,
        started_at: r.started_at,
        trigger_type: r.trigger_type,
        flow_id: agent?.flow_id ?? "",
        office: flow?.name ?? "",
        color: flow?.color ?? "",
        steps: r.steps_count ?? 0,
        focus: runFocus(service.getRecentSteps(r.id, 4)),
      };
    }),
  }));

  // GET /api/agents/:id/runs — list runs for an agent with steps
  server.route("GET", "/api/agents/:id/runs", ({ params: { id } }) => ({
    runs: service.listRuns({ agent_id: id, limit: 20 }).map(r => ({ ...r, steps: service.getSteps(r.id) })),
  }));

  // GET /api/agents/:id/memory — get conversation memory for an agent.
  // Each entry: { role, content, created_at, attachments: AttachmentMeta[] }
  // (attachments that no longer exist are left out).
  // `project` (id or slug) reads that project's thread; omitted, the thread
  // that belongs to no project — memory is kept apart per project.
  const memoryProject = (ref: unknown): string | null => {
    if (typeof ref !== "string" || !ref) return null;
    const id = service.getProjectGate()?.resolve(ref) ?? null;
    if (!id) throw new HttpError(400, `Unknown project "${ref}"`);
    return id;
  };
  server.route("GET", "/api/agents/:id/memory", ({ params: { id }, query }) => {
    const attachments = getAttachmentService();
    const projectId = memoryProject(query.get("project"));
    return {
      memory: service.getMemory(id, Math.min(parseInt(query.get("limit") ?? "50", 10), 200), projectId).map((m) => ({
        ...m,
        attachments: m.attachments.length && attachments
          ? attachments.getRecords(m.attachments).map((r) => attachments.toMeta(r))
          : [],
      })),
    };
  });

  // POST /api/agents/:id/memory — add a manual memory entry (for chat persistence).
  // `attachment_ids` are bound (400 on a bad one) and kept with the entry.
  server.route<{ role: string; content: string; attachment_ids?: unknown; project?: unknown }>("POST", "/api/agents/:id/memory", ({ params: { id }, body }) => {
    const attachmentIds = bindAttachmentIdsArg(body.attachment_ids).map((r) => r.id);
    if (!body.content && attachmentIds.length === 0) throw new HttpError(400, "content required");
    const projectId = memoryProject(body.project);
    service.addMemory(id, (body.role as "user" | "assistant") ?? "user", body.content ?? "", "", projectId, attachmentIds);
    return { ok: true };
  });

  // GET /api/agents/:id/skill-suggestions — which skills would suit this
  // agent, scored live, across installed extensions AND subscribed catalogue
  // repos. Same maths as the daily suggester cron; this is the path the
  // drawer's SKILLS tab calls, so the ranking reaches the agent it is about
  // instead of a note nobody reads. A skill not yet installed is included
  // flagged `installed: false` — that is what turns a recommendation into an
  // installer.
  // Meaning-based scores for the route below; built once, cached in SQLite.
  const skillVectors = new SkillVectorIndex(service.getDb(), () => service.getEmbeddingsClient());

  server.route("GET", "/api/agents/:id/skill-suggestions", async ({ params: { id }, query }) => {
    const agent = requireAgent(id, "agent not found");

    const minScore = Number(query.get("min_score") ?? "1") || 0;
    // Clamp into [0, 50]; fall back to 8 only when the param is absent or
    // genuinely not a number. `top_n=0` must return zero results, not the
    // default — and a negative value must not reach Array.slice(0, -n),
    // which truncates from the end instead of erroring.
    const topNRaw = query.get("top_n");
    const topNParsed = topNRaw === null ? NaN : Number(topNRaw);
    const topN = Number.isFinite(topNParsed) ? Math.min(Math.max(topNParsed, 0), 50) : 8;

    const rows = service.listInstalledSkillRows();
    const installedSlugs = new Set(rows.map((r) => r.slug));

    const candidates: Array<{ slug: string; name: string; text: string; installed: boolean }> =
      rows.map((r) => ({
        slug: r.slug,
        name: r.name,
        text: skillRowText(r),
        installed: true,
      }));

    // The catalogue can never take down the tab: a dead repo, no network,
    // or a slow provider degrades to "installed skills only", logged as a
    // warning — never a 500.
    if (catalogSkills) {
      try {
        for (const c of await catalogSkills()) {
          if (installedSlugs.has(c.slug)) continue; // the installed row wins
          candidates.push({ slug: c.slug, name: c.name, text: c.text, installed: false });
        }
      } catch (e) {
        log.warn(`skill-suggestions: catalogue source failed — ${String(e)}`);
      }
    }

    if (candidates.length === 0) return { suggestions: [] };

    const attached = agentSkills(agent);
    const agentText = agentRowText({
      name: agent.name,
      description: agent.description ?? "",
      system_prompt: agent.system_prompt ?? "",
      flow_name: null,
    });

    // Never fatal: no embeddings client, a dead provider or a catalogue
    // still being embedded all degrade to the keyword ranking.
    let semantic: SemanticScores = { state: "off", scores: new Map() };
    try {
      semantic = await skillVectors.score({ id: agent.id, text: agentText }, candidates);
    } catch (e) {
      log.warn(`skill-suggestions: semantic scoring failed — ${String(e)}`);
    }

    const ranked = rankSkillsForAgent(
      { text: agentText, attached: new Set(attached.map(String)) },
      candidates.map((c) => ({ slug: c.slug, text: c.text })),
      {
        minScore,
        topN,
        agentCorpus: service.listAgents({}).map((a) =>
          agentRowText({
            name: a.name,
            description: a.description ?? "",
            system_prompt: a.system_prompt ?? "",
            flow_name: null,
          }),
        ),
        semantic: semantic.state === "on" ? semantic.scores : undefined,
      },
    );

    const byslug = new Map(candidates.map((c) => [c.slug, c]));
    return {
      semantic: semantic.state,
      suggestions: ranked.map((m) => {
        const c = byslug.get(m.slug);
        return {
          slug: m.slug,
          name: c?.name ?? m.slug,
          score: Number(m.score.toFixed(2)),
          matches: m.matches,
          installed: c?.installed ?? false,
        };
      }),
    };
  });

  // ── Export endpoints (for marketplace) ─────────────

  const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const exportAgentDef = (agent: ReturnType<typeof requireAgent>) => ({
    system_prompt: agent.system_prompt,
    goal_template: agent.goal_template,
    allowed_tools: agentAllowedTools(agent),
    denied_tools: agentDeniedTools(agent),
    provider: agent.provider,
    model: agent.model,
    max_iterations: agent.max_iterations,
    timeout_ms: agent.timeout_ms,
    variables: agentVariables(agent),
  });

  // GET /api/agents/:id/export — export agent as marketplace package JSON
  server.route("GET", "/api/agents/:id/export", ({ params: { id } }) => {
    const agent = requireAgent(id);
    return {
      $schema: "kernl://marketplace/agent/v1",
      slug: slugOf(agent.name),
      name: agent.name,
      version: "1.0.0",
      description: agent.description,
      author: "Kernl",
      icon: "🤖",
      category: "agent",
      tags: ["agent"],
      agent: exportAgentDef(agent),
      learnings: service.getLearnings(id).map(l => ({
        type: l.type,
        content: l.content,
        confidence: l.confidence,
      })),
      triggers: service.listEventTriggers(id).map(t => ({
        event_name: t.event_name,
        filter: JSON.parse(t.filter),
        cooldown_ms: t.cooldown_ms,
      })),
    };
  });

  // GET /api/agents/flows/:id/export — export flow as marketplace package JSON
  server.route("GET", "/api/agents/flows/:id/export", ({ params: { id } }) => {
    const flow = service.getFlow(id);
    if (!flow) throw new HttpError(404, "Flow not found");

    const agents = service.listAgents({ active: true }).filter(a => a.flow_id === id);
    const chains = service.listChains().filter(
      c => agents.some(a => a.id === c.source_agent_id) && agents.some(a => a.id === c.target_agent_id),
    );

    // Build id → refId mapping
    const idToRef = new Map<string, string>();
    const agentDefs: Record<string, unknown> = {};
    agents.forEach((agent, i) => {
      const refId = `agent_${i}`;
      idToRef.set(agent.id, refId);
      agentDefs[refId] = { name: agent.name, description: agent.description, ...exportAgentDef(agent) };
    });

    return {
      $schema: "kernl://marketplace/flow/v1",
      slug: slugOf(flow.name),
      name: flow.name,
      version: "1.0.0",
      description: flow.description,
      author: "Kernl",
      icon: "⬡",
      category: "flow",
      tags: ["flow"],
      flow: {
        name: flow.name,
        description: flow.description,
        color: flow.color,
      },
      agents: agentDefs,
      chains: chains.map(c => ({
        source_ref: idToRef.get(c.source_agent_id) ?? c.source_agent_id,
        target_ref: idToRef.get(c.target_agent_id) ?? c.target_agent_id,
        label: c.label,
        condition: JSON.parse(c.condition),
        pass_result: c.pass_result === 1,
        delay_ms: c.delay_ms,
      })),
    };
  });

  registerPromptVersionRoutes(server, service, optimizer);
  registerWorkspaceEvolutionRoutes(server, service, executor, events, workspaceEvolver);
  registerMarketplaceRoutes(server, service, events);
  registerOfficeRoutes(server, { defaultLanguage: designerLang, officeSources });
  registerWorkspaceFileRoutes(server, service, wsService);
  registerClaudeConfigRoutes(server);
  registerPrivateAssetRoutes(server);

  log.info("Agent routes registered (/api/agents/*) + Claude host config (/api/claude-config) + private workspace");
}
