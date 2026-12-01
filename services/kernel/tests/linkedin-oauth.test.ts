import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../src/core/db/migrations.js";
import { linkedinMigrations } from "../assets/extensions/social/linkedin/_module/migrations/001_linkedin.js";
import { LinkedInService } from "../assets/extensions/social/linkedin/_module/service.js";
import { handleOAuthCallback, renewAndNotify, linkedinRpcActions } from "../assets/extensions/social/linkedin/_module/index.js";
import { linkedinChannel } from "../assets/extensions/social/linkedin/_module/outbox-channel.js";
import { linkedinTools } from "../assets/extensions/social/linkedin/_module/tools.js";
import {
  authorizeUrl, checkRedirectUri, parseConsentReply, renewAction, MEMBER_SCOPES,
} from "../assets/extensions/social/linkedin/_module/oauth.js";

const DAY = 86_400_000;
const REDIRECT = "http://localhost:3086/auth/linkedin/callback";

interface Call { url: string; method: string; headers: Record<string, string>; form?: Record<string, string>; json?: any }

/** A fake LinkedIn: token endpoint, /userinfo and /ugcPosts. Nothing leaves the process. */
function fakeLinkedIn(opts: { refresh?: boolean; scope?: string; tokenStatus?: number; tokenError?: string; refreshFails?: boolean } = {}) {
  const calls: Call[] = [];
  let issued = 0;
  const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });
  const http = async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const raw = typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : undefined;
    const call: Call = { url, method: init.method ?? "GET", headers };
    if (raw && headers["Content-Type"]?.includes("x-www-form-urlencoded")) call.form = Object.fromEntries(new URLSearchParams(raw));
    else if (raw) call.json = JSON.parse(raw);
    calls.push(call);
    if (url === "https://www.linkedin.com/oauth/v2/accessToken") {
      if (opts.tokenStatus) return json({ error: "invalid_request", error_description: opts.tokenError ?? "bad" }, opts.tokenStatus);
      if (call.form?.grant_type === "refresh_token" && opts.refreshFails) return json({ error: "invalid_grant", error_description: "refresh token revoked" }, 400);
      issued++;
      return json({
        access_token: `AT${issued}`, expires_in: 60 * 86_400, scope: opts.scope ?? "openid,profile,w_member_social",
        ...(opts.refresh ? { refresh_token: `RT${issued}`, refresh_token_expires_in: 365 * 86_400 } : {}),
      });
    }
    if (url.endsWith("/v2/userinfo")) {
      return headers.Authorization?.startsWith("Bearer AT") || headers.Authorization === "Bearer pasted"
        ? json({ sub: "mem42", name: "Ana Founder" }) : new Response("no", { status: 401 });
    }
    if (url.endsWith("/v2/ugcPosts")) return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:777" } });
    return new Response("unexpected", { status: 500 });
  };
  return { calls, http };
}

function setup(fake = fakeLinkedIn()) {
  const db = new Database(":memory:");
  runMigrations(db as never, "linkedin", linkedinMigrations);
  const svc = new LinkedInService(db as never, fake.http as never, async () => {});
  return { db, svc, fake };
}

function saveApp(svc: LinkedInService) {
  return svc.saveApp({ client_id: "cid", client_secret: "csecret", redirect_uri: REDIRECT });
}

