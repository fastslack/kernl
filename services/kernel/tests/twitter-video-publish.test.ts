import { describe, it, expect, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { EventBus } from "../src/core/event-bus.js";
import { runMigrations } from "../src/core/db/migrations.js";
import { XApiClient } from "../assets/extensions/crm/twitter/_module/x-client.js";
import { twitterMigrations } from "../assets/extensions/crm/twitter/_module/migrations.js";
import { TwitterService } from "../assets/extensions/crm/twitter/_module/service.js";
import { TwitterPublisher } from "../assets/extensions/crm/twitter/_module/publisher.js";
import { pickPublishAccount } from "../assets/extensions/crm/twitter/_module/index.js";
import { SOCIAL_PUBLISH_RESULT } from "../assets/extensions/crm/twitter/_module/social-publish.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const CREDS = { apiKey: "ck", apiSecret: "cs", accessToken: "at", accessSecret: "as" };
const video = (bytes: number) => {
  const p = join(mkdtempSync(join(tmpdir(), "x-video-")), "v.mp4");
  writeFileSync(p, Buffer.alloc(bytes, 1));
  return p;
};

/** Scripted X API: records each call, answers by path. */
function fakeX(statusSequence: string[] = ["succeeded"]) {
  const calls: Array<{ method: string; url: string; auth: string; body: unknown }> = [];
  let polls = 0;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? "GET", url, auth: String((init.headers as Record<string, string>)?.Authorization ?? ""), body: init.body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (url.endsWith("/media/upload/initialize")) return json({ data: { id: "M1", media_key: "7_M1" } });
    if (url.includes("/append")) return new Response("", { status: 204 });
    if (url.endsWith("/finalize")) return json({ data: { id: "M1", processing_info: { state: "pending", check_after_secs: 1 } } });
    if (url.includes("command=STATUS")) return json({ data: { id: "M1", processing_info: { state: statusSequence[Math.min(polls++, statusSequence.length - 1)], check_after_secs: 1 } } });
    if (url.endsWith("/tweets")) return json({ data: { id: "T1", text: "x" } });
    return json({ errors: [{ message: "unexpected" }] }, 404);
  }) as typeof fetch;
  return calls;
}

describe("X video upload", () => {
  it("uploads in chunks, waits for processing, then posts with the media id", async () => {
    const calls = fakeX(["in_progress", "succeeded"]);
    const c = new XApiClient(CREDS);
    const up = await c.uploadVideo(video(9 * 1024 * 1024), { sleep: async () => undefined });
    expect(up).toEqual({ ok: true, media_id: "M1" });
    expect(calls.filter((x) => x.url.includes("/append")).length).toBe(3);
    expect(calls.every((x) => x.auth.startsWith("OAuth "))).toBe(true);
    const init = calls[0];
    expect(JSON.parse(String(init.body))).toMatchObject({ media_type: "video/mp4", media_category: "tweet_video", total_bytes: 9 * 1024 * 1024 });
    const r = await c.postTweet("hello", { media_ids: ["M1"] });
    expect(r.ok).toBe(true);
    expect(JSON.parse(String(calls.at(-1)!.body))).toEqual({ text: "hello", media: { media_ids: ["M1"] } });
  });

  it("reports a processing failure", async () => {
    fakeX(["failed"]);
    const up = await new XApiClient(CREDS).uploadVideo(video(1000), { sleep: async () => undefined });
    expect(up.ok).toBe(false);
  });
});

describe("OAuth 1.0a signing", () => {
  it("signs a GET's query parameters apart from the base URL", async () => {
    let seen = { url: "", auth: "" };
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, auth: String((init.headers as Record<string, string>).Authorization) };
      return new Response(JSON.stringify({ data: { id: "1", username: "brand" } }));
    }) as typeof fetch;
    await new XApiClient(CREDS).getMe();
    const pe = (v: string) => encodeURIComponent(v).replace(/[!*'()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    const o = Object.fromEntries([...seen.auth.slice(6).matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], decodeURIComponent(m[2])]));
    const { oauth_signature, ...rest } = o;
    const u = new URL(seen.url);
    const all: Record<string, string> = { ...rest, ...Object.fromEntries(u.searchParams) };
    const params = Object.keys(all).sort().map((k) => `${pe(k)}=${pe(all[k])}`).join("&");
    const base = `GET&${pe(u.origin + u.pathname)}&${pe(params)}`;
    expect(oauth_signature).toBe(createHmac("sha1", `${CREDS.apiSecret}&${CREDS.accessSecret}`).update(base).digest("base64"));
  });
});

describe("X answers publish requests", () => {
  const account = (over: Record<string, unknown>) => ({ id: "a", handle: "brand", status: "active", driver: "api", api_key: "k", access_token: "t", role: "brand", ...over }) as never;

  it("picks the account to post from", () => {
    expect(pickPublishAccount([])).toEqual({ error: expect.stringContaining("no active X account") });
    expect(pickPublishAccount([account({})])).toMatchObject({ id: "a" });
    const two = [account({ id: "a", role: "founder", handle: "me" }), account({ id: "b", handle: "co" })];
    expect(pickPublishAccount(two)).toMatchObject({ id: "b" });
    expect(pickPublishAccount(two, "@me")).toMatchObject({ id: "a" });
    expect(pickPublishAccount([account({ api_key: "" })])).toHaveProperty("error");
  });

  it("posts the video once and reports the link back", async () => {
    fakeX();
    const db = new Database(":memory:");
    runMigrations(db as never, "twitter", twitterMigrations);
    const service = new TwitterService(db as never, { encryption: { key: "" } } as never);
    const acc = service.addAccount({ handle: "brand", display_name: "Brand", api_key: "ck", api_secret: "cs", access_token: "at", access_secret: "as" } as never);
    const bus = new EventBus();
    const results: any[] = [];
    bus.on(SOCIAL_PUBLISH_RESULT, ((r: unknown) => { results.push(r); }) as never);
    const pub = new TwitterPublisher(service, bus as never, { register: () => "", updateStatus: () => {}, recordRun: () => {} } as never, 60_000);
    const post = service.createPost({ account_id: acc.id, content: "Promo", status: "approved", media_path: video(2000), source_request: "req-1" });
    service.updatePost(post.id, { error_message: "video upload: HTTP 402" }); // an earlier attempt failed
    const [a, b] = await Promise.all([pub.publishNow(post.id), pub.publishNow(post.id)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(service.getPost(post.id)!.status).toBe("posted");
    expect(service.getPost(post.id)!.error_message).toBe("");
    expect(results).toEqual([{ request_id: "req-1", platform: "x", status: "posted", external_id: "T1", url: "https://x.com/brand/status/T1" }]);
  });
});
