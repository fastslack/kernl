import {
  type ExtensibleModule,
  type EmbeddingsClient,
  agePolicy,
  defineModule,
} from "@lifekernl/extension-sdk";
import { rssRegistryMigrations } from "./migrations.js";
import { RssRegistryService } from "./service.js";
import { RssScheduler } from "./scheduler.js";
import { rssRegistryTools } from "./tools.js";
import { registerRssRegistryRoutes } from "./api-routes.js";
import { rssRegistryRpcActions } from "./rpc-actions.js";

export interface RssRegistryModule extends ExtensibleModule {
  getService(): RssRegistryService | null;
  /**
   * Wire the kernel's embeddings client post-bootstrap (created after
   * extensions load). Enables semantic relevance ranking of rss items;
   * null degrades to lexical token-overlap ranking.
   */
  setEmbeddingsClient(client: EmbeddingsClient | null): void;
  /**
   * RPC actions exposed by this extension. Registered against the kernel's
   * mtwRpc registry by the bootstrap after the extension loads. Returning
   * an empty list is safe (the service may not be initialized yet).
   */
  getRpcActions(): Array<{ name: string; handler: (args: Record<string, unknown>) => Promise<unknown> }>;
}

export function createRssRegistryModule(): RssRegistryModule {
  let service: RssRegistryService | null = null;

  const mod = defineModule({
    name: "rss-registry",
    retentionPolicies: () => [
      agePolicy({
        id: "rss.items",
        label: "RSS feed articles",
        description: "Articles downloaded from your feeds. They come back if the feed still publishes them.",
        kind: "personal",
        table: "rss_items",
        dateColumn: "fetched_at",
        defaultDays: 90,
        defaultEnabled: false,
      }),
    ],
    migrations: rssRegistryMigrations,

    init(ctx) {
      const svc = new RssRegistryService(ctx.sqlite, ctx.events);
      service = svc;

      // First-run seed: populate the catalog with curated feeds so users
      // don't stare at an empty registry.
      const count = ctx.sqlite
        .prepare("SELECT COUNT(*) as count FROM rss_registry")
        .get() as { count: number };
      if (count.count === 0) {
        try {
          svc.seedBuiltins(false);
        } catch {
          // never block boot on seed failures
        }
      }

      const scheduler = new RssScheduler(svc);
      scheduler.start();
      return { service: svc, scheduler };
    },

    tools: (s) => rssRegistryTools(s.service),
    rpc: (s) => rssRegistryRpcActions(s.service),

    dashboard: {
      nav: [
        {
          id: "rss-registry",
          label: "RSS Sources",
          icon: "📡",
          group: "system",
          // Cuelga del rail lateral de /system en vez de ocupar un tab de la
          // barra de grupo: un registro de feeds es una pantalla de ajuste,
          // no una de las cuatro áreas de primer nivel.
          parent: "system",
          // After Extensions (90). A feed registry is a niche setting; it was
          // heading the System group purely because 65 sorts before 90.
          order: 120,
        },
      ],
      stores: ["rssRegistry"],
      fetchEndpoints: [
        { url: "/api/registry/rss", store: "rssRegistry" },
      ],
      registerRoutes: (server) => {
        if (service) registerRssRegistryRoutes(server, service);
      },
    },

    shutdown: (s) => s.scheduler.stop(),
  });

  return Object.assign(mod, {
    getService() {
      return service;
    },
    setEmbeddingsClient(client: EmbeddingsClient | null) {
      service?.setEmbeddingsClient(client);
    },
  }) as RssRegistryModule;
}

export default createRssRegistryModule;
