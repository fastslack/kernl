import type {
  ExtensibleModule,
  DashboardDescriptor,
  ModuleContext,
  ResourceProvider,
  ToolDefinition,
} from "../../core/types.js";
import { runMigrations } from "../../core/db/migrations.js";
import { byLang, isKernelLanguage } from "../../sdk/lang.js";
import { agentsMigrations } from "./migrations.js";
import { AgentService } from "./service.js";
import { agentAllowedTools } from "./agent-fields.js";
import { setCodeSkillWriteGuard } from "../meta/code-skills.js";
import { doneCheckWriteGuard } from "./done-check-guard.js";
import { AgentExecutor } from "./executor.js";
import type { SandboxDriverRegistry } from "../../core/sandbox/registry.js";
import { ReactiveEngine } from "./reactive-engine.js";
import { AgentScheduler } from "./scheduler.js";
import { autoResumePolicy } from "./run-resume.js";
import { workspaceSpecTools } from "./workspace-spec-tools.js";
import { QuestionTriager } from "./question-triager.js";
import { UnattendedAskWatcher } from "./unattended-asks.js";
import { llm } from "../../core/llm/client.js";
import { AnswerQueue, answerByPrecedent } from "./question-delivery.js";
import { KernlBugService } from "./kernl-bugs-service.js";
import { kernlBugTools } from "./kernl-bugs-tools.js";
import { commentOnRepeat } from "./kernl-bugs-github.js";
import { auditHostPaths } from "./host-path-audit.js";
import { agentsTools } from "./tools.js";
import { AgentExperienceGraph } from "./services/experience-graph.js";
import { DecisionGraph } from "./services/decision-graph.js";
import { EvolutionGraph } from "./services/evolution-graph.js";
import type { GraphDriver } from "../../core/db-drivers/graph-driver.js";
import { auditTools } from "./audit-tools.js";
import { createAnalysisResourceProvider, createSkillResourceProvider } from "./resources.js";
import { log } from "../../core/logger.js";
import { onGraphReplaced } from "../../core/graph-backfill.js";
import { createChatProviders, initProviderStatus } from "../../core/llm/chat-adapters.js";
import { queryAgents, queryAgentsList } from "./dashboard-queries.js";
import type { SqliteDb } from "../../core/db/sqlite.js";
import { currentScope, refAllowed, type Scope } from "../../core/scope.js";

/** The ids of the agents a scope reaches. */
function agentsInScope(db: SqliteDb, scope: Scope): string[] {
  try {
    const rows = db.prepare("SELECT id FROM agents").all() as Array<{ id: string }>;
    return rows.map((r) => r.id).filter((id) => refAllowed(scope, id, "read"));
  } catch {
    return [];
  }
}
import type {
  AltExecutorLike,
  EvalServiceLike,
  MeetingExecutorLike,
  WorkspaceServiceLike,
  ReflectionOptimizerLike,
  WorkspaceEvolverLike,
  ProjectGateLike,
} from "./advanced-types.js";
import type { EmbeddingsClient } from "../../core/embeddings/client.js";

/**
 * The host-folder audit waits this long after init: the notification channels
 * are extensions that register after the core modules, and a send before them
 * reaches nobody (and would be retried on the next boot anyway).
 */
const HOST_PATH_AUDIT_DELAY_MS = 60_000;

/**
 * Public surface of the agents module.
 *
 * The "advanced" capabilities (claude-code executor, auto-eval, meetings,
 * workspaces, prompt/workspace evolvers, debate/inbox/conversation engines)
 * live in the `ext:agent-advanced` extension. They wire themselves in via
 * the `register*()` methods below; the core knows them only structurally
 * through `./advanced-types.ts`.
 */
export interface AgentsModule extends ExtensibleModule {
  getService(): AgentService | null;
  getExecutor(): AgentExecutor | null;
  getReactiveEngine(): ReactiveEngine | null;
  getScheduler(): AgentScheduler | null;

