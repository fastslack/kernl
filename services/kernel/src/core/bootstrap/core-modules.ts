/**
 * Stage: register the in-tree (non-extension) modules and run
 * `registry.initializeAll(ctx)`.
 *
 * Order matters — Config goes first so chat / agents see its tools on init.
 * Meta + Plans are registered with *late-bound* accessors (`metaCatalogSlot`,
 * `metaIdentitySlot`, `metaCostRouterSlot`) so they pick up the full tool
 * catalog after extensions load (see `extensions.ts`) and the attestation
 * identity / cost router (see `services.ts`).
 *
 * The MCP plans dispatcher closure handles two cases:
 *   * mesh-proxy (`peer:<short>:<name>`): forwarded to the trusted peer; the
 *     peer's signed receipt is lifted into the outcome verbatim.
 *   * local: resolves from the live catalog and dispatches in-process, signing
 *     a receipt if the identity slot is populated.
 *
 * Performance indexes (composite indexes for dashboard queries) are applied
 * AFTER `initializeAll` since they cover tables created by module migrations.
 */

import { getRequestContext } from "../request-context.js";
import { log } from "../logger.js";
import type { ToolDefinition, ModuleContext } from "../types.js";
import type { Identity } from "../attestation.js";
import type { CostRouter } from "../llm/cost-router.js";
import type { ModuleRegistry } from "../module-registry.js";
import type { DashboardRegistry } from "../dashboard-registry.js";
import type { EmbeddingsClient } from "../embeddings/index.js";

import { createChatProviders, resolveProvider } from "../llm/chat-adapters.js";

import { createConfigModule, type ConfigModule } from "../../modules/config/index.js";
import { createDashboardModule } from "../../modules/dashboard/index.js";
import { createMetaModule } from "../../modules/meta/index.js";
import { createMcpPlansModule } from "../../modules/mcp-plans/index.js";
import { createToolMemoryModule, type ToolMemoryModule } from "../../modules/tool-memory/index.js";
import { createBenchModule } from "../../modules/bench/index.js";
import { createBrainModule } from "../../modules/brain/index.js";
import { createProvenanceModule } from "../../modules/provenance/index.js";
import { createAccessModule } from "../../modules/access/index.js";
import { createGraphQueryModule } from "../../modules/graph-query/index.js";
import { createPlacesModule } from "../../modules/places/index.js";
import { createGraphAnalyticsModule } from "../../modules/graph-analytics/index.js";
import { createOfficePacksModule } from "../../modules/office-packs/index.js";
import { createStorageModule } from "../../modules/storage/index.js";
import { createExtensionsModule, type ExtensionsModuleHandle } from "../../modules/extensions/index.js";
import { createStoreModule } from "../../modules/store/index.js";
import { createChatModule } from "../../modules/chat/index.js";
import { createAttachmentsModule } from "../../modules/attachments/index.js";
import { createAgentsModule } from "../../modules/agents/index.js";
import { createProjectsModule } from "../../modules/projects/index.js";
import { createPanelsModule } from "../../modules/panels/index.js";
import { startAgentRun } from "../../modules/agents/start-run.js";
import { setDraftsOnlyLookup, setProjectRunLookup } from "../outbound-guard.js";
import { agentDraftsOnly } from "../../modules/agents/agent-fields.js";
import { dispatchPlanPeerCall } from "../peer-proxy.js";
import { useProjects } from "../host-runtime.js";
import { setOfficeSchedulesChangedHook } from "../../modules/agents/extension-facade.js";
import { projectsHostFor } from "../../modules/projects/sdk-host.js";
import { projectOfRepo } from "../../modules/projects/accounts.js";
import { configureAudit as configurePromptSanitizerAudit } from "../prompt-sanitizer.js";
import { applyPerformanceIndexes } from "../db/performance-indexes.js";
import type { MeshModule } from "../types/extensions/index.js";

