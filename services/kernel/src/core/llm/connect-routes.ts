import { retirement } from "./model-retirements.js";
/**
 * The routes behind "Connect your AI": one provider at a time, tested before
 * anything is saved, and wired into the chain in the same step.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { HttpError, type KernelHttpServer } from "../http-server.js";
import { assetsDir } from "../assets-root.js";
import { buildChatAdapter, type ChatLlmProvider } from "./chat-adapters.js";
import type { ClaudeCodeProviderOptions } from "./claude-code-adapter.js";
import {
  PROVIDER_CATALOG, canonicalSlug, getCatalogEntry, isManualOnly, modelsUrl, type ProviderCatalogEntry,
} from "./provider-catalog.js";
import {
  clearProviderConfig, getProviderConfig, getStoredConfig, isConnected, saveProviderConfig, type ProviderConfig,
} from "./credentials.js";
import { classifyModel } from "./model-traits.js";
import { probeAdapter, type ProbeResult } from "./provider-probe.js";
import { maskSecret } from "./provider-routes.js";
import type { ClaudeLogin } from "./claude-code-login.js";
import { addAccount, listAccounts, moveAccount, removeAccount, renameAccount } from "./claude-accounts-store.js";
import { isClaudeAccountDown, listClaudeLimits } from "../../sdk/claude-limits.js";
import { claudeAccountUsage } from "./claude-usage.js";

// Brand logos are cached by the browser for a day, so a redrawn logo would
// stay hidden behind the old one: the URL carries a hash of the file instead.
const logoVersions = new Map<string, string>();
function versionedLogo(url: string): string {
  if (!url.startsWith("/api/extensions/brand/")) return url;
  let v = logoVersions.get(url);
  if (v === undefined) {
    try {
      v = createHash("sha1").update(readFileSync(`${assetsDir("brand-logos")}/${basename(url)}`)).digest("hex").slice(0, 8);
    } catch { v = ""; }
    logoVersions.set(url, v);
  }
  return v ? `${url}?v=${v}` : url;
}

export interface ChainLink { provider: string; model: string }
export interface DetectResult { found: boolean; baseUrl: string; models: string[] }

export interface ConnectDeps {
  registry: { startProvider(slug: string): Promise<boolean>; stopProvider(slug: string): Promise<boolean> };
  getChain(): ChainLink[];
  setChain(chain: ChainLink[]): void;
  /** Rebuild chat, agents and llm() against the new config; mark readiness stale. */
  onChanged(slug: string, why: string): void;
  claudeCode?: ClaudeCodeProviderOptions;
  buildAdapter?: (slug: string, override: Partial<ProviderConfig>) => ChatLlmProvider | null;
  detectLocal?: (entry: ProviderCatalogEntry) => Promise<DetectResult>;
  /** Did the official CLI sign in? Drives Detect, and nothing else. */
  detectClaudeSession?: () => boolean;
  /** Is there any usable credential — a CLI session, the legacy token, or the
   *  environment one? Drives Test, which must not refuse a provider that works. */
  hasClaudeCredential?: () => boolean;
  claudeCodeTransition?: () => "cli" | "legacy-token" | "none";
  loginCommand?: () => string;
  /** Signs the official CLI in from the dashboard; absent where it cannot work. */
  claudeLogin?: ClaudeLogin;
  /** Can the CLI open a browser that reaches its localhost callback? False in Docker. */
  browserLogin?: () => boolean;
  now?: () => string;
  timeoutMs?: (slug: string) => number;
}

