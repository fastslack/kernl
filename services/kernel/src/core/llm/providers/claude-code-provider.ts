/**
 * Built-in LLM provider — Claude Code (Anthropic Agent SDK).
 *
 * Unlike `claude-provider.ts` it makes NO direct HTTP call to the API. It spawns
 * binario `claude` (Claude Code CLI) via `@anthropic-ai/claude-agent-sdk` y
 * uses the OAuth token stored in `~/.claude.json` — the Max/Pro subscription
 * subscription. It isn't billed per token while the subscription covers usage.
 *
 * Capabilities distintivas vs el provider API:
 *   - skills    — scripts por task en ~/.claude/skills/
 *   - plugins   — bundles (skills + agents + commands) de marketplaces
 *   - mcpServers — MCPs per-run
 *   - built-in tools del CLI (Bash/Read/Edit/Grep/Glob/Task/WebFetch/WebSearch)
 *
 * Wrapper alrededor de `ChatClaudeCodeProvider` en `chat/claude-code-provider.ts`.
 */

import { ChatClaudeCodeProvider } from "../claude-code-adapter.js";
import { hasClaudeCodeCredential } from "../claude-code-transition.js";
import { claudeConfigDir } from "../claude-code-auth.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  LlmProvider,
  LlmProviderCapabilities,
  LlmProviderStatus,
  ChatMessage,
  ChatCompletionOptions,
  ChatCompletionResult,
  ConfigField,
} from "../provider.js";

const ANTHROPIC_API_VERSION = "2023-06-01";

/** Aliases the CLI resolves to the newest model of each family. Offered first
 *  so "always current" is the easy choice rather than a pinned id that ages. */
const MODEL_ALIASES = ["opus", "sonnet", "haiku"];

/** Only for when the catalogue cannot be reached — never the source of truth.
 *  Being a hardcoded list is exactly what made the picker go stale. */
const FALLBACK_MODELS = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-4-7",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
];

/** How long a fetched model list is trusted before asking again. */
const MODELS_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * The access token of the session the dashboard sign-in created (the CLI
 * keeps it in LifeKernl's config dir), while it is still valid. Without this the
 * catalogue was only asked when someone had pasted a setup-token, so every
 * browser sign-in saw the hardcoded floor — no Opus 5.5, no Sonnet 5.5.
 */
export function sessionAccessToken(dir: string = claudeConfigDir(), now: number = Date.now()): string {
  try {
    const raw = JSON.parse(readFileSync(join(dir, ".credentials.json"), "utf-8")) as {
      claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown };
    };
    const o = raw.claudeAiOauth;
    if (!o || typeof o.accessToken !== "string" || !o.accessToken) return "";
    if (typeof o.expiresAt === "number" && o.expiresAt < now + 60_000) return "";
    return o.accessToken;
  } catch {
    return "";
  }
}

/**
 * The models the CLI itself offers this account, from the catalogue it caches
 * under its config dir (`cache/model-catalog/<org>-<surface>.json`, refreshed
 * by the CLI on every run). On macOS the CLI keeps its OAuth token in the
 * Keychain, not in `.credentials.json`, so `sessionAccessToken` finds nothing
 * there and the public models endpoint is never asked: this file is how a
 * desktop sign-in still learns about a model released after LifeKernl was built.
 *
 * The newest file wins. Main-section models come before the overflow ones, as
 * the CLI orders them. Any surprise in the format answers empty, never throws.
 */