  // ── Extension registration seam ──────────────────────────
  registerAltExecutor(type: string, executor: AltExecutorLike): void;
  registerEvalService(svc: EvalServiceLike): void;
  registerMeetingExecutor(svc: MeetingExecutorLike): void;
  registerWorkspaceService(svc: WorkspaceServiceLike): void;
  registerReflectionOptimizer(svc: ReflectionOptimizerLike): void;
  registerWorkspaceEvolver(svc: WorkspaceEvolverLike): void;
  /** Projects seam (src/modules/projects): createRun validates project_id through it. */
  registerProjectGate(gate: ProjectGateLike): void;

  // ── Live accessors used by other stages (http routes, services) ──
  getWorkspaceService(): WorkspaceServiceLike | null;
  getReflectionOptimizer(): ReflectionOptimizerLike | null;
  /** LifeKernl's own bug reports (kernl-bugs-service.ts); null before initialize. */
  getKernlBugs(): KernlBugService | null;
  getWorkspaceEvolver(): WorkspaceEvolverLike | null;
  getMeetingExecutor(): MeetingExecutorLike | null;
  getAltExecutor(type: string): AltExecutorLike | null;

  /** Inject a sandbox registry. Stashed and forwarded to any alt executor
   *  registered later (the bootstrap drivers stage calls this BEFORE the
   *  agent-advanced extension loads). */
  setSandboxRegistry(registry: SandboxDriverRegistry): void;

  /**
   * Inject the kernel-wide EmbeddingsClient. The agents module initialises
   * BEFORE createEmbeddingsClient resolves, so bootstrap calls this after.
   * Null is acceptable — write-time embedding silently no-ops and the
   * reader degrades to lexical. Safe to call multiple times (last wins).
   */
  setEmbeddingsClient(client: EmbeddingsClient | null): void;
}

