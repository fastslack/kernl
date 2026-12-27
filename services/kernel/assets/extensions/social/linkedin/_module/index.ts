import { type ExtensibleModule, type ModuleContext, type RpcAction, defineModule, registerOutboxChannel, log } from "@lifekernl/extension-sdk";
import { resolve } from "node:path";
import { CALLBACK_PATH, consentError, parseConsentReply } from "./oauth.js";
import { linkedinChannel, linkedinAccountsView } from "./outbox-channel.js";
import { linkedinMigrations } from "./migrations/001_linkedin.js";
import { LinkedInService } from "./service.js";
import { linkedinTools } from "./tools.js";
import { SOCIAL_PUBLISH_REQUEST, handlePublishRequest, accountView } from "./publish.js";

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** How often the token check runs; each account is warned at most once per token. */
const RENEW_TICK_MS = 6 * 60 * 60_000;

/** What the page sees of the app: never the secret. */
function appView(svc: LinkedInService) {
  const app = svc.getApp();
  return app ? { client_id: app.client_id, client_secret: app.client_secret ? "••••••" : "", redirect_uri: app.redirect_uri } : null;
}

/**
 * LinkedIn's redirect lands here (GET /auth/linkedin/callback?code&state, or
 * ?error). Returns where to send the browser: the LinkedIn page of the same
 * dashboard the redirect URL belongs to, with linkedin_auth=ok|error.
 */
export async function handleOAuthCallback(svc: LinkedInService, query: URLSearchParams): Promise<{ location: string; ok: boolean; error?: string }> {
  const app = svc.getApp();
  let base = "";
  try { if (app?.redirect_uri) base = new URL(app.redirect_uri).origin; } catch { /* relative fallback */ }
  const back = (ok: boolean, error?: string) => ({
    ok, ...(error ? { error } : {}),
    location: `${base}/linkedin?linkedin_auth=${ok ? "ok" : "error"}${error ? `&linkedin_error=${encodeURIComponent(error.slice(0, 300))}` : ""}`,
  });
  const err = query.get("error");
  if (err) return back(false, consentError(err, query.get("error_description")));
  try {
    const acc = await svc.completeConnect(query.get("code") ?? "", query.get("state") ?? undefined);
    log.info(`linkedin: connected ${acc.display_name || acc.urn} through OAuth`);
    return back(true);
  } catch (e) {
    return back(false, e instanceof Error ? e.message : String(e));
  }
}

/** The daily token check: refresh what can be, tell the operator what must be reconnected. */
export async function renewAndNotify(svc: LinkedInService, notify: (n: { title: string; body: string; priority: "normal" | "high" }) => unknown, now = Date.now()): Promise<number> {
  const done = await svc.renewDue(now);
  for (const d of done) {
    const who = d.account.display_name || "LinkedIn";
    if (d.action === "refreshed") log.info(`linkedin: renewed the token of ${who}`);
    else if (d.action === "warn") void notify({ title: `LinkedIn: reconnect ${who} this week`, body: `Its access token expires on ${d.account.token_expires_at?.slice(0, 10)}. Open LifeKernl → LinkedIn and click Reconnect; posts, including Promo Studio's, stop when it expires.`, priority: "normal" });
    else if (d.action === "expired") void notify({ title: `LinkedIn: ${who} is disconnected`, body: "Its access token expired, so nothing posts to LinkedIn. Open LifeKernl → LinkedIn and click Reconnect.", priority: "high" });
    else void notify({ title: `LinkedIn: could not renew ${who}`, body: `${d.error ?? "LinkedIn refused the refresh"}. Open LifeKernl → LinkedIn and click Reconnect before ${d.account.token_expires_at?.slice(0, 10)}.`, priority: "high" });
  }
  return done.length;
}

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
    { name: "linkedin.app", handler: async () => ({ app: appView(svc), callback_path: CALLBACK_PATH }) },
    {
      name: "linkedin.saveApp",
      handler: async (a) => {
        svc.saveApp({ client_id: str(a.client_id), client_secret: str(a.client_secret), redirect_uri: str(a.redirect_uri) });
        return { app: appView(svc) };
      },
    },
    // The consent page's address; the page sends the browser there.
    { name: "linkedin.authUrl", handler: async () => svc.startConnect() },
    {
      // When LinkedIn's redirect cannot reach this LifeKernl: the operator pastes the address they landed on.
      name: "linkedin.exchange",
      handler: async (a) => {
        const reply = parseConsentReply(str(a.reply));
        return accountView(await svc.completeConnect(reply.code, reply.state));
      },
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
  let timers: Array<ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>> = [];

  const mod = defineModule({
    name: "linkedin",
    migrations: linkedinMigrations,
    init(ctx: ModuleContext) {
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
      // Tokens die after 60 days: renew the ones that can be, warn about the rest a week ahead.
      const tick = () => void renewAndNotify(svc, (n) => ctx.notifier?.send({ ...n, source: "linkedin" })).catch((e) =>
        log.warn(`linkedin: token check failed (${e instanceof Error ? e.message : String(e)})`));
      const first = setTimeout(tick, 60_000);
      const every = setInterval(tick, RENEW_TICK_MS);
      (first as { unref?: () => void }).unref?.();
      (every as { unref?: () => void }).unref?.();
      timers = [first, every];
      return serviceRef;
    },
    shutdown: () => {
      for (const t of timers) clearTimeout(t as ReturnType<typeof setTimeout>);
      timers = [];
    },
    dashboardRpc: (s) => linkedinRpcActions(s),
    tools: linkedinTools,
    dashboard: {
      registerRoutes: (server) => {
        server.route("GET", "/api/linkedin/accounts", () => ({
          accounts: linkedinAccountsView(serviceRef?.listAccounts() ?? []),
        }));
        // LinkedIn's redirect: outside /api, so it needs no dashboard session; the single-use state guards it.
        server.get(CALLBACK_PATH, async (req, res) => {
          const svc = serviceRef;
          if (!svc) { res.writeHead(503, { "Content-Type": "text/plain" }); res.end("LinkedIn is not ready"); return; }
          const url = new URL(req.url ?? "/", "http://localhost");
          const r = await handleOAuthCallback(svc, url.searchParams);
          if (!r.ok) log.warn(`linkedin: OAuth callback failed (${r.error})`);
          res.writeHead(302, { Location: r.location, "Cache-Control": "no-store" });
          res.end();
        });
      },
    },
  });
  return Object.assign(mod, { getService: () => serviceRef });
}

export default createLinkedInModule;
