import type { SqliteDb } from "../../core/db/sqlite.js";
import type { EventBus } from "../../core/event-bus.js";
import type { KernelConfig, KernelLanguage } from "../../core/config.js";
import type { ProjectGateLike, SchedulePrecheck } from "./advanced-types.js";
import { findDuplicateQuestion, DUPLICATE_WINDOW_DAYS, type QuestionJudge } from "./question-dedupe.js";
import { newId, isoNow } from "../../core/helpers.js";
import { buildPatch, type PatchColumn } from "../../sdk/query-helpers.js";
import { agentModelChain } from "./agent-fields.js";
import { log } from "../../core/logger.js";
import { assertMayCreateAgentIn } from "../../core/scope.js";
import { readEditionMode, type EditionMode } from "../../core/edition.js";
import type {
  Agent,
  AgentFlow,
  AgentRank,
  AgentRun,
  EventTrigger,
  AgentSchedule,
  AgentChain,
  AgentOfficeInboxMessage,
  ModelChainEntry,
  AgentConversation,
  AgentMessage,
  AgentMessageRole,
} from "./types.js";
import { AgentChainsService } from "./services/chains-service.js";
import { AgentEventLogService } from "./services/event-log-service.js";
import { AgentEvolutionService } from "./services/evolution-service.js";
import { AgentTriggersService } from "./services/triggers-service.js";
import { AgentSchedulesService } from "./services/schedules-service.js";
import { AgentPromptVersionsService } from "./services/prompt-versions-service.js";
import { AgentSubscriptionsService } from "./services/subscriptions-service.js";
import { AgentConversationsService } from "./services/conversations-service.js";
import { AgentMemoryService } from "./services/memory-service.js";
import type { AgentExperienceGraph } from "./services/experience-graph.js";
import { AgentFlowsService } from "./services/flows-service.js";
import { AgentRanksService } from "./services/ranks-service.js";
import { AgentRunsService } from "./services/runs-service.js";
import { AgentFeedbackService } from "./services/feedback-service.js";
import { OfficeTeamError, DISTRIBUTE_CHAIN_LABEL, TOP_RANK_IDS_SQL } from "./office-team.js";
import { protectedReason, ProtectedAgentError } from "./protected-agents.js";
import { CLAUDE_ACCESS_WAITING, CLAUDE_LIMIT_WAITING, isClaudeSessionDead, isClaudeUnreachable } from "../../sdk/claude-access.js";
import { listAgentsBusy } from "../../sdk/agent-busy.js";
import { DecisionService, type Suggestion } from "./services/decisions-service.js";
import { EnvFactsService, type EnvFact } from "./services/env-facts-service.js";
import { SubjectHoldsService, type HoldKind, type SubjectHold } from "./services/subject-holds-service.js";
import { QuestionTexts } from "./services/question-texts.js";
import { llm } from "../../core/llm/client.js";
import { LetterSchemasService, letterProblem } from "./letter-schemas.js";
import type { DecisionGraph } from "./services/decision-graph.js";
import { subjectKeyOf } from "./subject-key.js";

export type QuestionStatus = "triage" | "pending" | "owed" | "answered" | "dismissed";
/** task: picking it leaves the operator a task — the question goes to 'owed', not 'answered'. */
export type QuestionOption = { label: string; value?: string; url?: string; task?: boolean };

/** The operator's own "I'll take it" button, in every language the panel speaks. */
const TAKE_LABELS = new Set(["lo veo yo", "i'll handle it", "ik pak het op"]);

/**
 * An option an asker named like the operator's "I'll take it" is that: the operator takes the question on and the
 * asker keeps waiting. Stored as a plain option it was an answer instead, so the asker received the words "Lo veo yo"
 * and acted on them (an office ticket started another round with them), and the panel drew a second take button.
 */
export function asTakeOption(o: QuestionOption): QuestionOption {
  return !o.task && TAKE_LABELS.has(o.label.trim().toLowerCase()) ? { ...o, task: true } : o;
}
/** The investigator's second opinion: '' none asked, running, ready, failed. */
export type OpinionStatus = "" | "running" | "ready" | "failed";
export interface AgentQuestion {
  id: string; from_agent_id: string; flow_id: string; meeting_id: string; run_id: string;
  question: string; context: string; options: QuestionOption[];
  status: QuestionStatus; selected_option: string; selected_index: number;
  answered_note: string; answered_at: string | null;
  /** rule: answered by a precedent, under the office's decision policy (decisions-service.ts). */
  answered_by: "" | "chief" | "human" | "rule"; chief_note: string; triage_started_at: string | null;
  created_at: string;
  opinion_status: OpinionStatus; opinion_run_id: string;
  /** The parsed QuestionOpinion as stored (question-opinion.ts), or null. */
  opinion: Record<string, unknown> | null;
  /** When failed: "no_answer" | "unavailable", then ": " and the detail. */
  opinion_error: string; opinion_at: string | null;
  owed_at: string | null; reminded_at: string | null; for_operator: boolean;
  /** What the question is about, e.g. `app#2653:a-b` (an issue and its part); '' when unknown. */
  subject_key: string;
  /** The asker's kind of question, e.g. `approve-mr`, `closer-blocked`; '' when not given. */
  category: string;
  /** Channel the answer (or the dismissal) came through, and who sent it — see AnswerSource. */
  answered_via: string;
  answered_actor: string;
  /** The state the subject's work item was in when this was asked (see setSubjectState); '' when unknown. */
  subject_state: string;
  /** Why it was dismissed on its own: the item moved on (e.g. "item app#42 moved from ready to merging"). */
  superseded_reason: string;
}

/** The subject a question names first — see subject-key.ts. */
export { subjectKeyOf } from "./subject-key.js";