export function createAgentsModule(): AgentsModule {
  let tools: ToolDefinition[] = [];
  let agentService: AgentService | null = null;
  let agentExecutor: AgentExecutor | null = null;
  let reactiveEngine: ReactiveEngine | null = null;
  let agentScheduler: AgentScheduler | null = null;
  let questionTriager: QuestionTriager | null = null;
  let answerQueue: AnswerQueue | null = null;
  let answerSweepTimer: ReturnType<typeof setTimeout> | null = null;
  let kernlBugs: KernlBugService | null = null;
  let hostPathAuditTimer: ReturnType<typeof setTimeout> | null = null;
  let experienceSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let experienceSyncHandler: ((payload: unknown) => void) | null = null;
  let reembeddedHandler: ((payload: { table: string; ids: string[]; model: string }) => void) | null = null;
  let evalFailingHandler: ((payload: unknown) => void) | null = null;
  let eventsRef: ModuleContext["events"] | null = null;
  let decisionGraph: DecisionGraph | null = null;
  let decisionSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let evolutionSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let evolutionSyncEvery: ReturnType<typeof setInterval> | null = null;
  const decisionSyncHandlers: Array<[string, (p: unknown) => void]> = [];
  /** Unsubscribes from graphReplaced(): both projections start over on a new store. */
  const graphReplacedUnsubs: Array<() => void> = [];

  // Advanced-capability slots — populated when `ext:agent-advanced` registers.
  const altExecutors = new Map<string, AltExecutorLike>();
  let evalService: EvalServiceLike | null = null;
  let meetingExecutor: MeetingExecutorLike | null = null;
  let workspaceService: WorkspaceServiceLike | null = null;
  let reflectionOptimizer: ReflectionOptimizerLike | null = null;
  let workspaceEvolver: WorkspaceEvolverLike | null = null;

  // Stashed sandbox registry — wired by bootstrap BEFORE the advanced
  // extension loads, so we keep it and forward to alt executors as they
  // register.
  let stashedSandboxRegistry: SandboxDriverRegistry | null = null;

  return {
    name: "agents",

    async initialize(ctx: ModuleContext) {
      // Migration 18 introduces an 'agent_messages' table for the conversation
      // system. The external-agents module historically owned that name with a
      // different schema. Rename the legacy table out of the way before running
      // migrations — idempotent, only acts when the legacy schema is detected.
      renameLegacyAgentMessages(ctx.sqlite);

      runMigrations(ctx.sqlite, "agents", agentsMigrations);

      agentService = new AgentService(ctx.sqlite, ctx.events, ctx.config);
      // A done check is a saved code skill: no agent run may rewrite one.
      setCodeSkillWriteGuard(doneCheckWriteGuard(ctx.sqlite));

      // Shared experience graph: runs, tools and learnings projected into the
      // active graph driver so one agent's learnings can reach the others. The
      // db drivers start after core modules initialize, so the first sync is
      // deferred; after that, every finished run brings the graph up to date
      // (coalesced, since offices finish runs in bursts).
      if (ctx.config.agents?.sharedLearnings !== false) {
        const service = agentService;
        const experience = new AgentExperienceGraph(
          ctx.sqlite,
          () => ctx.graph,
          () => service.getEmbeddingsClient()?.model ?? null,
          () => service.getEmbeddingsClient()?.dim ?? null,
        );
        service.setExperienceGraph(experience);
        const scheduleSync = (delayMs: number) => {
          if (experienceSyncTimer) return;
          experienceSyncTimer = setTimeout(() => {
            experienceSyncTimer = null;
            experience
              .sync()
              .then(() => {
                // An embedded graph loading a large store can still be coming
                // up; try again rather than wait for the next finished run.
                if (!experience.available) scheduleSync(30_000);
              })
              .catch((err) =>
                log.warn(`Agent experience graph: sync failed — ${err instanceof Error ? err.message : String(err)}`),
              );
          }, delayMs);
          experienceSyncTimer.unref?.();
        };
        experienceSyncHandler = () => scheduleSync(5_000);
        eventsRef = ctx.events;
        ctx.events.on("agent:flow:run_completed", experienceSyncHandler);
        // Learnings re-embedded under a new model reach the graph on the next
        // pass (other tables' batches carry nothing the graph holds).
        reembeddedHandler = (payload) => {
          if (payload?.table === "agent_learnings") scheduleSync(5_000);
        };
        ctx.events.on("embeddings:reembedded", reembeddedHandler);
        graphReplacedUnsubs.push(onGraphReplaced(() => scheduleSync(1_000)));
        scheduleSync(15_000);
      }

      // Self-evaluation is where learnings come from; when it keeps failing,
      // agents silently stop learning. Tell the user on their channels.
      evalFailingHandler = (payload: unknown) => {
        const p = (payload ?? {}) as { streak?: number; last_error?: string };
        // Anything that is not a known language keeps reading in Spanish, as before.
        const lang = isKernelLanguage(ctx.config.language) ? ctx.config.language : "es";
        ctx.notifier
          .send({
            title: byLang(lang, {
              es: "LifeKernl: la autoevaluación de agentes está fallando",
              en: "LifeKernl: agent self-evaluation is failing",
              nl: "LifeKernl: de zelfevaluatie van agents mislukt",
            }),
            body: byLang(lang, {
              es: `${p.streak ?? "Varios"} intentos seguidos fallaron, así que los agentes no están aprendiendo. Último error: ${p.last_error ?? "desconocido"}. Revisá el proveedor de AGENTS_EVAL_PROVIDER.`,
              en: `${p.streak ?? "Several"} attempts in a row failed, so agents are not learning. Last error: ${p.last_error ?? "unknown"}. Check the AGENTS_EVAL_PROVIDER provider.`,
              nl: `${p.streak ?? "Meerdere"} pogingen achter elkaar zijn mislukt, dus de agents leren niet. Laatste fout: ${p.last_error ?? "onbekend"}. Controleer de provider van AGENTS_EVAL_PROVIDER.`,
            }),
            priority: "high",
            source: "agents",
          })
          .catch((err: unknown) => log.warn(`Eval-failing notification not sent: ${String(err)}`));
      };
      eventsRef = ctx.events;
      ctx.events.on("agent:eval:failing", evalFailingHandler);
      // Offices that predate lots (migration 50) get theirs now, biggest first.
      try {
        agentService.syncLots();
      } catch (err) {
        log.warn(`Office lot backfill failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      // Runs the last process left in flight: the ones with a fresh
      // checkpoint resume once the scheduler starts (every tool is wired by
      // then); the rest are failed as before.
      const recovered = agentService.recoverStaleRuns(autoResumePolicy());
      agentExecutor = new AgentExecutor();
      agentExecutor.setConfig(ctx.config);

      // Initialize provider quota tracking (persists across requests)
      initProviderStatus(ctx.sqlite);

      // Set up LLM providers (reusing chat's provider infrastructure)
      const providers = createChatProviders({ claudeCode: ctx.config.claudeCode });
      const defaultProvider = ctx.config.agents?.defaultProvider || ctx.config.chat.defaultProvider || "claude";
      agentExecutor.setProviders(providers, defaultProvider);

      // Reactive engine and scheduler
      reactiveEngine = new ReactiveEngine(
        agentService,
        agentExecutor,
        ctx.events,
        ctx.systemRegistry,
      );

      const pollMs = ctx.config.agents?.pollIntervalMs ?? 30_000;
      agentScheduler = new AgentScheduler(
        agentService,
        agentExecutor,
        ctx.events,
        pollMs,
        ctx.config.timezone,
        ctx.systemRegistry,
        ctx.config.agents?.learningCleanupIntervalMs ?? 3_600_000,
        ctx.config.agents?.learningMinConfidence ?? 0.15,
      );
      agentScheduler.setPendingResumes(recovered.resume);

      // Office agents' questions reach the chief in batches; see question-triager.ts.
      questionTriager = new QuestionTriager(agentService, agentExecutor, ctx.events);
      questionTriager.start();

      // A category the office put on `auto` is answered by its precedent while
      // the precedent's measured precision holds (decisions-service.ts).
      {
        const service = agentService;
        const executor = agentExecutor;
        service.setAutoAnswer((q, s) => answerByPrecedent(service, executor, ctx.events, q, s));
      }

      // Questions, decisions, subjects and environment facts in the graph
      // (decision-graph.ts): brought up to date a few seconds after each change.
      {
        const dg = new DecisionGraph(ctx.sqlite, () => ctx.graph);
        decisionGraph = dg;
        agentService.setDecisionGraph(dg);
        const schedule = (delayMs: number) => {
          if (decisionSyncTimer) return;
          decisionSyncTimer = setTimeout(() => {
            decisionSyncTimer = null;
            dg.sync()
              .then((n) => { if (n >= 2000) schedule(1_000); })
              .catch((err) => log.debug(`decision graph: sync failed — ${err instanceof Error ? err.message : String(err)}`));
          }, delayMs);
          decisionSyncTimer.unref?.();
        };
        for (const name of ["agent:question_asked", "agent:question_triage", "agent:question_resolved", "agent:question_owed", "agent:env_fact_closed"]) {
          const fn = () => schedule(3_000);
          decisionSyncHandlers.push([name, fn]);
          ctx.events.on(name as never, fn as never);
        }
        eventsRef = ctx.events;
        graphReplacedUnsubs.push(onGraphReplaced(() => schedule(1_000)));
        schedule(20_000);
      }

      // Instruction versions and improvement cycles in the graph
      // (evolution-graph.ts). Both tables are small and a pass that finds
      // nothing changed costs two COUNTs, so a timer is enough.
      {
        const eg = new EvolutionGraph(ctx.sqlite, () => ctx.graph);
        const schedule = (delayMs: number) => {
          if (evolutionSyncTimer) return;
          evolutionSyncTimer = setTimeout(() => {
            evolutionSyncTimer = null;
            eg.sync()
              .then((n) => { if (n > 0) log.debug(`evolution graph: ${n} version(s) and cycle(s) projected`); })
              .catch((err) => log.debug(`evolution graph: sync failed — ${err instanceof Error ? err.message : String(err)}`));
          }, delayMs);
          evolutionSyncTimer.unref?.();
        };
        evolutionSyncEvery = setInterval(() => schedule(0), 5 * 60_000);
        evolutionSyncEvery.unref?.();
        graphReplacedUnsubs.push(onGraphReplaced(() => schedule(1_000)));
        schedule(25_000);
      }

      // Answers filed while the asker was busy: relaunch it once its run ends,
      // with all of them. The sweep picks up the ones already waiting, after
      // the providers have had time to come up.
      answerQueue = new AnswerQueue(agentService, agentExecutor, ctx.events);
      answerQueue.start();
      const queue = answerQueue;
      // The boot sweep is scheduled work: a kernel told to run nothing on its own
      // (AGENTS_SCHEDULER=off — a demo, a rehearsal on a copy of real data)
      // relaunches no one for answers already waiting. An answer filed now still does.
      if (process.env.AGENTS_SCHEDULER?.trim().toLowerCase() !== "off") {
        answerSweepTimer = setTimeout(() => {
          answerSweepTimer = null;
          const n = queue.sweep();
          if (n > 0) log.info(`answers: ${n} agent(s) have answers waiting — relaunching them`);
        }, 60_000);
      }

      // An unattended run that left something for the operator without asking: file the question for it.
      new UnattendedAskWatcher(agentService, ctx.events, (o) => llm().chatJson(o)).start();
      // A question the office already has open (or answered lately) is not filed twice.
      agentService.setQuestionJudge((o) => llm().chatJson(o));

      // LifeKernl's own bugs, filed by the chief or the operator. The key seals the GitHub token.
      kernlBugs = new KernlBugService(ctx.sqlite, ctx.config.encryption.key);
      const bugs = kernlBugs;

      tools = [
        ...agentsTools(agentService, agentExecutor, ctx.events, () => meetingExecutor),
        ...auditTools(agentService),
        ...workspaceSpecTools(agentService),
        ...kernlBugTools({ bugs, service: agentService, onRepeatPublished: (bug) => { void commentOnRepeat(bugs, bug); } }),
      ];

      // Upgrade pass: any agent that already produces output worth sharing
      // (has workspace or notes tools) gets the new analysis/search tools
      // auto-granted. Idempotent — only patches when missing.
      upgradeWorkspaceAccess(ctx.sqlite);

      // Office repos and agent cwds the kernel cannot see (a Dockerized kernel
      // without that folder mounted): logged on every boot, notified once.
      hostPathAuditTimer = setTimeout(() => {
        hostPathAuditTimer = null;
        auditHostPaths({ db: ctx.sqlite, notify: (n) => ctx.notifier.send(n) }).catch((err) => {
          log.warn(`host-path audit failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }, HOST_PATH_AUDIT_DELAY_MS);
      hostPathAuditTimer.unref?.();
    },

    getTools() {
      return tools;
    },

    getResources(): ResourceProvider[] {
      // Workspace analyses + Claude skills exposed as MCP `resources/*`.
      // The skills provider is unconditional — it scans the host's ~/.claude
      // and returns an empty list when nothing exists. The analyses provider
      // needs the WorkspaceService, so it's only included once the advanced
      // extension has registered one.
      const out: ResourceProvider[] = [createSkillResourceProvider()];
      if (workspaceService) out.push(createAnalysisResourceProvider(workspaceService));
      return out;
    },

    getService() {
      return agentService;
    },

    getExecutor() {
      return agentExecutor;
    },

    getReactiveEngine() {
      return reactiveEngine;
    },

    getScheduler() {
      return agentScheduler;
    },

    // ── Registration seam ──────────────────────────────────────
    registerProjectGate(gate: ProjectGateLike) {
      agentService?.setProjectGate(gate);
    },
    registerAltExecutor(type: string, executor: AltExecutorLike) {
      altExecutors.set(type, executor);
      // Forward stashed sandbox registry now that we have an executor that
      // might want it (only certain executors expose setSandboxRegistry).
      if (stashedSandboxRegistry) {
        const sb = (executor as unknown as { setSandboxRegistry?: (r: SandboxDriverRegistry) => void }).setSandboxRegistry;
        if (typeof sb === "function") sb.call(executor, stashedSandboxRegistry);
      }
      // Today only "claude_code" is consumed by AgentExecutor's routing.
      if (type === "claude_code") {
        agentExecutor?.setClaudeCodeExecutor(executor);
      }
    },

    registerEvalService(svc: EvalServiceLike) {
      evalService = svc;
      agentExecutor?.setEvalService(svc);
    },

    registerMeetingExecutor(svc: MeetingExecutorLike) {
      meetingExecutor = svc;
    },

    registerWorkspaceService(svc: WorkspaceServiceLike) {
      workspaceService = svc;
    },

    registerReflectionOptimizer(svc: ReflectionOptimizerLike) {
      reflectionOptimizer = svc;
    },

    registerWorkspaceEvolver(svc: WorkspaceEvolverLike) {
      workspaceEvolver = svc;
    },

    getWorkspaceService() {
      return workspaceService;
    },

    getReflectionOptimizer() {
      return reflectionOptimizer;
    },

    getKernlBugs() {
      return kernlBugs;
    },

    getWorkspaceEvolver() {
      return workspaceEvolver;
    },

    getMeetingExecutor() {
      return meetingExecutor;
    },

    getAltExecutor(type: string) {
      return altExecutors.get(type) ?? null;
    },

    setSandboxRegistry(registry: SandboxDriverRegistry) {
      stashedSandboxRegistry = registry;
      // Forward to any already-registered alt executor that wants it.
      for (const exec of altExecutors.values()) {
        const sb = (exec as unknown as { setSandboxRegistry?: (r: SandboxDriverRegistry) => void }).setSandboxRegistry;
        if (typeof sb === "function") sb.call(exec, registry);
      }
    },

    setEmbeddingsClient(client: EmbeddingsClient | null) {
      agentService?.setEmbeddingsClient(client);
    },

    getDashboardDescriptor(): DashboardDescriptor {
      return {
        nav: [
          { id: "agents", label: "Agents", icon: "🤖", group: "ai", order: 3 },
          { id: "autogenesis", label: "Autogenesis", icon: "🧬", group: "ai", order: 4 },
        ],
        channels: [
          {
            name: "agents",
            query: (db) => {
              // A restricted user's totals count their agents only.
              const scope = currentScope();
              const only = scope ? agentsInScope(db, scope) : undefined;
              const d = queryAgents(db, only);
              const l = queryAgentsList(db, only);
              return (d || l) ? { ...(d ?? {}), ...(l ?? {}) } : null;
            },
          },
          {
            name: "flowWidgets",
            query: () => {
              if (!agentService) return null;
              return { widgets: agentService.getFlowWidgets() };
            },
          },
        ],
        channelMappings: [
          { moduleKey: "agents", channels: ["agents", "flowWidgets"] },
        ],
        stores: ["agents", "flowWidgets"],
        fetchEndpoints: [
          { url: "/api/dashboard/agents", store: "agents" },
          { url: "/api/dashboard/flowWidgets", store: "flowWidgets" },
        ],
      };
    },

    getGraphBackfill() {
      const dg = decisionGraph;
      return dg ? { name: "decisions", version: 1, order: 60, run: (g: GraphDriver) => dg.backfill(g) } : undefined;
    },

    async shutdown() {
      setCodeSkillWriteGuard(null);
      for (const off of graphReplacedUnsubs.splice(0)) off();
      if (decisionSyncTimer) clearTimeout(decisionSyncTimer);
      if (evolutionSyncTimer) clearTimeout(evolutionSyncTimer);
      if (evolutionSyncEvery) clearInterval(evolutionSyncEvery);
      for (const [name, fn] of decisionSyncHandlers) eventsRef?.off(name as never, fn as never);
      if (hostPathAuditTimer) clearTimeout(hostPathAuditTimer);
      if (experienceSyncTimer) clearTimeout(experienceSyncTimer);
      if (experienceSyncHandler) {
        eventsRef?.off("agent:flow:run_completed", experienceSyncHandler);
        if (reembeddedHandler) eventsRef?.off("embeddings:reembedded", reembeddedHandler);
      }
      if (evalFailingHandler) eventsRef?.off("agent:eval:failing", evalFailingHandler);
      agentScheduler?.stop();
      questionTriager?.stop();
      answerQueue?.stop();
      if (answerSweepTimer) clearTimeout(answerSweepTimer);
      reactiveEngine?.stop();
      // Workspace compose / debate / inbox-waker / subscription teardown is
      // owned by the `ext:agent-advanced` extension's own shutdown().
    },
  };
}

