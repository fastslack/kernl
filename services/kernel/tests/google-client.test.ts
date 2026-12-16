import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { GoogleAuth } from "../assets/extensions/integration/google-sync/_module/auth.js";
import { GoogleClient } from "../assets/extensions/integration/google-sync/_module/google-client.js";
import { googleSyncMigrations } from "../assets/extensions/integration/google-sync/_module/migrations/001_google_sync.js";
import { authHealthMigrations } from "../assets/extensions/integration/google-sync/_module/migrations/005_auth_health.js";
import { runMigrations } from "../src/core/db/migrations.js";

test("dashboard code exchange uses its own redirect and authorizes both API verbs", async () => {
  const db = new Database(":memory:");
  const original = globalThis.fetch;
  try {
    runMigrations(db, "google-sync", googleSyncMigrations);
    runMigrations(db, "google-health", authHealthMigrations);
    const auth = new GoogleAuth(db, "client", "secret", 9911);
    const dashboard = new URL(auth.getAuthUrlForDashboard(3087, "return-here"));
    expect(dashboard.searchParams.get("state")).toBe("return-here");
    expect(new URL(auth.getAuthUrl()).searchParams.get("redirect_uri")).toBe("http://localhost:9911/callback");
    const requests: Request[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      requests.push(new Request(url, init));
      if (requests.length === 1) return Response.json({
        access_token: "test-access", refresh_token: "test-refresh", expires_in: 3600, scope: "test",
      });
      if (requests.length === 4) return new Response(null, { status: 401 });
      return Response.json({ ok: true });
    }) as typeof fetch;
    await auth.handleDashboardCallback("code", 3087);
    const form = new URLSearchParams(await requests[0].text());
    expect(form.get("redirect_uri")).toBe(dashboard.searchParams.get("redirect_uri"));
    expect(form.get("code")).toBe("code");
    const client = new GoogleClient(auth);
    const url = "https://example.invalid/api";
    expect(await client.get<{ ok: boolean }>(url, { q: "a b" })).toEqual({ ok: true });
    expect(requests[1].url).toBe(url + "?q=a+b");
    expect(requests[1].method).toBe("GET");
    expect(await client.post<{ ok: boolean }>(url, { value: 42 })).toEqual({ ok: true });
    expect(requests[2].method).toBe("POST");
    expect(await requests[2].json()).toEqual({ value: 42 });
    for (const req of requests.slice(1)) expect(req.headers.get("Authorization")).toBe("Bearer test-access");
    await expect(client.get(url)).rejects.toThrow("Authentication expired");
  } finally {
    globalThis.fetch = original;
    db.close();
  }
});