export async function detectLocalServer(entry: ProviderCatalogEntry, fetchImpl: typeof fetch = fetch): Promise<DetectResult> {
  const probe = entry.localProbe;
  if (!probe) return { found: false, baseUrl: "", models: [] };
  const stored = getStoredConfig(entry.slug).baseUrl;
  const candidates = [...new Set([
    ...(typeof stored === "string" && stored ? [stored] : []),
    ...probe.hosts.flatMap((h) => (probe.ports ?? [probe.port]).map((port) => `http://${h}:${port}${probe.path}`)),
  ])];
  for (const baseUrl of candidates) {
    try {
      const r = await fetchImpl(modelsUrl(baseUrl), { signal: AbortSignal.timeout(1500) });
      if (!r.ok) continue;
      const body = (await r.json()) as { data?: Array<{ id?: string }> } | Array<{ id?: string }>;
      const models = (Array.isArray(body) ? body : (body.data ?? []))
        .map((m) => m.id ?? "")
        .filter((id) => id && classifyModel(entry.slug, id).chat);
      return { found: true, baseUrl, models };
    } catch { /* not there — try the next host */ }
  }
  return { found: false, baseUrl: candidates[0] ?? "", models: [] };
}

function slugParam(params: Record<string, string>): string {
  const slug = params.slug ?? "";
  return /^[a-z0-9][a-z0-9_-]{1,62}$/.test(slug) ? slug : "";
}

function readInput(body: unknown): Partial<ProviderConfig> {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const s = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
  return { apiKey: s("apiKey"), baseUrl: s("baseUrl"), model: s("model"), region: s("region") };
}

const hasOverride = (i: Partial<ProviderConfig>) => !!(i.apiKey || i.baseUrl || i.model || i.region);

