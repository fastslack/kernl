import { createHmac, randomBytes } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { log } from "@lifekernl/extension-sdk";

// ── X API v2 Client (OAuth 1.0a) ─────────────────────────
// Posts tweets using the X API v2 with user-context OAuth 1.0a authentication.
// No external dependencies — uses Node.js crypto for HMAC-SHA1 signing.

interface OAuthCredentials {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessSecret: string;
}

interface TweetResponse {
  data: {
    id: string;
    text: string;
  };
}

interface UserResponse {
  data: {
    id: string;
    name: string;
    username: string;
    public_metrics: {
      followers_count: number;
      following_count: number;
      tweet_count: number;
      listed_count: number;
    };
  };
}

interface MentionResponse {
  data?: Array<{
    id: string;
    text: string;
    author_id: string;
    created_at: string;
  }>;
  includes?: {
    users?: Array<{
      id: string;
      name: string;
      username: string;
    }>;
  };
  meta?: {
    newest_id?: string;
    oldest_id?: string;
    result_count?: number;
  };
}

interface TweetMetricsResponse {
  data?: {
    id: string;
    public_metrics: {
      retweet_count: number;
      reply_count: number;
      like_count: number;
      quote_count: number;
      bookmark_count: number;
      impression_count: number;
    };
  };
}

// ── OAuth 1.0a Signing ────────────────────────────────────

