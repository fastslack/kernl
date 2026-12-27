import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMigrations } from "../src/core/db/migrations.js";
import { linkedinMigrations } from "../assets/extensions/social/linkedin/_module/migrations/001_linkedin.js";
import { LinkedInService, tokenDaysLeft, linkedinPostUrl } from "../assets/extensions/social/linkedin/_module/service.js";
import { handlePublishRequest, pickPublishAccount, SOCIAL_PUBLISH_RESULT } from "../assets/extensions/social/linkedin/_module/publish.js";

const dir = mkdtempSync(join(tmpdir(), "li-video-"));
const video = join(dir, "promo.mp4");
writeFileSync(video, Buffer.alloc(200 * 1024, 7)); // 200 KB, over LinkedIn's 75 KB floor

interface Call { url: string; method: string; headers: Record<string, string>; body?: unknown }

/** A fake LinkedIn: two upload parts, the video processing once before AVAILABLE. */
function fakeLinkedIn(opts: { userinfo?: number; processFail?: boolean } = {}) {
  const calls: Call[] = [];
  let statusPolls = 0;
  const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });
  const http = async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ url, method: init.method ?? "GET", headers, body });
    if (url.endsWith("/v2/userinfo")) {
      return opts.userinfo ? new Response("no", { status: opts.userinfo }) : json({ sub: "abc123", name: "LifeKernl Founder" });
    }
    if (url.includes("action=initializeUpload")) {
      return json({ value: { video: "urn:li:video:V1", uploadToken: "tok", uploadInstructions: [
        { uploadUrl: "https://upload.test/part2", firstByte: 102400, lastByte: 204799 },
        { uploadUrl: "https://upload.test/part1", firstByte: 0, lastByte: 102399 },
      ] } });
    }
    if (url.startsWith("https://upload.test/")) return new Response(null, { status: 200, headers: { etag: `etag-${url.slice(-5)}` } });
    if (url.includes("action=finalizeUpload")) return new Response(null, { status: 200 });
    if (url.includes("/rest/videos/")) {
      statusPolls++;
      if (opts.processFail) return json({ status: "PROCESSING_FAILED", processingFailureReason: "bad codec" });
      return json({ status: statusPolls < 2 ? "PROCESSING" : "AVAILABLE" });
    }
    if (url.endsWith("/rest/posts")) return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:999" } });
    return new Response("unexpected", { status: 500 });
  };
  return { calls, http };
}

function service(fake: ReturnType<typeof fakeLinkedIn>) {
  const db = new Database(":memory:");
  runMigrations(db as never, "linkedin", linkedinMigrations);
  return new LinkedInService(db as never, fake.http as never, async () => {});
}

describe("LinkedIn connect", () => {
  it("checks the token with /userinfo and keeps the member urn, name and expiry", async () => {
    const svc = service(fakeLinkedIn());
    const DAY = 86_400_000;
    const before = Date.now();
    const acc = await svc.connect({ access_token: " tok-1 ", expires_in_days: 60 });
    const after = Date.now();
    expect(acc.urn).toBe("urn:li:person:abc123");
    expect(acc.display_name).toBe("LifeKernl Founder");
    expect(acc.access_token).toBe("tok-1");
    // The expiry is 60 days from the connect. Measured against a fixed `now`:
    // with the default one, a connect and a check in the same millisecond
    // read 60 days left instead of 59.
    const expires = Date.parse(acc.token_expires_at!);
    expect(expires).toBeGreaterThanOrEqual(before + 60 * DAY);
    expect(expires).toBeLessThanOrEqual(after + 60 * DAY);
    expect(tokenDaysLeft(acc.token_expires_at, after + 1)).toBe(59);
    expect(tokenDaysLeft(acc.token_expires_at, before - DAY)).toBe(61);
    // Reconnecting the same member replaces the token instead of adding a second account.
    await svc.connect({ access_token: "tok-2" });
    expect(svc.listAccounts()).toHaveLength(1);
    expect(svc.listAccounts()[0].access_token).toBe("tok-2");
  });

  it("refuses a bad token without saving anything", async () => {
    const svc = service(fakeLinkedIn({ userinfo: 401 }));
    await expect(svc.connect({ access_token: "bad" })).rejects.toThrow("401");
    expect(svc.listAccounts()).toHaveLength(0);
    await expect(service(fakeLinkedIn()).connect({ access_token: "  " })).rejects.toThrow("empty");
  });
});

