/**
 * Unified LLM Client — single interface for OpenAI, Anthropic, or any compatible API.
 *
 * Usage:
 *   const llm = createLlmClient(config);
 *   const response = await llm.chat({ system: "...", user: "...", model: "gpt-4o-mini" });
 *
 * Supports:
 *   - OpenAI (gpt-4o, gpt-4o-mini, gpt-4-turbo, etc.)
 *   - Anthropic (claude-3-haiku, claude-3-sonnet, claude-3-opus, etc.)
 *   - Any OpenAI-compatible API (Groq, Together, Ollama, etc.)
 */

import { log } from "../logger.js";
import * as providerHealth from "./provider-health.js";
import type { FailureKind } from "./provider-health.js";
import * as callLog from "./call-log.js";
import * as limiter from "./limiter.js";
import { ChatClaudeCodeProvider } from "./claude-code-adapter.js";
import { applyModelQuirks, chatCompletionsUrl, fallbackOrder, getCatalogEntry } from "./provider-catalog.js";
import { fitOpenAiParams } from "./chat-openai.js";
import { callGateway, gatewayError } from "./gateway.js";
import { parseRetryAfterMs, sleep, withJitter, type RetryableError } from "./retry.js";
import { orderLinksByHealth, runWithFallbackChain } from "./fallback-chain.js";
import { getProviderConfig, isConnected } from "./credentials.js";
import { stripReasoning } from "./strip-reasoning.js";
import { parseJsonCompletion } from "./parse-json-completion.js";
import { trackLlmCall } from "../../sdk/llm-inflight.js";

/** Hard ceiling for an in-place backoff sleep on a rate-limited LAST link.
 *  We never block longer than this even if the provider's Retry-After is huge —
 *  better to surface the error than to hang the caller for a minute. */
const RATE_LIMIT_MAX_WAIT_MS = (() => {
  const v = Number(process.env.LLM_RATE_LIMIT_MAX_WAIT_MS);
  return Number.isFinite(v) && v > 0 ? v : 15_000;
})();

export type LlmProvider = "openai" | "anthropic" | "custom";

// Singleton Claude Code SDK provider. Reused across every LlmClient instance
// so the binary-lookup cache (`findBinary()`) survives, and so multiple
// extensions sharing the global `llm()` client all route through the same
// OAuth session. Created lazily on first use.
let _claudeCodeSdk: ChatClaudeCodeProvider | null | undefined = undefined;
function getClaudeCodeSdk(): ChatClaudeCodeProvider | null {
  if (_claudeCodeSdk === undefined) {
    try {
      const legacyToken = getProviderConfig("claude-code").oauthToken;
      const inst = new ChatClaudeCodeProvider(undefined, legacyToken ? { oauthToken: legacyToken } : {});
      _claudeCodeSdk = inst.available() ? inst : null;
    } catch {
      _claudeCodeSdk = null;
    }
  }
  return _claudeCodeSdk;
}

/**
 * Forget the memoised provider so the next call re-probes the CLI.
 *
 * Called whenever the Claude Code credential changes — a CLI session
 * appearing, or `applyClaudeCodeTransition` deleting a stale legacy token.
 * Without it the singleton above keeps whatever it decided on first use:
 * for a logged-out kernel that's a provider that materialises as the primary
 * link and fails every request, and for a token the transition just deleted
 * it's a subprocess that keeps receiving credentials which no longer exist.
 * Either way nothing would recover until the operator restarted the kernel.
 */
export function resetClaudeCodeSdkCache(): void {
  _claudeCodeSdk = undefined;
}

export interface LlmConfig {
  provider: LlmProvider;
  apiKey: string;
  /** Base URL override (for custom/Ollama/Groq endpoints) */
  baseUrl?: string;
  /** Default model if none specified per-call */
  defaultModel?: string;
  /** Max retries on transient errors */
  maxRetries?: number;
  /** Hard ceiling for a single HTTP call. Default 60s for production calls,
   *  overridable per-LlmClient — the probe path drops this to ~15s so a
   *  hung provider can't lock up the chain audit endpoint. */
  timeoutMs?: number;
  /**
   * Logical kernel slug (e.g. "claude", "grok", "lmstudio", "nvidia"). Used
   * by the shared provider health tracker to keep latency/failure stats per
   * logical provider — `provider: "custom"` is shared by xAI, NVIDIA, etc.,
   * so the slug is what disambiguates them. Optional; falls back to
   * `provider` when not set.
   */
  slug?: string;
  /**
   * Ordered fallback chain. When the primary call fails with a transient or
   * provider-specific error (429, 5xx, quota_exceeded, timeout), the client
   * retries against each entry in order. Each entry is a fully-specified
   * alternative (its own provider + apiKey + model). Empty array = no fallback.
   */
  fallbackChain?: LlmConfig[];
}