/**
 * Pre-migration safety: rename the legacy external-agents 'agent_messages'
 * table to 'external_agent_messages' so migration 18 can create its own
 * (conversation-system) table under that name. Only acts when the legacy
 * schema is detected (presence of the 'direction' column). Idempotent.
 */
function renameLegacyAgentMessages(
  db: {
    prepare: (sql: string) => {
      get: (...args: unknown[]) => unknown;
      all: (...args: unknown[]) => unknown[];
    };
    exec: (sql: string) => void;
  },
): void {
  try {
    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_messages'")
      .get() as { name?: string } | undefined;
    if (!exists) return;

    const cols = db.prepare("PRAGMA table_info(agent_messages)").all() as Array<{ name: string }>;
    const isLegacy = cols.some((c) => c.name === "direction");
    if (!isLegacy) return; // already the new conversation schema, leave it alone

    const targetExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='external_agent_messages'")
      .get() as { name?: string } | undefined;

    if (targetExists) {
      db.exec(`
        INSERT OR IGNORE INTO external_agent_messages
          (id, agent_id, direction, message_type, content, metadata, created_at)
        SELECT id, agent_id, direction, message_type, content, metadata, created_at
        FROM agent_messages;
        DROP TABLE agent_messages;
      `);
    } else {
      db.exec("ALTER TABLE agent_messages RENAME TO external_agent_messages");
    }
    log.info("Agents: renamed legacy external-agents 'agent_messages' → 'external_agent_messages'");
  } catch (err) {
    log.warn(`renameLegacyAgentMessages failed (non-fatal): ${String(err)}`);
  }
}

