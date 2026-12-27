import { log, type EventBus, type SystemRegistry } from "@lifekernl/extension-sdk";
import type { TwitterService } from "./service.js";
import type { TwitterAccountRow, TwitterPostRow } from "./types.js";
import { SOCIAL_PUBLISH_RESULT } from "./social-publish.js";
import { XApiClient } from "./x-client.js";

/** Metrics and mentions are read from X every 6 h (TWITTER_SWEEP_HOURS to change it, 0 turns it off). */
const sweepHours = Number(process.env.TWITTER_SWEEP_HOURS ?? 6);
const SWEEP_INTERVAL_MS = sweepHours > 0 ? sweepHours * 60 * 60 * 1000 : Number.POSITIVE_INFINITY;
/** How far back posted tweets get their metrics refreshed. */
export const METRICS_WINDOW_DAYS = 30;

// ── Twitter Publisher ─────────────────────────────────────
// Polls for approved posts that are due to be published.
// Runs on an interval alongside the agent scheduler.

export class TwitterPublisher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private processId: string | null = null;
  /** When the last metrics + mentions sweep started (0: never, so the first tick sweeps). */
  private lastSweepAt = 0;

  constructor(
    private service: TwitterService,
    private events: EventBus,
    private systemRegistry: SystemRegistry,
    private pollIntervalMs: number = 60_000,
    /** How often to read post metrics and mentions from X. Each read costs on a pay-per-use app. */
    private sweepIntervalMs: number = SWEEP_INTERVAL_MS,
  ) {}

  start(): void {
    if (this.timer) return;

    this.processId = this.systemRegistry.register({
      name: "Twitter Publisher",
      type: "interval",
      module: "twitter",
      description: "Publishes approved/scheduled X posts",
      intervalMs: this.pollIntervalMs,
      status: "running",
    });

    this.timer = setInterval(() => this.tick(), this.pollIntervalMs);
    this.timer.unref();
    log.info(`TwitterPublisher started (poll every ${this.pollIntervalMs / 1000}s)`);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.processId) {
      this.systemRegistry.updateStatus(this.processId, "stopped");
    }
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      if (this.processId) this.systemRegistry.recordRun(this.processId);

      if (Date.now() - this.lastSweepAt >= this.sweepIntervalMs) await this.sweepAccounts();

      // Find posts ready to publish: approved + (no schedule OR schedule <= now)
      const now = new Date().toISOString();
      const approved = this.service.listPosts({ status: "approved" });
      const due = approved.filter(
        (p) => !p.scheduled_at || p.scheduled_at <= now,
      );

      if (due.length === 0) return;

      log.info(`TwitterPublisher: ${due.length} post(s) ready to publish`);

      for (const post of due) {
        const account = this.service.getAccount(post.account_id);
        if (!account || account.status !== "active") {
          log.warn(`TwitterPublisher: skipping post ${post.id} — account ${post.account_id} not active`);
          continue;
        }

        if (!account.api_key || !account.access_token) {
          log.warn(`TwitterPublisher: skipping post ${post.id} — account @${account.handle} missing API credentials`);
          this.service.updatePost(post.id, {
            status: "failed",
            error_message: "Account missing API credentials",
          });
          continue;
        }

        await this.send(post, account);
      }
    } catch (err) {
      log.error("TwitterPublisher tick error:", err);
    } finally {
      this.running = false;
    }
  }

  /** Publish a single post immediately (manual trigger) */
  async publishNow(postId: string): Promise<{ ok: boolean; error?: string; x_post_id?: string }> {
    const post = this.service.getPost(postId);
    if (!post) return { ok: false, error: "Post not found" };
    if (post.status === "posted") return { ok: false, error: "Already posted" };

    const account = this.service.getAccount(post.account_id);
    if (!account) return { ok: false, error: "Account not found" };
    if (!account.api_key || !account.access_token) {
      return { ok: false, error: "Account missing API credentials" };
    }

    return this.send(post, account);
  }

  /**
   * Post one tweet — uploading its video first when it has one — record the outcome, and tell whoever asked
   * (a `social.publish.request` from another extension, e.g. Promo Studio) how it went.
   */
  private async send(post: TwitterPostRow, account: TwitterAccountRow): Promise<{ ok: boolean; error?: string; x_post_id?: string }> {
    // A video upload outlives a tick: without this the next tick would post the same row again.
    if (this.inflight.has(post.id)) return { ok: false, error: "already being sent" };
    this.inflight.add(post.id);
    try {
      return await this.sendOnce(post, account);
    } finally {
      this.inflight.delete(post.id);
    }
  }

  private readonly inflight = new Set<string>();

  private async sendOnce(post: TwitterPostRow, account: TwitterAccountRow): Promise<{ ok: boolean; error?: string; x_post_id?: string }> {
    const client = new XApiClient({
      apiKey: account.api_key,
      apiSecret: account.api_secret,
      accessToken: account.access_token,
      accessSecret: account.access_secret,
    });

    const opts: { reply_to_id?: string; quote_tweet_id?: string; media_ids?: string[] } = {};
    if (post.post_type === "reply" && post.reply_to_x_id) opts.reply_to_id = post.reply_to_x_id;
    if (post.post_type === "quote" && post.quote_x_id) opts.quote_tweet_id = post.quote_x_id;

    let result: Awaited<ReturnType<XApiClient["postTweet"]>>;
    if (post.media_path) {
      const up = await client.uploadVideo(post.media_path);
      result = up.ok ? await client.postTweet(post.content, { ...opts, media_ids: [up.media_id] }) : { ok: false, error: `video upload: ${up.error}` };
    } else {
      result = await client.postTweet(post.content, opts);
    }

    if (result.ok) {
      this.service.publishPost(post.id, result.data.id);
      log.info(`TwitterPublisher: posted ${post.id} → X ID ${result.data.id} (@${account.handle})`);
      this.events.emit("twitter.posted", {
        post_id: post.id,
        x_post_id: result.data.id,
        account_handle: account.handle,
        content_preview: post.content.slice(0, 80),
      });
      if (post.source_request) {
        void this.events.emit(SOCIAL_PUBLISH_RESULT, {
          request_id: post.source_request, platform: "x", status: "posted", external_id: result.data.id,
          url: `https://x.com/${account.handle.replace(/^@/, "")}/status/${result.data.id}`,
        });
      }
      return { ok: true, x_post_id: result.data.id };
    }

    this.service.updatePost(post.id, { status: "failed", error_message: result.error });
    log.error(`TwitterPublisher: failed to post ${post.id}: ${result.error}`);
    this.events.emit("twitter.post_failed", { post_id: post.id, account_handle: account.handle, error: result.error });
    if (post.source_request) {
      void this.events.emit(SOCIAL_PUBLISH_RESULT, { request_id: post.source_request, platform: "x", status: "failed", error: result.error });
    }
    return { ok: false, error: result.error };
  }

  /**
   * Read metrics and mentions for every active API account. Without this they only moved when someone pressed
   * Sync Metrics or Check Mentions, so posts kept the numbers of their first hour and agents saw zeros.
   * One account's failure does not stop the others or the publishing tick.
   */
  async sweepAccounts(): Promise<void> {
    this.lastSweepAt = Date.now();
    const accounts = this.service
      .listAccounts()
      .filter((a) => a.status === "active" && (a.driver ?? "api") === "api" && a.api_key && a.access_token);
    for (const account of accounts) {
      try {
        const synced = await this.syncMetrics(account.id);
        const mentions = await this.checkMentions(account.id);
        log.info(`TwitterPublisher: @${account.handle} metrics for ${synced} post(s), ${mentions} new mention(s)`);
      } catch (err) {
        log.warn(`TwitterPublisher: sweep of @${account.handle} failed:`, err);
      }
    }
  }

  /** Sync metrics for posted tweets of the last METRICS_WINDOW_DAYS */
  async syncMetrics(accountId: string): Promise<number> {
    const account = this.service.getAccount(accountId);
    if (!account || !account.api_key) return 0;

    const client = new XApiClient({
      apiKey: account.api_key,
      apiSecret: account.api_secret,
      accessToken: account.access_token,
      accessSecret: account.access_secret,
    });

    // Posts keep gathering impressions for weeks: a 7-day window left most of them frozen at their first reading.
    const posts = this.service.listPosts({ account_id: accountId, status: "posted", limit: 50 });
    const since = new Date(Date.now() - METRICS_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const recent = posts.filter((p) => p.posted_at && p.posted_at >= since && p.x_post_id);

    let synced = 0;
    for (const post of recent) {
      const metrics = await client.getTweetMetrics(post.x_post_id);
      if (metrics?.public_metrics) {
        const m = metrics.public_metrics;
        this.service.updatePostMetrics(post.id, {
          impressions: m.impression_count,
          likes: m.like_count,
          retweets: m.retweet_count,
          replies: m.reply_count,
        });
        synced++;
      }
    }

    // Also snapshot account metrics
    const me = await client.getMe();
    if (me?.public_metrics) {
      this.service.snapshotMetrics({
        account_id: accountId,
        followers: me.public_metrics.followers_count,
        following: me.public_metrics.following_count,
        tweets_count: me.public_metrics.tweet_count,
      });
    }

    return synced;
  }

  /** Check mentions for an account */
  async checkMentions(accountId: string): Promise<number> {
    const account = this.service.getAccount(accountId);
    if (!account || !account.api_key) return 0;

    const client = new XApiClient({
      apiKey: account.api_key,
      apiSecret: account.api_secret,
      accessToken: account.access_token,
      accessSecret: account.access_secret,
    });

    const me = await client.getMe();
    if (!me) return 0;

    const mentions = await client.getMentions(me.id);
    if (!mentions?.data) return 0;

    let added = 0;
    for (const mention of mentions.data) {
      // Check if we already have this mention
      const existing = this.service.listMentions({ account_id: accountId });
      if (existing.some((m) => m.x_post_id === mention.id)) continue;

      const author = mentions.includes?.users?.find((u) => u.id === mention.author_id);

      this.service.addMention({
        account_id: accountId,
        x_post_id: mention.id,
        author_handle: author?.username ?? "",
        author_name: author?.name ?? "",
        content: mention.text,
        detected_at: mention.created_at,
      });
      added++;
    }

    if (added > 0) {
      this.events.emit("twitter.mentions", {
        account_id: accountId,
        account_handle: account.handle,
        new_mentions: added,
      });
    }

    return added;
  }
}