export interface LlmChatOptions {
  system?: string;
  user: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  /** If true, return raw JSON (for structured output) */
  json?: boolean;
  /** Free-form tag identifying who's calling — appears in call-log rows
   *  + kernel log so an audit can trace "this EmailTriage burst is the
   *  thing that ate the Grok credit". Convention: "module:purpose"
   *  (e.g. "email-triage", "agent:research-001", "subs-translate",
   *  "chain-probe"). Optional but strongly recommended. */
  caller?: string;
  /** Base64-encoded image attachment (vision input). When set, `user` is
   *  appended as the prompt and the image is sent alongside via the
   *  provider's multimodal format. Caller must also set `imageMediaType`
   *  (e.g. "image/jpeg", "image/png", "image/webp"). Provider responsibility:
   *  if the chain hits a model that doesn't support vision, that link
   *  errors out and the chain falls through. */
  imageBase64?: string;
  imageMediaType?: string;
  /**
   * Prompt-cache the system prompt on Anthropic links: the same system sent
   * again within 5 minutes costs a tenth of the input price, a first send a
   * quarter more. Left unset, it is on for a system prompt of
   * CACHE_SYSTEM_MIN_CHARS or more (a long fixed prompt is a repeated one:
   * triage, classifiers, batches); false turns it off for a one-off call.
   * OpenAI-compatible links cache long prefixes on their own.
   */
  cacheSystem?: boolean;
}

/** About 1k tokens, the smallest prefix Anthropic caches on most models. */
export const CACHE_SYSTEM_MIN_CHARS = 4000;

/** Whether this call's system prompt goes out marked for the prompt cache. */
export function wantsSystemCache(opts: Pick<LlmChatOptions, "system" | "cacheSystem">): boolean {
  if (!opts.system) return false;
  return opts.cacheSystem ?? opts.system.length >= CACHE_SYSTEM_MIN_CHARS;
}

export interface LlmChatResult {
  text: string;
  model: string;
  provider: LlmProvider;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

export class LlmClient {
  private config: LlmConfig;

  constructor(config: LlmConfig) {
    this.config = config;
  }

  get provider(): LlmProvider {
    return this.config.provider;
  }

  get hasKey(): boolean {
    return !!this.config.apiKey;
  }

  /** Hot-reload this client with a new config (used when /api/config/ai POSTs). */
  reload(config: LlmConfig): void {
    this.config = config;
    log.info(
      `LLM client reloaded: primary=${config.provider}` +
      (config.fallbackChain?.length ? ` + ${config.fallbackChain.length} fallback(s)` : ""),
    );
  }