/**
 * Auto-grant the shared analysis tools to any agent already trusted with
 * workspace or notes output. Runs once at startup, idempotent.
 */
function upgradeWorkspaceAccess(db: { prepare: (sql: string) => { all: () => unknown[]; run: (...args: unknown[]) => unknown } }): void {
  const NEW_TOOLS = [
    "kernel_workspace_analysis_save",
    "kernel_workspace_analysis_list",
    "kernel_workspace_search",
    "kernel_workspace_create",
    "kernel_workspace_list_workspaces",
  ];
  try {
    const rows = db.prepare("SELECT id, name, allowed_tools FROM agents").all() as Array<{ id: string; name: string; allowed_tools: string }>;
    let patched = 0;
    for (const r of rows) {
      const current: unknown[] = agentAllowedTools(r);
      // Empty (or unreadable) = all tools allowed, nothing to patch.
      if (current.length === 0) continue;
      const strs = current.filter((t): t is string => typeof t === "string");
      const qualifies =
        strs.some(t => t.startsWith("kernel_workspace_")) ||
        strs.includes("kernel_notes_create");
      if (!qualifies) continue;
      const missing = NEW_TOOLS.filter(t => !strs.includes(t));
      if (missing.length === 0) continue;
      const merged = [...strs, ...missing];
      db.prepare("UPDATE agents SET allowed_tools = ?, updated_at = datetime('now') WHERE id = ?")
        .run(JSON.stringify(merged), r.id);
      patched++;
    }
    if (patched > 0) log.info(`Agents: auto-granted workspace analysis tools to ${patched} existing agent(s)`);
  } catch (err) {
    log.warn(`upgradeWorkspaceAccess failed: ${String(err)}`);
  }
}