export function cliCatalogModels(dir: string = claudeConfigDir()): { ids: string[]; fetchedAt: number } {
  const folder = join(dir, "cache", "model-catalog");
  let best: { ids: string[]; fetchedAt: number } = { ids: [], fetchedAt: 0 };
  let names: string[];
  try { names = readdirSync(folder).filter((n) => n.endsWith(".json")); } catch { return best; }
  for (const name of names) {
    try {
      const raw = JSON.parse(readFileSync(join(folder, name), "utf-8")) as {
        fetchedAt?: unknown;
        catalog?: { config?: { models?: Array<{ id?: unknown; section?: unknown }> } };
      };
      const models = raw.catalog?.config?.models;
      if (!Array.isArray(models)) continue;
      const fetchedAt = typeof raw.fetchedAt === "number" ? raw.fetchedAt : 0;
      if (fetchedAt < best.fetchedAt) continue;
      const main = models.filter((m) => m.section !== "overflow");
      const rest = models.filter((m) => m.section === "overflow");
      const ids = [...main, ...rest].map((m) => m.id).filter((id): id is string => typeof id === "string" && /^claude-/.test(id));
      if (ids.length > 0) best = { ids: [...new Set(ids)], fetchedAt };
    } catch { /* a half-written or foreign file: skip it */ }
  }
  return best;
}

/** Where the last model list came from, for the settings screen. */
export type ModelsSource = "api" | "cli-catalog" | "fallback";

const CAPS: LlmProviderCapabilities = {
  tools: false,         // tool-calling is handled inside the SDK, not exposed to the caller
  streaming: false,
  thinking: true,
  vision: true,
  pdf: true,
  video: false,
  promptCaching: true,
  contextWindow: 200_000,
};

class ClaudeCodeProviderImpl implements LlmProvider {
  readonly slug = "claude-code";
  readonly name = "Claude Code (SDK)";
  readonly capabilities = CAPS;

  private impl: ChatClaudeCodeProvider | null = null;
  private defaultModel = "sonnet";
  private lastError?: string;
  private lastModel?: string;
  private oauthToken = "";
  private cachedModels: string[] | null = null;
  private cachedAt = 0;
  /** Where `listModels()` got its last answer. */
  modelsSource: ModelsSource = "fallback";

  configure(config: Record<string, unknown>): void {
    if (typeof config.defaultModel === "string" && config.defaultModel) {
      this.defaultModel = config.defaultModel;
    }
    // Needed to ask the API which models this account can actually use.
    if (typeof config.oauthToken === "string" && config.oauthToken) {
      this.oauthToken = config.oauthToken;
      this.cachedModels = null;
    }
  }

  async start(): Promise<void> {
    this.impl = new ChatClaudeCodeProvider(this.defaultModel);
    // Deliberately not seeding `lastError` with an unreadiness message.
    // `syncProvidersToKernelConfig` mirrors the stored oauthToken into
    // CLAUDE_CODE_OAUTH_TOKEN *after* providers start, so a message computed
    // here says "not signed in" about an account that is about to load — and
    // then survives as a stale string under a status that reads ready.
    // `describeUnreadiness()` answers live instead; `lastError` is only for
    // failures observed while actually calling the provider.
  }

  async stop(): Promise<void> {
    this.impl = null;
  }

  /**
   * Installed AND signed in.
   *
   * The binary alone used to be enough, and the Agent SDK bundles that binary,
   * so this returned true on every install ever made — including ones with no
   * account at all. Settings showed a green provider, the chain picked it as
   * the primary link, and every call failed with "Not logged in". Presence of a
   * credential is the honest floor; whether it still works is what the
   * readiness probe answers.
   */
  isReady(): boolean {
    if (!this.impl?.available()) return false;
    return hasClaudeCodeCredential();
  }

  private describeUnreadiness(): string | undefined {
    if (!this.impl?.available()) return "Claude Code CLI not found.";
    if (!hasClaudeCodeCredential()) return "Claude Code has no session yet. Settings → AI shows how to sign in.";
    return undefined;
  }

  getStatus(): LlmProviderStatus {
    // Computed per call, not read from `start()`. Signing in is exactly the
    // event that changes this answer, and it happens long after start — a
    // cached string would keep telling the operator to log in after they had.
    return {
      slug: this.slug,
      name: this.name,
      ready: this.isReady(),
      capabilities: this.capabilities,
      lastModel: this.lastModel,
      error: this.describeUnreadiness() ?? this.lastError,
    };
  }