  /** Live diagnostic — run a tiny "ping" call against EVERY link in the
   *  chain (not just until the first success) and return per-link
   *  results: success + latency + sample, OR failure + raw error +
   *  classified kind (auth/quota/rate-limit/transient). Used by the
   *  /models page's "Probar ahora" button so the operator can see in one
   *  shot why a fallback isn't picking up. Per-call cost is minimal
   *  (≈20 output tokens × N links) but it IS a real call, so don't wire
   *  this to anything that auto-polls. */
  async probeAllLinks(
    prompt = "ping",
    onResult?: (r: {
      idx: number;
      slug: string;
      provider: LlmProvider;
      model: string;
      ok: boolean;
      latencyMs: number;
      preview?: string;
      errorRaw?: string;
      errorKind?: FailureKind;
    }) => void,
    opts?: { indices?: number[] },
  ): Promise<Array<{
    idx: number;
    slug: string;
    provider: LlmProvider;
    model: string;
    ok: boolean;
    latencyMs: number;
    preview?: string;
    errorRaw?: string;
    errorKind?: FailureKind;
  }>> {
    const baseLinks = [this.config, ...(this.config.fallbackChain ?? [])];
    // Per-link cap. The probe endpoint MUST come back before nginx's default
    // 60s `proxy_read_timeout` or the dashboard sees an opaque 504. With
    // parallel execution, worst case = max(timeout per link).
    //
    // claude-code is special: each call spawns a child `claude` binary
    // (CLI cold start + OAuth refresh + LLM round-trip) so 15s is too
    // tight for cold runs — production calls have been seen taking 5-10s
    // just for the spawn alone. Give the SDK paths 45s; everything else
    // (HTTP fetch to api.openai.com etc.) stays at 15s.
    const probeTimeoutFor = (slug: string): number =>
      slug === "claude-code" || slug === "claude_code" ? 45_000 : 15_000;
    // Run every link in parallel — a hung provider can no longer hold up
    // the rest of the audit. Order is preserved because Promise.all keeps
    // the input array's index.
    // The chain index is the authoritative identifier per link — the same
    // (slug, model) pair can appear multiple times (e.g. 4 nvidia entries
    // with different models). Without `idx`, frontends that key by slug
    // alone would overwrite each other's state.
    const onlyIdx = opts?.indices ? new Set(opts.indices) : null;
    const probes = baseLinks
      .map((link, idx) => ({ link, idx }))
      .filter(({ idx }) => !onlyIdx || onlyIdx.has(idx))
      .map(async ({ link, idx }) => {
      const slug = slugOf(link);
      const t0 = Date.now();
      // Build a single-link client so chat() only tries this one (no
      // hidden fallback). We deliberately call the constructor directly
      // rather than via createLlmClient(config) — we want to test THIS
      // link's apiKey + baseUrl exactly as the live chain has them.
      const solo = new LlmClient({
        ...link,
        fallbackChain: [],
        maxRetries: 0,
        timeoutMs: probeTimeoutFor(slug),
      });
      let result: Awaited<ReturnType<LlmClient["probeAllLinks"]>>[number];
      try {
        const r = await solo.chat({ user: prompt, maxTokens: 20, caller: "chain-probe" });
        result = {
          idx,
          slug,
          provider: link.provider,
          model: r.model || link.defaultModel || "",
          ok: true,
          latencyMs: Date.now() - t0,
          preview: r.text.slice(0, 80),
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        result = {
          idx,
          slug,
          provider: link.provider,
          model: link.defaultModel ?? "",
          ok: false,
          latencyMs: Date.now() - t0,
          errorRaw: errMsg,
          errorKind: providerHealth.classifyError(err),
        };
      }
      // Fire the streaming callback the moment THIS link resolves —
      // callers that don't pass one get the same behaviour as before.
      if (onResult) {
        try { onResult(result); } catch { /* hook errors must not break audit */ }
      }
      return result;
    });
    return Promise.all(probes);
  }

  /** Introspect the configured chain — used by callers that want to show
   *  the user which provider/model is about to run (e.g. the subtitle
   *  translator's `/translate-srt/info` endpoint).
   *  `available` means the link has credentials or can route through the
   *  Claude Code SDK; an unavailable primary still appears so the UI can
   *  surface a clear "no key" hint. */
  describeChain(): {
    primary: { slug: string; provider: LlmProvider; model: string; available: boolean };
    fallbacks: Array<{ slug: string; provider: LlmProvider; model: string; available: boolean }>;
  } {
    const sdkReady = !!getClaudeCodeSdk();
    const usable = (l: LlmConfig) =>
      !!l.apiKey || l.provider === "custom" || (l.provider === "anthropic" && sdkReady);
    const describe = (l: LlmConfig) => ({
      slug: slugOf(l),
      provider: l.provider,
      model: l.defaultModel ?? "",
      available: usable(l),
    });
    return {
      primary: describe(this.config),
      fallbacks: (this.config.fallbackChain ?? []).map(describe),
    };
  }

  async chat(opts: LlmChatOptions): Promise<LlmChatResult> {
    // Walk primary + fallback chain. Each link gets its own retry budget.
    // The chain is reordered each call by health score: the configured primary
    // gets a boost (so caller intent wins when it's healthy) but a primary
    // that has accumulated 3+ consecutive failures is soft-unpinned and the
    // fastest healthy alternative jumps to the head.
    const baseLinks = [this.config, ...(this.config.fallbackChain ?? [])];
    // `anthropic` links without an apiKey are still usable when the Claude
    // Code SDK is logged in — `chatOnce` will route them through the OAuth
    // CLI subscription instead of the metered REST API.
    const sdkReady = !!getClaudeCodeSdk();
    const usable = baseLinks.filter(
      l => l.apiKey || l.provider === "custom" || (l.provider === "anthropic" && sdkReady),
    );
    // A link whose model the provider stopped serving is skipped, unless nothing else is left.
    const linkModel = (l: LlmConfig) => opts.model ?? l.defaultModel ?? this.getDefaultModelFor(l.provider);
    const alive = usable.filter((l) => !providerHealth.isModelDead(slugOf(l), linkModel(l)));
    const primarySlug = slugOf(this.config);
    const links = orderLinksByHealth(alive.length > 0 ? alive : usable, slugOf, primarySlug);

    return runWithFallbackChain(
      links,
      (link, { isLast }) => this.chatOnce(link, opts, { isLast }),
      {
        // Non-retryable errors for a bad request (400 malformed) shouldn't
        // waste fallback budget. Errors like 429/5xx/quota/timeout get fallback.
        isFatal: (err) => !isChainableError(err),
        onLinkFailed: ({ link, index, error }, { isLast, total }) => {
          if (isLast) return;
          const msg = error instanceof Error ? error.message : String(error);
          log.warn(`LLM chain ${index + 1}/${total} (${slugOf(link)}) failed: ${msg.slice(0, 140)} — trying next`);
        },
        exhausted: (failures) => {
          const lastErr = failures[failures.length - 1]?.error;
          return lastErr instanceof Error ? lastErr : new Error("LLM: all chain links exhausted");
        },
      },
    );
  }

  /**
   * One provider call with its own intra-link retry budget. Each attempt is
   * gated by the shared concurrency limiter (`limiter.acquire`) so bursts of
   * callers can't all hit the provider at once — the #1 cause of 429s here.
   *
   * Retry policy within a link:
   *   - transient (5xx / network): retry in place, exponential + jitter.
   *   - rate-limit (429): if this is the LAST link in the chain there's nothing
   *     to fall through to, so retry in place honoring the provider's
   *     `Retry-After` (capped at RATE_LIMIT_MAX_WAIT_MS). If other links remain,
   *     throw immediately so `chat()` fails over to a healthy provider rather
   *     than blocking on a backoff.
   *
   * The limiter slot is ALWAYS released before any backoff sleep — holding a
   * slot during backoff would defeat the limiter.
   */
  private async chatOnce(
    link: LlmConfig,
    opts: LlmChatOptions,
    ctx: { isLast: boolean },
  ): Promise<LlmChatResult> {
    const model = opts.model ?? link.defaultModel ?? this.getDefaultModelFor(link.provider);
    const maxTokens = opts.maxTokens ?? 2048;
    const retries = link.maxRetries ?? 1;
    const slug = slugOf(link);
    // The chain-audit probe runs every link in parallel with its own timeout;
    // gating it through the limiter would serialize the audit and risk false
    // timeouts. Live traffic always goes through the limiter.
    const useLimiter = opts.caller !== "chain-probe";

    for (let attempt = 0; attempt <= retries; attempt++) {
      const t0 = Date.now();
      let release: (() => void) | null = null;
      try {
        if (useLimiter) release = await limiter.acquire(slug);
        // Direct HTTP only. The rust bridge has its own LLM router that
        // ignores per-link provider/baseUrl and forces every call through an
        // openai-compatible endpoint at api.openai.com — which 404s as soon
        // as the model name belongs to grok/claude/nvidia. Routing has to
        // stay here in TS where /models + materializeLink already pick the
        // right baseUrl per provider.
        // In flight from the moment the limiter lets it through until this
        // attempt settles, under the link and model actually tried; the
        // instrumented Claude Code adapter inside does not register it again.
        const result: LlmChatResult = await trackLlmCall({ slug, model, caller: opts.caller }, () =>
          link.provider === "anthropic"
            ? this.chatAnthropic(link, opts, model, maxTokens)
            : this.chatOpenAI(link, opts, model, maxTokens));
        if (release) { release(); release = null; } // free the slot ASAP
        const latency = Date.now() - t0;
        providerHealth.recordSuccess(slug, latency);
        providerHealth.recordModelOutcome(slug, model, true);
        // Audit log: every successful call lands in llm_call_log + kernel log.
        callLog.record({
          slug,
          model: result.model || model,
          ok: true,
          latencyMs: latency,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          cacheReadTokens: result.cacheReadTokens,
          cacheWriteTokens: result.cacheWriteTokens,
          costUsd: result.costUsd,
          caller: opts.caller,
          startedAt: t0,
        });
        return result;
      } catch (err) {
        if (release) { release(); release = null; } // release BEFORE any backoff
        const kind = providerHealth.classifyError(err);
        const retryAfterMs = (err as RetryableError)?.retryAfterMs;
        const transient = isTransientError(err);
        const rateLimited = kind === "rate-limit";
        // Retry in place for transient errors always; for rate-limit only when
        // this is the last link (no healthy fallback to jump to).
        const canRetry = attempt < retries && (transient || (rateLimited && ctx.isLast));
        if (canRetry) {
          // Don't record a failure yet — we're about to retry within this link.
          const base = rateLimited
            ? Math.min(RATE_LIMIT_MAX_WAIT_MS, retryAfterMs ?? 2000 * Math.pow(2, attempt))
            : 1000 * (attempt + 1);
          await sleep(withJitter(base));
          continue;
        }
        providerHealth.recordFailure(slug, kind, retryAfterMs);
        if (kind === "model") {
          // Under the model actually called: a link on the provider's default has no other name for it.
          providerHealth.recordModelOutcome(slug, model, false);
          providerHealth.reportModelFault(slug, model, kind, err instanceof Error ? err.message : String(err));
        }
        callLog.record({
          slug,
          model,
          ok: false,
          latencyMs: Date.now() - t0,
          errorKind: kind,
          errorMsg: err instanceof Error ? err.message : String(err),
          caller: opts.caller,
          startedAt: t0,
        });
        throw err;
      }
    }
    throw new Error(`LLM: ${link.provider} retries exhausted`);
  }

  /** Convenience: chat and parse JSON response.
   *
   *  Parsing is tolerant of a model that ignored `response_format` and wrapped
   *  the object in prose — see parse-json-completion.ts. A direct parse is
   *  still tried first and unchanged, so this only ever recovers replies that
   *  used to throw. */
  async chatJson<T = unknown>(opts: LlmChatOptions): Promise<T> {
    const result = await this.chat({ ...opts, json: true });
    return parseJsonCompletion<T>(result.text);
  }

  private getDefaultModelFor(provider: LlmProvider): string {
    switch (provider) {
      case "anthropic": return "claude-haiku-4-5-20251001";
      case "openai": return "gpt-4o-mini";
      default: return "gpt-4o-mini";
    }
  }

  private getBaseUrlFor(link: LlmConfig): string {
    if (link.baseUrl) return link.baseUrl;
    switch (link.provider) {
      case "anthropic": return ANTHROPIC_URL;
      case "openai": return OPENAI_URL;
      default: return OPENAI_URL;
    }
  }

  // ── HTTP calls ──
  //
  // These two methods look like `ChatOpenAiProvider` / `ChatClaudeProvider`
  // (chat-openai.ts / chat-claude.ts) but are deliberately NOT routed through
  // them. What they already share lives in one place: model quirks
  // (`applyModelQuirks`), Retry-After parsing (`parseRetryAfterMs`), reasoning
  // stripping. What differs is part of the driver's contract, and routing
  // through the adapters would change it:
  //   - URL: a link's `baseUrl` is the full endpoint (materializeLink already
  //     appended /chat/completions); the adapters append the path themselves,
  //     and the Claude adapter ignores a base URL entirely.
  //   - 429: the driver fails a rate-limited link over to the next one at once
  //     (retrying in place only on the last link, see chatOnce); the adapters
  //     wait out a 429 in place up to three times.
  //   - Timeout: per-link `timeoutMs` (15 s on the chain probe, 60 s default)
  //     with its own error text, vs a fixed 300 s in the adapters.
  //   - Errors: "LLM OpenAI <status>: …" / "LLM Anthropic <status>: …" with a
  //     `retryAfterMs` hint feeding provider-health, vs "<name> API error …";
  //     the adapters also mark the provider quota-exhausted on 429/402, which
  //     the driver never did.
  //   - Body: `max_tokens` default 2048 and `response_format` for json mode;
  //     key order differs. Usage: the driver keeps input/output tokens apart
  //     for the call log; the Claude adapter only returns their sum.
  //   - Anthropic reply: the driver returns the first text block, the adapter
  //     joins them all.

  // ── OpenAI / OpenAI-compatible ──

  private async chatOpenAI(link: LlmConfig, opts: LlmChatOptions, model: string, maxTokens: number): Promise<LlmChatResult> {
    // OpenAI-style messages: text-only is { role, content: string }; vision
    // input swaps to { role, content: [{type:"text",...}, {type:"image_url",...}] }.
    const messages: Array<{ role: string; content: unknown }> = [];
    if (opts.system) messages.push({ role: "system", content: opts.system });
    if (opts.imageBase64 && opts.imageMediaType) {
      messages.push({
        role: "user",
        content: [
          { type: "text", text: opts.user },
          { type: "image_url", image_url: { url: `data:${opts.imageMediaType};base64,${opts.imageBase64}` } },
        ],
      });
    } else {
      messages.push({ role: "user", content: opts.user });
    }

    const body: Record<string, unknown> = { model, messages, max_tokens: maxTokens };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.json) body.response_format = { type: "json_object" };
    applyModelQuirks(body, slugOf(link), model);
    fitOpenAiParams(body, slugOf(link), model);

    // The exchange itself runs on mtwRequest when it can (gateway.ts); the
    // body above, quirks included, is the same either way.
    const timeoutMs = link.timeoutMs ?? 60_000;
    const viaBroker = await callGateway({
      wire: "openai",
      url: this.getBaseUrlFor(link),
      apiKey: link.apiKey,
      model,
      system: opts.system,
      user: opts.user,
      image: imageOf(opts),
      params: bodyParams(body),
      timeoutMs,
    });
    if (viaBroker) {
      if (!viaBroker.ok) throw gatewayError("OpenAI", viaBroker, timeoutMs, [429, 503]);
      return {
        text: stripReasoning(viaBroker.text),
        model: viaBroker.model || model,
        provider: link.provider,
        // OpenAI's prompt_tokens includes the cached ones; the call log keeps
        // Anthropic's split (input = uncached), which the cost estimate and
        // the usage totals add up.
        inputTokens: viaBroker.usage.input_tokens !== undefined && viaBroker.usage.cache_read_tokens !== undefined
          ? Math.max(0, viaBroker.usage.input_tokens - viaBroker.usage.cache_read_tokens)
          : viaBroker.usage.input_tokens,
        outputTokens: viaBroker.usage.output_tokens,
        ...(viaBroker.usage.cache_read_tokens !== undefined ? { cacheReadTokens: viaBroker.usage.cache_read_tokens } : {}),
      };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(this.getBaseUrlFor(link), {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${link.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`LLM OpenAI timeout: no response in ${link.timeoutMs ?? 60_000}ms`);
      }
      throw err;
    }
    clearTimeout(timer);

    if (!response.ok) {
      const err = await response.text();
      const e: RetryableError = new Error(`LLM OpenAI ${response.status}: ${err}`);
      if (response.status === 429 || response.status === 503) {
        e.retryAfterMs = parseRetryAfterMs(response.headers);
      }
      throw e;
    }

    const data = await response.json() as {
      choices: Array<{ message: { content: string } }>;
      usage?: { prompt_tokens: number; completion_tokens: number };
      model: string;
    };

    return {
      text: stripReasoning(data.choices?.[0]?.message?.content ?? ""),
      model: data.model ?? model,
      provider: link.provider,
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    };
  }

  // ── Anthropic ──

  private async chatAnthropic(link: LlmConfig, opts: LlmChatOptions, model: string, maxTokens: number): Promise<LlmChatResult> {
    // Prefer the Claude Code SDK (OAuth via Max/Pro subscription) over the
    // paid REST API whenever the CLI is logged in. Same intent — same model —
    // but the call goes through the user's flat-rate subscription instead of
    // a metered API key that may have no credit. The SDK refuses any model
    // name that doesn't look like a Claude model; pin a known default in that
    // case so a misconfigured `defaultModel` (e.g. "gpt-4o-mini" left over from
    // legacy CHAT_DEFAULT_MODEL) doesn't surface a confusing SDK error.
    // `available()` only proves the CLI binary is on disk — it says nothing
    // about the OAuth session. A logged-out CLI therefore looks usable right up
    // until the call fails, so an auth failure here must NOT kill the request:
    // if this link also carries an API key we drop through to the REST path
    // below, and if it doesn't we throw an error `isChainableError` recognises
    // so `chat()` moves on to the next provider. Without this, one logged-out
    // CLI takes down every LLM feature in the kernel.
    const sdk = getClaudeCodeSdk();
    if (sdk) {
      const sdkModel = /^(claude[-_]|opus$|sonnet$|haiku$)/i.test(model) ? model : "sonnet";
      // The SDK shells out to the CLI; if the CLI is hung (orphan process,
      // bad OAuth refresh, etc.) it would wait forever. Race the call
      // against the same timeout used for direct HTTP so the probe path
      // can't lock up the chain audit endpoint.
      const timeoutMs = link.timeoutMs ?? 60_000;
      try {
        const sdkCall = sdk.chatCompletion(
          [{ role: "user", content: opts.user }],
          {
            model: sdkModel,
            system: opts.system,
            max_tokens: maxTokens,
            temperature: opts.temperature,
            caller: "llm-client",
          },
        );
        const result = await Promise.race([
          sdkCall,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`LLM Claude-Code-SDK timeout: no response in ${timeoutMs}ms`)), timeoutMs),
          ),
        ]);
        return {
          text: result.content,
          model: result.model,
          provider: "anthropic",
          inputTokens: result.input_tokens,
          outputTokens: result.output_tokens ?? result.tokens_used,
          cacheReadTokens: result.cache_read_tokens,
          cacheWriteTokens: result.cache_write_tokens,
          costUsd: result.cost_usd,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!isAuthFailure(msg)) throw err;
        if (!link.apiKey) {
          throw new Error(`LLM Claude-Code-SDK 401 not authenticated: ${msg} (run \`claude\` and /login)`);
        }
        log.warn(`Claude Code SDK is not logged in (${msg.slice(0, 80)}) — using the Anthropic API key instead`);
      }
    }

    // Anthropic-style multimodal: { role:"user", content: [{type:"image",source:{...}}, {type:"text",text:"..."}] }
    const userContent = opts.imageBase64 && opts.imageMediaType
      ? [
          { type: "image", source: { type: "base64", media_type: opts.imageMediaType, data: opts.imageBase64 } },
          { type: "text", text: opts.user },
        ]
      : opts.user;
    const body: Record<string, unknown> = {
      model,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: userContent }],
    };
    const cacheSystem = wantsSystemCache(opts);
    if (opts.system) {
      body.system = cacheSystem
        ? [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }]
        : opts.system;
    }
    if (opts.temperature !== undefined) body.temperature = opts.temperature;

    const timeoutMs = link.timeoutMs ?? 60_000;
    const viaBroker = await callGateway({
      wire: "anthropic",
      url: this.getBaseUrlFor(link),
      apiKey: link.apiKey,
      model,
      system: opts.system,
      user: opts.user,
      image: imageOf(opts),
      params: bodyParams(body),
      timeoutMs,
      ...(cacheSystem ? { cacheSystem: true } : {}),
    });
    if (viaBroker) {
      // Anthropic uses 529 for "overloaded" besides 429 and 503.
      if (!viaBroker.ok) throw gatewayError("Anthropic", viaBroker, timeoutMs, [429, 529, 503]);
      const u = viaBroker.usage;
      return {
        text: viaBroker.text,
        model: viaBroker.model || model,
        provider: "anthropic",
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_tokens,
        cacheWriteTokens: u.cache_write_tokens,
      };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(this.getBaseUrlFor(link), {
        method: "POST",
        headers: {
          "x-api-key": link.apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`LLM Anthropic timeout: no response in ${link.timeoutMs ?? 60_000}ms`);
      }
      throw err;
    }
    clearTimeout(timer);

    if (!response.ok) {
      const err = await response.text();
      const e: RetryableError = new Error(`LLM Anthropic ${response.status}: ${err}`);
      // Anthropic uses 429 for rate-limit and 529 for "overloaded" — both are
      // worth honoring a Retry-After / reset window for.
      if (response.status === 429 || response.status === 529 || response.status === 503) {
        e.retryAfterMs = parseRetryAfterMs(response.headers);
      }
      throw e;
    }

    const data = await response.json() as {
      content: Array<{ type: string; text: string }>;
      usage?: {
        input_tokens: number;
        output_tokens: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
      model: string;
    };

    return {
      text: data.content?.find(b => b.type === "text")?.text ?? "",
      model: data.model ?? model,
      provider: "anthropic",
      inputTokens: data.usage?.input_tokens,
      outputTokens: data.usage?.output_tokens,
      cacheReadTokens: data.usage?.cache_read_input_tokens,
      cacheWriteTokens: data.usage?.cache_creation_input_tokens,
    };
  }
}