describe("LinkedIn video post", () => {
  it("uploads the parts in byte order, finalizes with their ETags, waits for AVAILABLE, then posts", async () => {
    const fake = fakeLinkedIn();
    const svc = service(fake);
    const acc = await svc.connect({ access_token: "tok" });
    const post = await svc.createVideoPost({ account_id: acc.id, text: "Real meeting", video_path: video, title: "A real meeting" });

    expect(post.status).toBe("published");
    expect(post.kind).toBe("video");
    expect(post.post_urn).toBe("urn:li:share:999");
    const init = fake.calls.find((c) => c.url.includes("initializeUpload"))!;
    expect(init.headers["LinkedIn-Version"]).toMatch(/^\d{6}$/);
    expect(init.body).toEqual({ initializeUploadRequest: { owner: "urn:li:person:abc123", fileSizeBytes: 200 * 1024, uploadCaptions: false, uploadThumbnail: false } });
    const parts = fake.calls.filter((c) => c.url.startsWith("https://upload.test/"));
    expect(parts.map((c) => c.url)).toEqual(["https://upload.test/part1", "https://upload.test/part2"]);
    expect(parts.map((c) => (c.body as Uint8Array).length)).toEqual([102400, 102400]);
    expect(parts[0].headers.Authorization).toBeUndefined();
    const fin = fake.calls.find((c) => c.url.includes("finalizeUpload"))!;
    expect(fin.body).toEqual({ finalizeUploadRequest: { video: "urn:li:video:V1", uploadToken: "tok", uploadedPartIds: ["etag-part1", "etag-part2"] } });
    expect(fake.calls.filter((c) => c.url.includes("/rest/videos/")).length).toBe(2);
    const created = fake.calls.find((c) => c.url.endsWith("/rest/posts"))!;
    expect(created.body).toMatchObject({ author: "urn:li:person:abc123", commentary: "Real meeting", lifecycleState: "PUBLISHED",
      content: { media: { id: "urn:li:video:V1", title: "A real meeting" } } });
    expect(linkedinPostUrl(post.post_urn)).toBe("https://www.linkedin.com/feed/update/urn:li:share:999/");
  });

  it("records a processing failure on the post", async () => {
    const svc = service(fakeLinkedIn({ processFail: true }));
    const acc = await svc.connect({ access_token: "tok" });
    await expect(svc.createVideoPost({ account_id: acc.id, text: "x", video_path: video })).rejects.toThrow("bad codec");
    expect(svc.listPosts()[0]).toMatchObject({ status: "failed", kind: "video" });
  });

  it("refuses text over 3000 characters and files that are not MP4", async () => {
    const svc = service(fakeLinkedIn());
    const acc = await svc.connect({ access_token: "tok" });
    await expect(svc.createVideoPost({ account_id: acc.id, text: "x".repeat(3001), video_path: video })).rejects.toThrow("3000");
    const mov = join(dir, "clip.mov"); writeFileSync(mov, Buffer.alloc(200 * 1024));
    await expect(svc.createVideoPost({ account_id: acc.id, text: "x", video_path: mov })).rejects.toThrow("MP4");
  });
});

describe("social.publish for linkedin", () => {
  it("answers accepted then posted with the link, and ignores other networks", async () => {
    const svc = service(fakeLinkedIn());
    await svc.connect({ access_token: "tok" });
    const out: Array<Record<string, unknown>> = [];
    const emit = (event: string, data: Record<string, unknown>) => { expect(event).toBe(SOCIAL_PUBLISH_RESULT); out.push(data); };
    await handlePublishRequest(svc, { request_id: "r0", platform: "x", video_path: video, caption: "hi" }, emit);
    expect(out).toHaveLength(0);
    await handlePublishRequest(svc, { request_id: "r1", platform: "linkedin", video_path: video, caption: "hi", title: "T" }, emit);
    expect(out.map((o) => o.status)).toEqual(["accepted", "posted"]);
    expect(out[1].url).toBe("https://www.linkedin.com/feed/update/urn:li:share:999/");
    expect(svc.listPosts()[0].source_request).toBe("r1");
  });

  it("fails clearly with no account, an expired token or a missing video", async () => {
    const out: Array<Record<string, unknown>> = [];
    const emit = (_: string, d: Record<string, unknown>) => out.push(d);
    const empty = service(fakeLinkedIn());
    await handlePublishRequest(empty, { request_id: "a", platform: "linkedin", video_path: video, caption: "x" }, emit);
    expect(String(out.pop()!.error)).toContain("no LinkedIn account");

    const svc = service(fakeLinkedIn());
    const acc = await svc.connect({ access_token: "tok" });
    await handlePublishRequest(svc, { request_id: "b", platform: "linkedin", video_path: join(dir, "nope.mp4"), caption: "x" }, emit);
    expect(String(out.pop()!.error)).toContain("no video");
    svc.setToken(acc.id, "tok", -3600);
    await handlePublishRequest(svc, { request_id: "c", platform: "linkedin", video_path: video, caption: "x" }, emit);
    expect(String(out.pop()!.error)).toContain("expired");
  });

  it("picks the account by setting, the only one, or the brand one", () => {
    const row = (id: string, name: string, role = "founder") =>
      ({ id, display_name: name, role, status: "active", access_token: "t" }) as never;
    expect(pickPublishAccount([row("1", "Ana")], "")).toMatchObject({ id: "1" });
    expect(pickPublishAccount([row("1", "Ana"), row("2", "LifeKernl", "brand")], "")).toMatchObject({ id: "2" });
    expect(pickPublishAccount([row("1", "Ana"), row("2", "Bo")], "")).toHaveProperty("error");
    expect(pickPublishAccount([row("1", "Ana"), row("2", "Bo")], "bo")).toMatchObject({ id: "2" });
  });
});

describe("migration 2", () => {
  it("keeps existing posts and allows video rows", () => {
    const db = new Database(":memory:");
    runMigrations(db as never, "linkedin", [linkedinMigrations[0]]);
    db.run(`INSERT INTO linkedin_accounts (id, urn, created_at, updated_at) VALUES ('a', 'urn:li:person:x', 'n', 'n')`);
    db.run(`INSERT INTO linkedin_posts (id, account_id, text, kind, status, created_at, updated_at) VALUES ('p', 'a', 'old', 'image', 'published', 'n', 'n')`);
    runMigrations(db as never, "linkedin", linkedinMigrations);
    expect(db.query("SELECT text, kind, video_path, source_request FROM linkedin_posts").get()).toEqual({ text: "old", kind: "image", video_path: "", source_request: "" });
    db.run(`INSERT INTO linkedin_posts (id, account_id, kind, created_at, updated_at) VALUES ('v', 'a', 'video', 'n', 'n')`);
  });
});
