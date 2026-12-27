import dotenv from "dotenv";
import { resolve } from "node:path";
import type { ChannelConfig } from "../channels/types.js";
import type { VoiceSettings } from "../voice/types.js";
import { voiceSettingsFromEnv } from "../voice/settings.js";

import { mirrorBrandEnv } from "../sdk/brand-env.js";
import { toKernelLanguage, type KernelLanguage } from "../sdk/lang.js";
export type { KernelLanguage };

export interface KernelConfig {
  sqlite: { path: string };
  neo4j: { uri: string; user: string; password: string };
  logLevel: string;
  timezone: string;
  /** BROWSERLESS_URL — headless-render endpoint used by SPA-heavy job-board
   *  scrapers. Default `http://host.docker.internal:3333`. */
  browserlessUrl: string;
  /** System default language (agent prompts, messages, dashboard). Default "en". */
  language: KernelLanguage;
  mattermost: {
    webhookUrl: string | null;
    channelId?: string;
    username: string;
    iconUrl?: string;
  };
  reminders: {
    pollIntervalMs: number;
  };
  dashboard: {
    enabled: boolean;
    port: number;
    /** Host the HTTP server binds to. Default `0.0.0.0` (LAN-reachable);
     *  set `127.0.0.1` to restrict the dashboard + /api/* to localhost. */
    bind: string;
    refreshIntervalMs: number;
  };
  google: {
    clientId: string;
    clientSecret: string;
    callbackPort: number;
  };
  issues: {
    syncIntervalMs: number;
  };
  life: {
    lat: number;
    lon: number;
    city: string;
    timezone: string;
    currencies: string;
    clocks: string[];
    waterGoal: number;
  };
  resend: {
    apiKey: string;
  };
  mcp: {
    transport: "stdio" | "http" | "both";
  };
  webIntel: {
    pollIntervalMs: number;
    defaultLlm: string;
    braveApiKey: string;
    googleCseKey: string;
    googleCseCx: string;
    searxngBaseUrl: string;
  };
  chat: {
    defaultProvider: string;
    defaultModel: string;
    /**
     * The model last picked in a chat (CHAT_PREFERRED_*). New chats that do
     * not name a model start on it. Chat only: unlike CHAT_DEFAULT_*, the LLM
     * driver never reads these, so a pick in the chat does not move every
     * other LLM call in the kernel.
     */
    preferredProvider: string;
    preferredModel: string;
    extractionModel: string;
    /** CHAT_TITLE_MODEL — model that names conversations; empty = default chain. */
    titleModel: string;
    contextBudget: number;
    maxEpisodeMessages: number;
    decayIntervalMs: number;
    patternDetectionIntervalMs: number;
    systemPrompt: string;
  };
  agents: {
    pollIntervalMs: number;
    maxConcurrentRuns: number;
    /** KERNEL_AGENT_MIN_SCHEDULE_SECONDS — scheduler floor: minimum seconds
     *  between automatic runs. Sanitized (>= 1). Default 300. */
    minScheduleSeconds: number;
    /** DASHBOARD_PORT the kernel's own HTTP API listens on *inside the
     *  container*. Job-scraper dispatchers POST back to /api/agents/run over
     *  loopback at this port. Reads DASHBOARD_PORT but defaults to 3087 (the
     *  in-container listen port) — deliberately distinct from `dashboard.port`
     *  (host-facing, default 3086). */
    internalApiPort: number;
    defaultProvider: string;
    defaultModel: string;
    /**
     * Global model fallback chain. Applied as the tail of every agent's
     * effective chain — agents that set their own chain still win, but
     * any agent without a full custom 3-slot chain falls through to these.
     */
    defaultModelChain: Array<{ provider: string; model: string }>;
    evalProvider: string;
    evalModel: string;
    learningCleanupIntervalMs: number;
    learningMinConfidence: number;
    /** Max recursion depth for kernel_agents_invoke chains. */
    maxInvokeDepth: number;
    /**
     * Circuit breaker: consecutive failed runs before an agent is auto-paused
     * (`active = 0`) and the top agent is alerted. Any successful run resets
     * the counter. 0 disables auto-pausing entirely.
     */
    autoPauseThreshold: number;
    /** Hard timeout (ms) on a single kernel_agents_invoke await. */
    invokeTimeoutMs: number;
    /**
     * Inbox-wake: when an agent receives a post_to_colleague while idle,
     * wake it with a run if its `wake_on_inbox` flag is set. Quiet window
     * (in ms) — skip wake-up if a schedule fires within this horizon.
     */
    inboxWakeQuietMs: number;
    /**
     * Conversation subscription engine: per-agent cooldown between
     * automatic responder runs on the same conversation.
     */
    subscriptionCooldownMs: number;
    /**
     * Semantic ranking — when ON, the executor uses cosine-over-embeddings
     * (with a lexical fallback for rows whose embedding is NULL) to pick
     * which memories / learnings / past runs to inject into the system
     * prompt. Defaults to OFF for safe rollback. Requires the embeddings
     * client to be reachable (LMStudio or local MiniLM fallback).
     */
    useSemanticRanking: boolean;
    /** Hybrid scorer weight on cosine (1 - this) goes to lexical overlap. */
    semanticRankingCosineWeight: number;
    /** Items below this hybrid score are deprioritised; tuned in scripts/demo-embedding-ranking.ts. */
    semanticRankingMinScore: number;
    /**
     * Shared experience graph — inject other agents' learnings that fit the
     * goal (modules/agents/services/experience-graph.ts). Needs a graph
     * driver; without one it does nothing. ON by default, AGENTS_SHARED_LEARNINGS=0 turns it off.
     */
    sharedLearnings?: boolean;
    /**
     * Earlier attempts — put in the prompt what the office already tried on
     * the issue the goal names (experience graph). ON unless set to false.
     */
    earlierAttempts?: boolean;
  };
  telegram: {
    enabled: boolean;
    botToken: string;
    allowedUserIds: number[];
    defaultChatId: number | null;
  };
  proactive: {
    enabled: boolean;
    morningTime: string;    // "HH:MM" format
    eveningTime: string;    // "HH:MM" format
  };
  // Multi-channel support
  channels: ChannelConfig;
  // Voice (STT/TTS) — read live by src/voice; Settings → AI → Voice.
  voice: VoiceSettings;
  // PII (Personal Data) protection
  pii: {
    enabled: boolean;
    redactEmails: boolean;
    redactPhones: boolean;
    redactCreditCards: boolean;
    redactIbans: boolean;
    redactNames: boolean;
    warnOnSend: boolean;      // Show warning in UI before sending
    placeholder: string;
    /**
     * Agent runs swap personal data for reversible markers ([EMAIL_1]…):
     * the model sees markers only, tools get the real values back.
     */
    markers?: boolean;
  };
  // Interactive Brokers (IB Gateway REST API)
  ibkr: {
    gatewayUrl: string;
    accountId: string;
    enabled: boolean;
  };
  // Saxo Bank (OpenAPI + Certificate-Based Auth)
  saxo: {
    baseUrl: string;
    appKey: string;
    appSecret: string;
    certPath: string;
    certKeyPath: string;
    enabled: boolean;
  };
  // Encryption for API keys and secrets
  encryption: {
    key: string;  // 32-byte hex string (64 chars)
  };
  // API authentication
  auth: {
    token: string;  // KERNEL_AUTH_TOKEN — if empty, auth disabled
  };
  // Claude Code CLI provider — subprocess + MCP-bridge wiring for the
  // `claude_code` chat/agent executor. This is the canonical typed home for
  // the env vars the provider reads; the provider falls back to these same
  // env vars when constructed without injected config (config-less sites).
  claudeCode: {
    /** KERNEL_MCP_URL — HTTP MCP endpoint used when transport = "http". */
    mcpUrl: string;
    /** KERNEL_MCP_BRIDGE — path to the stdio bridge script. Empty → derive
     *  from process.cwd() at spawn time (preserves the legacy default). */
    mcpBridgePath: string;
    /** KERNEL_MCP_TRANSPORT — "stdio" (default) or "http". Lower-cased. */
    mcpTransport: string;
    /** CLAUDE_CODE_PATH — explicit path to the `claude` binary. Empty →
     *  auto-discover (which/PATH/known locations). */
    cliPath: string;
    /** CLAUDE_CODE_DEFAULT_MODEL — the model chosen for this provider in
     *  Settings, mirrored out of the registry. Empty → the kernel-wide
     *  default. */
    model: string;
  };
  // CORS configuration
  cors: {
    allowedOrigins: string[];  // CORS_ALLOWED_ORIGINS (comma-separated) — empty = allow all
  };
  // mtwRequest bridge (Unix socket for Rust transport layer)
  bridge: {
    enabled: boolean;
    socketPath: string;
  };
  // Rust bridge (delegate heavy compute to Rust mtwRequest runtime)
  rustBridge: {
    enabled: boolean;
    socketPath: string;
  };
  // Embeddings — generic vector encoder used by graph-intel, cinema, and
  // any future module that needs semantic search. Default: the in-process
  // multilingual model (core/embeddings/local.ts), GPU when faster, else CPU.
  embeddings: {
    /** "local" (default, in-process), "auto" (/models chain → local), "lmstudio" (LM Studio only, fail loud). */
    provider: "auto" | "lmstudio" | "local";
    /** OpenAI-compatible base URL (must include /v1). */
    baseUrl: string;
    /** Model id passed in the `model` field. */
    model: string;
    /** Vector dimension — must match the model. Used to size the Neo4j vector index. */
    dim: number;
  };
  // Filesystem Commander (dual-pane file manager extension)
  fsCommander: {
    /** Paths below which local browsing is allowed. Default: [$HOME]. */
    allowedRoots: string[];
    /** Max bytes returned by /api/fs/preview for text/hex. Default 2 MiB. */
    maxPreviewBytes: number;
    /** Max bytes an editor read accepts. Larger → 413. Default 4 MiB. */
    maxEditorBytes: number;
    /** Hex string (64 chars = 32 bytes) used to derive the AES-GCM key that
     *  wraps remote credentials. Empty → remote providers disabled. */
    encryptionKey: string;
  };
  // LifeKernl store (paid extensions) — auto-update cron
  store: {
    /** KERNEL_STORE_AUTO_UPDATE — run the `store:auto-update` builtin cron
     *  that upgrades already-installed, licensed extensions in place.
     *  Free users (no license) are a no-op regardless. Default true. */
    autoUpdate: boolean;
  };
}