/** The body fields the gateway takes as `params`: all but what it builds itself. */
function bodyParams(body: Record<string, unknown>): Record<string, unknown> {
  const { model: _model, messages: _messages, system: _system, ...rest } = body;
  return rest;
}

function imageOf(opts: LlmChatOptions): { mediaType: string; data: string } | undefined {
  return opts.imageBase64 && opts.imageMediaType
    ? { mediaType: opts.imageMediaType, data: opts.imageBase64 }
    : undefined;
}

/**
 * Logical slug for a chain link — the identifier used by the shared
 * provider health tracker. Prefer the explicit `slug` set by `materializeLink`;
 * fall back to inferring from baseUrl (xAI / NVIDIA / LM Studio share
 * `provider: "custom"`) and finally to the raw provider name.
 */
function slugOf(link: LlmConfig): string {
  if (link.slug) return link.slug;
  if (link.provider !== "custom") return link.provider;
  const url = link.baseUrl ?? "";
  if (/x\.ai/i.test(url)) return "grok";
  if (/nvidia/i.test(url)) return "nvidia";
  if (/localhost|127\.0\.0\.1|host\.docker\.internal/.test(url)) return "lmstudio";
  return "custom";
}

/**
 * Errors worth retrying within the same link (transient server issues).
 * 5xx, network flakes, empty rate-limit bodies with backoff hint.
 */