/** A category is a short slug: lower case, digits and dashes. */
export function normalizeCategory(c: string | undefined): string {
  return (c ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/** Fallback for `config.agents.autoPauseThreshold` when no config is injected. */
const DEFAULT_AUTO_PAUSE_THRESHOLD = 3;

/** Stable topic so every auto-pause alert for the same pair lands in one thread. */
const AUTO_PAUSE_ALERT_TOPIC = "Agent auto-pause alerts";

/** The agent columns updateAgent may write, and how each field is stored. */
const AGENT_PATCH: Record<string, PatchColumn> = {
  name: "text",
  description: "text",
  system_prompt: "text",
  goal_template: "text",
  allowed_tools: "json",
  denied_tools: "json",
  provider: "text",
  model: "text",
  max_iterations: "text",
  timeout_ms: "text",
  active: "bool",
  max_tokens: "text",
  max_errors: "text",
  keep_full_tool_turns: "text",
  handoff_at_tokens: "text",
  variables: "json",
  show_on_dashboard: "bool",
  builtin_handler: "text",
  rank_id: "text",
  // An empty chain is stored as "" (not "[]"): "no chain, use the defaults".
  model_chain: { to: (chain: ModelChainEntry[]) => (chain.length > 0 ? JSON.stringify(chain) : "") },
  wake_on_inbox: "bool",
  progressive_discovery: "bool",
  skin_id: "text",
  under_revision: "bool",
  executor_type: "text",
  skills: { column: "skills_json", to: (slugs: string[]) => JSON.stringify(slugs) },
};

type OverviewRun = Pick<AgentRun, "id" | "agent_id" | "status" | "started_at" | "completed_at" | "result" | "error" | "project_id">;

/**
 * Methods AgentService serves straight from one of its sub-services: same
 * name, same signature, no logic of its own. They used to be written out one
 * by one (96 of them, each repeating its full parameter types); now the
 * table below binds them in the constructor, and the interface merged into
 * the class gives them their types from the sub-service itself. Every
 * existing `agentService.*` call site keeps working unchanged. A method with
 * logic of its own stays written out in the class.
 */
const DELEGATED = {
  memory: ["setEmbeddingsClient", "getEmbeddingsClient", "addLearning", "getLearnings", "addMemory", "getMemory", "clearMemory", "getRelevantMemory", "getRelevantMemoryByEmbedding", "findSimilarPastRuns", "findSimilarPastRunsByEmbedding", "getRelevantLearnings", "getRelevantLearningsByEmbedding", "updateLearningConfidence", "deactivateLearning", "getLearningsActiveAt", "reinforceLearningsForRun", "cleanupLowConfidenceLearnings", "recordInjectedLearnings", "getInjectedLearnings", "getConfidenceHistory", "getConfidenceTimelines"],
  flows: ["createFlow", "ensureOfficeHome", "resolveFlowHome", "getFlowWorkspace", "setFlowWorkspaceSpec", "prepareFlowWorkspace", "setFlowRepo", "listFlows", "getFlow", "updateFlow", "deleteFlow", "setFlowPaused", "isFlowPaused", "isAgentOfficePaused", "assignAgentToFlow", "syncLots"],
  ranks: ["createRank", "listRanks", "getRank", "getTopAgent", "updateRank", "deleteRank", "assignRankToAgent"],
  runs: ["updateRun", "getAdHocConnections", "createRun", "getRun", "listRuns", "cancelRun", "cleanupStaleRuns", "recoverStaleRuns", "addStep", "getSteps", "getRecentSteps", "getRunEvents", "saveCheckpoint", "getCheckpoint", "reopenRun", "markCheckpointResumed", "deleteCheckpoint", "getRunConditions", "setRunCondition"],
  triggers: ["addEventTrigger", "listEventTriggers", "getActiveEventTriggers", "removeEventTrigger", "updateTriggerLastFired"],
  schedules: ["addSchedule", "listSchedules", "getDueSchedules", "removeSchedule", "getSchedule", "updateSchedule", "updateScheduleNextRun", "setRunnableSchedulesActive"],
  feedback: ["getAgentStats", "addFeedback", "getFeedback", "getToolFailures", "getRecentToolsUsed"],
  conversations: ["getCounterStats", "createConversation", "getConversation", "findOrCreateChatConversation", "listConversations", "closeConversation", "archiveConversation", "archiveClosedConversations", "parseParticipants", "addParticipant", "postMessage", "getMessage", "listMessages", "getDebateCooldown", "recordDebateCooldown", "countRecentAutoDebates"],
  chains: ["addChain", "listChains", "getChainsBySource", "removeChain"],
  eventLog: ["logEvent", "getEventLog", "getEventLogCount", "clearEventLog"],
  promptVersions: ["snapshotPrompt", "activatePromptVersion", "listPromptVersions", "getPromptVersion", "getActivePromptVersion", "restorePromptVersion", "diffPromptVersions"],
  evolution: ["createEvolutionRun", "updateEvolutionRun", "listEvolutionRuns", "listEvolutionRunsByWorkspace", "getEvolutionRun"],
  subscriptions: ["subscribeAgentToConversation", "unsubscribeAgentFromConversation", "getSubscription", "listSubscriptionsForConversation", "listSubscriptionsForAgent", "markSubscriptionFired"],
} as const;

export interface AgentService extends
  Pick<AgentMemoryService, (typeof DELEGATED)["memory"][number]>,
  Pick<AgentFlowsService, (typeof DELEGATED)["flows"][number]>,
  Pick<AgentRanksService, (typeof DELEGATED)["ranks"][number]>,
  Pick<AgentRunsService, (typeof DELEGATED)["runs"][number]>,
  Pick<AgentTriggersService, (typeof DELEGATED)["triggers"][number]>,
  Pick<AgentSchedulesService, (typeof DELEGATED)["schedules"][number]>,
  Pick<AgentFeedbackService, (typeof DELEGATED)["feedback"][number]>,
  Pick<AgentConversationsService, (typeof DELEGATED)["conversations"][number]>,
  Pick<AgentChainsService, (typeof DELEGATED)["chains"][number]>,
  Pick<AgentEventLogService, (typeof DELEGATED)["eventLog"][number]>,
  Pick<AgentPromptVersionsService, (typeof DELEGATED)["promptVersions"][number]>,
  Pick<AgentEvolutionService, (typeof DELEGATED)["evolution"][number]>,
  Pick<AgentSubscriptionsService, (typeof DELEGATED)["subscriptions"][number]> {}

export class AgentService {
  /**
   * Per-aggregate services this class delegates to. Each owns its own tables;
   * the delegating methods below keep every existing `agentService.*` call
   * site working unchanged.
   */
  private readonly chains: AgentChainsService;
  private readonly eventLog: AgentEventLogService;
  private readonly evolution: AgentEvolutionService;
  private readonly triggers: AgentTriggersService;
  private readonly schedules: AgentSchedulesService;
  private readonly promptVersions: AgentPromptVersionsService;
  private readonly subscriptions: AgentSubscriptionsService;
  private readonly conversations: AgentConversationsService;
  private readonly memory: AgentMemoryService;
  private readonly flows: AgentFlowsService;
  private readonly ranks: AgentRanksService;
  private readonly runs: AgentRunsService;
  private readonly feedback: AgentFeedbackService;
  /** Projects seam (src/modules/projects) — null until bootstrap registers it. */
  private projectGate: ProjectGateLike | null = null;

  setProjectGate(gate: ProjectGateLike | null): void { this.projectGate = gate; }
  getProjectGate(): ProjectGateLike | null { return this.projectGate; }

  /** Shared experience graph (services/experience-graph.ts) — null until the agents module wires it. */
  private experienceGraph: AgentExperienceGraph | null = null;
  setExperienceGraph(graph: AgentExperienceGraph | null): void { this.experienceGraph = graph; }
  getExperienceGraph(): AgentExperienceGraph | null { return this.experienceGraph; }

  /**
   * The learnings blocks of a run's prompt, for an executor that builds its own (Claude Code): the agent's own, ranked
   * by the goal, and what other agents learned. Recorded for the run like the native prompt's, so grading credits or
   * blames what the prompt carried and not every lesson the agent has, and shown on the run's timeline. Without a run
   * id nothing is recorded. Every agent of an office running on Claude Code got its lessons with none of that: grading
   * moved all sixty of an agent's lessons on every run, and the timeline never showed one.
   */
  async promptLearningsFor(opts: {
    agent: Agent; runId: string; goal: string; projectId: string | null;
    lang: KernelLanguage; config: KernelConfig | null; events?: EventBus | null;
  }): Promise<string[]> {
    const { agent, runId, events } = opts;
    const { learningsBlocks } = await import("./executor/system-prompt.js");
    return learningsBlocks({
      agent, service: this, config: opts.config, lang: opts.lang, effectiveGoal: opts.goal, projectId: opts.projectId,
      goalVector: null,
      recorder: {
        runId,
        logEvent: (fields) => {
          if (runId) this.logEvent({ run_id: runId, agent_id: agent.id, agent_name: agent.name, ...fields } as Parameters<AgentService["logEvent"]>[0]);
        },
        emit: (event, fields) => { events?.emit(event, { agent_id: agent.id, agent_name: agent.name, run_id: runId, ...fields }); },
      },
    });
  }

  /** Per-flow say on scheduled slots (SchedulePrecheck). Extensions register theirs on init. */
  private schedulePrechecks = new Map<string, SchedulePrecheck>();

  /** Register `flowId`'s precheck, replacing any previous one; the returned function removes it. */
  registerSchedulePrecheck(flowId: string, check: SchedulePrecheck): () => void {
    this.schedulePrechecks.set(flowId, check);
    return () => { if (this.schedulePrechecks.get(flowId) === check) this.schedulePrechecks.delete(flowId); };
  }

  /** Why this scheduled slot should not run, or null to run it. A precheck that throws lets the slot run. */
  checkScheduledSlot(agent: Agent, projectId: string | null): { skip: true; reason: string } | null {
    const check = this.schedulePrechecks.get(agent.flow_id ?? "");
    if (!check) return null;
    try {
      return check({ agent_id: agent.id, agent_slug: (agent as Agent & { slug?: string }).slug ?? "", flow_id: agent.flow_id ?? "", project_id: projectId });
    } catch (err) {
      log.warn(`Schedule precheck of flow ${agent.flow_id} threw — running the slot: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Suggestions from past decisions of the same kind, and the policy that may let them answer. */
  readonly decisions: DecisionService;
  /** What is broken in each office's environment, and who is waiting on it. */
  readonly envFacts: EnvFactsService;
  /** Work items an office keeps from moving (held, or snoozed until a time). */
  readonly holds: SubjectHoldsService;
  readonly texts: QuestionTexts;
  /** Letter types an office's orchestrator reads, and the fields each must carry. */
  readonly letterSchemas: LetterSchemasService;

  /**
   * Answers a question by its precedent when the office's policy allows it
   * (wired by the module: delivering an answer needs the executor). Returns
   * true when it answered — the operator is then not asked.
   */
  private autoAnswer: ((q: AgentQuestion, s: Suggestion) => boolean) | null = null;

  /** The decisions' graph projection (decision-graph.ts), when the module wired one. */
  decisionGraph: DecisionGraph | null = null;
  setDecisionGraph(dg: DecisionGraph | null): void { this.decisionGraph = dg; }
  setAutoAnswer(fn: ((q: AgentQuestion, s: Suggestion) => boolean) | null): void { this.autoAnswer = fn; }

  /** Judge for kernel_agents_ask_supervisor: is a new question one already open or recently answered? */
  private questionJudge: QuestionJudge | null = null;
  setQuestionJudge(judge: QuestionJudge | null): void { this.questionJudge = judge; }

  /**
   * The question the office already has for the same decision — open (triage,
   * pending, owed) or answered in the last DUPLICATE_WINDOW_DAYS — or null.
   * Looks across the whole office: the same blocker gets asked by every agent
   * it stops, not only by one.
   */
  /** Titles of the drafts of an agent and its office still waiting in Approvals; [] when the outbox is not installed. */
  pendingDrafts(agentId: string): string[] {
    try {
      const rows = this.db.prepare("SELECT channel, payload FROM outbox_items WHERE (agent_id = ? OR (flow_id <> '' AND flow_id = (SELECT flow_id FROM agents WHERE id = ?))) AND status = 'draft' ORDER BY created_at DESC LIMIT 20")
        .all(agentId, agentId) as Array<{ channel: string; payload: string }>;
      return rows.map((r) => {
        let p: Record<string, unknown> = {};
        try { p = JSON.parse(r.payload) as Record<string, unknown>; } catch { /* unreadable payload: channel only */ }
        const what = [p.title, p.subject, p.branch, p.summary, p.text].find((v) => typeof v === "string" && v.trim()) as string | undefined;
        return `${r.channel}: ${(what ?? "").slice(0, 160)}`;
      });
    } catch { return []; }
  }

  async findDuplicateQuestion(input: { from_agent_id: string; flow_id: string; question: string; context?: string }): Promise<AgentQuestion | null> {
    const candidates = this.duplicateCandidates(input.from_agent_id, input.flow_id);
    return findDuplicateQuestion({ question: input.question, context: input.context ?? "" }, candidates, this.questionJudge);
  }

  /** An open question of the office with exactly this text (spacing and case aside), or null. */
  findOpenQuestionByText(flowId: string, question: string): AgentQuestion | null {
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
    const want = norm(question);
    const rows = this.db.prepare(
      "SELECT * FROM agent_questions WHERE flow_id = ? AND status IN ('triage','pending','owed') ORDER BY created_at DESC LIMIT 200",
    ).all(flowId) as Array<Record<string, unknown>>;
    const hit = rows.find((r) => norm(String(r.question ?? "")) === want);
    return hit ? this.mapQuestionRow(hit) : null;
  }

  private duplicateCandidates(fromAgentId: string, flowId: string): AgentQuestion[] {
    const since = new Date(Date.now() - DUPLICATE_WINDOW_DAYS * 86_400_000).toISOString();
    const rows = this.db.prepare(
      `SELECT * FROM agent_questions
        WHERE (${flowId ? "flow_id = ?" : "from_agent_id = ?"})
          AND (status IN ('triage','pending','owed') OR (status = 'answered' AND answered_at >= ?))
        ORDER BY created_at DESC LIMIT 40`,
    ).all(flowId || fromAgentId, since) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapQuestionRow(r));
  }

  constructor(
    private db: SqliteDb,
    private events: EventBus,
    /**
     * Optional — live KernelConfig, so `addSchedule`'s rate-limit floor reads
     * the same `config.agents.minScheduleSeconds` the rest of the app uses
     * instead of re-reading `process.env.KERNEL_AGENT_MIN_SCHEDULE_SECONDS`
     * directly (which can diverge once config is hot-reloaded). Trailing +
     * optional so existing call sites (demo scripts, tests) are unaffected.
     */
    private config?: KernelConfig,
  ) {
    this.chains = new AgentChainsService(db, events);
    this.decisions = new DecisionService(db);
    this.envFacts = new EnvFactsService(db);
    this.holds = new SubjectHoldsService(db);
    this.texts = new QuestionTexts(db, (opts) => llm().chat(opts));
    this.letterSchemas = new LetterSchemasService(db);
    this.eventLog = new AgentEventLogService(db);
    this.evolution = new AgentEvolutionService(db, events);
    this.triggers = new AgentTriggersService(db, events);
    this.schedules = new AgentSchedulesService(db, events, config);
    this.promptVersions = new AgentPromptVersionsService(db, events, (id) => this.getAgent(id));
    this.subscriptions = new AgentSubscriptionsService(
      db,
      (id) => this.getAgent(id),
      (id) => this.getConversation(id),
    );
    this.conversations = new AgentConversationsService(db, events);
    // Learning events go out on the agents.flow stream (the 3D office, the live log).
    this.memory = new AgentMemoryService(db, (name, payload) =>
      (events as unknown as { emit(n: string, p: unknown): void }).emit(name, payload));
    this.flows = new AgentFlowsService(db, events, (id) => this.getAgent(id));
    this.ranks = new AgentRanksService(
      db,
      events,
      (id) => this.getAgent(id),
      (filters) => this.listAgents(filters),
    );
    this.runs = new AgentRunsService(
      db,
      events,
      (id) => this.getAgent(id),
      (table, column, modelColumn, rowId, text) =>
        this.scheduleEmbed(table, column, modelColumn, rowId, text),
      () => this.projectGate,
    );
    this.feedback = new AgentFeedbackService(
      db,
      events,
      (id) => this.getRun(id),
      (agentId, runCreatedAt, outcome, runId) =>
        this.reinforceLearningsForRun(agentId, runCreatedAt, outcome, runId),
    );

    // Bind the pass-through methods listed in DELEGATED (see above).
    for (const [sub, names] of Object.entries(DELEGATED)) {
      const target = this[sub as keyof typeof DELEGATED] as unknown as Record<string, (...args: unknown[]) => unknown>;
      for (const name of names) {
        (this as unknown as Record<string, unknown>)[name] = target[name].bind(target);
      }
    }

    // Keep every office on a lot of the 3D floor whichever path wrote its
    // agents (create, edit, office kit, MCP): each one announces itself here.
    events.on("data.changed", (payload) => {
      const p = payload as { module?: string; action?: string } | undefined;
      if (p?.module !== "agents" || p.action === "lots_synced") return;
      try {
        this.flows.syncLots();
      } catch (err) {
        log.warn(`syncLots failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  /** @see AgentMemoryService.scheduleEmbed — `createRun` embeds its goal through here. */
  private scheduleEmbed(
    table: "agent_memory" | "agent_learnings" | "agent_runs",
    column: "embedding" | "goal_embedding",
    modelColumn: "embedding_model" | "goal_embedding_model",
    rowId: string,
    text: string,
  ): void {
    this.memory.scheduleEmbed(table, column, modelColumn, rowId, text);
  }


  // ── Flows (offices) → AgentFlowsService ────────────

  /**
   * Make `agentId` the one lead of its office: it becomes `manager` and every
   * other manager of the office becomes `worker`, in one transaction. Role is
   * deliberately not editable through `updateAgent`.
   *
   * The top-rank agent (the "headquarters" Chief — the agent whose rank has
   * the highest `agent_ranks.level`) is never part of an office's lead set:
   * it can't be made a lead, and it is excluded from the demotion sweep so
   * making someone else the lead never touches its `role`. Same exclusion
   * clause as `AgentFlowsService.deleteFlow`.
   */
  setOfficeLead(flowId: string, agentId: string): { lead_id: string; demoted: string[] } {
    const flow = this.getFlow(flowId);
    if (!flow || flow.active !== 1) throw new OfficeTeamError(`Office not found: ${flowId}`, 404);
    const agent = this.getAgent(agentId);
    if (!agent || agent.flow_id !== flowId) throw new OfficeTeamError(`Agent ${agentId} is not in this office`, 400);
    const isTopRank = this.db
      .prepare(`SELECT 1 FROM agents WHERE id = ? AND COALESCE(rank_id, '') IN (${TOP_RANK_IDS_SQL})`)
      .get(agentId);
    if (isTopRank) throw new OfficeTeamError("the headquarters agent cannot lead an office", 400);
    const now = isoNow();
    const trx = this.db.transaction(() => {
      const demoted = (this.db
        .prepare(
          `SELECT id FROM agents WHERE flow_id = ? AND role = 'manager' AND id <> ?
             AND COALESCE(rank_id, '') NOT IN (${TOP_RANK_IDS_SQL})`,
        )
        .all(flowId, agentId) as Array<{ id: string }>).map((row) => row.id);
      this.db
        .prepare(
          `UPDATE agents SET role = 'worker', updated_at = ?
             WHERE flow_id = ? AND role = 'manager' AND id <> ?
               AND COALESCE(rank_id, '') NOT IN (${TOP_RANK_IDS_SQL})`,
        )
        .run(now, flowId, agentId);
      this.db.prepare("UPDATE agents SET role = 'manager', updated_at = ? WHERE id = ?").run(now, agentId);
      this.handOverToLead(flowId, agentId, demoted);
      return demoted;
    });
    const demoted = trx();
    this.events.emit("data.changed", { module: "agents", action: "office_lead_set" });
    return { lead_id: agentId, demoted };
  }

  /**
   * "El jefe reparte al equipo". On: a chain lead → member labelled
   * office:distribute for every member the lead does not already chain to
   * (a hand-made chain counts — nobody runs twice). Off: remove the
   * office:distribute chains to office members; other chains stay.
   *
   * Lead and members are the set the rail shows: every agent of the office
   * whatever its `active` (pausing and deleteAgent both only set active = 0),
   * minus the top-rank agent, excluded with deleteFlow's rule. Paused members
   * get their chain too; the executor skips inactive targets until resumed.
   */
  setLeadDistributes(flowId: string, enabled: boolean): { lead_id: string; created: number; removed: number } {
    const flow = this.getFlow(flowId);
    if (!flow || flow.active !== 1) throw new OfficeTeamError(`Office not found: ${flowId}`, 404);
    const notTopRank = `COALESCE(rank_id, '') NOT IN (${TOP_RANK_IDS_SQL})`;
    const leads = this.db
      .prepare(`SELECT id FROM agents WHERE flow_id = ? AND role = 'manager' AND ${notTopRank}`)
      .all(flowId) as Array<{ id: string }>;
    if (leads.length === 0) throw new OfficeTeamError("This office has no lead", 400);
    if (leads.length > 1) {
      throw new OfficeTeamError("This office has more than one lead; make one of them the lead first", 409);
    }
    const leadId = leads[0].id;
    let created = 0;
    let removed = 0;
    const trx = this.db.transaction(() => {
      if (enabled) {
        created = this.chainLeadToMembers(flowId, leadId);
      } else {
        const rows = this.db
          .prepare(
            `SELECT c.id FROM agent_chains c JOIN agents a ON a.id = c.target_agent_id
              WHERE c.source_agent_id = ? AND c.label = ? AND a.flow_id = ?`,
          )
          .all(leadId, DISTRIBUTE_CHAIN_LABEL, flowId) as Array<{ id: string }>;
        for (const row of rows) {
          if (this.removeChain(row.id)) removed++;
        }
      }
    });
    trx();
    return { lead_id: leadId, created, removed };
  }

  /**
   * Give the new lead what the demoted managers ran as lead, so the office
   * keeps one lead cadence and one set of office:distribute chains.
   * Schedules move to the new lead unless it already has an active one (its
   * cadence wins and the demoted ones are deleted). office:distribute chains
   * from a demoted manager are deleted and, if there were any, rebuilt from
   * the new lead as "El jefe reparte" on does. Other chains stay.
   * Runs inside setOfficeLead's transaction; `demoted` never holds the top-rank agent.
   */
  private handOverToLead(flowId: string, leadId: string, demoted: string[]): void {
    let distributed = false;
    for (const formerId of demoted) {
      const leadHasSchedule = this.db
        .prepare("SELECT 1 FROM agent_schedules WHERE agent_id = ? AND active = 1")
        .get(leadId);
      if (leadHasSchedule) {
        this.db.prepare("DELETE FROM agent_schedules WHERE agent_id = ?").run(formerId);
      } else {
        this.db.prepare("UPDATE agent_schedules SET agent_id = ? WHERE agent_id = ?").run(leadId, formerId);
      }
      const removed = this.db
        .prepare("DELETE FROM agent_chains WHERE source_agent_id = ? AND label = ?")
        .run(formerId, DISTRIBUTE_CHAIN_LABEL);
      if (removed.changes > 0) distributed = true;
    }
    if (distributed) this.chainLeadToMembers(flowId, leadId);
  }

  /**
   * Chain the lead to every member of its office it does not already chain
   * to (a hand-made chain counts), labelled office:distribute. Members are the
   * office's agents whatever their `active`, minus the lead and the top-rank
   * agent. Call inside a transaction; returns how many chains were created.
   */
  private chainLeadToMembers(flowId: string, leadId: string): number {
    const members = this.db
      .prepare(`SELECT id FROM agents WHERE flow_id = ? AND id <> ? AND COALESCE(rank_id, '') NOT IN (${TOP_RANK_IDS_SQL})`)
      .all(flowId, leadId) as Array<{ id: string }>;
    const chained = new Set(this.getChainsBySource(leadId).map((c) => c.target_agent_id));
    let created = 0;
    for (const member of members) {
      if (chained.has(member.id)) continue;
      this.addChain({ source_agent_id: leadId, target_agent_id: member.id, label: DISTRIBUTE_CHAIN_LABEL });
      created++;
    }
    return created;
  }

  // ── Ranks → AgentRanksService ───────────────────────


  // ── Model fallback chain ────────────────────────────

  /**
   * Resolve an agent's effective model chain for LLM invocation.
   * If `model_chain` is populated, returns that list (validated/filtered).
   * Otherwise returns a 1-entry fallback list from `(provider, model)`.
   * Entries with blank provider AND blank model are filtered out.
   */
  resolveModelChain(agent: Agent): ModelChainEntry[] {
    const chain = agentModelChain(agent);
    // No usable chain (empty, malformed, or every entry blank) → the single pair.
    return chain.length > 0 ? chain : [{ provider: agent.provider, model: agent.model }];
  }

  setModelChain(agentId: string, chain: ModelChainEntry[]): boolean {
    const agent = this.getAgent(agentId);
    if (!agent) return false;
    const serialized = chain.length > 0 ? JSON.stringify(chain) : "";
    this.db.prepare("UPDATE agents SET model_chain = ?, updated_at = ? WHERE id = ?")
      .run(serialized, isoNow(), agentId);
    this.events.emit("data.changed", { module: "agents", action: "agent_model_chain_changed" });
    return true;
  }

  /** Switch the agent's execution engine between 'native' (multi-provider) and 'claude_code' (SDK). */
  setExecutorType(agentId: string, executorType: "native" | "claude_code"): boolean {
    if (executorType !== "native" && executorType !== "claude_code") return false;
    const agent = this.getAgent(agentId);
    if (!agent) return false;
    this.db.prepare("UPDATE agents SET executor_type = ?, updated_at = ? WHERE id = ?")
      .run(executorType, isoNow(), agentId);
    this.events.emit("data.changed", { module: "agents", action: "agent_executor_type_changed" });
    return true;
  }

  /** Resolve each active agent's rank (left-join style). Unranked agents have rank=null. */
  listAgentsWithRanks(): Array<{ agent: Agent; rank: AgentRank | null }> {
    const agents = this.listAgents({ active: true });
    const ranks = new Map(this.listRanks().map(r => [r.id, r]));
    return agents.map(a => ({ agent: a, rank: ranks.get(a.rank_id) ?? null }));
  }

  /** Edition this LifeKernl runs as (personal / business); null when not chosen yet. */
  getEditionMode(): EditionMode | null {
    return readEditionMode(this.db);
  }

  /**
   * The fleet directory injected into every native run's system prompt, so
   * an agent knows who exists and how to reach them without a tool call.
   *
   * It is re-sent on every turn of every run, so its size is paid many times
   * over: listing every agent with rank, UUID and description had grown to
   * ~23 KB (~6k tokens a turn) at 120 agents. The agent's own office keeps
   * the full detail it works with; every other office is one line of names.
   * Names are enough to reach anyone — post_to_colleague and invoke resolve
   * an exact name fleet-wide when it is unique — and kernel_agents_directory
   * still returns the full listing on demand.
   */
  buildDirectoryBlock(currentAgentId: string): string {
    const agents = this.listAgents({ active: true }).filter(a => a.id !== currentAgentId);
    if (agents.length === 0) return "";
    const myFlow = this.getAgent(currentAgentId)?.flow_id ?? null;

    const flows = this.listFlows();
    const flowById = new Map(flows.map(f => [f.id, f]));
    const byFlow = new Map<string, Agent[]>();
    const unassigned: Agent[] = [];
    for (const a of agents) {
      if (a.flow_id && flowById.has(a.flow_id)) {
        const list = byFlow.get(a.flow_id) ?? [];
        list.push(a);
        byFlow.set(a.flow_id, list);
      } else {
        unassigned.push(a);
      }
    }

    const detailed = (a: Agent) => {
      const rank = this.getRank(a.rank_id);
      const rankTag = rank ? ` ${rank.insignia || ""} ${rank.name}`.trim() : "";
      const desc = a.description ? ` — ${a.description.slice(0, 120)}` : "";
      return `- **${a.name}**${rankTag ? ` (${rankTag})` : ""} \`${a.id}\`${desc}`;
    };

    // A name that repeats in the fleet (every office may have a "Lead") does
    // not resolve on its own, so it keeps its UUID in the short listing.
    const nameCount = new Map<string, number>();
    for (const a of this.listAgents({ active: true })) {
      const k = a.name.toLowerCase();
      nameCount.set(k, (nameCount.get(k) ?? 0) + 1);
    }
    const short = (a: Agent) => ((nameCount.get(a.name.toLowerCase()) ?? 0) > 1 ? `${a.name} \`${a.id}\`` : a.name);

    const lines: string[] = ["## Fleet directory — who else exists"];
    const mine = myFlow ? byFlow.get(myFlow) : undefined;
    if (mine && mine.length > 0) {
      lines.push("", `### Your office: ${flowById.get(myFlow!)!.name}`);
      for (const a of mine) lines.push(detailed(a));
    }
    const others = flows.filter(f => f.id !== myFlow && (byFlow.get(f.id)?.length ?? 0) > 0);
    if (others.length > 0 || unassigned.length > 0) {
      lines.push("", "### Other offices (names; a repeated name carries its ID; `kernel_agents_directory` gives roles)");
      for (const f of others) lines.push(`- ${f.name}: ${byFlow.get(f.id)!.map(short).join(" · ")}`);
      if (unassigned.length > 0) lines.push(`- No office: ${unassigned.map(short).join(" · ")}`);
    }

    lines.push("", "## How to reach anyone above");
    lines.push("- `kernel_agents_ask_supervisor({ question, context, options })` — in doubt (unclear requirements, priorities, a decision you may not make), ask the chief instead of guessing. Exactly 4 concrete options, preferred first. Keep working on what doesn't depend on it; the answer comes back on its own. Never re-ask an answered question.");
    lines.push("- `kernel_agents_post_to_colleague({ to_agent_name, subject, body })` — async; they read it on their next run. Any agent's exact name works, in any office (or pass `to_agent_id`).");
    lines.push("- `kernel_agents_invoke({ agent_id, goal })` — blocking; `agent_id` takes the UUID or the exact name. For single questions that must be resolved before you continue.");
    lines.push("- `kernel_agents_call_meeting({ topic, attendee_ids })` — sit down together when a decision needs two or more of you and letters are not settling it: a disagreement, one answer that changes another's work, a shared result that keeps falling. Read first (nobody has tools in there) and put the evidence in `context`. Never for status or to confirm what someone already reported. You moderate, unless someone present outranks you.");
    lines.push("- Replying to another agent: wrap it as `<msg role=\"answer\" replies_to=\"<their-message-id>\">...</msg>`. Roles: `answer`, `counter` (disagree; 2+ counters start a debate), `question`, `stmt`, `summary`, `vote`. Default `answer`.");
    return lines.join("\n");
  }

  /**
   * Build the hierarchy-aware context block that gets injected into an agent's
   * system prompt at execution time. Returns '' if the agent has no rank.
   */
  buildHierarchyBlock(agentId: string): string {
    const me = this.getAgent(agentId);
    if (!me) return "";
    const myRank = this.getRank(me.rank_id);
    if (!myRank) return "";

    const all = this.listAgentsWithRanks().filter(x => x.rank && x.agent.id !== me.id);
    const superiors = all
      .filter(x => x.rank!.level > myRank.level)
      .sort((a, b) => b.rank!.level - a.rank!.level)
      .slice(0, 10);
    const peers = all
      .filter(x => x.rank!.level === myRank.level)
      .slice(0, 6);
    const subordinates = all
      .filter(x => x.rank!.level < myRank.level)
      .sort((a, b) => b.rank!.level - a.rank!.level)
      .slice(0, 6);

    const lines: string[] = [
      "## Reporting hierarchy",
      `Your rank: **${myRank.name}** ${myRank.insignia} (level ${myRank.level}).`,
    ];
    if (superiors.length > 0) {
      lines.push("Seniors (have authority over your decisions):");
      for (const s of superiors) lines.push(`  - ${s.agent.name} — ${s.rank!.name} ${s.rank!.insignia}`);
    } else {
      lines.push("You are the highest active rank — you report to the human.");
    }
    if (peers.length > 0) {
      lines.push("Peers (same rank):");
      for (const p of peers) lines.push(`  - ${p.agent.name}`);
    }
    if (subordinates.length > 0) {
      lines.push("Reports:");
      for (const s of subordinates) lines.push(`  - ${s.agent.name} — ${s.rank!.name} ${s.rank!.insignia}`);
    }
    lines.push("");
    lines.push("**Working rules:**");
    lines.push("- In meetings or disagreements, the final call belongs to the highest rank present.");
    lines.push("- You don't invoke a senior the way you'd invoke a peer — frame *requests* or *escalations*, and accept their decision.");
    lines.push("- You can give a report clear directives and expect them to be carried out.");
    lines.push("- If you receive a goal from a report, you may redefine it, reprioritize it, or decline it with justification.");
    lines.push("- Identity and rank are respected within and across offices — the hierarchy is global.");

    return lines.join("\n");
  }

  // ── Agent CRUD ──────────────────────────────────────

  createAgent(input: {
    name: string;
    description?: string;
    system_prompt?: string;
    goal_template?: string;
    allowed_tools?: string[];
    denied_tools?: string[];
    provider?: string;
    model?: string;
    max_iterations?: number;
    timeout_ms?: number;
    flow_id?: string;
    max_tokens?: number;
    max_errors?: number;
    variables?: Record<string, string>;
    show_on_dashboard?: boolean;
    rank_id?: string;
    model_chain?: ModelChainEntry[];
    wake_on_inbox?: boolean;
    progressive_discovery?: boolean;
    skin_id?: string;
    builtin_handler?: string;
    /** 'manager' or 'worker'. Managers can spawn / update / delete other
     *  agents via the kernel_agents_create policy gate. Defaults to 'worker'. */
    role?: string;
  }): Agent {
    assertMayCreateAgentIn(input.flow_id);
    const now = isoNow();
    const agent: Agent = {
      id: newId(),
      name: input.name,
      description: input.description ?? "",
      system_prompt: input.system_prompt ?? "",
      goal_template: input.goal_template ?? "",
      allowed_tools: JSON.stringify(input.allowed_tools ?? []),
      denied_tools: JSON.stringify(input.denied_tools ?? []),
      provider: input.provider ?? "",
      model: input.model ?? "",
      max_iterations: input.max_iterations ?? 15,
      timeout_ms: input.timeout_ms ?? 300_000,
      active: 1,
      flow_id: input.flow_id ?? "",
      max_tokens: input.max_tokens ?? 150_000,
      max_errors: input.max_errors ?? 3,
      variables: JSON.stringify(input.variables ?? {}),
      show_on_dashboard: input.show_on_dashboard ? 1 : 0,
      builtin_handler: input.builtin_handler ?? "",
      rank_id: input.rank_id ?? "",
      model_chain: input.model_chain && input.model_chain.length > 0 ? JSON.stringify(input.model_chain) : "",
      wake_on_inbox: input.wake_on_inbox === false ? 0 : 1,
      progressive_discovery: input.progressive_discovery ? 1 : 0,
      skin_id: input.skin_id ?? "",
      created_at: now,
      updated_at: now,
    };

    const role = input.role === "manager" ? "manager" : "worker";
    this.db
      .prepare(
        `INSERT INTO agents (id, name, description, system_prompt, goal_template,
         allowed_tools, denied_tools, provider, model, max_iterations, timeout_ms,
         active, flow_id, max_tokens, max_errors, variables, show_on_dashboard, builtin_handler, rank_id, model_chain, wake_on_inbox, progressive_discovery, skin_id, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        agent.id, agent.name, agent.description, agent.system_prompt,
        agent.goal_template, agent.allowed_tools, agent.denied_tools,
        agent.provider, agent.model, agent.max_iterations, agent.timeout_ms,
        agent.active, agent.flow_id, agent.max_tokens, agent.max_errors,
        agent.variables, agent.show_on_dashboard, agent.builtin_handler, agent.rank_id, agent.model_chain, agent.wake_on_inbox, agent.progressive_discovery, agent.skin_id, role,
        agent.created_at, agent.updated_at,
      );

    // Seed version lineage — every agent starts at v1 marked 'initial'.
    this.promptVersions.writePromptVersion({
      agent_id: agent.id,
      version: 1,
      system_prompt: agent.system_prompt,
      goal_template: agent.goal_template,
      parent_version: 0,
      source: "initial",
      note: "created",
      active: 1,
      created_at: now,
    });

    this.events.emit("data.changed", { module: "agents", action: "agent_created" });
    return agent;
  }

  /** Raw db handle — used by the office-kit engine and in-module helpers
   *  that need statements the service doesn't wrap. */
  getDb(): SqliteDb {
    return this.db;
  }

  getAgent(id: string): Agent | undefined {
    return this.db
      .prepare("SELECT * FROM agents WHERE id = ?")
      .get(id) as Agent | undefined;
  }

  /** Look up an agent by its `slug` (unique). Returns undefined if not found. */
  getAgentBySlug(slug: string): Agent | undefined {
    if (!slug) return undefined;
    return this.db
      .prepare("SELECT * FROM agents WHERE slug = ?")
      .get(slug) as Agent | undefined;
  }

  /**
   * Installed skills, as the scorer wants them. Lives here rather than in the
   * route because the route has no business holding SQL, and the daily
   * suggester reads the same shape (skill-suggester.ts:186).
   */
  listInstalledSkillRows(): Array<{ slug: string; name: string; manifest_json: string }> {
    try {
      return this.db
        .prepare(
          `SELECT slug, name, manifest_json
             FROM installed_extensions
            WHERE type = 'skill' AND status = 'active'`,
        )
        .all() as Array<{ slug: string; name: string; manifest_json: string }>;
    } catch {
      return [];
    }
  }

  listAgents(filters?: { active?: boolean; flow_id?: string }): Agent[] {
    let sql = "SELECT * FROM agents WHERE 1=1";
    const params: unknown[] = [];

    if (filters?.active !== undefined) {
      sql += " AND active = ?";
      params.push(filters.active ? 1 : 0);
    }

    if (filters?.flow_id) {
      sql += " AND flow_id = ?";
      params.push(filters.flow_id);
    }

    sql += " ORDER BY created_at DESC";
    return this.db.prepare(sql).all(...params) as Agent[];
  }

  /** Why this agent can never be switched off, or null. See protected-agents.ts. */
  protectedReason(agent: Pick<Agent, "name" | "rank_id" | "builtin_handler">): string | null {
    const top = this.db.prepare(`${TOP_RANK_IDS_SQL} LIMIT 1`).get() as { id: string } | undefined;
    return protectedReason(agent, top?.id ?? null);
  }

  updateAgent(
    id: string,
    input: Partial<{
      name: string;
      description: string;
      system_prompt: string;
      goal_template: string;
      allowed_tools: string[];
      denied_tools: string[];
      provider: string;
      model: string;
      max_iterations: number;
      timeout_ms: number;
      active: boolean;
      max_tokens: number;
      max_errors: number;
      keep_full_tool_turns: number;
      handoff_at_tokens: number;
      variables: Record<string, string>;
      show_on_dashboard: boolean;
      builtin_handler: string;
      rank_id: string;
      model_chain: ModelChainEntry[];
      wake_on_inbox: boolean;
      progressive_discovery: boolean;
      skin_id: string;
      under_revision: boolean;
      /**
       * Engine for this agent: the kernel's own tool loop, or the CLI's.
       * Editable here as well as through POST /api/agents/:id/executor-type,
       * so a panel can send it in the same write as the chain it belongs with.
       */
      executor_type: "native" | "claude_code";
      /** Procedural skills (slugs from installed_extensions where type='skill'). */
      skills: string[];
    }>,
  ): Agent | undefined {
    const agent = this.getAgent(id);
    if (!agent) return undefined;
    if (input.active === false) {
      const why = this.protectedReason(agent);
      if (why) throw new ProtectedAgentError(agent.name, why);
    }

    const { sets, params } = buildPatch(
      // Only a known engine is written; anything else leaves the column alone.
      { ...input, executor_type: input.executor_type === "native" || input.executor_type === "claude_code" ? input.executor_type : undefined },
      AGENT_PATCH,
    );
    // Reactivating clears the breaker: the user un-pausing an agent is
    // telling us the underlying problem is handled, so it gets the full
    // failure budget again instead of tripping on its next stumble.
    if (input.active) {
      sets.push("consecutive_failures = 0", "auto_paused_at = ''", "auto_pause_reason = ''");
    }

    if (sets.length === 0) return agent;

    sets.push("updated_at = ?");
    params.push(isoNow());
    params.push(id);

    this.db.prepare(`UPDATE agents SET ${sets.join(", ")} WHERE id = ?`).run(...params);

    const promptChanged =
      (input.system_prompt !== undefined && input.system_prompt !== agent.system_prompt) ||
      (input.goal_template !== undefined && input.goal_template !== agent.goal_template);
    if (promptChanged) {
      const nextPrompt = input.system_prompt ?? agent.system_prompt;
      const nextGoal = input.goal_template ?? agent.goal_template;
      this.snapshotPrompt(id, {
        system_prompt: nextPrompt,
        goal_template: nextGoal,
        source: "manual",
        note: "updateAgent",
      });
    }

    this.events.emit("data.changed", { module: "agents", action: "agent_updated" });
    return this.getAgent(id);
  }

  deleteAgent(id: string): boolean {
    const agent = this.getAgent(id);
    if (!agent) return false;
    const why = this.protectedReason(agent);
    if (why) throw new ProtectedAgentError(agent.name, why);

    this.db.prepare("UPDATE agents SET active = 0, updated_at = ? WHERE id = ?").run(isoNow(), id);
    this.events.emit("data.changed", { module: "agents", action: "agent_deleted" });
    return true;
  }

  // ── Circuit breaker (auto-pause + top-agent alert) ───

  /**
   * Consecutive failures tolerated before auto-pausing. 0 disables the breaker.
   * Falls back to the default when no live config was injected (tests, demos).
   */
  private autoPauseThreshold(): number {
    const raw = this.config?.agents?.autoPauseThreshold;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : DEFAULT_AUTO_PAUSE_THRESHOLD;
  }

  /**
   * Record how a run ended and trip the breaker when an agent keeps failing.
   *
   * Single entry point for every execution path — the scheduler's cron loop
   * (builtin and LLM) and the executor's builtin short-circuit — so a manual
   * "Run now" counts exactly like a scheduled one, and the counter survives
   * restarts (it lives in `agents`, not in memory).
   *
   * On the Nth consecutive failure the agent is paused (`active = 0`, which
   * `AgentScheduler.tick()` already skips), tagged with the reason, and the top
   * agent gets a message in its thread. Alerting happens ONLY on the transition
   * into the paused state — a dead upstream must not mail the commander every
   * 15 minutes forever.
   */
  recordRunOutcome(
    agentId: string,
    outcome: { ok: boolean; error?: string; run_id?: string },
  ): { paused: boolean; consecutive_failures: number } {
    const agent = this.getAgent(agentId);
    if (!agent) return { paused: false, consecutive_failures: 0 };

    if (outcome.ok) {
      // Only write when there is something to clear — a healthy agent should
      // not emit a data.changed on every single tick.
      const dirty = (agent.consecutive_failures ?? 0) > 0 || (agent.auto_paused_at ?? "") !== "";
      if (dirty) this.clearAutoPause(agentId);
      return { paused: false, consecutive_failures: 0 };
    }

    // Nothing is wrong with the agent while the Claude session is down or over its limit, or the
    // machine is offline: it must not be switched off, or reconnecting would leave it paused.
    if ([CLAUDE_ACCESS_WAITING, CLAUDE_LIMIT_WAITING].some((p) => (outcome.error ?? "").startsWith(p))
      || isClaudeUnreachable(outcome.error ?? "") || isClaudeSessionDead(outcome.error ?? "")) {
      log.warn(`Agent "${agent.name}": ${outcome.error!.slice(0, 160)}`);
      return { paused: false, consecutive_failures: agent.consecutive_failures ?? 0 };
    }

    const fails = (agent.consecutive_failures ?? 0) + 1;
    const reason = (outcome.error ?? "").trim().slice(0, 500) || "run failed without an error message";
    const threshold = this.autoPauseThreshold();
    // A protected agent keeps counting failures and the Chief still hears about
    // them, but it is never switched off: the system needs it running.
    const shouldPause = threshold > 0 && fails >= threshold && agent.active === 1 && !this.protectedReason(agent);

    if (!shouldPause) {
      this.db
        .prepare("UPDATE agents SET consecutive_failures = ?, updated_at = ? WHERE id = ?")
        .run(fails, isoNow(), agentId);
      log.warn(
        `Agent "${agent.name}": failure ${fails}/${threshold > 0 ? threshold : "∞"} — ${reason.slice(0, 120)}`,
      );
      return { paused: false, consecutive_failures: fails };
    }

    const now = isoNow();
    this.db
      .prepare(
        `UPDATE agents
            SET consecutive_failures = ?, active = 0, auto_paused_at = ?,
                auto_pause_reason = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(fails, now, reason, now, agentId);

    log.error(`Agent "${agent.name}" auto-paused after ${fails} consecutive failures: ${reason.slice(0, 200)}`);

    this.events.emit("agent:auto_paused", {
      agent_id: agent.id,
      agent_name: agent.name,
      builtin_handler: agent.builtin_handler,
      consecutive_failures: fails,
      reason,
      run_id: outcome.run_id ?? "",
      paused_at: now,
    });
    this.events.emit("data.changed", { module: "agents", action: "agent_auto_paused" });

    this.alertTopAgentAutoPaused(agent, { fails, reason, run_id: outcome.run_id ?? "" });

    return { paused: true, consecutive_failures: fails };
  }

  /**
   * Clear the breaker state. Called on any successful run and whenever the
   * agent is reactivated, so an agent the user un-pauses starts from a clean
   * slate instead of tripping again on its very next failure.
   */
  clearAutoPause(agentId: string): void {
    this.db
      .prepare(
        `UPDATE agents
            SET consecutive_failures = 0, auto_paused_at = '', auto_pause_reason = '', updated_at = ?
          WHERE id = ?`,
      )
      .run(isoNow(), agentId);
    this.events.emit("data.changed", { module: "agents", action: "agent_auto_pause_cleared" });
  }

  /**
   * Drop a message in the top agent's thread about an auto-pause.
   *
   * Best-effort by construction: a missing commander, a broken conversation
   * row, anything — is logged and swallowed. Failing to deliver an alert must
   * never turn into a second failure on top of the one being reported.
   */
  private alertTopAgentAutoPaused(
    agent: Agent,
    ctx: { fails: number; reason: string; run_id: string },
  ): void {
    try {
      const chief = this.getTopAgent();
      if (!chief) {
        log.warn(`Auto-pause of "${agent.name}" not reported: no top agent (no ranked active agent found)`);
        return;
      }
      if (chief.id === agent.id) return; // the commander doesn't mail himself

      const convo = this.findOrCreateChatConversation({
        topic: AUTO_PAUSE_ALERT_TOPIC,
        participants: [agent.id, chief.id],
        initiator_agent_id: agent.id,
      });

      const handlerLine = agent.builtin_handler
        ? `Handler: \`${agent.builtin_handler}\``
        : `Executor: ${agent.executor_type ?? "native"}`;
      const body = [
        `**Auto-paused** — "${agent.name}" stopped after ${ctx.fails} consecutive failures.`,
        "",
        handlerLine,
        `Last error: ${ctx.reason}`,
        "",
        "The schedule is untouched: reactivate the agent and it resumes on its next cron slot.",
      ].join("\n");

      this.postMessage({
        conversation_id: convo.id,
        from_agent_id: agent.id,
        to_agent_id: chief.id,
        role: "stmt",
        body,
        run_id: ctx.run_id,
        meta: {
          kind: "auto_pause",
          agent_id: agent.id,
          builtin_handler: agent.builtin_handler,
          consecutive_failures: ctx.fails,
          reason: ctx.reason,
        },
      });
    } catch (err) {
      log.warn(
        `Auto-pause alert for "${agent.name}" could not be delivered: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── Office inbox (async colleague-to-colleague mail within a flow) ────

  /**
   * Post a message to a colleague's office inbox. Cross-office is allowed —
   * every agent in the fleet can message every other agent. The delivery
   * mechanism (PENDING REQUESTS block injected into the recipient's next run)
   * is identical in both cases.
   *
   * Side effects: also records the message as a turn in an agent_conversations
   * thread (kind='chat') so the debate orchestrator and dashboard can observe
   * a unified conversation stream. The inbox row is kept for the legacy
   * "mark read on delivery" flow used by the executor.
   */
  /** One office message, whole — the 3D's coordination card shows it. */
  getInboxMessage(id: string): AgentOfficeInboxMessage | null {
    return (this.db.prepare("SELECT * FROM agent_office_inbox WHERE id = ?").get(id) as AgentOfficeInboxMessage | undefined) ?? null;
  }

  /**
   * A letter to an office, not to a named agent: it goes to the office's lead (Aprobaciones hands a draft over this
   * way). Signed by `agent_id` when that agent still exists and is not the lead; otherwise by the chief or another
   * agent of the office, since the inbox needs a sender.
   */
  postToOffice(flowId: string, input: { request_id?: string; agent_id: string; subject: string; body: string; project_id: string | null }):
    { ok: boolean; to_agent_id?: string; error?: string } {
    const flow = this.getFlow(flowId);
    if (!flow || flow.active !== 1) return { ok: false, error: `Office not found: ${flowId}` };
    const lead = this.db.prepare(
      `SELECT id FROM agents WHERE flow_id = ? AND role = 'manager' AND active = 1 AND COALESCE(rank_id, '') NOT IN (${TOP_RANK_IDS_SQL})
       ORDER BY created_at LIMIT 1`,
    ).get(flowId) as { id: string } | undefined;
    if (!lead) return { ok: false, error: `La oficina ${flow.name} no tiene líder que reciba el pedido` };
    const author = this.getAgent(input.agent_id);
    const top = this.getTopAgent();
    const peer = this.db.prepare("SELECT id FROM agents WHERE flow_id = ? AND active = 1 AND id <> ? ORDER BY created_at LIMIT 1")
      .get(flowId, lead.id) as { id: string } | undefined;
    const from = [author?.id, top?.id, peer?.id].find((id) => id && id !== lead.id);
    if (!from) return { ok: false, error: `No hay quién firme la carta a ${flow.name}` };
    // A lost HTTP response must not deliver the same letter or start its conversation twice.
    const messageId = input.request_id ? `handoff:${flowId}:${input.request_id}` : undefined;
    if (messageId) {
      const prior = this.getInboxMessage(messageId);
      if (prior) {
        if (prior.subject !== input.subject.slice(0, 300) || prior.body !== input.body || prior.project_id !== input.project_id) {
          return { ok: false, error: "Request already used for a different letter" };
        }
        return { ok: true, to_agent_id: prior.to_agent_id };
      }
    }
    const r = this.postToColleague({ from_agent_id: from, to_agent_id: lead.id, subject: input.subject, body: input.body, project_id: input.project_id }, messageId);
    return r.message ? { ok: true, to_agent_id: lead.id } : { ok: false, error: r.error ?? "La carta no salió" };
  }

  /** The offices postToOffice can deliver to: the ones with an active lead that is not the headquarters agent. */
  officesWithLead(): Set<string> {
    const rows = this.db.prepare(
      `SELECT DISTINCT flow_id FROM agents WHERE flow_id <> '' AND role = 'manager' AND active = 1 AND COALESCE(rank_id, '') NOT IN (${TOP_RANK_IDS_SQL})`,
    ).all() as Array<{ flow_id: string }>;
    return new Set(rows.map((r) => r.flow_id));
  }

  /**
   * A kernel notice to one agent, signed by the headquarters, that wakes it like any letter. `id` names what it is
   * about, so the same notice is never delivered twice. False when it was already delivered or the agent is gone.
   */
  postFromHeadquarters(input: { id: string; to_agent_id: string; subject: string; body: string; project_id: string | null }): boolean {
    const to = this.getAgent(input.to_agent_id);
    if (!to) return false;
    const flowId = to.flow_id ?? "";
    const subject = input.subject.slice(0, 300);
    const r = this.db
      .prepare(
        `INSERT OR IGNORE INTO agent_office_inbox
          (id, flow_id, from_agent_id, to_agent_id, subject, body, status, related_run_id, created_at, read_at, project_id)
         VALUES (?, ?, '__top_agent__', ?, ?, ?, 'unread', '', ?, NULL, ?)`,
      )
      .run(input.id, flowId, to.id, subject, input.body, isoNow(), input.project_id);
    if (Number(r.changes) === 0) return false;
    this.events.emit("data.changed", { module: "agents", action: "inbox_posted" });
    this.events.emit("agent:inbox:posted", {
      message_id: input.id, flow_id: flowId, from_agent_id: "__top_agent__", to_agent_id: to.id, subject, project_id: input.project_id,
    });
    return true;
  }

  postToColleague(input: {
    from_agent_id: string;
    to_agent_id: string;
    subject: string;
    body: string;
    related_run_id?: string;
    role?: AgentMessageRole;
    in_reply_to_message_id?: string;
    conversation_id?: string;
    /** Project the letter is about (src/modules/projects). null = none. */
    project_id?: string | null;
  }, messageId?: string): { message: AgentOfficeInboxMessage | null; conversation_message?: AgentMessage; conversation?: AgentConversation; error?: string } {
    const from = this.getAgent(input.from_agent_id);
    const to = this.getAgent(input.to_agent_id);
    if (!from) return { message: null, error: `Sender agent not found: ${input.from_agent_id}` };
    if (!to) return { message: null, error: `Recipient agent not found: ${input.to_agent_id}` };
    if (from.id === to.id) return { message: null, error: "Cannot post a message to yourself" };
    // A letter of a type the recipient's office reads by code must carry its fields: refused now, while the
    // sender can still fix it, instead of answered «invalid» by the orchestrator after the run ended.
    const schemas = to.flow_id ? this.letterSchemas.list(to.flow_id) : [];
    const problem = schemas.length ? letterProblem(schemas, input.subject, input.body) : null;
    if (problem) return { message: null, error: problem };

    // flow_id on the inbox row is kept for legacy indexing. For cross-office
    // messages we store the sender's flow so the sender's office dashboard
    // can still list its outbound traffic; the recipient's delivery does not
    // depend on this column (getUnreadInbox filters by to_agent_id only).
    const inboxFlowId = from.flow_id || to.flow_id || "";

    const msg: AgentOfficeInboxMessage = {
      id: messageId ?? newId(),
      flow_id: inboxFlowId,
      from_agent_id: from.id,
      to_agent_id: to.id,
      subject: input.subject.slice(0, 300),
      body: input.body,
      status: "unread",
      related_run_id: input.related_run_id ?? "",
      created_at: isoNow(),
      read_at: null,
      project_id: input.project_id ?? null,
    };
    this.db
      .prepare(
        `INSERT INTO agent_office_inbox
          (id, flow_id, from_agent_id, to_agent_id, subject, body, status, related_run_id, created_at, read_at, project_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        msg.id, msg.flow_id, msg.from_agent_id, msg.to_agent_id,
        msg.subject, msg.body, msg.status, msg.related_run_id,
        msg.created_at, msg.read_at, msg.project_id,
      );

    // Mirror the message into a chat conversation. If the caller supplied a
    // conversation_id or an in_reply_to_message_id, reuse/derive; otherwise
    // find-or-create a chat by (participants, topic_hash).
    let conversation: AgentConversation | undefined;
    let convoMsg: AgentMessage | undefined;
    try {
      if (input.conversation_id) {
        conversation = this.getConversation(input.conversation_id);
      } else if (input.in_reply_to_message_id) {
        const parent = this.getMessage(input.in_reply_to_message_id);
        if (parent) conversation = this.getConversation(parent.conversation_id);
      }
      if (!conversation) {
        conversation = this.findOrCreateChatConversation({
          topic: input.subject,
          participants: [from.id, to.id],
          initiator_agent_id: from.id,
        });
      } else if (!this.parseParticipants(conversation).includes(to.id)) {
        this.addParticipant(conversation.id, to.id);
        conversation = this.getConversation(conversation.id) ?? conversation;
      }

      convoMsg = this.postMessage({
        conversation_id: conversation.id,
        from_agent_id: from.id,
        to_agent_id: to.id,
        role: input.role ?? "stmt",
        in_reply_to: input.in_reply_to_message_id ?? "",
        body: input.body,
        run_id: input.related_run_id ?? "",
        meta: { inbox_message_id: msg.id, subject: input.subject.slice(0, 300) },
      });
    } catch (err) {
      log.warn(`postToColleague: conversation mirror failed: ${String(err)}`);
    }

    this.events.emit("data.changed", { module: "agents", action: "inbox_posted" });
    this.events.emit("agent:inbox:posted", {
      message_id: msg.id,
      flow_id: msg.flow_id,
      from_agent_id: msg.from_agent_id,
      to_agent_id: msg.to_agent_id,
      subject: msg.subject,
      conversation_id: conversation?.id,
      conversation_message_id: convoMsg?.id,
      cross_office: !!(from.flow_id && to.flow_id && from.flow_id !== to.flow_id),
      project_id: msg.project_id,
    });
    return { message: msg, conversation_message: convoMsg, conversation };
  }

  /** Return unread inbox messages for an agent, oldest first; with `sinceIso`,
   *  only letters created at or after that instant. `projectId`: undefined →
   *  every letter (UI, waker); null → only letters without a project; a
   *  project → letters without one plus that project's. */
  getUnreadInbox(agentId: string, limit = 20, sinceIso = "", projectId?: string | null): AgentOfficeInboxMessage[] {
    const scope = projectId === undefined ? ""
      : projectId === null ? " AND project_id IS NULL"
      : " AND (project_id IS NULL OR project_id = ?)";
    const params: unknown[] = [agentId, sinceIso, ...(typeof projectId === "string" ? [projectId] : []), limit];
    return this.db
      .prepare(
        `SELECT * FROM agent_office_inbox
         WHERE to_agent_id = ? AND status = 'unread' AND created_at >= ?${scope}
         ORDER BY created_at ASC
         LIMIT ?`,
      )
      .all(...params) as AgentOfficeInboxMessage[];
  }

  /** Mark inbox messages as read. No-op if the list is empty. */
  /** Gives letters back (a run that carried them died before acting). */
  markInboxUnread(messageIds: string[]): void {
    if (messageIds.length === 0) return;
    const placeholders = messageIds.map(() => "?").join(",");
    this.db
      .prepare(`UPDATE agent_office_inbox SET status = 'unread', read_at = NULL WHERE id IN (${placeholders}) AND status = 'read'`)
      .run(...messageIds);
  }

  markInboxRead(messageIds: string[]): void {
    if (messageIds.length === 0) return;
    const placeholders = messageIds.map(() => "?").join(",");
    this.db
      .prepare(
        `UPDATE agent_office_inbox
         SET status = 'read', read_at = ?
         WHERE id IN (${placeholders}) AND status = 'unread'`,
      )
      .run(isoNow(), ...messageIds);
  }

  /** Acknowledge those of `messageIds` that are letters addressed to `agentId`
   *  and not archived. A letter the run's prompt already delivered is `read`
   *  and acknowledges too — refusing it told the agent its own letter was not
   *  its own. Returns how many were acknowledged. */
  ackInboxFor(agentId: string, messageIds: string[]): number {
    if (!agentId || messageIds.length === 0) return 0;
    const placeholders = messageIds.map(() => "?").join(",");
    const res = this.db
      .prepare(
        `UPDATE agent_office_inbox
         SET status = 'read', read_at = COALESCE(read_at, ?)
         WHERE id IN (${placeholders}) AND to_agent_id = ? AND status IN ('unread', 'read')`,
      )
      .run(isoNow(), ...messageIds, agentId);
    return Number(res.changes ?? 0);
  }

  /** Agents (active, wake_on_inbox, no builtin handler) holding unread letters
   *  created before `olderThanIso` and — when given — at or after `newerThanIso`.
   *  Builtin-handler agents never run an LLM, so they can never ack a letter. */
  listAgentsWithUnackedInbox(olderThanIso: string, newerThanIso = ""): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.to_agent_id AS id
         FROM agent_office_inbox i JOIN agents a ON a.id = i.to_agent_id
         WHERE i.status = 'unread' AND i.created_at < ? AND i.created_at >= ?
           AND a.active = 1 AND COALESCE(a.wake_on_inbox, 1) = 1
           AND COALESCE(a.builtin_handler, '') = ''`,
      )
      .all(olderThanIso, newerThanIso) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /** Count one more wake attempt on exactly these unread letters (the ones actually
   *  surfaced in the wake goal — not every unread letter the agent holds). */
  bumpInboxWakeAttempts(messageIds: string[]): void {
    if (messageIds.length === 0) return;
    const ph = messageIds.map(() => "?").join(",");
    this.db
      .prepare(
        `UPDATE agent_office_inbox SET wake_attempts = wake_attempts + 1
         WHERE id IN (${ph}) AND status = 'unread'`,
      )
      .run(...messageIds);
  }

  /** Delivery failed before any work: return the original letters to the inbox. */
  restoreFailedInboxDelivery(agentId: string, messageIds: string[], refundAttempt = true): void {
    if (!messageIds.length) return;
    const ph = messageIds.map(() => "?").join(",");
    this.db.prepare(
      `UPDATE agent_office_inbox SET status = 'unread', read_at = NULL,
         wake_attempts = MAX(0, wake_attempts - ?)
       WHERE to_agent_id = ? AND id IN (${ph}) AND status IN ('unread', 'read')`,
    ).run(refundAttempt ? 1 : 0, agentId, ...messageIds);
  }

  /** Give back the wake attempt of letters a run took but could not finish through no fault of
   *  its own (the Claude usage limit cut it). Only letters still unread: one the run acknowledged
   *  before the cut stays done. */
  refundInboxWakeAttempt(agentId: string, messageIds: string[]): void {
    if (!messageIds.length) return;
    const ph = messageIds.map(() => "?").join(",");
    this.db.prepare(
      `UPDATE agent_office_inbox SET wake_attempts = MAX(0, wake_attempts - 1)
       WHERE to_agent_id = ? AND id IN (${ph}) AND status = 'unread'`,
    ).run(agentId, ...messageIds);
  }

  /** Archive (unread → archived, read_at stays NULL) letters that exhausted their wakes.
   *  Skips letters whose recipient agent has a run still 'running' or 'pending' — that
   *  run is the one processing the exhausting wake, so its letters must survive until
   *  it finishes (or fails) rather than being archived out from under it mid-run. */
  archiveExhaustedInbox(maxAttempts: number): AgentOfficeInboxMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_office_inbox
         WHERE status = 'unread' AND wake_attempts >= ?
           AND to_agent_id NOT IN (
             SELECT agent_id FROM agent_runs WHERE status IN ('running', 'pending')
           )`,
      )
      .all(maxAttempts) as AgentOfficeInboxMessage[];
    if (rows.length === 0) return rows;
    const ph = rows.map(() => "?").join(",");
    this.db
      .prepare(`UPDATE agent_office_inbox SET status = 'archived' WHERE id IN (${ph})`)
      .run(...rows.map((r) => r.id));
    return rows;
  }

  /** Full inbox listing for dashboard/debug views. */
  // ── Escalated questions (human-in-the-loop, via the chief's triage) ────
  // An agent stuck on an open question escalates via kernel_agents_ask_supervisor.
  // The chief triages everyone else's questions first (status 'triage') and
  // either answers them itself or escalates to the human (status 'pending'),
  // who picks an option from the My Office panel. The chief's own questions —
  // and anyone's when there is no active chief — go straight to 'pending'.
  createQuestion(input: {
    from_agent_id: string;
    flow_id?: string;
    meeting_id?: string;
    run_id?: string;
    question: string;
    context?: string;
    options: QuestionOption[];
    /** Skip the chief: the question goes straight to the human. */
    direct_to_human?: boolean;
    /** Alias of direct_to_human; also stored as for_operator=1. */
    for_operator?: boolean;
    /** What it is about (`app#2653:a-b`). Taken from the question text when not given. */
    subject_key?: string;
    /** The asker's kind of question (`approve-mr`); precedents are matched within one. */
    category?: string;
    /** The state of the subject's work item when asked. Defaults to the state its orchestrator last reported. */
    subject_state?: string;
  }): { id: string; status: "triage" | "pending" } {
    const id = newId();
    const askedAt = isoNow();
    const options = input.options.map(asTakeOption);
    const subject = (input.subject_key ?? "").trim().toLowerCase() || subjectKeyOf(input.question);
    const subjectState = (input.subject_state ?? "").trim() || (subject ? this.getSubjectState(input.flow_id ?? "", subject)?.state ?? "" : "");
    // The chief triages everyone else's questions; its own (or any question
    // when there is no active chief, or one the caller addresses to the human
    // explicitly) goes straight to the human.
    const toOperator = input.direct_to_human || input.for_operator;
    const chief = toOperator ? undefined : this.getTopAgent();
    const status: "triage" | "pending" = chief && chief.id !== input.from_agent_id ? "triage" : "pending";
    this.db
      .prepare(
        `INSERT INTO agent_questions
          (id, from_agent_id, flow_id, meeting_id, run_id, question, context, options, status, created_at, for_operator,
           subject_key, category, subject_state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, input.from_agent_id, input.flow_id ?? "", input.meeting_id ?? "", input.run_id ?? "",
        input.question, input.context ?? "", JSON.stringify(options), status, askedAt, toOperator ? 1 : 0,
        subject, normalizeCategory(input.category), subjectState,
      );
    this.events.emit("data.changed", { module: "agents", action: "question_asked" });
    if (status === "pending") this.toHuman(id);
    else this.events.emit("agent:question_triage", { question_id: id, agent_id: input.from_agent_id });
    return { id, status };
  }

  /**
   * A question reaching the operator: first what past decisions of its kind
   * suggest (recorded, so its precision is measured when the operator
   * answers). When the office lets that kind be answered by its precedent and
   * the precedent qualifies, it is answered and the operator is not asked.
   */
  private toHuman(id: string): void {
    const q = this.getQuestion(id);
    if (!q) return;
    try {
      const s = this.decisions.suggest(q);
      if (s) {
        this.decisions.record(q, s);
        if (this.autoAnswer && this.decisions.shouldAuto(q, s, this.envFacts.listOpen(q.flow_id).length) && this.autoAnswer(q, s)) return;
      }
    } catch (err) {
      log.warn(`decisions: suggestion for ${id} failed — asking the operator: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.emitQuestionForHuman(id);
  }

  /** Ring the operator's bell and send the asker's walker to My Office. Only
   *  for questions addressed to the human (status 'pending'): agent-to-chief
   *  traffic would drown both. */
  private emitQuestionForHuman(id: string): void {
    const q = this.getQuestion(id);
    if (!q) return;
    const agentName = this.getAgent(q.from_agent_id)?.name ?? "An agent";
    const options = q.options.map((o) => o.label);
    this.events.emit("agent:question_asked", {
      question_id: q.id,
      agent_id: q.from_agent_id,
      agent_name: agentName,
      question: q.question,
      context: q.context,
      options,
      run_id: q.run_id,
      asked_at: q.created_at,
    });
    this.events.emit("agent:flow:question_asked", {
      question_id: q.id,
      from_agent_id: q.from_agent_id,
      from_agent_name: agentName,
      flow_id: q.flow_id,
      question: q.question,
      options,
      ts: isoNow(),
    });
  }

  private mapQuestionRow(r: Record<string, unknown>): AgentQuestion {
    return {
      id: String(r.id),
      from_agent_id: String(r.from_agent_id),
      flow_id: String(r.flow_id ?? ""),
      meeting_id: String(r.meeting_id ?? ""),
      run_id: String(r.run_id ?? ""),
      question: String(r.question ?? ""),
      context: String(r.context ?? ""),
      options: (() => {
        try { return JSON.parse(String(r.options || "[]")); } catch { return []; }
      })(),
      status: String(r.status ?? "pending") as QuestionStatus,
      selected_option: String(r.selected_option ?? ""),
      selected_index: Number(r.selected_index ?? -1),
      answered_note: String(r.answered_note ?? ""),
      answered_at: r.answered_at == null ? null : String(r.answered_at),
      answered_by: String(r.answered_by ?? "") as AgentQuestion["answered_by"],
      chief_note: String(r.chief_note ?? ""),
      triage_started_at: r.triage_started_at == null ? null : String(r.triage_started_at),
      created_at: String(r.created_at ?? ""),
      opinion_status: String(r.opinion_status ?? "") as OpinionStatus,
      opinion_run_id: String(r.opinion_run_id ?? ""),
      opinion: (() => {
        if (!r.opinion_json) return null;
        try { return JSON.parse(String(r.opinion_json)) as Record<string, unknown>; } catch { return null; }
      })(),
      opinion_error: String(r.opinion_error ?? ""),
      opinion_at: r.opinion_at == null ? null : String(r.opinion_at),
      owed_at: r.owed_at == null ? null : String(r.owed_at),
      reminded_at: r.reminded_at == null ? null : String(r.reminded_at),
      for_operator: Number(r.for_operator ?? 0) === 1,
      subject_key: String(r.subject_key ?? ""),
      category: String(r.category ?? ""),
      answered_via: String(r.answered_via ?? ""),
      answered_actor: String(r.answered_actor ?? ""),
      subject_state: String(r.subject_state ?? ""),
      superseded_reason: String(r.superseded_reason ?? ""),
    };
  }

  /** The investigator started on this question. */
  startQuestionOpinion(id: string, runId: string): void {
    this.db.prepare(
      `UPDATE agent_questions SET opinion_status = 'running', opinion_run_id = ?, opinion_json = '', opinion_error = '', opinion_at = ? WHERE id = ?`,
    ).run(runId, isoNow(), id);
    this.events.emit("data.changed", { module: "agents", action: "question_opinion", question_id: id });
  }

  /** The investigator's run ended: its opinion, or why there is none. */
  finishQuestionOpinion(id: string, result: { opinion: Record<string, unknown> } | { error: string }): void {
    const ok = "opinion" in result;
    this.db.prepare(
      `UPDATE agent_questions SET opinion_status = ?, opinion_json = ?, opinion_error = ?, opinion_at = ? WHERE id = ?`,
    ).run(ok ? "ready" : "failed", ok ? JSON.stringify(result.opinion) : "", ok ? "" : result.error.slice(0, 4000), isoNow(), id);
    this.events.emit("data.changed", { module: "agents", action: "question_opinion", question_id: id });
  }

  /** Questions whose opinion is still being investigated. */
  listRunningOpinions(): AgentQuestion[] {
    return (this.db.prepare("SELECT * FROM agent_questions WHERE opinion_status = 'running'").all() as Record<string, unknown>[])
      .map((r) => this.mapQuestionRow(r));
  }

  /** The question an investigator run is working on. */
  getQuestionByOpinionRun(runId: string): AgentQuestion | undefined {
    if (!runId) return undefined;
    const r = this.db.prepare("SELECT * FROM agent_questions WHERE opinion_run_id = ?").get(runId) as Record<string, unknown> | undefined;
    return r ? this.mapQuestionRow(r) : undefined;
  }

  /** One of the kernel's own agents, by role ("question-investigator"). */
  getSystemAgentId(role: string): string {
    return (this.db.prepare("SELECT agent_id FROM agent_system_agents WHERE role = ?").get(role) as { agent_id: string } | undefined)?.agent_id ?? "";
  }

  setSystemAgentId(role: string, agentId: string): void {
    this.db.prepare("INSERT OR REPLACE INTO agent_system_agents (role, agent_id) VALUES (?, ?)").run(role, agentId);
  }

  getQuestion(id: string): AgentQuestion | undefined {
    const r = this.db.prepare("SELECT * FROM agent_questions WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapQuestionRow(r) : undefined;
  }

  // ── Chief's office: dismissed reports ─────────────────────────────
  /** Record runs the operator dismissed from the office. Returns how many were new. */
  dismissOfficeRuns(runIds: string[]): number {
    const now = new Date().toISOString();
    const ins = this.db.prepare("INSERT OR IGNORE INTO agent_office_dismissed (run_id, dismissed_at) VALUES (?, ?)");
    let added = 0;
    this.db.transaction(() => {
      for (const id of runIds) if (id) added += ins.run(id, now).changes;
    })();
    return added;
  }

  /** Bring dismissed runs back into the office. Returns how many were removed. */
  restoreOfficeRuns(runIds: string[]): number {
    const del = this.db.prepare("DELETE FROM agent_office_dismissed WHERE run_id = ?");
    let removed = 0;
    this.db.transaction(() => {
      for (const id of runIds) if (id) removed += del.run(id).changes;
    })();
    return removed;
  }

  listOfficeDismissed(): string[] {
    return (this.db.prepare("SELECT run_id FROM agent_office_dismissed ORDER BY dismissed_at").all() as Array<{ run_id: string }>)
      .map((r) => r.run_id);
  }

  /**
   * The project a question is about: the project of the run that raised it.
   * An office that serves several projects (Growth) asks from all of them, and
   * a card that names only the agent leaves the operator guessing which one.
   * Null for a question with no run, a run with no project, or no projects
   * module.
   */
  projectOfRun(runId: string): { id: string; name: string } | null {
    if (!runId) return null;
    try {
      const row = this.db
        .prepare("SELECT p.id, p.name FROM agent_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?")
        .get(runId) as { id: string; name: string } | undefined;
      return row ?? null;
    } catch {
      return null; // no projects table on this install
    }
  }

  /**
   * The project a question is about: its run's, else the only project its
   * office serves. The run itself stays without a project on purpose: a
   * project changes which tools and settings it gets. An office with several
   * projects, or none, stays null: naming one would be a guess.
   */
  projectOfQuestion(q: { run_id: string; flow_id: string }): { id: string; name: string } | null {
    const ofRun = this.projectOfRun(q.run_id);
    if (ofRun) return ofRun;
    try {
      const id = this.projectGate?.soleProject?.(q.flow_id) ?? null;
      if (!id) return null;
      return (this.db.prepare("SELECT id, name FROM projects WHERE id = ?").get(id) as { id: string; name: string } | undefined) ?? null;
    } catch {
      return null; // no projects table on this install
    }
  }

  listQuestions(opts?: { status?: QuestionStatus; answered_by?: "chief" | "human"; limit?: number }): AgentQuestion[] {
    let sql = "SELECT * FROM agent_questions WHERE 1=1";
    const params: unknown[] = [];
    if (opts?.status) { sql += " AND status = ?"; params.push(opts.status); }
    if (opts?.answered_by) { sql += " AND answered_by = ?"; params.push(opts.answered_by); }
    sql += " ORDER BY created_at DESC LIMIT ?";
    params.push(opts?.limit ?? 50);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapQuestionRow(r));
  }

  /** Record an answer. The chief answers questions in triage, the human the
   *  pending ones. Getting the answer to the asker is `answerAndDeliver`'s job. */
  answerQuestion(
    id: string,
    input: {
      selected_index: number; selected_option: string; note?: string; answered_by: "chief" | "human" | "rule";
      source?: { via: string; actor?: string };
    },
  ): { from_agent_id: string; question: string } | null {
    // A question whose item moved on is dismissed instead of answered, whoever answers it.
    if (this.supersedeIfStale(id)) return null;
    const q = this.getQuestion(id);
    if (!q) return null;
    const allowed = input.answered_by === "chief" ? ["triage"] : input.answered_by === "rule" ? ["pending"] : ["pending", "owed"];
    if (!allowed.includes(q.status)) return null;
    const r = this.db
      .prepare(
        `UPDATE agent_questions
         SET status='answered', selected_option=?, selected_index=?, answered_note=?, answered_at=?, answered_by=?,
             answered_via=?, answered_actor=?
         WHERE id=? AND status=?`,
      )
      .run(
        input.selected_option, input.selected_index, input.note ?? "", isoNow(), input.answered_by,
        input.source?.via ?? "", input.source?.actor ?? "", id, q.status,
      );
    if (r.changes === 0) return null;
    this.events.emit("data.changed", { module: "agents", action: "question_answered" });
    this.measureSuggestion(id);
    this.events.emit("agent:question_resolved", { question_id: id, status: "answered" });
    return { from_agent_id: q.from_agent_id, question: q.question };
  }

  /**
   * Close an environment fact and wake everyone who was waiting on it: one
   * letter each, from the headquarters, naming the subjects they parked.
   */
  closeEnvFact(input: { flow_id: string; key: string; by: string; note?: string }): { closed: boolean; woken: number; fact?: EnvFact } {
    const r = this.envFacts.close(input);
    if (!r) return { closed: false, woken: 0 };
    const byAgent = new Map<string, string[]>();
    for (const b of r.wake) byAgent.set(b.agent_id, [...(byAgent.get(b.agent_id) ?? []), b.subject_key].filter(Boolean));
    let woken = 0;
    for (const [agentId, subjects] of byAgent) {
      const agent = this.getAgent(agentId);
      if (!agent) continue;
      const id = newId();
      const subject = `ENV-OK: ${r.fact.key}`;
      const body =
        `The environment problem «${r.fact.key}» you were waiting on is closed (${r.fact.valid_from} → ${r.fact.valid_to}).` +
        (input.note ? `\n\n**Note:** ${input.note}` : "") +
        (subjects.length ? `\n\nResume what you parked on it: ${[...new Set(subjects)].join(", ")}.` : "\n\nResume what you parked on it.");
      this.db
        .prepare(
          `INSERT INTO agent_office_inbox (id, flow_id, from_agent_id, to_agent_id, subject, body, status, related_run_id, created_at, read_at)
           VALUES (?, ?, '__top_agent__', ?, ?, ?, 'unread', '', ?, NULL)`,
        )
        .run(id, agent.flow_id ?? "", agentId, subject, body, isoNow());
      this.events.emit("agent:inbox:posted", { message_id: id, flow_id: agent.flow_id ?? "", from_agent_id: "__top_agent__", to_agent_id: agentId, subject });
      woken++;
    }
    this.events.emit("data.changed", { module: "agents", action: "env_fact_closed" });
    this.events.emit("agent:env_fact_closed", { flow_id: input.flow_id, key: r.fact.key, woken });
    return { closed: true, woken, fact: r.fact };
  }

  /** Did the operator choose what past decisions suggested? Feeds the category's measured precision. */
  private measureSuggestion(id: string): void {
    try {
      const q = this.getQuestion(id);
      if (q) this.decisions.resolve(q);
    } catch (err) {
      log.warn(`decisions: measuring the suggestion for ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * The question left the operator (answered or dismissed): its "a cargo del
   * operador" letters still unread would relaunch the asker with "keep
   * waiting" for a question that is already closed. They are marked read.
   */
  markOwedLettersRead(id: string): number {
    const q = this.getQuestion(id);
    if (!q) return 0;
    return this.db
      .prepare(
        `UPDATE agent_office_inbox SET status = 'read', read_at = ?
         WHERE to_agent_id = ? AND from_agent_id = '__top_agent__' AND status = 'unread'
           AND subject = ? AND instr(body, 'a cargo del operador') > 0`,
      )
      .run(isoNow(), q.from_agent_id, `ANSWER: ${q.question.slice(0, 160)}`).changes;
  }

  /** A letter about a question to its asker (owed / dismissed notices). Subject keeps the ANSWER: prefix so AnswerQueue drains it. */
  postLetterAboutQuestion(id: string, subject: string, body: string): boolean {
    const q = this.getQuestion(id);
    const asker = q && this.getAgent(q.from_agent_id);
    if (!q || !asker) return false;
    this.db
      .prepare(
        `INSERT INTO agent_office_inbox
          (id, flow_id, from_agent_id, to_agent_id, subject, body, status, related_run_id, created_at, read_at)
         VALUES (?, ?, '__top_agent__', ?, ?, ?, 'unread', '', ?, NULL)`,
      )
      .run(newId(), asker.flow_id ?? "", q.from_agent_id, `ANSWER: ${subject.slice(0, 160)}`, body, isoNow());
    return true;
  }

  /** Leave an answered question's answer in the asker's inbox, for when it
   *  cannot be relaunched right away. The sender is the headquarters. */
  postAnswerToInbox(id: string): boolean {
    const q = this.getQuestion(id);
    if (!q || q.status !== "answered") return false;
    const asker = this.getAgent(q.from_agent_id);
    if (!asker) return false;
    const who = q.answered_by === "chief" ? "The chief" : q.answered_by === "rule" ? "A standing decision (the office's precedent)" : "Your supervisor";
    // The answer belongs to the project of the run that asked: the relaunch that reads it works for that project
    // (03/11: Growth runs relaunched with no project showed up in every project's panel).
    const project = q.run_id
      ? ((this.db.prepare("SELECT project_id FROM agent_runs WHERE id = ?").get(q.run_id) as { project_id: string | null } | undefined)?.project_id ?? null)
      : null;
    this.db
      .prepare(
        `INSERT INTO agent_office_inbox
          (id, flow_id, from_agent_id, to_agent_id, subject, body, status, related_run_id, created_at, read_at, project_id)
         VALUES (?, ?, '__top_agent__', ?, ?, ?, 'unread', '', ?, NULL, ?)`,
      )
      .run(
        newId(),
        asker.flow_id ?? "",
        q.from_agent_id,
        `ANSWER: ${q.question.slice(0, 160)}`,
        // The id travels with the answer: a host op that needs the operator's approval (a big DEV write)
        // asks for it, and without it the asker had to ask again (app#2677, 01/11: five times).
        `${who} answered your question (question_id: ${q.id}).\n\n**Question:** ${q.question}\n\n**Answer:** ${q.selected_option}` +
          (q.answered_note && q.answered_note !== q.selected_option ? `\n\n**Note:** ${q.answered_note}` : ""),
        isoNow(),
        project || null,
      );
    return true;
  }

  /** Agents with answers waiting unread in their inbox (question-delivery.ts). */
  agentsWithPendingAnswers(): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT to_agent_id FROM agent_office_inbox
         WHERE status = 'unread' AND from_agent_id = '__top_agent__' AND subject LIKE 'ANSWER:%'`,
      )
      .all() as Array<{ to_agent_id: string }>;
    return rows.map((r) => r.to_agent_id);
  }

  /** Chief hands a question to the human. */
  escalateQuestion(id: string, reason: string): boolean {
    const r = this.db
      .prepare("UPDATE agent_questions SET status='pending', chief_note=? WHERE id=? AND status='triage'")
      .run(reason, id);
    if (r.changes === 0) return false;
    this.events.emit("data.changed", { module: "agents", action: "question_escalated" });
    this.toHuman(id);
    return true;
  }

  markTriageStarted(ids: string[]): void {
    if (ids.length === 0) return;
    const ph = ids.map(() => "?").join(",");
    this.db.prepare(`UPDATE agent_questions SET triage_started_at=? WHERE status='triage' AND id IN (${ph})`).run(isoNow(), ...ids);
  }

  /** Questions stuck in triage since before `olderThanIso` go to the human. */
  expireTriage(olderThanIso: string): number {
    const rows = this.db
      .prepare("SELECT id FROM agent_questions WHERE status='triage' AND created_at < ?")
      .all(olderThanIso) as Array<{ id: string }>;
    let n = 0;
    for (const { id } of rows) {
      if (this.escalateQuestion(id, "auto-escalated: the chief did not triage this question in time")) n++;
    }
    return n;
  }

  hasRunningRun(agentId: string): boolean {
    return this.listRuns({ agent_id: agentId, status: "running", limit: 1 }).length > 0;
  }

  /** The operator chose a task option, or changed to another: the question stays open ('owed') until "Listo". */
  markOwed(
    id: string,
    input: { selected_index: number; selected_option: string; note?: string; source?: { via: string; actor?: string } },
  ): AgentQuestion | null {
    if (this.supersedeIfStale(id)) return null;
    const r = this.db
      .prepare(
        `UPDATE agent_questions SET status='owed', selected_option=?, selected_index=?, answered_note=?, owed_at=?, answered_by='human',
                answered_via=?, answered_actor=?
         WHERE id=? AND (status='pending' OR (status='owed' AND selected_index<>?))`,
      )
      .run(input.selected_option, input.selected_index, input.note ?? "", isoNow(), input.source?.via ?? "", input.source?.actor ?? "", id, input.selected_index);
    if (r.changes === 0) return null;
    this.events.emit("data.changed", { module: "agents", action: "question_owed" });
    this.events.emit("agent:question_owed", { question_id: id });
    return this.getQuestion(id) ?? null;
  }

  /** Hold or snooze a work item (see SubjectHoldsService). The office's dashboards refresh. */
  placeSubjectHold(input: {
    flow_id: string; subject_key: string; kind: HoldKind; reason: string; owner: string;
    until?: string | null; minutes?: number; notify_agent_id?: string;
  }): SubjectHold {
    const hold = this.holds.place(input);
    this.events.emit("data.changed", { module: "agents", action: "subject_hold_placed" });
    return hold;
  }

  /**
   * Lift a hold. The agent named to be told gets a HOLD-LIFTED letter from the
   * headquarters (and is woken by it like by any letter). Null when the hold is
   * unknown or no longer active.
   */
  liftSubjectHold(id: string, by: string): SubjectHold | null {
    const hold = this.holds.lift(id, by);
    if (!hold) return null;
    this.events.emit("data.changed", { module: "agents", action: "subject_hold_lifted" });
    const agent = hold.notify_agent_id ? this.getAgent(hold.notify_agent_id) : undefined;
    if (agent) {
      const letterId = newId();
      const subject = `HOLD-LIFTED ${hold.subject_key}`;
      const body = `${by || "Someone"} lifted the ${hold.kind} on ${hold.subject_key} («${hold.reason}», placed by ${hold.owner || "unknown"} ` +
        `at ${hold.created_at}). It can move again.\n\n\`\`\`json\n${JSON.stringify({ key: hold.subject_key, hold_id: hold.id, lifted_by: by })}\n\`\`\``;
      this.db
        .prepare(
          `INSERT INTO agent_office_inbox (id, flow_id, from_agent_id, to_agent_id, subject, body, status, related_run_id, created_at, read_at)
           VALUES (?, ?, '__top_agent__', ?, ?, ?, 'unread', '', ?, NULL)`,
        )
        .run(letterId, agent.flow_id ?? "", agent.id, subject, body, isoNow());
      this.events.emit("agent:inbox:posted", { message_id: letterId, flow_id: agent.flow_id ?? "", from_agent_id: "__top_agent__", to_agent_id: agent.id, subject });
    }
    return hold;
  }

  /** The state an office orchestrator last reported for a work item, or null. */
  getSubjectState(flowId: string, subjectKey: string): { state: string; updated_at: string; updated_by: string } | null {
    const key = subjectKey.trim().toLowerCase();
    if (!key) return null;
    return (this.db
      .prepare("SELECT state, updated_at, updated_by FROM agent_subject_states WHERE flow_id=? AND subject_key=?")
      .get(flowId, key) as { state: string; updated_at: string; updated_by: string } | null) ?? null;
  }

  /**
   * An office orchestrator reports where a work item is now. Every open
   * question on it that was asked in another state is stale: it is dismissed
   * by rule, with the reason, and nobody gets a letter (the orchestrator that
   * reports the move already knows). Returns the ids it dismissed.
   */
  setSubjectState(input: { flow_id: string; subject_key: string; state: string; by?: string }): { state: string; superseded: string[] } {
    const key = input.subject_key.trim().toLowerCase();
    const state = input.state.trim();
    if (!key || !state) throw new Error("subject_key and state are required");
    this.db
      .prepare(
        `INSERT INTO agent_subject_states (flow_id, subject_key, state, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (flow_id, subject_key) DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
      )
      .run(input.flow_id, key, state, isoNow(), input.by ?? "");
    const open = this.db
      .prepare(`SELECT id FROM agent_questions WHERE flow_id=? AND subject_key=? AND status IN ('triage','pending','owed')
                AND subject_state <> '' AND subject_state <> ?`)
      .all(input.flow_id, key, state) as Array<{ id: string }>;
    const superseded = open.map((r) => r.id).filter((id) => this.supersedeIfStale(id) !== null);
    return { state, superseded };
  }

  /**
   * When the question's work item is no longer in the state it was asked in,
   * dismiss the question by rule and return why; otherwise null. Called before
   * any answer is applied, so a late answer never acts on an item that moved on.
   */
  supersedeIfStale(id: string): string | null {
    const q = this.getQuestion(id);
    if (!q || !q.subject_state || !["triage", "pending", "owed"].includes(q.status)) return null;
    const now = this.getSubjectState(q.flow_id, q.subject_key);
    if (!now || now.state === q.subject_state) return null;
    const reason = `item ${q.subject_key} moved from ${q.subject_state} to ${now.state}`;
    const r = this.db
      .prepare(`UPDATE agent_questions SET status='dismissed', answered_at=?, answered_by='rule', answered_note=?, superseded_reason=?
                WHERE id=? AND status=?`)
      .run(isoNow(), reason, reason, id, q.status);
    if (r.changes === 0) return null;
    if (q.status === "owed") this.markOwedLettersRead(id);
    this.events.emit("data.changed", { module: "agents", action: "question_dismissed" });
    this.events.emit("agent:question_resolved", { question_id: id, status: "dismissed" });
    return reason;
  }

  /** Dismiss a question waiting on the operator. Returns it as it was, or null. */
  dismissQuestion(id: string, source?: { via: string; actor?: string }): AgentQuestion | null {
    const before = this.getQuestion(id);
    if (!before || (before.status !== "pending" && before.status !== "owed")) return null;
    const r = this.db
      .prepare("UPDATE agent_questions SET status='dismissed', answered_at=?, answered_via=?, answered_actor=? WHERE id=? AND status=?")
      .run(isoNow(), source?.via ?? "", source?.actor ?? "", id, before.status);
    if (r.changes === 0) return null;
    this.measureSuggestion(id);
    this.events.emit("data.changed", { module: "agents", action: "question_dismissed" });
    this.events.emit("agent:question_resolved", { question_id: id, status: "dismissed" });
    return before;
  }

  /** Questions on the operator with nothing new since `olderThanIso` (24 h reminders). */
  listRemindable(olderThanIso: string): AgentQuestion[] {
    return (this.db
      .prepare(`SELECT * FROM agent_questions WHERE status IN ('pending','owed')
                AND max(coalesce(reminded_at, ''), coalesce(owed_at, ''), created_at) < ? ORDER BY created_at`)
      .all(olderThanIso) as Record<string, unknown>[]).map((r) => this.mapQuestionRow(r));
  }

  markReminded(id: string): void {
    this.db.prepare("UPDATE agent_questions SET reminded_at=? WHERE id=?").run(isoNow(), id);
  }

  listInbox(
    agentId: string,
    opts?: {
      status?: "unread" | "read" | "archived";
      limit?: number;
      /** Same scoping as getUnreadInbox: undefined = all, null = no project, id = none + that project. */
      projectId?: string | null;
      /**
       * With status "unread": also the letters marked read at or after this
       * instant. A run's system prompt delivers its unread letters and marks
       * them read before the first turn, so from inside that run "unread"
       * alone came back empty while the wake-up goal said there were letters.
       */
      alsoReadSince?: string;
    },
  ): AgentOfficeInboxMessage[] {
    let sql = "SELECT * FROM agent_office_inbox WHERE to_agent_id = ?";
    const params: unknown[] = [agentId];
    if (opts?.status === "unread" && opts.alsoReadSince) {
      sql += " AND (status = 'unread' OR (status = 'read' AND read_at >= ?))";
      params.push(opts.alsoReadSince);
    } else if (opts?.status) {
      sql += " AND status = ?";
      params.push(opts.status);
    }
    if (opts?.projectId === null) {
      sql += " AND project_id IS NULL";
    } else if (typeof opts?.projectId === "string") {
      sql += " AND (project_id IS NULL OR project_id = ?)";
      params.push(opts.projectId);
    }
    sql += " ORDER BY created_at DESC";
    if (opts?.limit) {
      sql += " LIMIT ?";
      params.push(opts.limit);
    }
    return this.db.prepare(sql).all(...params) as AgentOfficeInboxMessage[];
  }

  /** Find an agent by exact name within a specific flow. Used to resolve
   *  `to_agent_name` into a UUID when posting to the office inbox. */
  /**
   * The one active agent with this exact name (case-insensitive) anywhere in
   * the fleet, or undefined when there is none or more than one. Lets an
   * agent address a colleague in another office by name, which is all the
   * fleet directory lists for other offices.
   */
  findAgentByUniqueName(name: string): Agent | undefined {
    const rows = this.db
      .prepare("SELECT * FROM agents WHERE active = 1 AND lower(name) = lower(?) LIMIT 2")
      .all(name.trim()) as Agent[];
    return rows.length === 1 ? rows[0] : undefined;
  }

  findAgentByNameInFlow(flowId: string, name: string): Agent | undefined {
    return this.db
      .prepare("SELECT * FROM agents WHERE flow_id = ? AND name = ? LIMIT 1")
      .get(flowId, name) as Agent | undefined;
  }

  /** @see AgentConversationsService.computeTopicHash */
  static computeTopicHash(topic: string): string {
    return AgentConversationsService.computeTopicHash(topic);
  }

  // ── Dashboard Widgets ────────────────────────────

  /** Get agents flagged for dashboard display + their last completed run result */
  getFlowWidgets(): Array<{
    agent_id: string;
    agent_name: string;
    description: string;
    flow_id: string;
    result: string;
    completed_at: string | null;
    status: string;
    tokens_used: number;
  }> {
    return this.db
      .prepare(
        `SELECT a.id AS agent_id, a.name AS agent_name, a.description, a.flow_id,
                COALESCE(r.result, '') AS result,
                r.completed_at, COALESCE(r.status, '') AS status,
                COALESCE(r.tokens_used, 0) AS tokens_used
         FROM agents a
         LEFT JOIN agent_runs r ON r.id = (
           SELECT id FROM agent_runs
           WHERE agent_id = a.id AND status = 'completed'
           ORDER BY completed_at DESC LIMIT 1
         )
         WHERE a.show_on_dashboard = 1 AND a.active = 1
         ORDER BY a.name`,
      )
      .all() as Array<{
      agent_id: string;
      agent_name: string;
      description: string;
      flow_id: string;
      result: string;
      completed_at: string | null;
      status: string;
      tokens_used: number;
    }>;
  }

  /** Full graph data for visualization */
  getAgentGraph(flowId?: string, overview = false): {
    agents: Agent[];
    chains: AgentChain[];
    triggers: EventTrigger[];
    schedules: AgentSchedule[];
    recentRuns: AgentRun[];
    overviewRuns?: OverviewRun[];
    stats: Record<string, { total_runs: number; completed: number; failed: number; success_rate: number }>;
    flows: AgentFlow[];
    ranks: AgentRank[];
    /** Agents busy on work that is not a run of theirs (sdk/agent-busy.ts), by id, with what they are on. */
    busy: Array<{ agent_id: string; tag: string; title: string }>;
  } {
    // Include inactive agents so the 3D can render pending-approval ones
    // dimmed instead of hiding them entirely. The frontend differentiates
    // by reading `a.active` per agent.
    const agents = this.listAgents({ flow_id: flowId });
    const knownIds = new Set(agents.map(a => a.id));
    const chains = this.listChains().filter(
      c => knownIds.has(c.source_agent_id) && knownIds.has(c.target_agent_id),
    );
    const triggers = this.db
      .prepare("SELECT * FROM agent_event_triggers WHERE active = 1 ORDER BY created_at DESC")
      .all() as EventTrigger[];
    const schedules = this.db
      .prepare("SELECT * FROM agent_schedules WHERE active = 1 ORDER BY created_at DESC")
      .all() as AgentSchedule[];
    // The latest 50, plus every run still open however old: the dashboard reads who is working from this list, and a
    // busy instance pushes an open run out of the latest 50 within minutes. A run it saw start live and missed the end of
    // (a socket reconnect) then stayed "working" for good, as nothing it polled said otherwise.
    const recentRuns = this.db
      .prepare(
        // Project the AgentRun contract before SQLite materializes embedding blobs.
        `SELECT id, agent_id, trigger_type, trigger_payload, goal, status, result, error,
                steps_count, tokens_used, started_at, completed_at, created_at,
                parent_run_id, parent_agent_id, depth, conditions, project_id
           FROM agent_runs WHERE id IN (SELECT id FROM agent_runs ORDER BY created_at DESC LIMIT 50)
            OR status IN ('running', 'pending')
         ORDER BY created_at DESC`,
      )
      .all() as AgentRun[];

    const stats: Record<string, { total_runs: number; completed: number; failed: number; success_rate: number }> = {};
    for (const id of knownIds) {
      stats[id] = { total_runs: 0, completed: 0, failed: 0, success_rate: 0 };
    }
    // idx_agent_runs_agent_status covers both the grouping and the count.
    if (agents.length) {
      const filter = flowId ? "WHERE agent_id IN (SELECT id FROM agents WHERE flow_id = ?)" : "";
      const counts = this.db.prepare(
        `SELECT agent_id, status, COUNT(*) AS n FROM agent_runs ${filter} GROUP BY agent_id, status`,
      ).all(...(flowId ? [flowId] : [])) as Array<{ agent_id: string; status: string; n: number }>;
      for (const row of counts) {
        if (!knownIds.has(row.agent_id)) continue;
        const entry = stats[row.agent_id];
        entry.total_runs += row.n;
        if (row.status === "completed") entry.completed = row.n;
        if (row.status === "failed") entry.failed = row.n;
      }
      for (const entry of Object.values(stats)) {
        if (entry.total_runs) entry.success_rate = Math.round((entry.completed / entry.total_runs) * 100);
      }
    }

    const flows = this.listFlows();
    const ranks = this.listRanks();
    // Reported by id or by slug; the dashboard knows agents by id.
    const byKey = new Map<string, string>();
    for (const a of agents as Array<Agent & { slug?: string | null }>) { byKey.set(a.id, a.id); if (a.slug) byKey.set(a.slug, a.id); }
    const busy = listAgentsBusy().flatMap((b) => {
      const id = byKey.get(b.agent);
      return id ? [{ agent_id: id, tag: b.tag ?? "", title: b.title ?? "" }] : [];
    });
    const graph = { agents, chains, triggers, schedules, recentRuns, stats, flows, ranks, busy };
    if (!overview) return graph;

    // Pollers can fill the entire recent window. Keep that window intact for
    // KPIs and fetch only short previews for the independent overview list.
    const modelAgents = agents.filter(a => !a.builtin_handler).map(a => a.id);
    const overviewRuns = modelAgents.length ? this.db.prepare(
      `SELECT id, agent_id, status, started_at, completed_at, project_id,
              substr(result, 1, 400) AS result, substr(error, 1, 400) AS error
         FROM agent_runs INDEXED BY idx_agent_runs_created
        WHERE status IN ('completed', 'failed', 'cancelled')
          AND agent_id IN (SELECT value FROM json_each(?))
        ORDER BY created_at DESC LIMIT 14`,
    ).all(JSON.stringify(modelAgents)) as OverviewRun[] : [];
    return { ...graph, overviewRuns };
  }
}
