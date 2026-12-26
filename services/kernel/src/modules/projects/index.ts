import { resolve } from "node:path";
import type { DashboardDescriptor, ExtensibleModule, ModuleContext, ToolDefinition } from "../../core/types.js";
import { runMigrations } from "../../core/db/migrations.js";
import { log } from "../../core/logger.js";
import { llm } from "../../core/llm/client.js";
import { projectsMigrations } from "./migrations.js";
import { ProjectsService } from "./projects-service.js";
import { OutboxService } from "./outbox-service.js";
import { ConnectorService } from "./connector-service.js";
import { DraftNotifier } from "./draft-notifier.js";
import { placesTool } from "./places.js";
import { outboxTools, projectTools, type RunLookup, type FlowOfAgent } from "./tools.js";
import { ProjectAccountsService, deployEnvForRepo } from "./accounts.js";
import { configureGoogleClient, googleRedirectUri } from "./google-link.js";
import { registerProjectsRoutes, type ProjectsRouteDeps } from "./api-routes.js";
import { OfficeBoardRegistry } from "./office-board.js";

/** data/projects/{slug}/ — each project's home (BRIEF.md, MEMORY.md, assets/). */
export const PROJECTS_ROOT = resolve(process.cwd(), "data", "projects");

const OUTBOX_TICK_MS = 60_000;
/** How often to look for projects due a pull (the 6h threshold is inside). */
const CONNECTOR_CHECK_MS = 15 * 60_000;

/**
 * Re-clone per_project schedules whenever an agent schedule is added, edited,
 * paused or removed — a template's clones follow it. The sync writes
 * agent_schedules directly and emits nothing, so this cannot loop.
 */
const SCHEDULE_CHANGES = new Set(["schedule_added", "schedule_updated", "schedule_removed"]);

export function watchScheduleChanges(events: import("../../core/event-bus.js").EventBus, svc: ProjectsService): void {
  events.on("data.changed", (p) => {
    const e = p as { module?: string; action?: string };
    if (e?.module !== "agents" || !SCHEDULE_CHANGES.has(e.action ?? "")) return;
    try { svc.syncAllOfficeSchedules(); } catch (err) { log.warn(`projects: schedule sync failed: ${String(err)}`); }
  });
}

export interface ProjectsModule extends ExtensibleModule {
  getService(): ProjectsService | null;
  getOutbox(): OutboxService | null;
  getOfficeBoards(): OfficeBoardRegistry;
  getConnector(): ConnectorService | null;
  getAccounts(): ProjectAccountsService | null;
  /** How this module reads runs and agents' offices; bootstrap wires it after agents init. */
  setAgentLookups(lookups: {
    getRun: RunLookup;
    flowOf: FlowOfAgent;
    flowName?: (flowId: string) => string;
    listFlows?: () => Array<{ id: string; name: string }>;
    postToOffice?: ProjectsRouteDeps["postToOffice"];
  }): void;
}

/**
 * Projects: products/businesses that offices work for. Owns the project
 * tables and the outbox; the agents module only carries `project_id` and
 * reaches this one through the project gate bootstrap registers.
 */