function parseMcpTransport(value?: string): "stdio" | "http" | "both" {
  if (value === "stdio" || value === "http" || value === "both") return value;
  return "both";
}

/**
 * A bridge switch: "true"/"false" (also 1/0, yes/no, on/off) decide; unset
 * means on, except for a stdio-only kernel.
 */
export function bridgeFlag(value: string | undefined, mcpTransport: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes" || v === "on") return true;
  if (v === "false" || v === "0" || v === "no" || v === "off") return false;
  return parseMcpTransport(mcpTransport) !== "stdio";
}

function parseLanguage(value?: string): KernelLanguage {
  return toKernelLanguage(value, "en");
}

/**
 * Parse a JSON-encoded model chain (from env or DB). Tolerant: returns an
 * empty array on any error so boot never crashes because of a typo.
 */
function parseModelChain(raw: string | undefined): Array<{ provider: string; model: string }> {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e) => e && typeof e === "object")
      .map((e) => ({
        provider: String((e as Record<string, unknown>).provider ?? ""),
        model: String((e as Record<string, unknown>).model ?? ""),
      }))
      .filter((e) => e.provider || e.model);
  } catch {
    return [];
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

/**
 * H7 fail-closed bind resolution. An empty auth token disables authentication
 * (dev mode), so the kernel must NEVER expose its tool surface — both `/api/*`
 * and `/mcp` are served by the single HTTP listener — on a non-loopback
 * interface. When no token is configured, force the bind host to loopback so a
 * fresh `docker compose up` (no `KERNEL_AUTH_TOKEN`) is reachable only from
 * localhost. Setting a token re-enables non-loopback binding, with auth
 * enforced on every request.
 */
/**
 * Container escape hatch: inside the zero-config eval stack the kernel's port
 * is NOT published to the host — nginx (published on host loopback only) is
 * the sole perimeter — but nginx lives in a sibling container, so a loopback
 * bind makes every proxied request fail with 502. When the operator has
 * EXPLICITLY set both `KERNEL_ALLOW_UNAUTH=1` and a non-loopback
 * `KERNEL_DASHBOARD_BIND`, honor the bind: two deliberate switches, both
 * already surfaced as SECURITY warnings at boot. A bare `KERNEL_ALLOW_UNAUTH`
 * without an explicit bind still forces loopback, so host dev runs stay safe.
 */
export function resolveSecureBind(
  configuredBind: string,
  authToken: string,
  opts?: { allowUnauth?: boolean; bindIsExplicit?: boolean },
): string {
  const hasToken = authToken.trim() !== "";
  const explicitUnauthBind = opts?.allowUnauth === true && opts?.bindIsExplicit === true;
  if (!hasToken && !explicitUnauthBind && !LOOPBACK_HOSTS.has(configuredBind)) {
    return "127.0.0.1";
  }
  return configuredBind;
}

/**
 * TIMEZONE when set, else the host's zone: on a Mac that is the user's own,
 * in a container it is UTC. It used to be UTC whenever TIMEZONE was unset.
 */
export function defaultTimezone(): string {
  return process.env.TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/**
 * The embeddings settings from the environment. Called again once the stored
 * settings are restored (bootstrap/stored-settings.ts): a provider picked in
 * Settings → AI lives in app_settings, which opens after loadConfig runs.
 */
export function embeddingsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): KernelConfig["embeddings"] {
  const v = (env.EMBEDDINGS_PROVIDER ?? "local").trim().toLowerCase();
  return {
    provider: v === "lmstudio" || v === "auto" ? v : "local",
    baseUrl: env.EMBEDDINGS_BASE_URL ?? "http://127.0.0.1:1234/v1",
    model: env.EMBEDDINGS_MODEL ?? "text-embedding-bge-m3",
    dim: parseInt(env.EMBEDDINGS_DIM ?? "1024", 10),
  };
}

export function loadConfig(): KernelConfig {
  dotenv.config();
  mirrorBrandEnv(); // again: the .env in the working directory may name some

  return {
    sqlite: {
      path: process.env.SQLITE_PATH ?? resolve("data", "kernel.db"),
    },
    neo4j: {
      // Empty unless set: the graph is built in (Relate). Neo4j is optional
      // and only dialled when NEO4J_URI points at one.
      uri: process.env.NEO4J_URI?.trim() ?? "",
      user: process.env.NEO4J_USER ?? "neo4j",
      password: process.env.NEO4J_PASSWORD ?? "",
    },
    logLevel: process.env.LOG_LEVEL ?? "info",
    timezone: defaultTimezone(),
    browserlessUrl: process.env.BROWSERLESS_URL ?? "http://host.docker.internal:3333",
    language: parseLanguage(process.env.KERNEL_DEFAULT_LANGUAGE),
    mattermost: {
      webhookUrl: process.env.MATTERMOST_WEBHOOK_URL ?? null,
      channelId: process.env.MATTERMOST_CHANNEL_ID || undefined,
      username: process.env.MATTERMOST_USERNAME ?? "LifeKernl",
      iconUrl: process.env.MATTERMOST_ICON_URL || undefined,
    },
    reminders: {
      pollIntervalMs: parseInt(process.env.REMINDER_POLL_INTERVAL_MS ?? "30000", 10),
    },
    dashboard: {
      enabled: (process.env.DASHBOARD_ENABLED ?? "true") === "true",
      port: parseInt(process.env.DASHBOARD_PORT ?? "3086", 10),
      // The operator's bind, verbatim. The fail-closed downgrade belongs at the
      // bind site (KernelHttpServer), not here: bootstrap generates an auth
      // token AFTER loadConfig runs, so deciding now would judge an empty token
      // and permanently rewrite an explicit 0.0.0.0 to loopback — leaving an
      // authenticated kernel unreachable from the nginx sibling container.
      bind: process.env.KERNEL_DASHBOARD_BIND ?? "0.0.0.0",
      refreshIntervalMs: parseInt(process.env.DASHBOARD_REFRESH_MS ?? "30000", 10),
    },
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      callbackPort: parseInt(process.env.GOOGLE_CALLBACK_PORT ?? "8787", 10),
    },
    issues: {
      syncIntervalMs: parseInt(process.env.ISSUES_SYNC_INTERVAL_MS ?? "900000", 10),
    },
    life: {
      // Defaults are neutral placeholders — override via env vars to match
      // your actual location. Lat/lon below = Greenwich Observatory.
      lat: parseFloat(process.env.LIFE_LAT ?? "51.4769"),
      lon: parseFloat(process.env.LIFE_LON ?? "0.0005"),
      city: process.env.LIFE_CITY ?? "Greenwich",
      timezone: defaultTimezone(),
      currencies: process.env.LIFE_CURRENCIES ?? "USD,EUR",
      clocks: (process.env.LIFE_CLOCKS ?? "America/New_York,Europe/London,Asia/Tokyo").split(","),
      waterGoal: parseInt(process.env.LIFE_WATER_GOAL ?? "8", 10),
    },
    resend: {
      apiKey: process.env.RESEND_API_KEY ?? "",
    },
    mcp: {
      transport: parseMcpTransport(process.env.MCP_TRANSPORT),
    },
    webIntel: {
      pollIntervalMs: parseInt(process.env.WEBINTEL_POLL_INTERVAL_MS ?? "60000", 10),
      defaultLlm: process.env.WEBINTEL_DEFAULT_LLM ?? "claude",
      // Provider credentials live in the encrypted provider registry — read
      // them through getProviderConfig() (core) or the SDK facade of the
      // same name (extensions), never from this config object.
      braveApiKey: process.env.BRAVE_API_KEY ?? "",
      googleCseKey: process.env.GOOGLE_CSE_KEY ?? "",
      googleCseCx: process.env.GOOGLE_CSE_CX ?? "",
      searxngBaseUrl: process.env.SEARXNG_BASE_URL ?? "",
    },
    chat: {
      defaultProvider: process.env.CHAT_DEFAULT_PROVIDER ?? "",
      defaultModel: process.env.CHAT_DEFAULT_MODEL ?? "",
      preferredProvider: process.env.CHAT_PREFERRED_PROVIDER ?? "",
      preferredModel: process.env.CHAT_PREFERRED_MODEL ?? "",
      extractionModel: process.env.CHAT_EXTRACTION_MODEL ?? "",
      titleModel: process.env.CHAT_TITLE_MODEL ?? "",
      contextBudget: parseInt(process.env.CHAT_CONTEXT_BUDGET ?? "2000", 10),
      maxEpisodeMessages: parseInt(process.env.CHAT_MAX_EPISODE_MESSAGES ?? "100", 10),
      decayIntervalMs: parseInt(process.env.CHAT_DECAY_INTERVAL_MS ?? "3600000", 10),
      patternDetectionIntervalMs: parseInt(process.env.CHAT_PATTERN_INTERVAL_MS ?? "86400000", 10),
      systemPrompt: process.env.CHAT_SYSTEM_PROMPT ?? "",
    },
    agents: {
      pollIntervalMs: parseInt(process.env.AGENTS_POLL_INTERVAL_MS ?? "30000", 10),
      maxConcurrentRuns: parseInt(process.env.AGENTS_MAX_CONCURRENT ?? "3", 10),
      minScheduleSeconds: Math.max(1, Number(process.env.KERNEL_AGENT_MIN_SCHEDULE_SECONDS ?? 300)),
      internalApiPort: parseInt(process.env.DASHBOARD_PORT ?? "3087", 10),
      defaultProvider: process.env.AGENTS_DEFAULT_PROVIDER ?? "",
      defaultModel: process.env.AGENTS_DEFAULT_MODEL ?? "",
      defaultModelChain: parseModelChain(process.env.AGENTS_DEFAULT_MODEL_CHAIN),
      evalProvider: process.env.AGENTS_EVAL_PROVIDER ?? "",
      evalModel: process.env.AGENTS_EVAL_MODEL ?? "",
      learningCleanupIntervalMs: parseInt(process.env.AGENTS_LEARNING_CLEANUP_INTERVAL_MS ?? "3600000", 10),
      learningMinConfidence: parseFloat(process.env.AGENTS_LEARNING_MIN_CONFIDENCE ?? "0.15"),
      maxInvokeDepth: parseInt(process.env.AGENTS_MAX_INVOKE_DEPTH ?? "5", 10),
      autoPauseThreshold: parseInt(process.env.AGENTS_AUTO_PAUSE_THRESHOLD ?? "3", 10),
      invokeTimeoutMs: parseInt(process.env.AGENTS_INVOKE_TIMEOUT_MS ?? "300000", 10),
      inboxWakeQuietMs: parseInt(process.env.AGENTS_INBOX_WAKE_QUIET_MS ?? "300000", 10),
      subscriptionCooldownMs: parseInt(process.env.AGENTS_SUBSCRIPTION_COOLDOWN_MS ?? "60000", 10),
      useSemanticRanking: process.env.AGENTS_SEMANTIC_RANKING === "1",
      semanticRankingCosineWeight: parseFloat(process.env.AGENTS_SEMANTIC_COSINE_WEIGHT ?? "0.7"),
      semanticRankingMinScore: parseFloat(process.env.AGENTS_SEMANTIC_MIN_SCORE ?? "0.30"),
      sharedLearnings: process.env.AGENTS_SHARED_LEARNINGS !== "0",
    },
    telegram: {
      enabled: process.env.TELEGRAM_ENABLED === "true",
      botToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
      allowedUserIds: (process.env.TELEGRAM_ALLOWED_USERS ?? "")
        .split(",")
        .filter(Boolean)
        .map((id) => parseInt(id.trim(), 10)),
      defaultChatId: process.env.TELEGRAM_DEFAULT_CHAT
        ? parseInt(process.env.TELEGRAM_DEFAULT_CHAT, 10)
        : null,
    },
    proactive: {
      enabled: process.env.PROACTIVE_ENABLED !== "false", // Default true
      morningTime: process.env.PROACTIVE_MORNING_TIME ?? "07:00",
      eveningTime: process.env.PROACTIVE_EVENING_TIME ?? "21:00",
    },
    channels: {
      whatsapp: {
        enabled: process.env.WHATSAPP_ENABLED === "true",
        authPath: process.env.WHATSAPP_AUTH_PATH ?? resolve("data", "whatsapp-auth"),
        allowedNumbers: (process.env.WHATSAPP_ALLOWED_NUMBERS ?? "")
          .split(",")
          .filter(Boolean),
        defaultChat: process.env.WHATSAPP_DEFAULT_CHAT || undefined,
      },
      slack: {
        enabled: process.env.SLACK_ENABLED === "true",
        botToken: process.env.SLACK_BOT_TOKEN ?? "",
        appToken: process.env.SLACK_APP_TOKEN ?? "",
        signingSecret: process.env.SLACK_SIGNING_SECRET || undefined,
        allowedUsers: (process.env.SLACK_ALLOWED_USERS ?? "")
          .split(",")
          .filter(Boolean),
        allowedChannels: (process.env.SLACK_ALLOWED_CHANNELS ?? "")
          .split(",")
          .filter(Boolean),
        defaultChannel: process.env.SLACK_DEFAULT_CHANNEL || undefined,
      },
      discord: {
        enabled: process.env.DISCORD_ENABLED === "true",
        botToken: process.env.DISCORD_BOT_TOKEN ?? "",
        allowedUsers: (process.env.DISCORD_ALLOWED_USERS ?? "")
          .split(",")
          .filter(Boolean),
        allowedGuilds: (process.env.DISCORD_ALLOWED_GUILDS ?? "")
          .split(",")
          .filter(Boolean),
        allowedChannels: (process.env.DISCORD_ALLOWED_CHANNELS ?? "")
          .split(",")
          .filter(Boolean),
        defaultChannel: process.env.DISCORD_DEFAULT_CHANNEL || undefined,
      },
      webchat: {
        enabled: process.env.WEBCHAT_ENABLED === "true",
        requireAuth: process.env.WEBCHAT_REQUIRE_AUTH === "true",
        apiKey: process.env.WEBCHAT_API_KEY || undefined,
      },
    },
    voice: voiceSettingsFromEnv(process.env),
    pii: {
      enabled: process.env.PII_FILTER_ENABLED !== "false", // Default: enabled
      redactEmails: process.env.PII_REDACT_EMAILS !== "false",
      redactPhones: process.env.PII_REDACT_PHONES !== "false",
      redactCreditCards: process.env.PII_REDACT_CREDIT_CARDS !== "false",
      redactIbans: process.env.PII_REDACT_IBANS !== "false",
      redactNames: process.env.PII_REDACT_NAMES === "true", // Default: false (opt-in)
      warnOnSend: process.env.PII_WARN_ON_SEND !== "false", // Default: true
      placeholder: process.env.PII_PLACEHOLDER ?? "[REDACTED]",
      markers: process.env.PII_MARKERS === "true", // Default: false (opt-in)
    },
    ibkr: {
      gatewayUrl: process.env.IBKR_GATEWAY_URL ?? "https://localhost:5000",
      accountId: process.env.IBKR_ACCOUNT_ID ?? "",
      enabled: process.env.IBKR_ENABLED === "true",
    },
    saxo: {
      baseUrl: process.env.SAXO_BASE_URL ?? "https://gateway.saxobank.com/sim/openapi",
      appKey: process.env.SAXO_APP_KEY ?? "",
      appSecret: process.env.SAXO_APP_SECRET ?? "",
      certPath: process.env.SAXO_CERT_PATH ?? "",
      certKeyPath: process.env.SAXO_CERT_KEY_PATH ?? "",
      enabled: process.env.SAXO_ENABLED === "true",
    },
    encryption: {
      key: process.env.KERNEL_ENCRYPTION_KEY ?? "",
    },
    auth: {
      token: process.env.KERNEL_AUTH_TOKEN ?? "",
    },
    claudeCode: {
      // Empty = let the adapter decide: the kernel's own port for the URL, and
      // stdio only where a bridge script exists (never on Windows).
      mcpUrl: process.env.KERNEL_MCP_URL ?? "",
      mcpBridgePath: process.env.KERNEL_MCP_BRIDGE ?? "",
      mcpTransport: (process.env.KERNEL_MCP_TRANSPORT ?? "").toLowerCase(),
      cliPath: process.env.CLAUDE_CODE_PATH ?? "",
      model: "",
    },
    cors: {
      allowedOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? "")
        .split(",")
        .map(s => s.trim())
        .filter(Boolean),
    },
    bridge: {
      // mtwRequest is LifeKernl's real-time bus: on unless switched off. A
      // stdio-only kernel (one per Claude session) stays off by default —
      // several of them on one broker would each answer every RPC.
      enabled: bridgeFlag(process.env.BRIDGE_ENABLED, process.env.MCP_TRANSPORT),
      // Windows has no /tmp and no unix sockets where these bridges expect
      // them; named pipes are its equivalent.
      socketPath: process.env.BRIDGE_SOCKET_PATH
        ?? (process.platform === "win32" ? "\\\\.\\pipe\\kernl" : "/tmp/kernl.sock"),
    },
    rustBridge: {
      enabled: bridgeFlag(process.env.RUST_BRIDGE_ENABLED, process.env.MCP_TRANSPORT),
      socketPath: process.env.RUST_BRIDGE_SOCKET
        ?? (process.platform === "win32" ? "\\\\.\\pipe\\mtw-rust" : "/tmp/mtw-rust.sock"),
    },
    embeddings: embeddingsConfigFromEnv(),
    fsCommander: {
      allowedRoots: (process.env.FS_COMMANDER_ALLOWED_ROOTS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      maxPreviewBytes: parseInt(process.env.FS_COMMANDER_MAX_PREVIEW_BYTES ?? "2097152", 10),
      maxEditorBytes: parseInt(process.env.FS_COMMANDER_MAX_EDITOR_BYTES ?? "4194304", 10),
      encryptionKey: process.env.FS_COMMANDER_KEY ?? "",
    },
    store: {
      autoUpdate: process.env.KERNEL_STORE_AUTO_UPDATE !== "false", // Default true
    },
  };
}
