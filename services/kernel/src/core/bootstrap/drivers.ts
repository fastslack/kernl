/**
 * Stage: seed + start built-in driver registries, build the Skill registry,
 * load the attestation identity, build the cost router and register the
 * marketplace module.
 *
 * This stage runs AFTER `initCoreModules` (the extensions module's migrations
 * have created `installed_extensions`, which the seed-rows below stub into).
 * It runs BEFORE `loadExtensions` so the registries are warm by the time
 * extensions try to register additional drivers/providers.
 *
 * `metaIdentitySlot.value` is mutated here so meta tools (`kernel_attest_*`)
 * can see the identity immediately after this stage returns.
 */

import { dirname, resolve } from "node:path";
import { log } from "../logger.js";
import type { SqliteDb } from "../db/sqlite.js";
import type { EventBus } from "../event-bus.js";
import type { ModuleContext, ToolDefinition } from "../types.js";
import type { Identity } from "../attestation.js";
import type { CostRouter } from "../llm/cost-router.js";
import type { ModuleRegistry } from "../module-registry.js";
import type { SandboxDriverRegistry } from "../sandbox/registry.js";
import type { LlmProviderRegistry } from "../llm/provider-registry.js";
import type { DbDriverRegistry } from "../db-drivers/db-driver-registry.js";
import { createSkillRegistry } from "../../skills/index.js";
import { createMarketplaceModule, type MarketplaceModule } from "../../modules/marketplace/index.js";
import { migrateLlmCredentials } from "../llm/credential-migration.js";
import { hasCliSession } from "../llm/claude-code-auth.js";
import { applyClaudeCodeTransition } from "../llm/claude-code-transition.js";

export interface DriversInitResult {
  attestIdentity: Identity | undefined;
  costRouter: CostRouter;
  skillRegistry: ReturnType<typeof createSkillRegistry>;
  marketplaceModule: MarketplaceModule;
}