function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b5\d\d\b|ECONNRESET|ETIMEDOUT|network|socket/i.test(msg);
}

/**
 * Errors worth jumping to the next chain link (provider is unusable for now).
 * - 429 / quota / insufficient_quota / rate_limit → next link
 * - auth 401/403 → next link (probably wrong key)
 * - 5xx → next link after intra-link retry
 * - request timeout, network flake → next link
 * - 400 with validation error → DON'T fall back (caller's fault)
 */
/**
 * A credential problem rather than a request problem: the CLI is logged out,
 * the key was revoked, the subscription lapsed. Always worth trying the next
 * link, because the next link has different credentials.
 */
function isAuthFailure(msg: string): boolean {
  return /not logged in|\/login|logged out|unauthori[sz]ed|authentication|invalid[_ -]?api[_ -]?key|no credit|credit balance/i.test(
    msg,
  );
}

function isChainableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b400\b/.test(msg) && /invalid|validation|malformed/i.test(msg)) return false;
  // Credentials are per-link, so a dead one must never end the chain.
  if (isAuthFailure(msg)) return true;
  // 404 with "model … does not exist" is chainable — the next link uses a
  // different model, so falling through can save the call. Pure 404 on a non-
  // model resource is rare here, treat all 404 as chainable.
  return /\b(404|429|401|403|5\d\d)\b|quota|rate[_ ]?limit|timeout|ECONN|ETIMED|network|socket|does not exist|not found/i.test(msg);
}

