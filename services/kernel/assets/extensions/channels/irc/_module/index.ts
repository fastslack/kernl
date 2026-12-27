import { resolve } from "node:path";
import { type ModuleContext, agePolicy, defineModule, log } from "@lifekernl/extension-sdk";
import { allIrcMigrations } from "./migrations/index.js";
import { IrcStore } from "./store.js";
import { UpstreamStore } from "./upstream/store.js";
import { UpstreamManager } from "./upstream/manager.js";
import { registerUpstreamRoutes } from "./upstream/api-routes.js";
import { registerOverviewRoute } from "./overview-route.js";
import { SaslAuthenticator } from "./security/sasl.js";
import { IrcServer } from "./server/ircd.js";
import { IrcProvider, type IrcRuntimeConfig } from "./irc-provider.js";
import { OfficeBridge, type OfficeAgentSource, type OfficeDescriptor, type OfficeReply } from "./bridge/office-bridge.js";
import { ChannelBridge, type RegistryLike } from "./bridge/channel-bridge.js";
import { ircTools } from "./tools.js";

/** Structural view of the agents module (core) we duck-type at runtime. */
interface AgentsModuleLike {
  getService(): {
    listFlows(): { id: string; name: string; active: number }[];
    listAgents(filters?: { active?: boolean }): { id: string; name: string; flow_id: string; role?: string }[];
    createRun(opts: { agent_id: string; trigger_type: string; goal: string }): { id: string };
    updateRun(id: string, patch: Record<string, unknown>): void;
  } | null;
  getExecutor(): {
    execute(opts: {
      agent: unknown;
      goal: string;
      run: unknown;
      service: unknown;
      events?: unknown;
    }): Promise<{ status: string; result?: string; error?: string }>;
  } | null;
}

const DIACRITICS = /[̀-ͯ]/g;

function ircSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(DIACRITICS, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "office"
  );
}

function ircNick(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(DIACRITICS, "")
      .replace(/[^A-Za-z0-9_-]/g, "")
      .replace(/^[^A-Za-z]+/, "")
      .slice(0, 28) || "agent"
  );
}

/** Build an OfficeAgentSource backed by the kernel agents module (graceful stub if absent). */
function buildOfficeSource(ctx: ModuleContext): OfficeAgentSource {
  const mod = ctx.getModule?.("agents") as unknown as AgentsModuleLike | null;
  const service = mod?.getService?.() ?? null;
  const executor = mod?.getExecutor?.() ?? null;

  if (!service) {
    return {
      listOffices: () => [],
      runOffice: async () => [{ agentNick: "kernel", text: "⚠️ Agents module not available." }],
    };
  }

  return {
    listOffices(): OfficeDescriptor[] {
      const flows = service.listFlows().filter((f) => f.active === 1);
      const agents = service.listAgents({ active: true });
      return flows.map((f) => ({
        flowId: f.id,
        name: f.name,
        slug: ircSlug(f.name),
        agents: agents
          .filter((a) => a.flow_id === f.id)
          .map((a) => ({ nick: ircNick(a.name), account: a.id, realname: a.name })),
      }));
    },
    async runOffice({ flowId, text, fromNick }): Promise<OfficeReply[]> {
      if (!executor) return [{ agentNick: "kernel", text: "⚠️ Agent executor not wired." }];
      const agents = service.listAgents({ active: true }).filter((a) => a.flow_id === flowId);
      if (agents.length === 0) return [{ agentNick: "kernel", text: "No agents in this office." }];
      // Run the office's manager (or the first agent) with the user's message.
      const lead = agents.find((a) => a.role === "manager") ?? agents[0];
      const run = service.createRun({ agent_id: lead.id, trigger_type: "manual", goal: `[IRC from ${fromNick}] ${text}` });
      service.updateRun(run.id, { status: "running", started_at: new Date().toISOString() });
      try {
        const res = await executor.execute({ agent: lead, goal: `[IRC from ${fromNick}] ${text}`, run, service, events: ctx.events });
        service.updateRun(run.id, { status: res.status, result: res.result, error: res.error, completed_at: new Date().toISOString() });
        return [{ agentNick: ircNick(lead.name), text: res.status === "completed" ? res.result || "(no output)" : `❌ ${res.error ?? "run failed"}` }];
      } catch (err) {
        service.updateRun(run.id, { status: "failed", error: String(err), completed_at: new Date().toISOString() });
        return [{ agentNick: ircNick(lead.name), text: `❌ ${err instanceof Error ? err.message : err}` }];
      }
    },
  };
}

export function createIrcModule() {
  return defineModule({
    name: "ext:irc",
    migrations: allIrcMigrations,
    migrationsKey: "irc",
    retentionPolicies: () => [
      agePolicy({
        id: "irc.messages",
        label: "IRC history",
        description: "Channel and private messages kept for history (chathistory).",
        kind: "operational",
        table: "irc_messages",
        dateColumn: "ts",
        defaultDays: 30,
        defaultEnabled: true,
      }),
    ],
    async init(ctx) {
      const store = new IrcStore(ctx.sqlite);
      const sasl = new SaslAuthenticator(store, {});

      const runtime: IrcRuntimeConfig = {
        tlsPort: 6697,
        wsPath: "/ws/irc",
        serverName: "irc.kernl",
        networkName: "LifeKernl",
        botNick: "kernel",
        motd: "Welcome to the LifeKernl IRC network.",
        // Default OFF so a fresh activation is testable immediately (TLS is
        // still mandatory). Turn on + set saslPassword (or wire the vault
        // verifier) / requireClientCert for production hardening.
        requireSasl: false,
        requireClientCert: false,
        historyLimit: 200,
        dataDir: resolve(process.cwd(), "data/irc"),
      };

      // IrcRuntimeConfig structurally satisfies IrcServerConfig.
      const server = new IrcServer(runtime, store, sasl);

      const officeBridge = new OfficeBridge(server, buildOfficeSource(ctx));
      const registry = ctx.notifier.getRegistry() as unknown as RegistryLike;
      const channelBridge = new ChannelBridge(server, registry);

      // The bouncer: outbound connections to external networks, per account.
      const upstreamStore = new UpstreamStore(ctx.sqlite, ctx.config.encryption?.key ?? "");
      const upstream = new UpstreamManager({
        server,
        store: upstreamStore,
        ircStore: store,
        serverName: runtime.serverName,
      });
      server.onBeforeJoin = (client, channel) => upstream.handleBeforeJoin(client, channel);
      server.onPart = (client, channel) => upstream.handlePart(client, channel);

      const provider = new IrcProvider({ server, cfg: runtime, officeBridge, channelBridge, sasl, upstream });
      ctx.notifier.getRegistry().registerFactory("irc", () => provider);

      const tools = ircTools({ server, store, channelBridge, officeBridge });
      log.info("IRC: module initialized (provider registered, awaiting activation)");
      return { provider, upstream, upstreamStore, tools, db: ctx.sqlite };
    },
    tools: (s) => s.tools,
    // No nav entry: the IRC page is contributed through extension.json.
    dashboard: (s) => ({
      registerRoutes: (httpServer) => {
        if (s) {
          registerUpstreamRoutes(httpServer, s.upstream, s.upstreamStore);
          registerOverviewRoute(httpServer, s.db, s.upstream);
        }
      },
    }),
    async shutdown(s) {
      await s.provider.stop();
    },
  });
}

export { IrcProvider };