export async function initDrivers(args: {
  sqlite: SqliteDb;
  events: EventBus;
  ctx: ModuleContext;
  registry: ModuleRegistry;
  sandboxRegistry: SandboxDriverRegistry;
  llmRegistry: LlmProviderRegistry;
  dbRegistry: DbDriverRegistry;
  agentsModule: { setSandboxRegistry: (r: SandboxDriverRegistry) => void; getService: () => unknown };
  skillTools: ToolDefinition[] | null;  // unused; placeholder for future hook
  metaIdentitySlot: { value: () => Identity | undefined };
  metaCostRouterSlot: { value: () => CostRouter | undefined };
}): Promise<DriversInitResult> {
  const {
    sqlite, events, ctx, registry,
    sandboxRegistry, llmRegistry, dbRegistry,
    agentsModule,
    metaIdentitySlot, metaCostRouterSlot,
  } = args;

  // ── Sandbox drivers — seed + start ─────────────────
  sandboxRegistry.seedBuiltinRows();
  // Inject the registry into the agents module so the claude_code executor
  // can pick a driver per-agent via `__sandbox_driver__`.
  agentsModule.setSandboxRegistry(sandboxRegistry);
  // Start active drivers (non-fatal — drivers whose daemon isn't reachable
  // go to ready=false and the executor throws a clear error at run time).
  await sandboxRegistry.startAll();

  // ── LLM providers — seed, migrate credentials, start ─
  // Tables exist from here on (core-modules ran the extensions and config
  // migrations), so this is the first stage that can write provider rows.
  llmRegistry.seedBuiltinRows();
  try {
    const report = migrateLlmCredentials({
      db: ctx.sqlite,
      registry: llmRegistry,
      env: process.env,
      envFilePath: resolve(process.cwd(), ".env"),
      // Never `.env`'s own directory — on the full compose stack that bind
      // mount can be root-owned while the kernel runs unprivileged. The
      // sqlite database's directory is always kernel-owned and writable.
      backupDir: ctx.config.sqlite.path ? dirname(ctx.config.sqlite.path) : resolve(process.cwd(), "data"),
      hasClaudeSession: () => hasCliSession(),
    });
    if (report.frozenChain) ctx.config.agents.defaultModelChain = report.frozenChain;
    if (report.ignoredEnv.length > 0) {
      log.warn(
        `Ignoring provider credentials still set in the environment (${report.ignoredEnv.join(", ")}). ` +
          "Keys are managed in Settings → AI.",
      );
    }
  } catch (err) {
    log.warn(`LLM credential migration failed: ${String(err)}`);
  }
  const ccState = applyClaudeCodeTransition();
  if (ccState === "legacy-token") {
    log.warn("Claude Code is still using a token stored by an older LifeKernl. Sign in with the CLI (Settings → AI) to retire it.");
  }
  await llmRegistry.startAll();

  // ── DB drivers — seed, upgrade, start active ────────
  // A fresh install starts on Relate (built in) when its client is present.
  // An install from 0.4.x moves to Relate once, with its data
  // (core/graph-upgrade.ts): no graph → rebuilt from SQLite; Neo4j → copied
  // whole in the background while the kernel runs on it, then switched live;
  // Neo4j down → rebuilt now and merged in when Neo4j answers.
  // The legacy Neo4jClient stays the source of truth for ctx.neo4j until
  // consumers migrate to ctx.graph.
  dbRegistry.seedBuiltins();
  const { upgradeGraphOnBoot, schedulePendingImport, scheduleBackgroundCopy } = await import("../graph-upgrade.js");
  await upgradeGraphOnBoot(dbRegistry.getGraphRegistry(), sqlite);
  await dbRegistry.startAllActive();
  schedulePendingImport(dbRegistry.getGraphRegistry(), sqlite);
  // A reachable Neo4j is copied after start, the kernel serving from it meanwhile.
  scheduleBackgroundCopy(dbRegistry.getGraphRegistry(), sqlite);

  // ── Skill Registry ──
  const skillRegistry = createSkillRegistry(process.cwd(), events);
  await skillRegistry.initialize(ctx);
  const skillTools = skillRegistry.getTools();
  if (skillTools.length > 0) {
    log.info(`SkillRegistry: ${skillTools.length} tools from ${skillRegistry.getEnabledSkills().length} enabled skills`);
  }

  // ── Attestation Identity ──
  // Per-install Ed25519 keypair persisted in `kernel_identity` (singleton).
  // Receipts on every tool call are signed with this. Disable with
  // KERNEL_ATTEST=0.
  const { loadOrCreateIdentity } = await import("../attestation.js");
  const attestIdentity = process.env.KERNEL_ATTEST === "0"
    ? undefined
    : (() => {
        try {
          const id = loadOrCreateIdentity(sqlite);
          log.info(`Attestation enabled. server_id=${id.serverId()}`);
          return id;
        } catch (e) {
          log.warn(`Failed to load attestation identity: ${(e as Error).message} — running without receipts`);
          return undefined;
        }
      })();
  metaIdentitySlot.value = () => attestIdentity;

  // ── Cost Router ──
  // Per-install rolling p50 cost stats per tool. Drives:
  //   * pre-flight budget rejection on tools/call (-32004)
  //   * post-flight `_meta.cost.actual` for client telemetry
  //   * `kernel_meta_cost_report` for "what's eating my budget"
  const { CostRouter } = await import("../llm/cost-router.js");
  const costRouter = new CostRouter(sqlite);
  metaCostRouterSlot.value = () => costRouter;

  // ── Marketplace (needs skillRegistry + agentService) ──
  const marketplaceModule = createMarketplaceModule(
    skillRegistry,
    agentsModule.getService() as Parameters<typeof createMarketplaceModule>[1],
  ) as MarketplaceModule;
  await marketplaceModule.initialize(ctx);
  registry.registerPostInit(marketplaceModule);

  return {
    attestIdentity,
    costRouter,
    skillRegistry,
    marketplaceModule,
  };
}
