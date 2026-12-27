import { type ExtensibleModule, defineModule, dashboardChannel, registerOutboxChannel, log } from "@lifekernl/extension-sdk";
import { twitterMigrations } from "./migrations.js";
import { TwitterService } from "./service.js";
import { TwitterPublisher } from "./publisher.js";
import { twitterTools } from "./tools.js";
import { queryTwitter } from "./dashboard-query.js";
import { registerTwitterRoutes } from "./api-routes.js";
import { twitterDashboardRpcActions } from "./dashboard-rpc-actions.js";
import { existsSync } from "node:fs";
import { SOCIAL_PUBLISH_REQUEST, SOCIAL_PUBLISH_RESULT, type PublishRequest } from "./social-publish.js";
import type { TwitterAccountRow } from "./types.js";
import { xChannel } from "./outbox-channel.js";

/**
 * The account a cross-extension request posts from: TWITTER_PUBLISH_ACCOUNT (a handle) when set, otherwise the
 * single active API account with credentials — the brand one when there are several.
 */
export function pickPublishAccount(accounts: TwitterAccountRow[], preferred = process.env.TWITTER_PUBLISH_ACCOUNT ?? ""): TwitterAccountRow | { error: string } {
  const usable = accounts.filter((a) => a.status === "active" && (a.driver ?? "api") === "api" && a.api_key && a.access_token);
  const want = preferred.trim().replace(/^@/, "").toLowerCase();
  if (want) return usable.find((a) => a.handle.replace(/^@/, "").toLowerCase() === want) ?? { error: `no active X account @${want} with API keys` };
  if (usable.length === 1) return usable[0];
  if (!usable.length) return { error: "no active X account with API keys: add one in LifeKernl → X (Twitter)" };
  const brand = usable.filter((a) => a.role === "brand");
  return brand.length === 1 ? brand[0] : { error: `${usable.length} X accounts could post: set TWITTER_PUBLISH_ACCOUNT to the handle to use` };
}

export interface TwitterModule extends ExtensibleModule {
  getService(): TwitterService | null;
  getPublisher(): TwitterPublisher | null;
}

export function createTwitterModule(): TwitterModule {
  let service: TwitterService | null = null;
  let publisher: TwitterPublisher | null = null;

  const mod = defineModule({
    name: "twitter",
    migrations: twitterMigrations,
    init(ctx) {
      service = new TwitterService(ctx.sqlite, ctx.config);
      publisher = new TwitterPublisher(service, ctx.events, ctx.systemRegistry, 60_000);
      // Offices publish to X through the outbox: a draft the operator approves. A kernel without projects only logs.
      try {
        registerOutboxChannel("x_post", xChannel({ service: () => service, publisher: () => publisher }));
      } catch (err) {
        log.warn(`twitter: outbox channel "x_post" not registered (${err instanceof Error ? err.message : String(err)})`);
      }
      const svc = service;
      const pub = publisher;
      // Another extension (Promo Studio) asks for an X post with a video: queue it approved — the person
      // approved it over there — and send it right away. The publisher answers `posted` or `failed`.
      ctx.events.on(SOCIAL_PUBLISH_REQUEST, (async (payload: unknown) => {
        const r = payload as PublishRequest;
        if (!r || r.platform !== "x" || !r.request_id) return;
        const answer = (status: string, extra: Record<string, unknown> = {}) =>
          void ctx.events.emit(SOCIAL_PUBLISH_RESULT, { request_id: r.request_id, platform: "x", status, ...extra });
        const account = pickPublishAccount(svc.listAccounts());
        if ("error" in account) return answer("failed", { error: account.error });
        if (!r.video_path || !existsSync(r.video_path)) return answer("failed", { error: `no video at ${r.video_path}` });
        if ((r.caption ?? "").length > 280) return answer("failed", { error: `the caption is ${r.caption.length} characters; X allows 280` });
        const post = svc.createPost({
          account_id: account.id, content: r.caption, status: "approved", format: "native_video", signal_target: "video_view",
          media_path: r.video_path, source_request: r.request_id,
        });
        answer("accepted", { external_id: post.id, note: `@${account.handle.replace(/^@/, "")}` });
        await pub.publishNow(post.id);
      }) as any);
      return { db: ctx.sqlite, service, publisher };
    },
    tools: (s) => twitterTools(s.service),
    dashboardRpc: (s) =>
      twitterDashboardRpcActions({
        db: s.db,
        twitterService: s.service,
        twitterPublisher: s.publisher,
      }),
    dashboard: dashboardChannel("twitter", (db) => queryTwitter(db), {
      registerRoutes: (server) => {
        if (service && publisher) {
          registerTwitterRoutes(server, service, publisher);
        }
      },
    }),
    shutdown: (s) => s.publisher.stop(),
  });
  return Object.assign(mod, {
    getService: () => service,
    getPublisher: () => publisher,
  });
}