describe("LinkedIn OAuth helpers", () => {
  it("builds the consent URL with code, the member scopes and the state", () => {
    const u = new URL(authorizeUrl({ client_id: "cid", redirect_uri: REDIRECT, state: "s1" }));
    expect(`${u.origin}${u.pathname}`).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("client_id")).toBe("cid");
    expect(u.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(u.searchParams.get("state")).toBe("s1");
    expect(u.searchParams.get("scope")).toBe(MEMBER_SCOPES.join(" "));
    expect(u.searchParams.get("scope")).toContain("w_member_social");
  });

  it("accepts https or loopback http redirect URLs and drops their query", () => {
    expect(checkRedirectUri("https://kernl.example.com/auth/linkedin/callback?x=1")).toBe("https://kernl.example.com/auth/linkedin/callback");
    expect(checkRedirectUri(REDIRECT)).toBe(REDIRECT);
    expect(() => checkRedirectUri("http://kernl.example.com/auth/linkedin/callback")).toThrow(/https/);
    expect(() => checkRedirectUri("https://x.com/cb#frag")).toThrow(/#/);
    expect(() => checkRedirectUri("not a url")).toThrow(/full address/);
  });

  it("reads a pasted landing address, a bare code, or LinkedIn's refusal", () => {
    expect(parseConsentReply(`${REDIRECT}?code=C1&state=S1`)).toEqual({ code: "C1", state: "S1" });
    expect(parseConsentReply("  C2 ")).toEqual({ code: "C2" });
    expect(() => parseConsentReply(`${REDIRECT}?error=user_cancelled_authorize&state=S`)).toThrow(/cancelled/);
    expect(() => parseConsentReply(`${REDIRECT}?state=S`)).toThrow(/no code/);
  });

  it("decides refresh, warn, expired or nothing per account", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    const base = { access_token: "t", refresh_token: "", refresh_expires_at: null, warned_expiry: "", status: "active" };
    const at = (days: number) => new Date(now + days * DAY).toISOString();
    expect(renewAction({ ...base, token_expires_at: at(30) }, now)).toBe("none");
    expect(renewAction({ ...base, token_expires_at: at(5) }, now)).toBe("warn");
    expect(renewAction({ ...base, token_expires_at: at(5), warned_expiry: at(5) }, now)).toBe("none");
    expect(renewAction({ ...base, token_expires_at: at(-1) }, now)).toBe("expired");
    expect(renewAction({ ...base, token_expires_at: at(-1), warned_expiry: `dead:${at(-1)}` }, now)).toBe("none");
    expect(renewAction({ ...base, token_expires_at: at(5), refresh_token: "r", refresh_expires_at: at(200) }, now)).toBe("refresh");
    expect(renewAction({ ...base, token_expires_at: at(5), refresh_token: "r", refresh_expires_at: at(-2) }, now)).toBe("warn");
    expect(renewAction({ ...base, token_expires_at: at(5), status: "disabled" }, now)).toBe("none");
  });
});

describe("LinkedIn app credentials", () => {
  it("keeps the saved secret when the form sends it masked or blank", () => {
    const { svc } = setup();
    saveApp(svc);
    expect(svc.saveApp({ client_id: "cid2", client_secret: "••••••", redirect_uri: REDIRECT }).client_secret).toBe("csecret");
    expect(svc.saveApp({ client_id: "cid2", client_secret: "", redirect_uri: REDIRECT }).client_id).toBe("cid2");
    expect(() => svc.saveApp({ client_id: "", client_secret: "x", redirect_uri: REDIRECT })).toThrow(/Client ID/);
  });

  it("the page's view of the app never carries the secret", async () => {
    const { svc } = setup();
    saveApp(svc);
    const rpc = linkedinRpcActions(svc).find((a) => a.name === "linkedin.app")!;
    const r = await rpc.handler({} as never);
    expect(JSON.stringify(r)).not.toContain("csecret");
    expect((r as any).app.client_secret).toBe("••••••");
  });
});

describe("LinkedIn connect through the consent page", () => {
  it("exchanges the code once, checks the member and stores token, expiry and app", async () => {
    const { svc, fake } = setup();
    saveApp(svc);
    const now = Date.now();
    const { url } = svc.startConnect(now);
    const state = new URL(url).searchParams.get("state")!;
    const acc = await svc.completeConnect("CODE1", state, now);

    const tok = fake.calls.find((c) => c.url.endsWith("/accessToken"))!;
    expect(tok.method).toBe("POST");
    expect(tok.form).toEqual({ grant_type: "authorization_code", code: "CODE1", redirect_uri: REDIRECT, client_id: "cid", client_secret: "csecret" });
    expect(acc.urn).toBe("urn:li:person:mem42");
    expect(acc.display_name).toBe("Ana Founder");
    expect(acc.access_token).toBe("AT1");
    expect(acc.client_id).toBe("cid");
    expect(Math.round((Date.parse(acc.token_expires_at!) - now) / DAY)).toBe(60);
    expect(acc.refresh_token).toBe("");

    // The state is single use: replaying the redirect fails and makes no token call.
    const before = fake.calls.length;
    await expect(svc.completeConnect("CODE1", state, now)).rejects.toThrow(/does not match/);
    expect(fake.calls.length).toBe(before);
  });

  it("refuses an unknown or stale state without calling LinkedIn", async () => {
    const { svc, fake } = setup();
    saveApp(svc);
    const now = Date.now();
    const { url } = svc.startConnect(now - 31 * 60_000);
    const old = new URL(url).searchParams.get("state")!;
    await expect(svc.completeConnect("C", "forged", now)).rejects.toThrow(/does not match/);
    await expect(svc.completeConnect("C", old, now)).rejects.toThrow(/older than 30 minutes/);
    expect(fake.calls.length).toBe(0);
  });

  it("reconnecting the same member updates the row instead of adding one", async () => {
    const { svc } = setup();
    saveApp(svc);
    for (const code of ["C1", "C2"]) {
      const { url } = svc.startConnect();
      await svc.completeConnect(code, new URL(url).searchParams.get("state")!);
    }
    expect(svc.listAccounts().length).toBe(1);
    expect(svc.listAccounts()[0].access_token).toBe("AT2");
  });

  it("keeps a refresh token when LinkedIn grants one", async () => {
    const { svc } = setup(fakeLinkedIn({ refresh: true }));
    saveApp(svc);
    const now = Date.now();
    const { url } = svc.startConnect(now);
    const acc = await svc.completeConnect("C", new URL(url).searchParams.get("state")!, now);
    expect(acc.refresh_token).toBe("RT1");
    expect(Math.round((Date.parse(acc.refresh_expires_at!) - now) / DAY)).toBe(365);
  });

  it("explains a token without w_member_social and a mismatched redirect", async () => {
    const a = setup(fakeLinkedIn({ scope: "openid,profile" }));
    saveApp(a.svc);
    let s = new URL(a.svc.startConnect().url).searchParams.get("state")!;
    await expect(a.svc.completeConnect("C", s)).rejects.toThrow(/Share on LinkedIn/);
    expect(a.svc.listAccounts().length).toBe(0);

    const b = setup(fakeLinkedIn({ tokenStatus: 400, tokenError: "Unable to retrieve access token: appid/redirect uri/code verifier does not match authorization code" }));
    saveApp(b.svc);
    s = new URL(b.svc.startConnect().url).searchParams.get("state")!;
    await expect(b.svc.completeConnect("C", s)).rejects.toThrow(/redirect URL does not match/);
  });

  it("the pasted landing address connects through the RPC", async () => {
    const { svc } = setup();
    saveApp(svc);
    const auth = linkedinRpcActions(svc).find((a) => a.name === "linkedin.authUrl")!;
    const { url } = (await auth.handler({} as never)) as { url: string };
    const state = new URL(url).searchParams.get("state")!;
    const exchange = linkedinRpcActions(svc).find((a) => a.name === "linkedin.exchange")!;
    const view = (await exchange.handler({ reply: `${REDIRECT}?code=PASTED&state=${state}` } as never)) as Record<string, unknown>;
    expect(view.display_name).toBe("Ana Founder");
    expect(JSON.stringify(view)).not.toContain("AT1");
  });
});