// ── Factory ──

import type { KernelConfig } from "../config.js";

/**
 * Materialize one chain entry (provider slug or alias + model) into a link.
 * Returns null when the provider cannot be used — no key, or a local server
 * nobody connected — so a dead link never enters the chain.
 */
function materializeLink(kernelProvider: string, model: string): LlmConfig | null {
  const entry = getCatalogEntry(kernelProvider);
  if (!entry) return null;
  const cfg = getProviderConfig(entry.slug);
  const chosen = model || cfg.model;

  switch (entry.kind) {
    case "claude-code":
      // Not an HTTP endpoint: shaped as `anthropic` so chatOnce enters the
      // Anthropic branch, where the SDK routing takes over.
      if (!getClaudeCodeSdk()) return null;
      return { provider: "anthropic", slug: "claude-code", apiKey: "", defaultModel: chosen || "sonnet" };
    case "anthropic": {
      // A logged-in CLI can carry a claude link without an API key.
      if (!cfg.apiKey && !getClaudeCodeSdk()) return null;
      return { provider: "anthropic", slug: "claude", apiKey: cfg.apiKey, defaultModel: chosen };
    }
    case "lmstudio":
      if (!isConnected(entry.slug) || !cfg.baseUrl) return null;
      return { provider: "custom", slug: "lmstudio", apiKey: "lm-studio", baseUrl: chatCompletionsUrl(cfg.baseUrl), defaultModel: chosen };
    default: {
      if (entry.needsKey ? !cfg.apiKey : !isConnected(entry.slug)) return null;
      return {
        provider: entry.slug === "openai" ? "openai" : "custom",
        slug: entry.slug,
        apiKey: cfg.apiKey || "local",
        baseUrl: chatCompletionsUrl(cfg.baseUrl),
        defaultModel: chosen,
      };
    }
  }
}