export interface CoreModulesResult {
  configModule: ConfigModule;
  toolMemoryModule: ToolMemoryModule;
  extensionsModule: ExtensionsModuleHandle;
  chatModule: ReturnType<typeof createChatModule>;
  agentsModule: ReturnType<typeof createAgentsModule>;
  projectsModule: ReturnType<typeof createProjectsModule>;

  // Late-bound slots (mutated by later stages).
  metaCatalogSlot: { value: () => ToolDefinition[] };
  metaIdentitySlot: { value: () => Identity | undefined };
  metaCostRouterSlot: { value: () => CostRouter | undefined };
  embeddingsResolver: ((c: EmbeddingsClient) => void) | null;
  embeddingsPromise: Promise<EmbeddingsClient>;
}

/**
 * Register all in-tree core modules and run `registry.initializeAll(ctx)`.
 *
 * `getMesh()` is a late-bound accessor — the mesh module is loaded as an
 * extension further down, so the MCP plans dispatcher resolves it per-call.
 */
export async function initCoreModules(args: {
  registry: ModuleRegistry;
  ctx: ModuleContext;
  getMesh: () => MeshModule | null;
  /** Module dashboard channels, read by office panels' `channel` sources. */
  dashboardRegistry?: DashboardRegistry;
}): Promise<CoreModulesResult> {
  const { registry, ctx, getMesh, dashboardRegistry } = args;

  // ── Config — must register first so chat sees its tools at init ──
  const configModule = createConfigModule() as ConfigModule;
  registry.register(configModule);

  // ── Dashboard ──────────────────────────────────────
  registry.register(createDashboardModule());

  // ── Late-bound slots (Meta + Plans see them via getters) ──
  // We use a ref-object so other stages can mutate `.value` and the getters
  // already wired into Meta/Plans pick up the new function.
  const metaCatalogSlot: { value: () => ToolDefinition[] } = {
    value: () => registry.getAllTools(),
  };
  const metaIdentitySlot: { value: () => Identity | undefined } = {
    value: () => undefined,
  };
  const metaCostRouterSlot: { value: () => CostRouter | undefined } = {
    value: () => undefined,
  };

  // ── Tool-memory ──
  // EmbeddingsClient is built later in `services.ts`; pass a promise that
  // resolves once it's available. Module's initialize() awaits it and
  // gracefully degrades if it fails.
  let embeddingsResolver: ((c: EmbeddingsClient) => void) | null = null;
  const embeddingsPromise = new Promise<EmbeddingsClient>((res) => {
    embeddingsResolver = res;
  });

  // Late-bound embeddings ref so the meta module's `getEmbeddings()` reads the
  // latest value: the client is created in `services.ts` and only resolves the
  // promise above. Stays null if embeddings never come online (degrades to
  // lexical ranking inside the digest tool).
  let embeddingsClientRef: EmbeddingsClient | null = null;
  void embeddingsPromise.then((c) => {
    embeddingsClientRef = c;
  });

  // Chat providers + default resolution mirror the agents executor
  // (see modules/agents/index.ts). Built here so kernel_research_digest's
  // map-reduce gets a one-shot completer fed by the same default provider.
  const digestProviders = createChatProviders({ claudeCode: ctx.config.claudeCode });
  const digestDefaultProvider =
    ctx.config.agents?.defaultProvider || ctx.config.chat.defaultProvider || "claude";

  registry.register(createMetaModule({
    getCatalog: () => metaCatalogSlot.value(),
    getIdentity: () => metaIdentitySlot.value(),
    getCostRouter: () => metaCostRouterSlot.value(),
    getEmbeddings: () => embeddingsClientRef,
    getCompleter: () => {
      // Resolve lazily at registration time, the same way the agents executor
      // picks a provider — falls through to any healthy fallback.
      const provider = resolveProvider(digestProviders, digestDefaultProvider);
      if (!provider || !provider.available()) return undefined;
      return async (system, user) => {
        const res = await provider.chatCompletion(
          [{ role: "user", content: user }],
          { system, max_tokens: 4096 },
        );
        // Reasoning models (e.g. MiniMax) emit <think> blocks that would otherwise
        // consume the budget and leave the digest as raw chain-of-thought. Strip
        // them so the digest is the finished answer.
        const text = res.content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
        return { text, tokens: res.tokens_used };
      };
    },
  }));
  const toolMemoryModule = createToolMemoryModule(() => embeddingsPromise) as ToolMemoryModule;
  registry.register(toolMemoryModule);

  // ── Storage (DB size + retention policies collected from every module) ──
  registry.register(createStorageModule(() => registry.allModules()));

  // ── Model Bench (compares the configured models on Kernl's own work; /bench) ──
  registry.register(createBenchModule());

  // ── Brain (unified semantic memory across modules) ──
  // Same late-bound embeddings promise as tool-memory. Auto-indexing is
  // gated behind BRAIN_AUTO_INDEX=1 (see modules/brain/index.ts) so a full
  // backfill never runs unsupervised; tools work regardless.
  registry.register(createBrainModule(() => embeddingsPromise));

  // ── Provenance (who changed what: every writing tool call and the ids it touched) ──
  registry.register(createProvenanceModule());

  // ── Access (users and personal tokens; the kernel token is the super admin) ──
  registry.register(createAccessModule());

  // ── Graph query (agents read the graph: schema, checked read-only Cypher, plain-word questions) ──
  registry.register(createGraphQueryModule());
  registry.register(createPlacesModule());
  registry.register(createGraphAnalyticsModule());

  // ── MCP Plans (mesh-aware dispatcher) ──
  registry.register(createMcpPlansModule({
    getCatalog: () => metaCatalogSlot.value(),
    getIdentity: () => metaIdentitySlot.value(),
    getCostRouter: () => metaCostRouterSlot.value(),
    getDispatcher: () => async (toolName, args) => {
      const started = Date.now();

      // Mesh-proxy path: `peer:<short>:<remote_name>` resolves to a
      // trusted peer and is forwarded over HTTP. The receipt that comes
      // back is signed by the peer's identity — we lift it into the
      // outcome verbatim so the plan_receipt's merkle root mixes
      // local + remote attestations.
      if (toolName.startsWith("peer:")) {
        return dispatchPlanPeerCall(getMesh()?.getService() ?? null, toolName, args, getRequestContext(), started);
      }

      // Local path: resolve from the live catalog and dispatch in-process.
      const tool = metaCatalogSlot.value().find((t) => t.name === toolName);
      if (!tool) {
        return { isError: true, output: { error: `unknown tool: ${toolName}` }, duration_ms: 0 };
      }
      try {
        const parsed = tool.inputSchema.parse(args);
        const result = await tool.handler(parsed);
        const isError = result.isError === true;
        const output = result.structuredContent ?? { content: result.content };
        const id = metaIdentitySlot.value();
        let receipt: import("../attestation.js").Receipt | undefined;
        if (id) {
          const { signReceipt, hashJson } = await import("../attestation.js");
          receipt = signReceipt({
            identity: id,
            tool: toolName,
            inputHash: hashJson(args ?? {}),
            outputHash: hashJson({
              text: result.content.map((c) => c.text ?? "").join(""),
              isError,
              ...(result.structuredContent !== undefined
                ? { structuredContent: result.structuredContent }
                : {}),
            }),
            sideEffects: isError ? [] : (tool.sideEffects ?? []),
          });
        }
        return {
          isError,
          output,
          receipt,
          duration_ms: Date.now() - started,
        };
      } catch (err: unknown) {
        return {
          isError: true,
          output: { error: err instanceof Error ? err.message : String(err) },
          duration_ms: Date.now() - started,
        };
      }
    },
  }));

  // ── Extensions module (unified extensions registry) ──
  // Configure the prompt-injection audit log next to other persistent state.
  const extensionsDataPath = process.cwd().endsWith("data") ? process.cwd() : `${process.cwd()}/data`;
  configurePromptSanitizerAudit(`${extensionsDataPath}/blocked-prompts.log`);
  const extensionsModule = createExtensionsModule({
    dataPath: extensionsDataPath,
  }) as ExtensionsModuleHandle;
  registry.register(extensionsModule);

  // ── Attachments (before chat + agents, which bind and read them) ──
  registry.register(createAttachmentsModule());

  // ── Chat + Agents ──────────────────────────────────
  const chatModule = createChatModule();
  registry.register(chatModule, ["config", "attachments"]);
  const agentsModule = createAgentsModule();
  registry.register(agentsModule, ["config", "attachments"]);
  // Projects: products/businesses offices work for. After agents — its
  // tables reference flows and it registers the project gate on agents.
  const projectsModule = createProjectsModule();
  registry.register(projectsModule, ["agents"]);
  // Office panels: declared views and actions of an office, shown in the 3D world.
  const panelsModule = createPanelsModule();
  registry.register(panelsModule);
  // Office knowledge packs: export an office's lessons, import others' through review.
  registry.register(createOfficePacksModule(() => {
    const svc = agentsModule.getService();
    return svc ? (input) => svc.addLearning({ ...input, source: "office-pack" }) : null;
  }));
  // Office environments moved to the paid DevOps extension. The shared
  // container an office's agents run commands in is a DevOps capability, not a
  // base-install one; that extension registers it behind `pro:devops`, so an
  // install without the licence simply has no such routes.

  // Store: redeem a license into installed add-ons — downloads the entitled
  // .kernl / office blueprint from the licensed store and hands it to the
  // extensions installer or office-kit. Registered after agents so it can
  // resolve both services. Lazy getters: resolved at tool-run time.
  registry.register(
    createStoreModule({
      getExtensionService: () => {
        try {
          return extensionsModule.service;
        } catch {
          return null;
        }
      },
      getAgentService: () => agentsModule.getService(),
    }),
  );

  // ── Initialize every registered module ─────────────
  await registry.initializeAll(ctx);

  // Panels ↔ agents seam: actions reach agents only through these functions.
  {
    const agents = () => agentsModule.getService();
    panelsModule.setDeps({
      // Channels register after the extensions stage; read at request time, so they are there by then.
      readChannel: (name, params) =>
        dashboardRegistry ? dashboardRegistry.queryChannel(name, ctx.sqlite, ctx.neo4j, params) : Promise.resolve(undefined),
      agentInOffice: (flowId, slug) => {
        // `slug` is a column of agents that the Agent type does not declare.
        const a = agents()?.listAgents().find((x) => (x as { slug?: string }).slug === slug && x.flow_id === flowId);
        return a ? { id: a.id, name: a.name, active: a.active === 1 } : null;
      },
      postLetter: ({ toAgentId, subject, body }) => {
        const svc = agents();
        const chief = svc?.getTopAgent();
        if (!svc || !chief) return { ok: false, error: "no chief to send the letter from" };
        const r = svc.postToColleague({ from_agent_id: chief.id, to_agent_id: toAgentId, subject, body });
        return r.message ? { ok: true } : { ok: false, error: r.error ?? "not delivered" };
      },
      startRun: ({ agentId, goal }) => {
        const svc = agents();
        const executor = agentsModule.getExecutor();
        const agent = svc?.getAgent(agentId);
        if (!svc || !executor || !agent) throw new Error("agents are not available");
        return { runId: startAgentRun({ service: svc, executor, events: ctx.events }, { agent, goal }).id };
      },
      setSchedulesActive: (agentId, active) => agents()?.setRunnableSchedulesActive(agentId, active) ?? 0,
      officeAgentSlugs: (flowId) =>
        (agents()?.listAgents() ?? []).filter((x) => x.flow_id === flowId).map((x) => (x as { slug?: string }).slug ?? "").filter(Boolean),
      // The office folder: the one cwd every agent of the office shares (Office Kit repo offices).
      officeRoot: (flowId) => {
        const cwds = new Set((agents()?.listAgents() ?? []).filter((x) => x.flow_id === flowId).map((x) => {
          try { return String((JSON.parse(String(x.variables || "{}")) as Record<string, unknown>).__cwd_path__ ?? ""); } catch { return ""; }
        }).filter(Boolean));
        return cwds.size === 1 ? [...cwds][0] : "";
      },
      ownerOfRun: (runId) => {
        const svc = agents();
        const run = svc?.getRun(runId);
        const agent = run ? svc?.getAgent(run.agent_id) : undefined;
        return agent?.flow_id || null;
      },
    });
  }

  // Projects ↔ agents seam: createRun validates project_id through it.
  const projectsService = projectsModule.getService();
  if (projectsService) {
    agentsModule.registerProjectGate(projectsService.gate());
    projectsModule.setAgentLookups({
      getRun: (id) => agentsModule.getService()?.getRun(id),
      flowOf: (agentId) => agentsModule.getService()?.getAgent(agentId)?.flow_id ?? "",
      flowName: (flowId) => agentsModule.getService()?.getFlow(flowId)?.name ?? flowId,
      listFlows: () => (agentsModule.getService()?.listFlows() ?? []).filter((f) => f.active === 1),
      postToOffice: (flowId, letter) => agentsModule.getService()?.postToOffice(flowId, letter) ?? { ok: false, error: "Offices are not available" },
    });
    // A rejected draft's note becomes a learning for that project.
    ctx.events.on("outbox:rejected", (p) => {
      const e = p as { agent_id: string; project_id: string | null; note: string };
      if (!e.agent_id) return;
      agentsModule.getService()?.addLearning({
        agent_id: e.agent_id, type: "avoid", content: `Rejected draft: ${e.note}`, confidence: 0.7, project_id: e.project_id ?? undefined, source: "outbox",
      });
    });
    // A bundle reinstall replaces an office agent's schedules → re-clone.
    setOfficeSchedulesChangedHook((flowId) => projectsService.syncOfficeSchedules(flowId));
    // Extensions reach projects + outbox through @kernl/extension-sdk.
    const outbox = projectsModule.getOutbox();
    const connector = projectsModule.getConnector();
    if (outbox) {
      const accounts = projectsModule.getAccounts?.() ?? null;
      useProjects(() => projectsHostFor(projectsService, outbox, (pid, kind) => connector?.records(pid, kind) ?? [],
        accounts, (pathOrRemote) => projectOfRepo(ctx.sqlite, pathOrRemote), projectsModule.getOfficeBoards?.() ?? null));
    }
    // MCP dispatch refuses outbound tools to callers whose run has a project — and to any
    // run of an agent whose office works for a project (inbox letters, panel runs): such an
    // office drafts everything; Claude Code agents ignore denied_tools, so this is the stop.
    setProjectRunLookup((runId) => {
      const svc = agentsModule.getService();
      const run = svc?.getRun(runId);
      if (!run) return null;
      return run.project_id ?? projectsService.servedProject(svc?.getAgent(run.agent_id)?.flow_id ?? "");
    });
    // Offices seeded since the last boot may carry new per_project templates.
    try { projectsService.syncAllOfficeSchedules(); } catch (err) { log.warn(`projects: schedule sync failed: ${String(err)}`); }
  }

  // Agents imported from a file draft what they want to send, on every road to a tool.
  setDraftsOnlyLookup((runId) => {
    const svc = agentsModule.getService();
    const run = svc?.getRun(runId);
    const agent = run ? svc?.getAgent(run.agent_id) : undefined;
    return !!agent && agentDraftsOnly(agent);
  });

  // ── Performance indexes (post-migrations) ──────────
  applyPerformanceIndexes(ctx.sqlite);

  log.debug("Core modules initialized + performance indexes applied");

  return {
    configModule,
    toolMemoryModule,
    extensionsModule,
    chatModule,
    agentsModule,
    projectsModule,
    metaCatalogSlot,
    metaIdentitySlot,
    metaCostRouterSlot,
    embeddingsResolver,
    embeddingsPromise,
  };
}