export function createProjectsModule(): ProjectsModule {
  let service: ProjectsService | null = null;
  let outbox: OutboxService | null = null;
  // Lives as long as the module: extensions register their office's board at their own initialize.
  const boards = new OfficeBoardRegistry();
  let connector: ConnectorService | null = null;
  let accounts: ProjectAccountsService | null = null;
  let connectorTimer: ReturnType<typeof setInterval> | null = null;
  let tools: ToolDefinition[] = [];
  let dashboard: DashboardDescriptor | null = null;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let lookups: {
    getRun: RunLookup;
    flowOf: FlowOfAgent;
    flowName?: (flowId: string) => string;
    listFlows?: () => Array<{ id: string; name: string }>;
    postToOffice?: ProjectsRouteDeps["postToOffice"];
  } = { getRun: () => undefined, flowOf: () => "" };

  return {
    name: "projects",
    async initialize(ctx: ModuleContext) {
      runMigrations(ctx.sqlite, "projects", projectsMigrations);
      service = new ProjectsService(ctx.sqlite, ctx.events, {
        encryptionKey: ctx.config.encryption.key,
        projectsRoot: PROJECTS_ROOT,
      });
      outbox = new OutboxService(ctx.sqlite, ctx.events, service, (item, note) => {
        ctx.events.emit("outbox:rejected", { item_id: item.id, agent_id: item.agent_id, project_id: item.project_id, note });
      });
      watchScheduleChanges(ctx.events, service);
      const svcForNames = service;
      const drafts = new DraftNotifier(
        (msg) => ctx.notifier.send(msg),
        (pid) => svcForNames.get(pid)?.name ?? pid,
      );
      ctx.events.on("outbox:changed", (p) => drafts.onChanged(p as { id: string; project_id: string | null; status: string }));
      const interrupted = outbox.recoverInterrupted();
      if (interrupted > 0) log.warn(`projects: ${interrupted} outbox item(s) were interrupted while sending — marked failed`);
      tools = [
        ...outboxTools(outbox, (id) => lookups.getRun(id), (id) => lookups.flowOf(id)),
      ];
      dashboard = null;
      tickTimer = setInterval(() => {
        void outbox?.tick().catch((err) => log.warn(`projects: outbox tick failed: ${String(err)}`));
      }, OUTBOX_TICK_MS);
      tickTimer.unref?.();
      connector = new ConnectorService(ctx.sqlite, ctx.events, service);
      accounts = new ProjectAccountsService(ctx.sqlite, ctx.config.encryption.key);
      // Read at call time: the Google client saved in Ajustes applies without a restart. The redirect is the
      // one already registered for google-sync; its callback hands project links back (google-link.ts).
      configureGoogleClient(() => {
        const g = (ctx.config as unknown as { google?: { clientId?: string; clientSecret?: string } }).google;
        return g?.clientId && g.clientSecret
          ? { clientId: g.clientId, clientSecret: g.clientSecret, redirectUri: googleRedirectUri(ctx.config.dashboard.port) }
          : null;
      });
      connectorTimer = setInterval(() => {
        void connector?.pullAllDue().catch((err) => log.warn(`projects: connector pull failed: ${String(err)}`));
      }, CONNECTOR_CHECK_MS);
      connectorTimer.unref?.();
      tools.push(...projectTools(service, outbox, connector));
      const db = ctx.sqlite;
      tools.push(placesTool({
        // Read live: Ajustes writes process.env and app_settings.
        apiKey: () => process.env.GOOGLE_PLACES_API_KEY
          ?? ((db.prepare("SELECT value FROM app_settings WHERE key = 'GOOGLE_PLACES_API_KEY'").get() as { value?: string } | undefined)?.value ?? ""),
      }));
      const svc = service;
      const ob = outbox;
      const cn = connector;
      const ac = accounts;
      dashboard = {
        registerRoutes: (server) => registerProjectsRoutes(server, {
          projects: svc,
          outbox: ob,
          boards,
          db: ctx.sqlite,
          language: () => ctx.config.language ?? "en",
          connector: cn,
          accounts: ac,
          siteBrief: {
            complete: async (system, user) =>
              (await llm().chat({ system, user, json: true, temperature: 0.2, maxTokens: 4_000, caller: "projects:read-site" })).text,
          },
          deployEnv: (repo, origin) => deployEnvForRepo(ctx.sqlite, ac, repo, origin),
          flowName: (id) => lookups.flowName?.(id) ?? id,
          listFlows: () => lookups.listFlows?.() ?? [],
          postToOffice: (flowId, letter) => lookups.postToOffice?.(flowId, letter) ?? { ok: false, error: "Offices are not available" },
        }),
        nav: [
          { id: "projects", label: "Proyectos", icon: "📁", group: "work", order: 40 },
          // Everything that waits on the operator. Approvals keeps its page (/outbox, the full editor the Bandeja links to)
          // but leaves the nav, like Overview, Tasks and Reminders (work-suite).
          { id: "inbox", label: "Bandeja", icon: "📥", group: "work", order: 5 },
        ],
      };
    },
    getTools() { return tools; },
    getDashboardDescriptor() { return dashboard; },
    getService() { return service; },
    getOutbox() { return outbox; },
    getOfficeBoards() { return boards; },
    getConnector() { return connector; },
    getAccounts() { return accounts; },
    setAgentLookups(l) { lookups = l; },
    async shutdown() {
      if (tickTimer) clearInterval(tickTimer);
      if (connectorTimer) clearInterval(connectorTimer);
      tickTimer = null;
      connectorTimer = null;
    },
  };
}
