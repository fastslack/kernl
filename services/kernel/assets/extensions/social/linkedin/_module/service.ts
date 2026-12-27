import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { type SqliteDb, newId, isoNow } from "@lifekernl/extension-sdk";
import type { LinkedInAccountRow, LinkedInApp, LinkedInPostRow } from "./types.js";
import { STATE_TTL_MS, authorizeUrl, checkRedirectUri, readTokenReply, renewAction, type TokenReply } from "./oauth.js";

const LI_API = "https://api.linkedin.com/v2";
const LI_OAUTH_TOKEN = "https://www.linkedin.com/oauth/v2/accessToken";
const LI_REST = "https://api.linkedin.com/rest";
/** The versioned /rest API needs a YYYYMM version; each is served for about a year. */
const DEFAULT_API_VERSION = "202610";
/** Member video posts: MP4, 75 KB to 500 MB, 3 s to 30 min. */
const VIDEO_MIN_BYTES = 75 * 1024;
const VIDEO_MAX_BYTES = 500 * 1024 * 1024;

export type HttpFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The link to a published post, from the URN LinkedIn returns. */
export function linkedinPostUrl(urn: string): string {
  return urn ? `https://www.linkedin.com/feed/update/${urn}/` : "";
}

/** Days until the access token expires (negative once it has); null when unknown. */
export function tokenDaysLeft(expiresAt: string | null | undefined, now = Date.now()): number | null {
  if (!expiresAt) return null;
  const t = Date.parse(expiresAt);
  return Number.isNaN(t) ? null : Math.floor((t - now) / 86_400_000);
}

