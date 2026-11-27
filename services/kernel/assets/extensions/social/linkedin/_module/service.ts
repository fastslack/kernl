import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { type SqliteDb, newId, isoNow } from "@kernl/extension-sdk";
import type { LinkedInAccountRow, LinkedInPostRow } from "./types.js";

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

  /** Refresh access_token if refresh_token is set. */
  async refreshToken(accountId: string): Promise<string> {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error("Account not found");
    if (!acc.refresh_token) {
      throw new Error("Account has no refresh_token — re-issue OAuth flow and update via kernel_linkedin_set_token");
    }

    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: acc.refresh_token,
      client_id: acc.client_id,
      client_secret: acc.client_secret,
    });

    const res = await this.http(LI_OAUTH_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`LinkedIn OAuth refresh failed (${res.status}): ${txt}`);
    }
    const data = (await res.json()) as { access_token: string; expires_in: number; refresh_token?: string };
    const expiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();

    this.db
      .prepare(
        `UPDATE linkedin_accounts
           SET access_token = ?, refresh_token = COALESCE(?, refresh_token), token_expires_at = ?, updated_at = ?
           WHERE id = ?`,
      )
      .run(data.access_token, data.refresh_token ?? null, expiresAt, isoNow(), accountId);

    return data.access_token;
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
    const res = await this.http(`${LI_API}/userinfo`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) throw new Error("LinkedIn rejected the token (401) — it expired or was copied incompletely. Generate a new one.");
    if (res.status === 403) throw new Error("The token lacks the openid/profile scopes — generate it with openid, profile and w_member_social.");
    if (!res.ok) throw new Error(`LinkedIn /userinfo failed (${res.status})`);
    const me = (await res.json()) as { sub?: string; name?: string };
    if (!me.sub) throw new Error("LinkedIn did not return the member id (sub).");
    const urn = `urn:li:person:${me.sub}`;
    const days = input.expires_in_days && input.expires_in_days > 0 ? input.expires_in_days : 60;
    const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
    const existing = this.db.prepare("SELECT id FROM linkedin_accounts WHERE urn = ?").get(urn) as { id: string } | undefined;
    const now = isoNow();
    if (existing) {
      this.db
        .prepare(
          `UPDATE linkedin_accounts SET access_token = ?, token_expires_at = ?, display_name = ?, status = 'active',
             client_id = CASE WHEN ? <> '' THEN ? ELSE client_id END,
             client_secret = CASE WHEN ? <> '' THEN ? ELSE client_secret END, updated_at = ? WHERE id = ?`,
        )
        .run(token, expiresAt, me.name ?? "", input.client_id ?? "", input.client_id ?? "", input.client_secret ?? "", input.client_secret ?? "", now, existing.id);
      return this.getAccount(existing.id)!;
    }
    const acc = this.addAccount({
      urn, display_name: me.name ?? "", account_type: "person", access_token: token,
      client_id: input.client_id, client_secret: input.client_secret, role: "brand",
    });
    this.db.prepare("UPDATE linkedin_accounts SET token_expires_at = ? WHERE id = ?").run(expiresAt, acc.id);
    return this.getAccount(acc.id)!;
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