function percentEncode(str: string): string {
  return encodeURIComponent(str)
    .replace(/!/g, "%21")
    .replace(/\*/g, "%2A")
    .replace(/'/g, "%27")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

function generateNonce(): string {
  return randomBytes(16).toString("hex");
}

function buildOAuthHeader(
  method: string,
  url: string,
  creds: OAuthCredentials,
  bodyParams?: Record<string, string>,
): string {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = generateNonce();

  const oauthParams: Record<string, string> = {
    oauth_consumer_key: creds.apiKey,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_token: creds.accessToken,
    oauth_version: "1.0",
  };

  // OAuth 1.0a signs the base URL and the query parameters separately: a query left
  // inside the URL makes a signature X refuses with 401.
  const u = new URL(url);
  const queryParams: Record<string, string> = {};
  for (const [k, v] of u.searchParams) queryParams[k] = v;
  const baseUrl = `${u.origin}${u.pathname}`;

  // Merge all params for signature base
  const allParams: Record<string, string> = { ...oauthParams, ...queryParams, ...(bodyParams ?? {}) };

  // Sort and encode
  const paramString = Object.keys(allParams)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(allParams[k])}`)
    .join("&");

  // Signature base string
  const baseString = `${method.toUpperCase()}&${percentEncode(baseUrl)}&${percentEncode(paramString)}`;

  // Signing key
  const signingKey = `${percentEncode(creds.apiSecret)}&${percentEncode(creds.accessSecret)}`;

  // HMAC-SHA1
  const signature = createHmac("sha1", signingKey).update(baseString).digest("base64");

  oauthParams["oauth_signature"] = signature;

  // Build header
  const headerParts = Object.keys(oauthParams)
    .sort()
    .map((k) => `${percentEncode(k)}="${percentEncode(oauthParams[k])}"`)
    .join(", ");

  return `OAuth ${headerParts}`;
}

// ── X API Client ──────────────────────────────────────────

export class XApiClient {
  private baseUrl = "https://api.x.com/2";

  constructor(private creds: OAuthCredentials) {}

  /** Check if credentials are configured */
  get isConfigured(): boolean {
    return !!(this.creds.apiKey && this.creds.apiSecret && this.creds.accessToken && this.creds.accessSecret);
  }

  /** Post a tweet */
  async postTweet(text: string, opts?: {
    reply_to_id?: string;
    quote_tweet_id?: string;
    media_ids?: string[];
  }): Promise<{ ok: true; data: TweetResponse["data"] } | { ok: false; error: string }> {
    const url = `${this.baseUrl}/tweets`;
    const body: Record<string, unknown> = { text };

    if (opts?.reply_to_id) {
      body.reply = { in_reply_to_tweet_id: opts.reply_to_id };
    }
    if (opts?.quote_tweet_id) {
      body.quote_tweet_id = opts.quote_tweet_id;
    }
    if (opts?.media_ids?.length) {
      body.media = { media_ids: opts.media_ids };
    }

    const authHeader = buildOAuthHeader("POST", url, this.creds);

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const errBody = await res.text();
        log.error(`X API postTweet failed: ${res.status} ${errBody}`);
        return { ok: false, error: `HTTP ${res.status}: ${errBody.slice(0, 200)}` };
      }

      const data = (await res.json()) as TweetResponse;
      return { ok: true, data: data.data };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error(`X API postTweet error: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  /**
   * Upload an MP4 for a post: initialize → append (4 MB chunks) → finalize, then wait while X processes it.
   * v2 media endpoints; OAuth 1.0a signs only the OAuth and query parameters (JSON and multipart bodies are not
   * part of the signature).
   */
  async uploadVideo(path: string, opts: { sleep?: (ms: number) => Promise<void>; maxWaitMs?: number } = {}): Promise<{ ok: true; media_id: string } | { ok: false; error: string }> {
    const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let size: number;
    try { size = statSync(path).size; } catch { return { ok: false, error: `no video at ${path}` }; }
    if (size === 0) return { ok: false, error: `empty video at ${path}` };
    if (size > 512 * 1024 * 1024) return { ok: false, error: "video over 512 MB" };

    const call = async (method: "GET" | "POST", url: string, init: { json?: unknown; form?: FormData; query?: Record<string, string> } = {}) => {
      const full = init.query ? `${url}?${new URLSearchParams(init.query)}` : url;
      const headers: Record<string, string> = { Authorization: buildOAuthHeader(method, url, this.creds, init.query) };
      let body: string | FormData | undefined;
      if (init.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
      else if (init.form) body = init.form;
      const res = await fetch(full, { method, headers, body });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
      try { return text ? JSON.parse(text) : {}; } catch { return {}; }
    };
    const pick = (r: any) => (r?.data ?? r) as { id?: string; media_id_string?: string; processing_info?: { state?: string; check_after_secs?: number; error?: { message?: string } } };

    try {
      const init = pick(await call("POST", `${this.baseUrl}/media/upload/initialize`, { json: { media_type: "video/mp4", total_bytes: size, media_category: "tweet_video" } }));
      const id = init.id ?? init.media_id_string;
      if (!id) return { ok: false, error: "X did not return a media id" };

      const CHUNK = 4 * 1024 * 1024;
      const fd = openSync(path, "r");
      try {
        for (let offset = 0, i = 0; offset < size; offset += CHUNK, i++) {
          const n = Math.min(CHUNK, size - offset);
          const buf = Buffer.alloc(n);
          readSync(fd, buf, 0, n, offset);
          const form = new FormData();
          form.append("segment_index", String(i));
          form.append("media", new Blob([buf], { type: "application/octet-stream" }), "chunk");
          await call("POST", `${this.baseUrl}/media/upload/${id}/append`, { form });
        }
      } finally {
        closeSync(fd);
      }

      let info = pick(await call("POST", `${this.baseUrl}/media/upload/${id}/finalize`)).processing_info;
      const until = Date.now() + (opts.maxWaitMs ?? 10 * 60_000);
      while (info && (info.state === "pending" || info.state === "in_progress")) {
        if (Date.now() > until) return { ok: false, error: "X is still processing the video after 10 minutes" };
        await sleep(Math.max(1, info.check_after_secs ?? 5) * 1000);
        info = pick(await call("GET", `${this.baseUrl}/media/upload`, { query: { command: "STATUS", media_id: id } })).processing_info;
      }
      if (info?.state === "failed") return { ok: false, error: `X could not process the video: ${info.error?.message ?? "unknown reason"}` };
      return { ok: true, media_id: id };
    } catch (e) {
      log.error(`X API uploadVideo failed: ${(e as Error).message}`);
      return { ok: false, error: (e as Error).message };
    }
  }

  /** Delete a tweet */
  async deleteTweet(tweetId: string): Promise<boolean> {
    const url = `${this.baseUrl}/tweets/${tweetId}`;
    const authHeader = buildOAuthHeader("DELETE", url, this.creds);

    try {
      const res = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: authHeader },
      });
      return res.ok;
    } catch (err) {
      log.error(`X API deleteTweet error:`, err);
      return false;
    }
  }

  /** Get authenticated user info (for metrics snapshot) */
  async getMe(): Promise<UserResponse["data"] | null> {
    const url = `${this.baseUrl}/users/me?user.fields=public_metrics`;
    const authHeader = buildOAuthHeader("GET", url, this.creds);

    try {
      const res = await fetch(url, {
        headers: { Authorization: authHeader },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as UserResponse;
      return data.data;
    } catch (err) {
      log.error(`X API getMe error:`, err);
      return null;
    }
  }

  /** Get mentions for the authenticated user */
  async getMentions(userId: string, sinceId?: string): Promise<MentionResponse | null> {
    let url = `${this.baseUrl}/users/${userId}/mentions?tweet.fields=created_at,author_id&expansions=author_id&user.fields=name,username&max_results=20`;
    if (sinceId) url += `&since_id=${sinceId}`;

    const authHeader = buildOAuthHeader("GET", url, this.creds);

    try {
      const res = await fetch(url, {
        headers: { Authorization: authHeader },
      });
      if (!res.ok) return null;
      return (await res.json()) as MentionResponse;
    } catch (err) {
      log.error(`X API getMentions error:`, err);
      return null;
    }
  }

  /** Get tweet metrics */
  async getTweetMetrics(tweetId: string): Promise<TweetMetricsResponse["data"] | null> {
    const url = `${this.baseUrl}/tweets/${tweetId}?tweet.fields=public_metrics`;
    const authHeader = buildOAuthHeader("GET", url, this.creds);

    try {
      const res = await fetch(url, {
        headers: { Authorization: authHeader },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as TweetMetricsResponse;
      return data.data ?? null;
    } catch (err) {
      log.error(`X API getTweetMetrics error:`, err);
      return null;
    }
  }
}