describe("GET /auth/linkedin/callback", () => {
  it("connects and sends the browser back to the LinkedIn page of the same dashboard", async () => {
    const { svc } = setup();
    saveApp(svc);
    const state = new URL(svc.startConnect().url).searchParams.get("state")!;
    const r = await handleOAuthCallback(svc, new URLSearchParams({ code: "C", state }));
    expect(r.ok).toBe(true);
    expect(r.location).toBe("http://localhost:3086/linkedin?linkedin_auth=ok");
    expect(svc.listAccounts().length).toBe(1);
  });

  it("reports a cancelled consent or a forged state without connecting", async () => {
    const { svc } = setup();
    saveApp(svc);
    const denied = await handleOAuthCallback(svc, new URLSearchParams({ error: "user_cancelled_authorize", state: "x" }));
    expect(denied.ok).toBe(false);
    expect(denied.location).toStartWith("http://localhost:3086/linkedin?linkedin_auth=error&linkedin_error=");
    const forged = await handleOAuthCallback(svc, new URLSearchParams({ code: "C", state: "forged" }));
    expect(forged.ok).toBe(false);
    expect(svc.listAccounts().length).toBe(0);
  });
});

describe("token renewal", () => {
  async function connected(fake: ReturnType<typeof fakeLinkedIn>) {
    const s = setup(fake);
    saveApp(s.svc);
    const state = new URL(s.svc.startConnect().url).searchParams.get("state")!;
    const acc = await s.svc.completeConnect("C", state);
    return { ...s, acc };
  }

  it("refreshes with the refresh token and the app credentials a week before expiry", async () => {
    const { svc, fake, acc } = await connected(fakeLinkedIn({ refresh: true }));
    const notes: unknown[] = [];
    const now = Date.parse(acc.token_expires_at!) - 3 * DAY;
    expect(await renewAndNotify(svc, (n) => notes.push(n), now)).toBe(1);
    const refresh = fake.calls.filter((c) => c.form?.grant_type === "refresh_token");
    expect(refresh.length).toBe(1);
    expect(refresh[0].form).toEqual({ grant_type: "refresh_token", refresh_token: "RT1", client_id: "cid", client_secret: "csecret" });
    expect(svc.getAccount(acc.id)!.access_token).toBe("AT2");
    expect(notes).toEqual([]);
  });

  it("without a refresh token, warns once a week ahead and once when it died", async () => {
    const { svc, fake, acc } = await connected(fakeLinkedIn());
    const notes: Array<{ title: string; priority: string }> = [];
    const notify = (n: { title: string; priority: string }) => notes.push(n);
    const exp = Date.parse(acc.token_expires_at!);
    await renewAndNotify(svc, notify, exp - 10 * DAY);
    expect(notes.length).toBe(0);
    await renewAndNotify(svc, notify, exp - 5 * DAY);
    await renewAndNotify(svc, notify, exp - 4 * DAY);
    expect(notes.map((n) => n.priority)).toEqual(["normal"]);
    expect(notes[0].title).toContain("Ana Founder");
    await renewAndNotify(svc, notify, exp + DAY);
    await renewAndNotify(svc, notify, exp + 2 * DAY);
    expect(notes.map((n) => n.priority)).toEqual(["normal", "high"]);
    expect(fake.calls.some((c) => c.form?.grant_type === "refresh_token")).toBe(false);
  });

  it("a refused refresh is reported once and the token is kept", async () => {
    const { svc, acc } = await connected(fakeLinkedIn({ refresh: true, refreshFails: true }));
    const notes: Array<{ title: string }> = [];
    const now = Date.parse(acc.token_expires_at!) - 3 * DAY;
    await renewAndNotify(svc, (n) => notes.push(n), now);
    await renewAndNotify(svc, (n) => notes.push(n), now + DAY);
    expect(notes.length).toBe(1);
    expect(notes[0].title).toContain("could not renew");
    expect(svc.getAccount(acc.id)!.access_token).toBe("AT1");
  });

  it("reconnecting clears the warning so the next token is watched again", async () => {
    const { svc, acc } = await connected(fakeLinkedIn());
    await renewAndNotify(svc, () => {}, Date.parse(acc.token_expires_at!) - 2 * DAY);
    expect(svc.getAccount(acc.id)!.warned_expiry).not.toBe("");
    const state = new URL(svc.startConnect().url).searchParams.get("state")!;
    await svc.completeConnect("C2", state);
    expect(svc.getAccount(acc.id)!.warned_expiry).toBe("");
  });
});