/**
 * Primary + fallbacks for the global client.
 *
 *   1. `agents.defaultModelChain`, exactly as configured.
 *   2. If that yields nothing: `chat.defaultProvider` when set, then every
 *      connected provider in the catalog's fallback order.
 *   3. Otherwise an empty shell, so boot succeeds and the first call fails
 *      with a clean "no key" error.
 */
export function buildLlmConfig(config: KernelConfig): LlmConfig {
  const materialized: LlmConfig[] = [];
  for (const e of config.agents?.defaultModelChain ?? []) {
    const link = materializeLink(e.provider, e.model);
    if (link) materialized.push(link);
  }

  if (materialized.length === 0) {
    const legacy = config.chat?.defaultProvider;
    if (legacy) {
      const link = materializeLink(legacy, config.chat.defaultModel ?? "");
      if (link) materialized.push(link);
    }
    for (const slug of fallbackOrder()) {
      if (!isConnected(slug) || materialized.some((l) => l.slug === slug)) continue;
      const link = materializeLink(slug, "");
      if (link) materialized.push(link);
    }
  }

  if (materialized.length === 0) {
    return { provider: "openai", apiKey: "", defaultModel: "" };
  }
  const [primary, ...fallbackChain] = materialized;
  return { ...primary, fallbackChain };
}