export function registerConnectRoutes(server: KernelHttpServer, deps: ConnectDeps): void {
  const now = deps.now ?? (() => new Date().toISOString());
  const timeoutFor = deps.timeoutMs ?? ((slug: string) => (slug === "claude-code" ? 45_000 : 20_000));
  const build = deps.buildAdapter ?? ((slug: string, o: Partial<ProviderConfig>) => buildChatAdapter(slug, o, { claudeCode: deps.claudeCode }));
  const detectLocal = deps.detectLocal ?? ((e: ProviderCatalogEntry) => detectLocalServer(e));
  const chainView = () => deps.getChain().map((l) => ({ provider: canonicalSlug(l.provider), model: l.model }));

  /** Nothing else can answer: no chain, and no other provider connected. */
  const isOnlyAi = (slug: string): boolean =>
    deps.getChain().length === 0 && !PROVIDER_CATALOG.some((e) => e.slug !== slug && isConnected(e.slug));

  /** Returns whether it actually appended — callers use that to decide if anything changed. */
  const appendToChain = (slug: string): boolean => {
    const chain = deps.getChain();
    if (chain.some((l) => canonicalSlug(l.provider) === slug)) return false;
    // A manual-only provider never joins as a backup. It leads when it is the
    // only AI there is: connecting it was the choice.
    if (isManualOnly(slug) && !isOnlyAi(slug)) return false;
    deps.setChain([...chain, { provider: slug, model: "" }]);
    return true;
  };

  const requireEntry = (params: Record<string, string>): ProviderCatalogEntry => {
    const entry = getCatalogEntry(slugParam(params));
    if (!entry) throw new HttpError(404, "unknown provider");
    return entry;
  };

  async function runProbe(entry: ProviderCatalogEntry, input: Partial<ProviderConfig>): Promise<ProbeResult> {
    const fail = (code: "auth" | "no_session", detail: string): ProbeResult =>
      ({ ok: false, latencyMs: 0, model: input.model ?? "", toolCall: false, error: { code, detail } });
    // Not `detectClaudeSession`: that answers "did the official CLI sign in?",
    // which is the right question for Detect and the wrong one here. An install
    // still running on the legacy token has no CLI session and works anyway —
    // asking for a session made Test report "no session on this machine" for a
    // provider that answers "pong" in 2.8s, so the button called a working
    // primary broken and never even tried it.
    if (entry.kind === "claude-code" && !(deps.hasClaudeCredential?.() ?? true)) {
      return fail("no_session", "Claude Code has no session on this machine");
    }
    if (entry.needsKey && !(input.apiKey || getProviderConfig(entry.slug).apiKey)) {
      return fail("auth", "missing key");
    }
    const adapter = build(entry.slug, input);
    if (!adapter) return fail("auth", "provider unavailable");
    return probeAdapter(adapter, { model: input.model || undefined, timeoutMs: timeoutFor(entry.slug), local: entry.group === "local" });
  }

  // Which embeddings model and device are serving, and how far the re-embed
  // has got — the note under the connections in Settings → AI.
  server.route("GET", "/api/embeddings/status", async () => {
    const { getActiveEmbeddingsManager } = await import("../embeddings/manager.js");
    const m = getActiveEmbeddingsManager();
    return m ? { enabled: true, ...m.status() } : { enabled: false };
  });

  server.route("GET", "/api/llm/catalog", () => ({
    providers: PROVIDER_CATALOG.map((e) => {
      const raw = getStoredConfig(e.slug);
      const cfg = getProviderConfig(e.slug);
      return {
        slug: e.slug, name: e.name, group: e.group, recommended: !!e.recommended, kind: e.kind,
        needsKey: e.needsKey, optionalKey: !!e.optionalKey, keyUrl: e.keyUrl ?? "", keyHint: e.keyHint ?? "", logo: versionedLogo(e.logo),
        blurb: e.blurb, tag: e.tag, pricing: e.pricing, notice: e.notice, noticeUrl: e.noticeUrl, steps: e.steps, models: e.models,
        baseUrlEditable: !!e.baseUrlEditable, regions: e.regions ?? [], docsUrl: e.docsUrl ?? "",
        connected: isConnected(e.slug), model: cfg.model,
        keyMasked: cfg.apiKey ? maskSecret(cfg.apiKey) : "",
        baseUrl: e.baseUrlEditable ? cfg.baseUrl : "", region: cfg.region,
        lastTest: typeof raw.lastTestAt === "string"
          ? { at: raw.lastTestAt, ok: raw.lastTestOk === true, latencyMs: Number(raw.lastLatencyMs ?? 0), code: typeof raw.lastErrorCode === "string" ? raw.lastErrorCode : undefined }
          : null,
      };
    }),
    retirements: chainView().flatMap(({ provider, model }) => {
      const id = model || getProviderConfig(provider).model;
      const notice = retirement(provider, id);
      return notice ? [{ provider, model: id, ...notice }] : [];
    }),
    chain: chainView(),
    claudeCodeTransition: deps.claudeCodeTransition?.() ?? "none",
    claudeCodeLoginCommand: deps.loginCommand?.() ?? "claude",
    claudeCodeBrowserLogin: !!deps.claudeLogin && (deps.browserLogin?.() ?? false),
    // Docker: the dashboard opens the approval page and the user pastes back
    // the address the browser could not load.
    claudeCodePasteLogin: !!deps.claudeLogin && !(deps.browserLogin?.() ?? false),
  }));

  // "Connect with my subscription": the CLI opens the approval page itself (in
  // Docker the dashboard opens it, and the redirect comes back through
  // /callback); the dashboard polls until the CLI exits, then runs Detect.
  const login = (): ClaudeLogin => {
    if (!deps.claudeLogin) throw new HttpError(404, "sign-in from the dashboard is not available here");
    return deps.claudeLogin;
  };
  server.route<{ accountId?: unknown }>("POST", "/api/llm/claude-code/login", ({ body }) => {
    const l = login();
    if (body.accountId === undefined || body.accountId === null || body.accountId === "") return l.start();
    if (typeof body.accountId !== "string") throw new HttpError(400, "accountId must be a string");
    if (!listAccounts().some((a) => a.id === body.accountId)) throw new HttpError(404, "unknown account");
    return l.start({ accountId: body.accountId });
  });
  server.route("GET", "/api/llm/claude-code/login", () => login().status());
  server.route("DELETE", "/api/llm/claude-code/login", () => login().cancel());
  server.route<{ url?: unknown }>("POST", "/api/llm/claude-code/login/callback", async ({ body }) => {
    if (typeof body.url !== "string" || !body.url.trim()) throw new HttpError(400, "url is required");
    const r = await login().deliver(body.url);
    return { ...login().status(), delivered: r.ok, ...(r.ok ? {} : { deliverError: r.error }) };
  });

  // The subscription accounts: every mutation answers with the fresh list so
  // the dashboard never has to guess what the store ended up with.
  const accountsView = () => {
    const now = Date.now();
    return {
      accounts: listAccounts().map((a) => ({
        ...a,
        down: isClaudeAccountDown(a.id, now),
        limits: listClaudeLimits(a.id, now).map((l) => ({ model: l.model, until: new Date(l.blockedUntil).toISOString(), detail: l.detail })),
      })),
    };
  };
  const checkLabel = (label: unknown): string | undefined => {
    if (label === undefined) return undefined;
    if (typeof label !== "string") throw new HttpError(400, "label must be a string");
    if (label.trim().length > 80) throw new HttpError(400, "label must be at most 80 characters");
    return label;
  };
  const knownAccount = (id: string) => {
    if (!listAccounts().some((a) => a.id === id)) throw new HttpError(404, "unknown account");
  };
  server.route("GET", "/api/llm/claude-code/accounts", () => accountsView());
  // How much of each connected subscription is used (5-hour window, week, per-model week). ?refresh=1 reads again now.
  server.route("GET", "/api/llm/claude-code/usage", async ({ query }) => {
    const force = query.get("refresh") === "1";
    const accounts = listAccounts().filter((a) => a.connected);
    const usage = await Promise.all(accounts.map((a) => claudeAccountUsage(a.id, force)));
    return { accounts: accounts.map((a, i) => ({ id: a.id, usage: usage[i] })) };
  });
  server.route<{ label?: unknown }>("POST", "/api/llm/claude-code/accounts", ({ body }) => {
    addAccount(checkLabel(body.label) ?? "");
    return accountsView();
  });
  // PUT, not PATCH: the HTTP server (and its CORS preflight) only knows GET/POST/PUT/DELETE.
  server.route<{ label?: unknown; move?: unknown }>("PUT", "/api/llm/claude-code/accounts/:id", ({ params, body }) => {
    const id = params.id ?? "";
    knownAccount(id);
    const label = checkLabel(body.label);
    if (body.move !== undefined && body.move !== "up" && body.move !== "down") throw new HttpError(400, "move must be up or down");
    if (label !== undefined) renameAccount(id, label);
    if (body.move !== undefined) moveAccount(id, body.move);
    return accountsView();
  });
  server.route("DELETE", "/api/llm/claude-code/accounts/:id", ({ params }) => {
    const id = params.id ?? "";
    knownAccount(id);
    try {
      removeAccount(id);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
    return accountsView();
  });

  server.route("POST", "/api/llm-providers/:slug/test", async ({ params, body }) => {
    const entry = requireEntry(params);
    const input = readInput(body);
    const result = await runProbe(entry, input);
    // A Test click on a saved connection is remembered for "tested 2 min ago".
    if (!hasOverride(input) && isConnected(entry.slug)) {
      saveProviderConfig(entry.slug, {
        lastTestAt: now(), lastTestOk: result.ok, lastLatencyMs: result.latencyMs,
        lastErrorCode: result.error?.code,
      });
    }
    return result;
  });

  server.route<{ connectionOnly?: boolean }>("POST", "/api/llm-providers/:slug/connect", async ({ params, body }) => {
    const entry = requireEntry(params);
    const input = readInput(body);
    let result = await runProbe(entry, input);
    let switchedModel: string | undefined;

    // The catalogue moves under us: a model that disappeared should not cost
    // the user a connection when a sibling from the same provider answers.
    if (!result.ok && result.error?.code === "model") {
      const tried = new Set([input.model || getProviderConfig(entry.slug).model]);
      for (const candidate of [entry.models.recommended, entry.models.fast, ...(entry.models.candidates ?? [])]) {
        if (!candidate || tried.has(candidate)) continue;
        tried.add(candidate);
        const retry = await runProbe(entry, { ...input, model: candidate });
        if (retry.ok) { result = retry; switchedModel = candidate; break; }
        if (retry.error?.code !== "model") break;
      }
    }

    if (!result.ok) return { ...result, chain: chainView() };

    const model = body?.connectionOnly && isConnected(entry.slug) ? undefined : switchedModel ?? input.model;
    saveProviderConfig(entry.slug, {
      connectedAt: now(),
      lastTestAt: now(), lastTestOk: true, lastLatencyMs: result.latencyMs, lastErrorCode: undefined,
      ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      ...(input.baseUrl && entry.baseUrlEditable ? { baseUrl: input.baseUrl } : {}),
      ...(model ? { defaultModel: model } : {}),
      ...(input.region ? { region: input.region } : {}),
    });
    await deps.registry.startProvider(entry.slug).catch(() => false);
    // An empty chain is filled from the fallback order, which leaves a
    // manual-only provider out: alone, it has to be named or nothing answers.
    if (!body?.connectionOnly || (isManualOnly(entry.slug) && isOnlyAi(entry.slug))) appendToChain(entry.slug);
    deps.onChanged(entry.slug, `provider "${entry.slug}" was connected`);
    return { ...result, ...(switchedModel ? { switchedModel } : {}), chain: chainView() };
  });

  server.route<{ connectionOnly?: boolean }>("POST", "/api/llm-providers/:slug/detect", async ({ params, body }) => {
    const entry = requireEntry(params);
    if (entry.kind === "claude-code") {
      const session = deps.detectClaudeSession?.() ?? false;
      if (session) {
        // Every poll re-detects a session that never went away — only call
        // onChanged (which spends a real readiness probe) the first time it
        // actually connects something, not on every subsequent "still here".
        const wasConnected = isConnected(entry.slug);
        if (!wasConnected) saveProviderConfig(entry.slug, { connectedAt: now() });
        const appended = !body?.connectionOnly && appendToChain(entry.slug);
        if (!wasConnected || appended) deps.onChanged(entry.slug, "Claude Code session detected");
      }
      return { session, found: session, baseUrl: "", models: [], chain: chainView() };
    }
    if (entry.group !== "local") throw new HttpError(400, "detect only applies to local providers");
    return detectLocal(entry);
  });

  server.route("DELETE", "/api/llm-providers/:slug/connection", async ({ params }) => {
    const entry = requireEntry(params);
    // Disconnecting Claude Code drops the sign-in, not the Claude account list.
    const accounts = entry.slug === "claude-code" ? getStoredConfig(entry.slug).accounts : undefined;
    clearProviderConfig(entry.slug);
    if (Array.isArray(accounts)) saveProviderConfig(entry.slug, { accounts });
    await deps.registry.stopProvider(entry.slug).catch(() => false);
    deps.setChain(deps.getChain().filter((l) => canonicalSlug(l.provider) !== entry.slug));
    deps.onChanged(entry.slug, `provider "${entry.slug}" was removed`);
    return { chain: chainView() };
  });

  server.route<{ links?: unknown }>("PUT", "/api/llm/chain", ({ body }) => {
    if (!Array.isArray(body.links)) throw new HttpError(400, "links must be an array");
    // One provider may appear more than once, each time with another model
    // (backups within NVIDIA); the same provider+model twice is one link.
    const seen = new Set<string>();
    const links = body.links.map((l) => {
      const o = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
      return { provider: canonicalSlug(String(o.provider ?? "")), model: String(o.model ?? "").trim() };
    }).filter((l) => {
      const key = `${l.provider}::${l.model}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (links.some((l) => !getCatalogEntry(l.provider))) throw new HttpError(400, "unknown provider in chain");
    deps.setChain(links);
    deps.onChanged("chain", "the provider chain was reordered");
    return { chain: chainView() };
  });
}