describe("an account connected by OAuth posts through the outbox channel and the tools", () => {
  it("linkedin_post send and kernel_linkedin_post_text reach /ugcPosts with the OAuth token", async () => {
    const { svc, fake } = setup();
    saveApp(svc);
    const state = new URL(svc.startConnect().url).searchParams.get("state")!;
    const acc = await svc.completeConnect("C", state);

    const ch = linkedinChannel({ service: () => svc, projectAssetsRoot: "/nonexistent" });
    expect(ch.validate({ text: "Hola" }, `linkedin:${acc.id}`)).toEqual({ ok: true });
    expect(ch.preview({ text: "Hola" }).body).toBe("Hola");
    expect((await ch.send({ text: "Hola desde el outbox" }, `linkedin:${acc.id}`)).ref).toBe("urn:li:share:777");

    const tool = linkedinTools(svc).find((t) => t.name === "kernel_linkedin_post_text")!;
    const r = await (tool as any).handler({ account_id: acc.id, text: "Hola desde una tool" });
    expect(JSON.stringify(r)).toContain("urn:li:share:777");

    const posts = fake.calls.filter((c) => c.url.endsWith("/v2/ugcPosts"));
    expect(posts.length).toBe(2);
    expect(posts[0].headers.Authorization).toBe("Bearer AT1");
    expect(posts[0].json.author).toBe("urn:li:person:mem42");
    expect(posts[1].json.specificContent["com.linkedin.ugc.ShareContent"].shareCommentary.text).toBe("Hola desde una tool");
  });

  it("a pasted token keeps a refresh token the account already had", async () => {
    const { svc } = setup(fakeLinkedIn({ refresh: true }));
    saveApp(svc);
    const state = new URL(svc.startConnect().url).searchParams.get("state")!;
    const acc = await svc.completeConnect("C", state);
    await svc.connect({ access_token: "pasted" });
    const after = svc.getAccount(acc.id)!;
    expect(after.access_token).toBe("pasted");
    expect(after.refresh_token).toBe("RT1");
  });
});

describe("migration 3", () => {
  it("adds the app, state and renewal columns over a v2 database with accounts", () => {
    const db = new Database(":memory:");
    runMigrations(db as never, "linkedin", linkedinMigrations.slice(0, 2));
    db.prepare("INSERT INTO linkedin_accounts (id, urn, access_token, created_at, updated_at) VALUES ('a', 'urn:li:person:x', 't', 'now', 'now')").run();
    runMigrations(db as never, "linkedin", linkedinMigrations);
    const row = db.prepare("SELECT refresh_expires_at, warned_expiry FROM linkedin_accounts WHERE id = 'a'").get() as Record<string, unknown>;
    expect(row).toEqual({ refresh_expires_at: null, warned_expiry: "" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM linkedin_app").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM linkedin_oauth_states").get()).toEqual({ n: 0 });
  });
});