/**
 * A client pinned to ONE provider+model, with no fallback.
 *
 * Needed whenever you must measure or address a specific model rather than
 * "whatever the chain picks". `chat({ model })` alone only renames the model
 * on the current primary. Returns null when the provider isn't usable.
 */
export function createPinnedLlmClient(
  provider: string,
  model: string,
  _config: KernelConfig,
): LlmClient | null {
  const link = materializeLink(provider, model);
  if (!link) return null;
  return new LlmClient({ ...link, fallbackChain: [], maxRetries: 0 });
}

/**
 * A client over an explicit, ordered list of (provider, model) links — the
 * first usable one is the primary, the rest its fallbacks. Links whose
 * provider cannot be used right now are skipped, exactly as in the global
 * chain. Returns null when none is usable.
 *
 * This is how "the cheapest model" runs: ModelPriceStore orders the links by
 * price and this keeps everything else the driver does — retries, the 429
 * limiter, health ordering, the call log.
 */
export function createChainLlmClient(links: Array<{ provider: string; model: string }>): LlmClient | null {
  const materialized = links
    .map((l) => materializeLink(l.provider, l.model))
    .filter((l): l is LlmConfig => l !== null);
  if (materialized.length === 0) return null;
  const [primary, ...fallbackChain] = materialized;
  return new LlmClient({ ...primary, fallbackChain });
}

/** Create LLM client from kernel config, wired up with primary + fallback chain. */
export function createLlmClient(config: KernelConfig): LlmClient {
  return new LlmClient(buildLlmConfig(config));
}

/** Rebuild the global singleton's config (hot-reload on /api/config/ai POSTs). */
export function reloadLlmClient(config: KernelConfig): void {
  const client = (globalThis as { __llm?: LlmClient }).__llm;
  if (!client) return;
  client.reload(buildLlmConfig(config));
}

/** Get the global LLM client singleton (set during bootstrap) */
export function llm(): LlmClient {
  const client = (globalThis as any).__llm as LlmClient | undefined;
  if (!client) throw new Error("LLM client not initialized — bootstrap() not called yet");
  return client;
}