  getConfigSchema(): ConfigField[] {
    return [
      { key: "defaultModel", label: "Default model", type: "text", required: false, placeholder: "sonnet" },
    ];
  }

  /** Models the Claude Agent SDK can target via the CLI. Curated — the SDK
   *  doesn't expose a remote /models endpoint; the list mirrors what `claude`
   *  accepts as `--model`. */
  /**
   * What this account can actually run.
   *
   * This was a literal array of five ids, so the picker was frozen at whatever
   * shipped with the release and every model published afterwards was
   * unreachable — the field renders as a `<select>`, so there was no way to
   * type one either. On this account the real catalogue is eleven, including
   * Opus 5, Sonnet 5 and Opus 4.8, none of which were listed.
   *
   * The CLI has no command that enumerates models, but the subscription's
   * OAuth token authenticates against the public models endpoint (verified:
   * `authorization: Bearer <token>` works, `x-api-key` does not), so ask there.
   *
   * The aliases lead. The CLI resolves them to the newest model of each family
   * — "Provide an alias for the latest model (e.g. 'sonnet' or 'opus')" — so a
   * chain pinned to `opus` keeps working across releases without anyone
   * editing a setting. Both forms verified end to end through the SDK.
   */
  /** Forget the cached list: the next `listModels()` asks again. */
  refreshModels(): void {
    this.cachedModels = null;
    this.cachedAt = 0;
  }

  async listModels(): Promise<string[]> {
    if (this.cachedModels && Date.now() - this.cachedAt < MODELS_TTL_MS) return this.cachedModels;

    const token = this.oauthToken || sessionAccessToken();
    if (token) {
      try {
        const res = await fetch("https://api.anthropic.com/v1/models?limit=100", {
          headers: {
            authorization: `Bearer ${token}`,
            "anthropic-version": ANTHROPIC_API_VERSION,
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          const body = (await res.json()) as { data?: Array<{ id?: string }> };
          const ids = (body.data ?? []).map((m) => m.id).filter((id): id is string => !!id);
          if (ids.length > 0) {
            this.cachedModels = [...MODEL_ALIASES, ...ids];
            this.cachedAt = Date.now();
            this.modelsSource = "api";
            return this.cachedModels;
          }
        }
      } catch {
        // Offline, rate-limited, or the token lost its grant. The CLI's own
        // catalogue, then the floor, still let the operator pick something.
      }
    }
    // Not cached: the CLI rewrites the file on its own schedule and reading
    // it is cheap, so every call sees what the CLI saw last.
    const cli = cliCatalogModels();
    if (cli.ids.length > 0) {
      this.modelsSource = "cli-catalog";
      return [...MODEL_ALIASES, ...cli.ids];
    }
    // A list fetched earlier beats the floor; neither is cached, so a later
    // call (token refreshed by the CLI) asks again.
    if (this.cachedModels) return this.cachedModels;
    this.modelsSource = "fallback";
    return [...MODEL_ALIASES, ...FALLBACK_MODELS];
  }

  async chatCompletion(
    messages: ChatMessage[],
    opts?: ChatCompletionOptions,
  ): Promise<ChatCompletionResult> {
    if (!this.impl) throw new Error("Claude Code provider not started");
    const result = await this.impl.chatCompletion(
      messages as unknown as Parameters<ChatClaudeCodeProvider["chatCompletion"]>[0],
      opts as unknown as Parameters<ChatClaudeCodeProvider["chatCompletion"]>[1],
    );
    this.lastModel = result.model;
    return {
      content: result.content,
      model: result.model,
      stop_reason: result.stop_reason,
      usage: {
        input_tokens: result.input_tokens ?? 0,
        output_tokens: result.output_tokens ?? result.tokens_used,
      },
    };
  }
}

export const createClaudeCodeProvider = (): LlmProvider => new ClaudeCodeProviderImpl();