export class LinkedInService {
  constructor(
    private db: SqliteDb,
    private http: HttpFetch = (url, init) => fetch(url, init),
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private apiVersion(): string {
    const v = (process.env.LINKEDIN_API_VERSION ?? "").trim();
    return /^\d{6}$/.test(v) ? v : DEFAULT_API_VERSION;
  }

  private restHeaders(token: string): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Restli-Protocol-Version": "2.0.0",
      "LinkedIn-Version": this.apiVersion(),
    };
  }

  // ── Account CRUD ──────────────────────────────────

  addAccount(input: {
    urn: string;
    display_name?: string;
    account_type?: "person" | "organization";
    client_id?: string;
    client_secret?: string;
    access_token: string;
    refresh_token?: string;
    role?: "brand" | "founder" | "community" | "other";
  }): LinkedInAccountRow {
    const now = isoNow();
    const id = newId();
    // Normalize URN — accept either "abc123" or "urn:li:person:abc123".
    const urn = input.urn.startsWith("urn:li:") ? input.urn : `urn:li:${input.account_type ?? "person"}:${input.urn}`;
    this.db
      .prepare(
        `INSERT INTO linkedin_accounts
          (id, urn, display_name, account_type, client_id, client_secret, access_token, refresh_token, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        urn,
        input.display_name ?? "",
        input.account_type ?? "person",
        input.client_id ?? "",
        input.client_secret ?? "",
        input.access_token,
        input.refresh_token ?? "",
        input.role ?? "founder",
        now,
        now,
      );
    return this.getAccount(id)!;
  }

  getAccount(id: string): LinkedInAccountRow | undefined {
    return this.db
      .prepare("SELECT * FROM linkedin_accounts WHERE id = ?")
      .get(id) as LinkedInAccountRow | undefined;
  }

  listAccounts(): LinkedInAccountRow[] {
    return this.db
      .prepare("SELECT * FROM linkedin_accounts ORDER BY created_at DESC")
      .all() as LinkedInAccountRow[];
  }

  deleteAccount(id: string): boolean {
    const r = this.db.prepare("DELETE FROM linkedin_accounts WHERE id = ?").run(id);
    return r.changes > 0;
  }

  // ── OAuth ──────────────────────────────────

  /**
   * Renew the access token with the account's refresh token (only apps LinkedIn
   * grants programmatic refresh tokens to have one). The account's own client
   * credentials win; the connected app's are used otherwise.
   */
  async refreshToken(accountId: string): Promise<string> {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error("Account not found");
    if (!acc.refresh_token) {
      throw new Error("This LinkedIn account has no refresh token: reconnect it in LifeKernl → LinkedIn");
    }
    const app = this.getApp();
    const client_id = acc.client_id || app?.client_id || "";
    const client_secret = acc.client_secret || app?.client_secret || "";
    if (!client_id || !client_secret) throw new Error("No LinkedIn app credentials to refresh with: save them in LifeKernl → LinkedIn");

    const res = await this.http(LI_OAUTH_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: acc.refresh_token, client_id, client_secret }).toString(),
    });
    const data = await readTokenReply(res);
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE linkedin_accounts
           SET access_token = ?, refresh_token = COALESCE(?, refresh_token), token_expires_at = ?,
               refresh_expires_at = COALESCE(?, refresh_expires_at), warned_expiry = '', updated_at = ?
           WHERE id = ?`,
      )
      .run(
        data.access_token,
        data.refresh_token ?? null,
        new Date(now + data.expires_in * 1000).toISOString(),
        data.refresh_token_expires_in ? new Date(now + data.refresh_token_expires_in * 1000).toISOString() : null,
        isoNow(),
        accountId,
      );
    return data.access_token;
  }

  // ── Connecting through LinkedIn's consent page ──────────────────────────────────

  /** The operator's LinkedIn app, or null before it is saved. */
  getApp(): LinkedInApp | null {
    const r = this.db.prepare("SELECT client_id, client_secret, redirect_uri FROM linkedin_app WHERE id = 1").get() as LinkedInApp | undefined;
    return r && r.client_id ? r : null;
  }

  /**
   * Save the app's Client ID, Primary Client Secret and redirect URL. A blank
   * or masked secret keeps the saved one, so the form can be re-saved.
   */
  saveApp(input: { client_id?: string; client_secret?: string; redirect_uri?: string }): LinkedInApp {
    const saved = this.getApp();
    const client_id = (input.client_id ?? "").trim();
    const typed = (input.client_secret ?? "").trim();
    const client_secret = typed && !/^•+$/.test(typed) ? typed : saved?.client_secret ?? "";
    if (!client_id) throw new Error("Client ID is empty: copy it from the app's Auth tab in linkedin.com/developers.");
    if (!client_secret) throw new Error("Primary Client Secret is empty: copy it from the app's Auth tab in linkedin.com/developers.");
    const redirect_uri = checkRedirectUri(input.redirect_uri ?? "");
    this.db
      .prepare(
        `INSERT INTO linkedin_app (id, client_id, client_secret, redirect_uri, updated_at) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET client_id = excluded.client_id, client_secret = excluded.client_secret,
           redirect_uri = excluded.redirect_uri, updated_at = excluded.updated_at`,
      )
      .run(client_id, client_secret, redirect_uri, isoNow());
    return this.getApp()!;
  }

  /** The address of LinkedIn's consent page, with a fresh single-use state. */
  startConnect(now = Date.now()): { url: string; redirect_uri: string } {
    const app = this.getApp();
    if (!app) throw new Error("Save the LinkedIn app's Client ID and secret first.");
    this.db.prepare("DELETE FROM linkedin_oauth_states WHERE created_at < ?").run(new Date(now - STATE_TTL_MS).toISOString());
    const state = randomBytes(24).toString("base64url");
    this.db.prepare("INSERT INTO linkedin_oauth_states (state, redirect_uri, created_at) VALUES (?, ?, ?)").run(state, app.redirect_uri, new Date(now).toISOString());
    return { url: authorizeUrl({ client_id: app.client_id, redirect_uri: app.redirect_uri, state }), redirect_uri: app.redirect_uri };
  }

  /**
   * Take the state LinkedIn sent back (single use, 30 minutes). A pasted bare
   * code has no state: then the newest pending one stands in for it.
   */
  private takeState(state: string | undefined, now: number): { redirect_uri: string } {
    const since = new Date(now - STATE_TTL_MS).toISOString();
    const row = (state
      ? this.db.prepare("SELECT state, redirect_uri FROM linkedin_oauth_states WHERE state = ? AND created_at >= ?").get(state, since)
      : this.db.prepare("SELECT state, redirect_uri FROM linkedin_oauth_states WHERE created_at >= ? ORDER BY created_at DESC LIMIT 1").get(since)) as
      | { state: string; redirect_uri: string }
      | undefined;
    if (!row) throw new Error(state ? "This LinkedIn answer does not match a connection started here, or it is older than 30 minutes: start again." : "No connection was started in the last 30 minutes: click Connect with LinkedIn again.");
    this.db.prepare("DELETE FROM linkedin_oauth_states WHERE state = ?").run(row.state);
    return row;
  }

  /** Exchange the code LinkedIn sent back for tokens, and connect (or reconnect) that member. */
  async completeConnect(code: string, state: string | undefined, now = Date.now()): Promise<LinkedInAccountRow> {
    if (!code.trim()) throw new Error("LinkedIn sent no code.");
    const app = this.getApp();
    if (!app) throw new Error("The LinkedIn app is not saved anymore: save it and start again.");
    const { redirect_uri } = this.takeState(state, now);
    const res = await this.http(LI_OAUTH_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: code.trim(), redirect_uri, client_id: app.client_id, client_secret: app.client_secret }).toString(),
    });
    const tokens = await readTokenReply(res);
    if (tokens.scope && !tokens.scope.split(/[ ,]+/).includes("w_member_social")) {
      throw new Error("LinkedIn did not grant w_member_social: add the “Share on LinkedIn” product to the app and connect again.");
    }
    return this.connectWithTokens(tokens, app, now);
  }

  private async connectWithTokens(t: TokenReply, app: LinkedInApp, now: number): Promise<LinkedInAccountRow> {
    const me = await this.whoIs(t.access_token);
    return this.upsertMember(me, {
      access_token: t.access_token,
      token_expires_at: new Date(now + (t.expires_in || 60 * 86_400) * 1000).toISOString(),
      refresh_token: t.refresh_token ?? "",
      refresh_expires_at: t.refresh_token && t.refresh_token_expires_in ? new Date(now + t.refresh_token_expires_in * 1000).toISOString() : null,
      client_id: app.client_id,
      client_secret: app.client_secret,
    });
  }

  /** The member a token belongs to, from /userinfo (openid + profile). */
  private async whoIs(token: string): Promise<{ sub: string; name: string }> {
    const res = await this.http(`${LI_API}/userinfo`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) throw new Error("LinkedIn rejected the token (401) — it expired or was copied incompletely. Generate a new one.");
    if (res.status === 403) throw new Error("The token lacks the openid/profile scopes — add “Sign In with LinkedIn using OpenID Connect” to the app.");
    if (!res.ok) throw new Error(`LinkedIn /userinfo failed (${res.status})`);
    const me = (await res.json()) as { sub?: string; name?: string };
    if (!me.sub) throw new Error("LinkedIn did not return the member id (sub).");
    return { sub: me.sub, name: me.name ?? "" };
  }

  /** Insert the member, or give the existing row its new token (connecting again = reconnecting). */
  private upsertMember(
    me: { sub: string; name: string },
    t: { access_token: string; token_expires_at: string; /** null keeps the stored one */ refresh_token: string | null; refresh_expires_at: string | null; client_id: string; client_secret: string },
  ): LinkedInAccountRow {
    const urn = `urn:li:person:${me.sub}`;
    const existing = this.db.prepare("SELECT id FROM linkedin_accounts WHERE urn = ?").get(urn) as { id: string } | undefined;
    const id = existing?.id ?? this.addAccount({ urn, display_name: me.name, account_type: "person", access_token: t.access_token, role: "brand" }).id;
    this.db
      .prepare(
        `UPDATE linkedin_accounts SET access_token = ?, token_expires_at = ?, display_name = CASE WHEN ? <> '' THEN ? ELSE display_name END,
           refresh_token = COALESCE(?, refresh_token), refresh_expires_at = COALESCE(?, refresh_expires_at), warned_expiry = '', status = 'active',
           client_id = CASE WHEN ? <> '' THEN ? ELSE client_id END,
           client_secret = CASE WHEN ? <> '' THEN ? ELSE client_secret END, updated_at = ? WHERE id = ?`,
      )
      .run(t.access_token, t.token_expires_at, me.name, me.name, t.refresh_token, t.refresh_expires_at,
        t.client_id, t.client_id, t.client_secret, t.client_secret, isoNow(), id);
    return this.getAccount(id)!;
  }

  /**
   * The daily check: refresh what can be refreshed, and say which accounts the
   * operator must reconnect (once a week ahead, once when it died). Returns what
   * happened so the module can notify.
   */
  async renewDue(now = Date.now()): Promise<Array<{ account: LinkedInAccountRow; action: "refreshed" | "warn" | "expired" | "refresh_failed"; error?: string }>> {
    const out: Array<{ account: LinkedInAccountRow; action: "refreshed" | "warn" | "expired" | "refresh_failed"; error?: string }> = [];
    for (const acc of this.listAccounts()) {
      const what = renewAction(acc, now);
      if (what === "none") continue;
      if (what === "refresh") {
        try {
          await this.refreshToken(acc.id);
          out.push({ account: this.getAccount(acc.id)!, action: "refreshed" });
        } catch (e) {
          // A refresh LinkedIn refuses leaves the old warning path: tell the operator once.
          if (acc.warned_expiry !== acc.token_expires_at) {
            this.db.prepare("UPDATE linkedin_accounts SET warned_expiry = ? WHERE id = ?").run(acc.token_expires_at, acc.id);
            out.push({ account: acc, action: "refresh_failed", error: e instanceof Error ? e.message : String(e) });
          }
        }
        continue;
      }
      this.db.prepare("UPDATE linkedin_accounts SET warned_expiry = ? WHERE id = ?").run(what === "expired" ? `dead:${acc.token_expires_at}` : acc.token_expires_at, acc.id);
      out.push({ account: acc, action: what });
    }
    return out;
  }

  /** Manually update the access_token (when OAuth dance is done outside the kernel). */
  setToken(accountId: string, accessToken: string, expiresInSeconds?: number, refreshToken?: string): void {
    const expiresAt = expiresInSeconds
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : null;
    this.db
      .prepare(
        `UPDATE linkedin_accounts
           SET access_token = ?, refresh_token = COALESCE(?, refresh_token), token_expires_at = ?, updated_at = ?
           WHERE id = ?`,
      )
      .run(accessToken, refreshToken ?? null, expiresAt, isoNow(), accountId);
  }

  private async getToken(accountId: string): Promise<string> {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error("Account not found");
    if (!acc.access_token) throw new Error("Account has no access_token");
    const expired =
      acc.token_expires_at && new Date(acc.token_expires_at).getTime() < Date.now() + 60_000;
    if (expired && acc.refresh_token) return this.refreshToken(accountId);
    return acc.access_token;
  }

  // ── Profile lookup ──────────────────────────────────

  /** Fetch authenticated person URN + name. Uses /v2/userinfo (OIDC scope). */
  async fetchMe(accountId: string): Promise<{ urn: string; name: string }> {
    const token = await this.getToken(accountId);
    const res = await this.http(`${LI_API}/userinfo`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`LinkedIn /userinfo failed (${res.status})`);
    const data = (await res.json()) as { sub: string; name: string };
    const urn = `urn:li:person:${data.sub}`;

    this.db
      .prepare(
        `UPDATE linkedin_accounts SET urn = ?, display_name = ?, updated_at = ? WHERE id = ?`,
      )
      .run(urn, data.name, isoNow(), accountId);

    return { urn, name: data.name };
  }

  // ── Posting ──────────────────────────────────

  /** Create a UGC post — text only, or with an article link card. */
  async createTextPost(input: {
    account_id: string;
    text: string;
    article_url?: string;
    article_title?: string;
    article_desc?: string;
    visibility?: "PUBLIC" | "CONNECTIONS" | "LOGGED_IN";
  }): Promise<LinkedInPostRow> {
    const acc = this.getAccount(input.account_id);
    if (!acc) throw new Error("Account not found");

    const now = isoNow();
    const id = newId();
    const kind: "text" | "article" = input.article_url ? "article" : "text";
    const visibility = input.visibility ?? "PUBLIC";

    this.db
      .prepare(
        `INSERT INTO linkedin_posts
          (id, account_id, text, kind, article_url, article_title, article_desc, visibility, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
      )
      .run(
        id,
        input.account_id,
        input.text,
        kind,
        input.article_url ?? "",
        input.article_title ?? "",
        input.article_desc ?? "",
        visibility,
        now,
        now,
      );

    try {
      const token = await this.getToken(input.account_id);
      const body: Record<string, unknown> = {
        author: acc.urn,
        lifecycleState: "PUBLISHED",
        specificContent: {
          "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text: input.text },
            shareMediaCategory: kind === "article" ? "ARTICLE" : "NONE",
            ...(kind === "article" && {
              media: [
                {
                  status: "READY",
                  originalUrl: input.article_url,
                  ...(input.article_title && { title: { text: input.article_title } }),
                  ...(input.article_desc && { description: { text: input.article_desc } }),
                },
              ],
            }),
          },
        },
        visibility: { "com.linkedin.ugc.MemberNetworkVisibility": visibility },
      };

      const res = await this.http(`${LI_API}/ugcPosts`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`LinkedIn post failed (${res.status}): ${txt}`);
      }
      const postUrn = res.headers.get("x-restli-id") ?? "";
      this.db
        .prepare(
          `UPDATE linkedin_posts
             SET status = 'published', post_urn = ?, published_at = ?, updated_at = ?
             WHERE id = ?`,
        )
        .run(postUrn, isoNow(), isoNow(), id);
    } catch (err) {
      this.db
        .prepare(
          `UPDATE linkedin_posts SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`,
        )
        .run(err instanceof Error ? err.message : String(err), isoNow(), id);
      throw err;
    }

    return this.getPost(id)!;
  }

  /**
   * Create a post with an image attachment. Two-step: register upload, PUT
   * image bytes, then create UGC post referencing the asset URN.
   */
  async createImagePost(input: {
    account_id: string;
    text: string;
    image_path: string;
    visibility?: "PUBLIC" | "CONNECTIONS" | "LOGGED_IN";
  }): Promise<LinkedInPostRow> {
    const acc = this.getAccount(input.account_id);
    if (!acc) throw new Error("Account not found");
    const stat = statSync(input.image_path);
    if (!stat.isFile()) throw new Error(`Image not found: ${input.image_path}`);

    const now = isoNow();
    const id = newId();
    const visibility = input.visibility ?? "PUBLIC";

    this.db
      .prepare(
        `INSERT INTO linkedin_posts
          (id, account_id, text, kind, image_path, visibility, status, created_at, updated_at)
         VALUES (?, ?, ?, 'image', ?, ?, 'draft', ?, ?)`,
      )
      .run(id, input.account_id, input.text, input.image_path, visibility, now, now);

    try {
      const token = await this.getToken(input.account_id);

      // Step 1 — register upload.
      const regRes = await this.http(`${LI_API}/assets?action=registerUpload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          registerUploadRequest: {
            recipes: ["urn:li:digitalmediaRecipe:feedshare-image"],
            owner: acc.urn,
            serviceRelationships: [
              {
                relationshipType: "OWNER",
                identifier: "urn:li:userGeneratedContent",
              },
            ],
          },
        }),
      });
      if (!regRes.ok) {
        const txt = await regRes.text();
        throw new Error(`Image registerUpload failed (${regRes.status}): ${txt}`);
      }
      const regData = (await regRes.json()) as {
        value: {
          asset: string;
          uploadMechanism: {
            "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": {
              uploadUrl: string;
            };
          };
        };
      };
      const uploadUrl =
        regData.value.uploadMechanism[
          "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"
        ].uploadUrl;
      const assetUrn = regData.value.asset;

      // Step 2 — PUT image bytes.
      const fileBuf = readFileSync(input.image_path);
      const upRes = await this.http(uploadUrl, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}` },
        body: fileBuf,
      });
      if (!upRes.ok) {
        const txt = await upRes.text();
        throw new Error(`Image upload failed (${upRes.status}): ${txt}`);
      }

      // Step 3 — create UGC post referencing the asset.
      const body = {
        author: acc.urn,
        lifecycleState: "PUBLISHED",
        specificContent: {
          "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text: input.text },
            shareMediaCategory: "IMAGE",
            media: [
              {
                status: "READY",
                media: assetUrn,
              },
            ],
          },
        },
        visibility: { "com.linkedin.ugc.MemberNetworkVisibility": visibility },
      };

      const postRes = await this.http(`${LI_API}/ugcPosts`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify(body),
      });
      if (!postRes.ok) {
        const txt = await postRes.text();
        throw new Error(`LinkedIn image post failed (${postRes.status}): ${txt}`);
      }
      const postUrn = postRes.headers.get("x-restli-id") ?? "";

      this.db
        .prepare(
          `UPDATE linkedin_posts
             SET status = 'published', post_urn = ?, published_at = ?, updated_at = ?
             WHERE id = ?`,
        )
        .run(postUrn, isoNow(), isoNow(), id);
    } catch (err) {
      this.db
        .prepare(
          `UPDATE linkedin_posts SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`,
        )
        .run(err instanceof Error ? err.message : String(err), isoNow(), id);
      throw err;
    }

    return this.getPost(id)!;
  }

  // ── Connecting from the page ──────────────────────────────────

  /**
   * Connect a member account with an access token the operator generated in the
   * developer portal (scopes openid, profile, w_member_social). The token is
   * checked against /userinfo before anything is kept, which also gives the
   * member URN and name. Connecting the same member again replaces the token.
   */
  async connect(input: { access_token: string; client_id?: string; client_secret?: string; expires_in_days?: number }): Promise<LinkedInAccountRow> {
    const token = input.access_token.trim();
    if (!token) throw new Error("Access token is empty — generate one in the developer portal (OAuth Token Tools).");
    const me = await this.whoIs(token);
    const days = input.expires_in_days && input.expires_in_days > 0 ? input.expires_in_days : 60;
    return this.upsertMember(me, {
      access_token: token,
      token_expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
      refresh_token: null,
      refresh_expires_at: null,
      client_id: input.client_id ?? "",
      client_secret: input.client_secret ?? "",
    });
  }

  // ── Video ──────────────────────────────────

  /**
   * Post a video: initializeUpload → PUT each part (keeping its ETag) →
   * finalizeUpload → wait until the video is AVAILABLE → create the post.
   * A post made while the video is still processing is refused by LinkedIn.
   */
  async createVideoPost(input: {
    account_id: string;
    text: string;
    video_path: string;
    title?: string;
    visibility?: "PUBLIC" | "CONNECTIONS" | "LOGGED_IN";
    source_request?: string;
    /** How long to wait for LinkedIn to process the video. */
    process_timeout_ms?: number;
  }): Promise<LinkedInPostRow> {
    const acc = this.getAccount(input.account_id);
    if (!acc) throw new Error("Account not found");
    if (input.text.length > 3000) throw new Error(`The text is ${input.text.length} characters; LinkedIn allows 3000`);
    const stat = statSync(input.video_path);
    if (!stat.isFile()) throw new Error(`Video not found: ${input.video_path}`);
    if (!/\.mp4$/i.test(input.video_path)) throw new Error("LinkedIn takes MP4 videos");
    if (stat.size < VIDEO_MIN_BYTES || stat.size > VIDEO_MAX_BYTES) throw new Error(`The video is ${Math.round(stat.size / 1024)} KB; LinkedIn takes 75 KB to 500 MB`);

    const now = isoNow();
    const id = newId();
    const visibility = input.visibility ?? "PUBLIC";
    this.db
      .prepare(
        `INSERT INTO linkedin_posts (id, account_id, text, kind, video_path, source_request, visibility, status, created_at, updated_at)
         VALUES (?, ?, ?, 'video', ?, ?, ?, 'draft', ?, ?)`,
      )
      .run(id, input.account_id, input.text, input.video_path, input.source_request ?? "", visibility, now, now);

    try {
      const token = await this.getToken(input.account_id);
      const headers = this.restHeaders(token);
      const fail = async (step: string, r: Response) => { throw new Error(`LinkedIn ${step} failed (${r.status}): ${(await r.text()).slice(0, 300)}`); };

      const init = await this.http(`${LI_REST}/videos?action=initializeUpload`, {
        method: "POST", headers,
        body: JSON.stringify({ initializeUploadRequest: { owner: acc.urn, fileSizeBytes: stat.size, uploadCaptions: false, uploadThumbnail: false } }),
      });
      if (!init.ok) await fail("video initializeUpload", init);
      const { value } = (await init.json()) as {
        value: { video: string; uploadToken?: string; uploadInstructions: Array<{ uploadUrl: string; firstByte: number; lastByte: number }> };
      };
      const bytes = readFileSync(input.video_path);
      const etags: string[] = [];
      for (const part of [...value.uploadInstructions].sort((a, b) => a.firstByte - b.firstByte)) {
        const up = await this.http(part.uploadUrl, {
          method: "PUT", headers: { "Content-Type": "application/octet-stream" },
          body: bytes.subarray(part.firstByte, part.lastByte + 1),
        });
        if (!up.ok) await fail("video upload", up);
        const etag = up.headers.get("etag");
        if (!etag) throw new Error("LinkedIn video upload returned no ETag for a part");
        etags.push(etag);
      }
      const fin = await this.http(`${LI_REST}/videos?action=finalizeUpload`, {
        method: "POST", headers,
        body: JSON.stringify({ finalizeUploadRequest: { video: value.video, uploadToken: value.uploadToken ?? "", uploadedPartIds: etags } }),
      });
      if (!fin.ok) await fail("video finalizeUpload", fin);

      const deadline = Date.now() + (input.process_timeout_ms ?? 10 * 60_000);
      for (;;) {
        const st = await this.http(`${LI_REST}/videos/${encodeURIComponent(value.video)}`, { headers });
        if (!st.ok) await fail("video status", st);
        const v = (await st.json()) as { status?: string; processingFailureReason?: string };
        if (v.status === "AVAILABLE") break;
        if (v.status === "PROCESSING_FAILED") throw new Error(`LinkedIn could not process the video: ${v.processingFailureReason ?? "no reason given"}`);
        if (Date.now() > deadline) throw new Error(`LinkedIn was still processing the video (${v.status ?? "unknown"}) after the wait`);
        await this.sleep(5000);
      }

      const post = await this.http(`${LI_REST}/posts`, {
        method: "POST", headers,
        body: JSON.stringify({
          author: acc.urn,
          commentary: input.text,
          visibility,
          distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
          content: { media: { title: input.title || basename(input.video_path, ".mp4"), id: value.video } },
          lifecycleState: "PUBLISHED",
          isReshareDisabledByAuthor: false,
        }),
      });
      if (!post.ok) await fail("post", post);
      const postUrn = post.headers.get("x-restli-id") ?? "";
      this.db
        .prepare(`UPDATE linkedin_posts SET status = 'published', post_urn = ?, published_at = ?, error = '', updated_at = ? WHERE id = ?`)
        .run(postUrn, isoNow(), isoNow(), id);
    } catch (err) {
      this.db
        .prepare(`UPDATE linkedin_posts SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`)
        .run(err instanceof Error ? err.message : String(err), isoNow(), id);
      throw err;
    }
    return this.getPost(id)!;
  }

  // ── Post bookkeeping ──────────────────────────────────

  getPost(id: string): LinkedInPostRow | undefined {
    return this.db
      .prepare("SELECT * FROM linkedin_posts WHERE id = ?")
      .get(id) as LinkedInPostRow | undefined;
  }

  listPosts(filters: { account_id?: string; status?: string; limit?: number } = {}): LinkedInPostRow[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.account_id) {
      where.push("account_id = ?");
      params.push(filters.account_id);
    }
    if (filters.status) {
      where.push("status = ?");
      params.push(filters.status);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.min(filters.limit ?? 50, 200);
    return this.db
      .prepare(`SELECT * FROM linkedin_posts ${clause} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as LinkedInPostRow[];
  }

  deletePost(id: string): boolean {
    const r = this.db.prepare("DELETE FROM linkedin_posts WHERE id = ?").run(id);
    return r.changes > 0;
  }
}
