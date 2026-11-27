import { type ExtensibleModule, type RpcAction, defineModule, registerOutboxChannel, log } from "@kernl/extension-sdk";
import { resolve } from "node:path";
import { linkedinChannel, linkedinAccountsView } from "./outbox-channel.js";
import { linkedinMigrations } from "./migrations/001_linkedin.js";
import { LinkedInService } from "./service.js";
import { linkedinTools } from "./tools.js";
import { SOCIAL_PUBLISH_REQUEST, handlePublishRequest, accountView } from "./publish.js";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The page's actions. Tokens go in, never come back out. */
export function linkedinRpcActions(svc: LinkedInService): RpcAction[] {
  return [
    {
      name: "linkedin.board",
      handler: async () => ({
        accounts: svc.listAccounts().map(accountView),
        posts: svc.listPosts({ limit: 20 }).map((p) => ({
          id: p.id, kind: p.kind, text: p.text.slice(0, 280), status: p.status, error: p.error,
          post_urn: p.post_urn, published_at: p.published_at, created_at: p.created_at, from_promo: !!p.source_request,
        })),
      }),
    },
    {
      name: "linkedin.connect",
      handler: async (a) => {
        const days = Number(a.expires_in_days);
        const acc = await svc.connect({
          access_token: str(a.access_token), client_id: str(a.client_id).trim(), client_secret: str(a.client_secret).trim(),
          expires_in_days: Number.isFinite(days) && days > 0 ? days : undefined,
        });
        return accountView(acc);
      },
    },
    {
      name: "linkedin.disconnect",
      handler: async (a) => ({ ok: svc.deleteAccount(str(a.id)) }),
    },
  ];
}

export interface LinkedInModule extends ExtensibleModule {
  getService(): LinkedInService | null;
}

export function createLinkedInModule(): LinkedInModule {
  let serviceRef: LinkedInService | null = null;

  const mod = defineModule({
    name: "linkedin",
    migrations: linkedinMigrations,
    init(ctx) {
      serviceRef = new LinkedInService(ctx.sqlite);
      // Outbox channel (projects): approved drafts are posted through here.
      try {
        registerOutboxChannel("linkedin_post", linkedinChannel({
          service: () => serviceRef,
          projectAssetsRoot: resolve(process.cwd(), "data", "projects"),
        }));
      } catch (err) {
        log.warn(`linkedin: outbox channel not registered (${err instanceof Error ? err.message : String(err)})`);
      }
      // Promo Studio asks for a LinkedIn video post; the person approved it over there.
      const svc = serviceRef;
      ctx.events.on(SOCIAL_PUBLISH_REQUEST, ((payload: unknown) =>
        handlePublishRequest(svc, payload, (event, data) => void ctx.events.emit(event, data))) as any);
      return serviceRef;
    },
    dashboardRpc: (s) => linkedinRpcActions(s),
    tools: linkedinTools,
    dashboard: {
      registerRoutes: (server) => {
        server.route("GET", "/api/linkedin/accounts", () => ({
          accounts: linkedinAccountsView(serviceRef?.listAccounts() ?? []),
        }));
      },
    },
  });
  return Object.assign(mod, { getService: () => serviceRef });
}

export default createLinkedInModule;
