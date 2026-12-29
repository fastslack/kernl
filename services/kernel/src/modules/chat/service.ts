import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import type { SqliteDb } from "../../core/db/sqlite.js";
import type { GraphDriver } from "../../core/db-drivers/graph-driver.js";
import type { EventBus } from "../../core/event-bus.js";
import type { KernelConfig, KernelLanguage } from "../../core/config.js";
import { byLang } from "../../sdk/lang.js";
import type { ToolDefinition, ToolResult } from "../../core/types.js";
import { newId, isoNow } from "../../core/helpers.js";
import { ftsWords } from "../../core/fts-query.js";
import { log } from "../../core/logger.js";
import { assetsRoot } from "../../core/assets-root.js";
import {
  promptChatSoulFallback,
  promptChatIdentity,
  promptTodayDate,
} from "../../core/i18n/prompts.js";
import { estimateTokens } from "./memory-decay.js";
import {
  createChatProviders,
  resolveProvider,
  resolveProviderFor,
  type ChatLlmProvider,
} from "../../core/llm/chat-adapters.js";
import { runWithFallbackChain } from "../../core/llm/fallback-chain.js";
import { KnowledgeService } from "./knowledge-service.js";
import { ContextEngine, type RetrievedContext } from "./context-engine.js";
import { embeddingsForChat } from "../../core/embeddings/manager.js";
import { ExtractionPipeline } from "./extraction.js";
import type { MemoryDistiller } from "./memory-distiller.js";
import { TITLE_AT, type ChatTitler } from "./titler.js";
import {
  convertToolsForLlm,
  buildToolExecutor,
  executeTool,
  MAX_TOOL_ITERATIONS,
} from "./chat-tools.js";
import type {
  Episode,
  Message,
  Extraction,
  ChatMessage,
  ChatResponse,
  ContentBlock,
  ImageBlock,
  ToolDefinitionForLlm,
  ChatStreamSink,
  ChatStreamEvent,
  PermissionRequester,
  EpisodeSource,
} from "./types.js";
import { EPISODE_SOURCES } from "./types.js";
import { ChatClaudeCodeProvider } from "../../core/llm/claude-code-adapter.js";
import { ClaudeUsageLimitError } from "../../sdk/claude-limits.js";
import { canonicalSlug, isManualOnly } from "../../core/llm/provider-catalog.js";
// Iteration-budget warning — single canonical copy lives in the core tool-loop
// (same pattern keeps the conversational chat loop and the autonomous-agent
// loop on the same rails).
import { formatBudgetWarning } from "../../core/llm/tool-loop.js";
import { localDate } from "../../sdk/clock.js";
import { EXTERNAL_CONTENT_NOTICE } from "../../sdk/external-content.js";
import { resolveInputCaps, TEXT_ONLY_CAPS } from "../../core/llm/input-caps.js";
import { getAttachmentService } from "../attachments/index.js";
import type { AttachmentMeta, AttachmentRecord } from "../attachments/index.js";
import { buildAttachmentBlocks, hasNativeBlocks, looksLikeNativeBlockRejection } from "../attachments/blocks.js";
import {
  applySlots,
  encodeEnvelope,
  fillSlots,
  parseEnvelope,
  prepareHistory,
  type AttachmentSlot,
  type FilledSlots,
} from "./attachment-history.js";

/**
 * Load the SOUL prompt from `assets/SOUL.md`. Cached after the first read —
 * the file ships with the kernel and is not expected to change between
 * restarts. Falls back to a baked-in minimal prompt only when the asset is
 * missing (dev builds, partial extracts).
 *
 * Pattern lifted from aiden's SOUL.md — the file is source-of-truth for the
 * assistant's identity, voice, and security rules. It is prepended to every
 * system prompt and cannot be overridden by user-configured `chat.systemPrompt`,
 * which is APPENDED, not replaced.
 */
let _soulCache: string | null = null;
function loadSoulPrompt(lang: KernelLanguage): string {
  if (_soulCache !== null) return _soulCache;
  // assetsRoot, not cwd: native packages start in the user's data dir, where
  // SOUL.md never is.
  const soulPath = resolvePath(assetsRoot(), "assets", "SOUL.md");
  if (existsSync(soulPath)) {
    try {
      // SOUL.md is language-agnostic: it already instructs the assistant to
      // mirror the user's language, so we cache once and skip locale-aware
      // resolution. Only the baked fallback below is translated.
      _soulCache = readFileSync(soulPath, "utf-8").trim();
      return _soulCache;
    } catch {
      // fall through to baked default
    }
  }
  // Baked fallback for dev / partial builds — no caching here so a runtime
  // language change is honored without a process restart.
  return promptChatSoulFallback(lang);
}

/** Test-only — drop the SOUL cache so a different file gets re-read. */
export function _resetSoulCacheForTests(): void {
  _soulCache = null;
}

/** Pull all text from a list of content blocks — used to derive `finalText`
 *  when the SDK reports an empty `result` (some abnormal-exit paths). */
function extractTextFromBlocks(blocks: ContentBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "text") parts.push(b.text);
  }
  return parts.join("").trim();
}

/** Rough token cost of attachments, for the episode counters only. */
function estimateAttachmentTokens(recs: readonly AttachmentRecord[]): number {
  let n = 0;
  for (const r of recs) {
    if (r.kind === "image") n += 1000;
    else if (r.kind === "video") n += 1000 * Math.min(r.derived.frames?.length ?? 0, 16) + estimateTokens(r.derived.transcript ?? "");
    else n += estimateTokens(r.derived.text ?? "");
  }
  return n;
}

/** Count tool_use blocks for the context_used summary. */
function countToolUses(blocks: ContentBlock[]): number {
  let n = 0;
  for (const b of blocks) if (b.type === "tool_use") n++;
  return n;
}

/**
 * Provider `chatStream` resolves for an episode: the episode's own choice,
 * then the config default. When neither names one (no CHAT_DEFAULT_PROVIDER
 * set), fall back to the first link of the agents' model chain — the same
 * provider an untouched install already runs on — so an empty default
 * doesn't turn into "chatStream is only supported for claude_code".
 */
export function resolveStreamProvider(
  episodeProvider: string,
  defaultProvider: string,
  defaultModelChain: Array<{ provider: string; model: string }> | undefined,
): string {
  if (episodeProvider) return episodeProvider;
  if (defaultProvider) return defaultProvider;
  const first = defaultModelChain?.[0]?.provider;
  return first ? canonicalSlug(first) : "";
}

/**
 * The link to run when neither the episode nor the config names a provider.
 * Normally none: resolveProvider ranks the healthy ones. A manual-only
 * provider is never ranked, so leading the chain is how the user named it.
 */
export function manualOnlyLead(
  defaultModelChain: Array<{ provider: string; model: string }> | undefined,
): { provider: string; model: string } | null {
  const first = defaultModelChain?.[0];
  return first && isManualOnly(first.provider) ? { provider: canonicalSlug(first.provider), model: first.model } : null;
}

/**
 * Thrown when something tries to change the model of an episode that already
 * has messages. Its own type so the HTTP layer can answer 409 (a conflict with
 * the episode's state) instead of the blanket 400 every other bad request gets.
 */
export class EpisodeLockedError extends Error {
  readonly messageCount: number;
  constructor(messageCount: number) {
    super(
      `This conversation already has ${messageCount} message${messageCount === 1 ? "" : "s"} — ` +
      `its model is fixed. Start a new conversation to use a different one.`,
    );
    this.name = "EpisodeLockedError";
    this.messageCount = messageCount;
  }
}

export class ChatService {
  private providers: Map<string, ChatLlmProvider>;
  private defaultProvider: string;
  private systemPrompt: string;
  private maxEpisodeMessages: number;
  private contextBudget: number;
  private knowledge: KnowledgeService;
  private contextEngine: ContextEngine;
  private extractionPipeline: ExtractionPipeline;
  /** The active embeddings client when it fits the chat index (core/embeddings/manager.ts). */
  private get embedder() { return embeddingsForChat(); }
  private lastMemoryId: Map<string, string> = new Map(); // episodeId → last memory id
  private llmTools: ToolDefinitionForLlm[] = [];
  private toolExecutor: Map<string, (args: unknown) => Promise<ToolResult>> = new Map();
  /**
   * Memory distiller — wired post-construction by chat/index.ts because the
   * distiller depends on the global LLM client (set during bootstrap, after
   * the service is constructed). When set, every chat turn injects the
   * top-N durable facts into the system prompt. Optional by design: tests
   * and minimal bootstraps that don't need recall just leave it null.
   */
  private distiller: MemoryDistiller | null = null;
  private titler: ChatTitler | null = null;
  /** How many distilled facts to inject per turn. Tunable from chat config. */
  private memoryRecallLimit = 12;
  // Prepared statements — compiled once, reused on every call
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private stmtInsertMessage!: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private stmtInsertFts!: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private stmtUpdateEpisode!: any;

  constructor(
    private db: SqliteDb,
    private getGraph: () => GraphDriver | null,
    private events: EventBus,
    private config: KernelConfig,
  ) {
    this.providers = createChatProviders({ defaultModel: config.chat.defaultModel || undefined, claudeCode: config.claudeCode });
    this.defaultProvider = config.chat.defaultProvider;
    // SOUL is always first; user-configurable systemPrompt is appended (never
    // replaces) so identity/voice/security rules can't be silently dropped by
    // a misconfigured config field.
    const soul = loadSoulPrompt(config.language);
    const userSystem = config.chat.systemPrompt?.trim() ?? "";
    this.systemPrompt = userSystem ? `${soul}\n\n---\n\n${userSystem}` : soul;
    this.maxEpisodeMessages = config.chat.maxEpisodeMessages;
    this.contextBudget = config.chat.contextBudget;
    this.knowledge = new KnowledgeService(this.getGraph);
    this.contextEngine = new ContextEngine(this.knowledge, db, config.timezone);
    this.extractionPipeline = new ExtractionPipeline(db, this.knowledge, events);
    // Pre-compile hot-path prepared statements
    this.stmtInsertMessage = db.prepare(
      `INSERT INTO chat_messages (id, episode_id, role, content, token_count, context_used, extraction_data, content_blocks, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.stmtInsertFts = db.prepare(
      "INSERT INTO chat_messages_fts (message_id, content) VALUES (?, ?)",
    );
    this.stmtUpdateEpisode = db.prepare(
      `UPDATE chat_episodes
       SET message_count = message_count + 1,
           total_tokens = total_tokens + ?,
           updated_at = ?
       WHERE id = ?`,
    );
  }

  /** Reload LLM providers with updated keys (called after runtime config change) */
  reloadProviders(): void {
    this.providers = createChatProviders({ defaultModel: this.config.chat.defaultModel || undefined, claudeCode: this.config.claudeCode });
    this.defaultProvider = this.config.chat.defaultProvider;
    log.info("Chat: providers reloaded after config change");
  }

  /**
   * Wire the memory distiller post-construction. Idempotent — calling with
   * `null` disables recall injection without breaking the chat loop.
   */
  setTitler(titler: ChatTitler | null): void {
    this.titler = titler;
  }

  setDistiller(distiller: MemoryDistiller | null): void {
    this.distiller = distiller;
    log.info(`Chat: memory distiller ${distiller ? "wired" : "cleared"} for recall injection`);
  }

  /** Inject kernel tools after all modules are initialized */
  setKernelTools(tools: ToolDefinition[]): void {
    this.llmTools = convertToolsForLlm(tools);
    this.toolExecutor = buildToolExecutor(tools);
    log.info(`Chat: ${this.llmTools.length} kernel tools available for LLM`);
  }

  getKernelTools(): ToolDefinitionForLlm[] {
    return this.llmTools;
  }

  getKnowledgeService(): KnowledgeService {
    return this.knowledge;
  }

  getContextEngine(): ContextEngine {
    return this.contextEngine;
  }

  /** Kernel-wide language (mirror of `config.language`) — exposed so callers
   *  without their own KernelConfig handle (e.g., Orchestrator) can render
   *  dates / labels in the right locale without reaching into private state. */
  getLanguage(): KernelLanguage {
    return this.config.language;
  }

  // ── Episode CRUD ──────────────────────────────────

  createEpisode(input: {
    title?: string;
    provider?: string;
    model?: string;
    instructions?: string;
    /** Where it was started; unknown values fall back to dashboard. */
    source?: string;
    source_label?: string;
  }): Episode {
    const now = isoNow();
    // A chat that names its model keeps it, and that pick is remembered.
    // One that does not starts on the last pick, while its provider is still
    // installed; otherwise on the configured default.
    const preferred = this.config.chat.preferredProvider;
    const start = input.provider
      ? { provider: input.provider, model: input.model || "" }
      : preferred && this.providers.has(preferred)
        ? { provider: preferred, model: this.config.chat.preferredModel || "" }
        : { provider: this.defaultProvider, model: input.model || this.config.chat.defaultModel };
    // The 3D channel always names a model, its default included; only a pick
    // made in /chat decides where the next chat starts.
    if (input.provider && input.source !== "office3d") this.rememberModelPick(input.provider, input.model || "");
    const episode: Episode = {
      id: newId(),
      title: input.title || "",
      summary: "",
      status: "active",
      message_count: 0,
      llm_provider: start.provider,
      llm_model: start.model,
      total_tokens: 0,
      instructions: input.instructions || "",
      source: EPISODE_SOURCES.includes(input.source as EpisodeSource)
        ? (input.source as EpisodeSource)
        : "dashboard",
      source_label: input.source_label || "",
      created_at: now,
      updated_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO chat_episodes (id, title, summary, status, message_count, llm_provider, llm_model, total_tokens, instructions, source, source_label, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        episode.id,
        episode.title,
        episode.summary,
        episode.status,
        episode.message_count,
        episode.llm_provider,
        episode.llm_model,
        episode.total_tokens,
        episode.instructions,
        episode.source,
        episode.source_label,
        episode.created_at,
        episode.updated_at,
      );

    // Create Neo4j Episode node (fire-and-forget)
    this.knowledge
      .createEpisodeNode({
        id: episode.id,
        title: episode.title,
        started_at: episode.created_at,
      })
      .catch(() => {});

    this.events.emit("data.changed", { module: "chat", action: "episode_created" });
    return episode;
  }

  /**
   * The episode a fixed surface (the 3D panel) should continue: the latest
   * active one with the same source, label, provider and model. Provider
   * spellings are compared canonically — the 3D panel says `claude_code`, the
   * registry `claude-code`. The surface's current instructions replace the
   * stored ones, so an edited agent prompt applies to the continued chat.
   * Creates a fresh episode when none matches.
   */
  resumeOrCreateEpisode(input: {
    title?: string;
    provider?: string;
    model?: string;
    instructions?: string;
    source: string;
    source_label?: string;
  }): Episode & { resumed: boolean } {
    const candidates = this.db
      .prepare(
        `SELECT * FROM chat_episodes
         WHERE status = 'active' AND source = ? AND source_label = ? AND llm_model = ?
         ORDER BY updated_at DESC`,
      )
      .all(input.source, input.source_label || "", input.model || "") as Episode[];
    const wanted = canonicalSlug(input.provider || "");
    const found = candidates.find((e) => canonicalSlug(e.llm_provider) === wanted);
    if (!found) return { ...this.createEpisode(input), resumed: false };
    if (input.instructions !== undefined && input.instructions !== found.instructions) {
      this.db
        .prepare("UPDATE chat_episodes SET instructions = ? WHERE id = ?")
        .run(input.instructions, found.id);
      found.instructions = input.instructions;
    }
    return { ...found, resumed: true };
  }

  getEpisode(id: string): Episode | undefined {
    return this.db
      .prepare("SELECT * FROM chat_episodes WHERE id = ?")
      .get(id) as Episode | undefined;
  }

  listEpisodes(filters?: {
    status?: string;
    limit?: number;
  }): Episode[] {
    let sql = "SELECT * FROM chat_episodes WHERE 1=1";
    const params: unknown[] = [];

    if (filters?.status) {
      sql += " AND status = ?";
      params.push(filters.status);
    }

    sql += " ORDER BY updated_at DESC";

    if (filters?.limit) {
      sql += " LIMIT ?";
      params.push(filters.limit);
    }

    return this.db.prepare(sql).all(...params) as Episode[];
  }

  /** Available provider slugs (used by UI selector). */
  getAvailableProviders(): string[] {
    return [...this.providers.keys()];
  }

  /** Update which LLM provider (and optional model) an episode uses going forward.
   *  Subsequent `chat()` calls on this episode will resolve through the new provider.
   *
   *  Only while the episode is still empty. Once it has a message the model is
   *  fixed: everything above a mid-conversation swap was written by a different
   *  model, so the transcript would attribute one model's answers to another.
   *  Callers that want a different model start a new episode. The dashboard
   *  hides the picker after the first message, but the rule lives here — a
   *  stale tab or a direct POST must not be able to rewrite history's author.
   *
   *  Important: when no `model` is passed, the episode's `llm_model` is CLEARED.
   *  Otherwise the previous provider's model id (e.g. "gpt-4o") would carry over
   *  to the new provider (e.g. grok) which doesn't recognize it. With an empty
   *  string the chat loop falls back to the new provider's own default model. */
  updateEpisodeProvider(id: string, provider: string, model?: string): Episode | undefined {
    const episode = this.getEpisode(id);
    if (!episode) return undefined;
    if (!this.providers.has(provider)) {
      throw new Error(`Unknown provider "${provider}"`);
    }
    if (episode.message_count > 0) {
      throw new EpisodeLockedError(episode.message_count);
    }
    const now = isoNow();
    const nextModel = model ?? "";
    this.db
      .prepare("UPDATE chat_episodes SET llm_provider = ?, llm_model = ?, updated_at = ? WHERE id = ?")
      .run(provider, nextModel, now, id);
    this.rememberModelPick(provider, nextModel);
    this.events.emit("data.changed", { module: "chat", action: "episode_provider" });
    return { ...episode, llm_provider: provider, llm_model: nextModel, updated_at: now };
  }

  /**
   * Make a model pick the starting point of the next chat. Applied to the live
   * config at once, so the next chat gets it even if saving fails; the config
   * module persists it on the event (CHAT_PREFERRED_*).
   */
  private rememberModelPick(provider: string, model: string): void {
    if (provider === this.config.chat.preferredProvider && model === this.config.chat.preferredModel) return;
    this.config.chat.preferredProvider = provider;
    this.config.chat.preferredModel = model;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.events.emit("chat.model_picked" as any, { provider, model }).catch(() => {});
  }

  /** Hard-delete an episode and all its messages.
   *  Removes FTS rows, chat_messages, and the episode row itself in a single
   *  transaction. Best-effort cleanup of the Neo4j Episode node (graceful
   *  degradation if Neo4j is unavailable). */
  deleteEpisode(id: string): boolean {
    const episode = this.getEpisode(id);
    if (!episode) return false;
    // Read before the rows go: the attachments die with the messages that referenced them.
    const attachmentIds = this.episodeAttachmentIds(id);
    const trx = this.db.transaction(() => {
      this.db
        .prepare(
          "DELETE FROM chat_messages_fts WHERE message_id IN (SELECT id FROM chat_messages WHERE episode_id = ?)",
        )
        .run(id);
      this.db.prepare("DELETE FROM chat_messages WHERE episode_id = ?").run(id);
      const r = this.db.prepare("DELETE FROM chat_episodes WHERE id = ?").run(id);
      return r.changes > 0;
    });
    const ok = trx();
    if (!ok) return false;
    this.lastMemoryId.delete(id);
    if (attachmentIds.length > 0) {
      getAttachmentService()?.deleteMany(attachmentIds).catch((err) => {
        log.warn(`Chat: deleting attachments of episode ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
    this.events.emit("data.changed", { module: "chat", action: "episode_deleted" });
    // Note: Neo4j Episode/Memory nodes are NOT deleted here. They become
    // orphans (no SQLite row pointing at them) but don't break anything.
    // Cleanup is left to a separate maintenance pass.
    return true;
  }

  archiveEpisode(id: string): Episode | undefined {
    const episode = this.getEpisode(id);
    if (!episode) return undefined;

    const now = isoNow();
    this.db
      .prepare(
        "UPDATE chat_episodes SET status = 'archived', updated_at = ? WHERE id = ?",
      )
      .run(now, id);

    // Lifecycle hook: emit `chat.session_stop` so the memory distiller and
    // any external listener (graph-intel, analytics) can extract durable
    // facts from the conversation. Transcript is capped at ~10KB to keep
    // payloads manageable for downstream LLM calls.
    try {
      const messages = this.db
        .prepare(
          "SELECT role, content FROM chat_messages WHERE episode_id = ? ORDER BY created_at ASC",
        )
        .all(id) as Array<{ role: string; content: string }>;
      const transcript = messages
        .filter(m => m.role === "user" || m.role === "assistant")
        .map(m => `${m.role.toUpperCase()}: ${m.content}`)
        .join("\n\n")
        .slice(0, 10_240);
      this.events.emit("chat.session_stop", {
        episodeId: id,
        messageCount: episode.message_count,
        transcript,
        reason: "explicit-close",
      }).catch(() => {});
    } catch (err) {
      log.warn(`chat.session_stop emit failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    this.events.emit("data.changed", { module: "chat", action: "episode_archived" });
    return { ...episode, status: "archived", updated_at: now };
  }

  // ── Message CRUD ──────────────────────────────────

  private storeMessage(
    episodeId: string,
    role: "user" | "assistant" | "system",
    content: string,
    tokenCount: number,
    contextUsed: string = "{}",
    extractionData: string = "{}",
    contentBlocks: string = "",
  ): Message {
    const now = isoNow();
    const msg: Message = {
      id: newId(),
      episode_id: episodeId,
      role,
      content,
      token_count: tokenCount,
      context_used: contextUsed,
      extraction_data: extractionData,
      content_blocks: contentBlocks,
      created_at: now,
    };

    this.stmtInsertMessage.run(
      msg.id,
      msg.episode_id,
      msg.role,
      msg.content,
      msg.token_count,
      msg.context_used,
      msg.extraction_data,
      msg.content_blocks,
      msg.created_at,
    );

    // FTS sync
    this.stmtInsertFts.run(msg.id, content);

    // Update episode counters
    this.stmtUpdateEpisode.run(tokenCount, now, episodeId);

    return msg;
  }

  getMessages(
    episodeId: string,
    limit?: number,
    offset?: number,
  ): Message[] {
    let sql =
      "SELECT * FROM chat_messages WHERE episode_id = ? ORDER BY created_at ASC";
    const params: unknown[] = [episodeId];

    if (limit) {
      sql += " LIMIT ?";
      params.push(limit);
      if (offset) {
        sql += " OFFSET ?";
        params.push(offset);
      }
    }

    return this.db.prepare(sql).all(...params) as Message[];
  }

  searchMessages(query: string, limit: number = 20): Message[] {
    const match = ftsWords(query);
    if (!match) return [];
    const ftsResults = this.db
      .prepare(
        "SELECT message_id FROM chat_messages_fts WHERE chat_messages_fts MATCH ? ORDER BY rank LIMIT ?",
      )
      .all(match, limit) as Array<{ message_id: string }>;

    if (ftsResults.length === 0) return [];

    const ids = ftsResults.map((r) => r.message_id);
    const placeholders = ids.map(() => "?").join(",");
    return this.db
      .prepare(
        `SELECT * FROM chat_messages WHERE id IN (${placeholders}) ORDER BY created_at DESC`,
      )
      .all(...ids) as Message[];
  }

  // ── Chat Pipeline (with tool-use loop) ────────────

  async chat(
    episodeId: string,
    userMessage: string,
    options?: {
      contextBudget?: number;
      skipExtraction?: boolean;
      images?: Array<{ data: string; media_type: string }>;
      documents?: Array<{ data: string; media_type: string; filename?: string }>;
      /** Uploaded attachments (attachments module) — bound here, all or nothing. */
      attachmentIds?: string[];
    },
  ): Promise<ChatResponse> {
    const episode = this.getEpisode(episodeId);
    if (!episode) throw new Error(`Episode not found: ${episodeId}`);
    if (episode.status === "archived")
      throw new Error("Cannot chat in an archived episode");

    // Bind first: an unknown / unready attachment refuses the send (400)
    // before anything is stored.
    const attachmentRecords = this.bindAttachments(options?.attachmentIds);
    const attachmentIds = attachmentRecords.map((r) => r.id);

    // 1. Store user message (text part + image/document references in metadata)
    const images = options?.images ?? [];
    const documents = options?.documents ?? [];
    const imageRefs: string[] = [];
    const documentRefs: Array<{ path: string; filename: string }> = [];

    // Save attachments to disk if present
    if (images.length > 0 || documents.length > 0) {
      const msgId = newId();
      const dir = `./data/chat-images/${msgId}`;
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < images.length; i++) {
        const img = images[i];
        const ext = img.media_type === "image/png" ? "png" : img.media_type === "image/gif" ? "gif" : img.media_type === "image/webp" ? "webp" : "jpg";
        const filename = `${i}.${ext}`;
        writeFileSync(`${dir}/${filename}`, Buffer.from(img.data, "base64"));
        imageRefs.push(`${msgId}/${filename}`);
      }
      for (let i = 0; i < documents.length; i++) {
        const doc = documents[i];
        const safeName = (doc.filename ?? `doc-${i}.pdf`).replace(/[^a-zA-Z0-9._-]/g, "_");
        const filename = `doc-${i}-${safeName}`;
        writeFileSync(`${dir}/${filename}`, Buffer.from(doc.data, "base64"));
        documentRefs.push({ path: `${msgId}/${filename}`, filename: doc.filename ?? safeName });
      }
    }

    const userTokens = estimateTokens(userMessage) + (images.length * 1000) + (documents.length * 3000) +
      estimateAttachmentTokens(attachmentRecords);
    const storedContent = (imageRefs.length > 0 || documentRefs.length > 0 || attachmentIds.length > 0)
      ? encodeEnvelope({ text: userMessage, attachments: attachmentIds, images: imageRefs, documents: documentRefs })
      : userMessage;
    const userMsg = this.storeMessage(
      episodeId,
      "user",
      storedContent,
      userTokens,
    );

    // 2. Retrieve cognitive context (async, with fallback)
    const budget = options?.contextBudget ?? this.contextBudget;
    let context: RetrievedContext | null = null;
    try {
      context = await this.contextEngine.retrieve(
        userMessage,
        episodeId,
        budget,
      );
    } catch (err) {
      log.warn(`Context retrieval failed: ${err}`);
    }

    // 3. Build conversation history (recent messages — text only)
    const recentMessages = this.getMessages(episodeId);
    const historyLimit = this.maxEpisodeMessages;
    const trimmedHistory =
      recentMessages.length > historyLimit
        ? recentMessages.slice(-historyLimit)
        : recentMessages;

    // 4. Build the system prompt (SOUL + date stamp + retrieved context +
    //    recall + identity guard). System messages go via the system param
    //    (not in messages array for Claude).
    const activeProvider = episode.llm_provider || this.defaultProvider;
    const systemText = this.buildSystemPrompt({
      contextText: context?.contextText,
      identityProvider: activeProvider,
      modelHint: episode.llm_model ? ` (${episode.llm_model})` : "",
    });

    // 5. Assemble LLM messages. Turns with attachments leave a slot that is
    //    filled per model (its caps, the turn's age) when each link of the
    //    chain is called; legacy envelopes go as their text, as before.
    const prepared = prepareHistory(trimmedHistory, (ids) => this.attachmentRecords(ids));
    const llmMessages: ChatMessage[] = prepared.messages;
    const attachmentSlots = prepared.slots;

    // Replace the last user message with content blocks if attachments are present
    if ((images.length > 0 || documents.length > 0) && llmMessages.length > 0) {
      const lastMsg = llmMessages[llmMessages.length - 1];
      if (lastMsg.role === "user") {
        const blocks: ContentBlock[] = [];
        // Documents first (Anthropic recommends placing PDFs before text)
        for (const doc of documents) {
          blocks.push({
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: doc.data },
          });
        }
        for (const img of images) {
          const mediaType = img.media_type as ImageBlock["source"]["media_type"];
          blocks.push({
            type: "image",
            source: { type: "base64", media_type: mediaType, data: img.data },
          });
        }
        blocks.push({ type: "text", text: userMessage });
        lastMsg.content = blocks;
      }
    }

    // 6. Resolve LLM provider — primary + chain
    const configured = episode.llm_provider || this.defaultProvider;
    const lead = configured ? null : manualOnlyLead(this.config.agents?.defaultModelChain);
    const providerName = configured || lead?.provider || "";
    const resolved = resolveProviderFor(this.providers, providerName, episode.llm_model || lead?.model || "");
    if (!resolved) {
      throw new Error(
        `No available LLM provider (requested: ${providerName})`,
      );
    }
    const provider = resolved.provider;
    // Empty when someone else had to stand in: the substitute answers with its
    // own default rather than a model name that belongs to another provider.
    const llmModel = resolved.model;
    if (resolved.substituted) {
      log.warn(`Chat: "${providerName}" was unusable — "${provider.name}" answers instead, with its own model.`);
    }
    // Chain set in /models (config.agents.defaultModelChain) is the global
    // fallback ladder. Chat reuses it: if the primary errors, walk through
    // these entries one by one. Stops at the first that returns a completion.
    const fallbackChain = this.config.agents?.defaultModelChain ?? [];

    // 7. Tool-use loop with iteration budget + forced synthesis on overflow.
    //
    // Pattern lifted from aiden's PLAN→EXECUTE→RESPOND idea, adapted to the
    // native tool-calling APIs we already use (no JSON-PLAN downgrade):
    //   - Inject a budget warning into the system prompt at 70% / 90% so the
    //     model knows to stop spawning tool calls and start consolidating.
    //   - If we exit the loop because we hit MAX_TOOL_ITERATIONS while the
    //     model was still requesting tools, run a *synthesis pass*: one
    //     final completion with tools disabled and a system note telling
    //     the model to write its final answer from the data it already has.
    // A provider that cannot carry a tool loop is handed no tools.
    //
    // This path used to pass all 66 straight into claude_code's single-shot
    // shim, which drops them and logs a warning nobody reads — so the chat
    // answered in prose while every tool it claimed to have was inert. The
    // dashboard reaches here whenever an attachment is present, because the
    // streaming SDK route cannot take images.
    //
    // Dropping them is still the only option, but silently is not: the reply
    // says so, otherwise "look at this screenshot and file a task" comes back
    // as a confident description of a task that was never created.
    const toolsDropped = this.llmTools.length > 0 && provider.supportsToolLoop === false;
    const hasTools = this.llmTools.length > 0 && !toolsDropped;
    if (toolsDropped) {
      log.warn(
        `Chat: ${provider.name} cannot run a tool loop — answering without the ${this.llmTools.length} kernel tools.`,
      );
    }
    log.info(`Chat LLM call: provider=${provider.name} hasTools=${hasTools} toolCount=${this.llmTools.length} chainLen=${fallbackChain.length}`);
    let iterations = 0;
    let totalTokens = 0;
    let finalContent = "";
    const toolsUsed: string[] = [];
    let lastCompletionHadToolCalls = false;

    while (iterations < MAX_TOOL_ITERATIONS) {
      iterations++;

      const budgetWarning = formatBudgetWarning(iterations, MAX_TOOL_ITERATIONS);
      const systemForThisTurn = budgetWarning
        ? `${systemText}\n\n${budgetWarning}`
        : systemText;

      const completion = await this._chatCompletionWithChain(
        { provider, model: llmModel },
        fallbackChain,
        llmMessages,
        {
          system: systemForThisTurn,
          tools: hasTools ? this.llmTools : undefined,
          attachmentSlots,
        },
      );

      totalTokens += completion.tokens_used;
      lastCompletionHadToolCalls = !!(completion.tool_calls && completion.tool_calls.length > 0);

      // No tool calls → final text response
      if (!lastCompletionHadToolCalls) {
        finalContent += completion.content;
        break;
      }

      // LLM wants to use tools — build assistant message with mixed content
      const assistantBlocks: ContentBlock[] = [];
      if (completion.content) {
        assistantBlocks.push({ type: "text", text: completion.content });
      }
      for (const tc of completion.tool_calls!) {
        assistantBlocks.push(tc);
      }
      llmMessages.push({ role: "assistant", content: assistantBlocks });

      // Execute each tool call
      const toolResultBlocks: ContentBlock[] = [];
      for (const tc of completion.tool_calls!) {
        log.info(`Chat: executing tool ${tc.name}`);
        toolsUsed.push(tc.name);
        const t0 = Date.now();
        const result = await executeTool(this.toolExecutor, tc.name, tc.input);
        // Lifecycle hook — graph-intel and other listeners can ingest tool
        // outputs into the entity graph here without coupling to chat code.
        // Fire-and-forget: errors are swallowed by EventBus.emit().
        this.events.emit("chat.tool_call_complete", {
          episodeId,
          messageId: userMsg.id,
          toolName: tc.name,
          isError: result.isError,
          resultPreview: result.text.slice(0, 200),
          durationMs: Date.now() - t0,
        }).catch(() => {});
        toolResultBlocks.push({
          type: "tool_result",
          tool_use_id: tc.id,
          content: result.text,
          is_error: result.isError,
        });
      }

      // Send tool results back to LLM
      llmMessages.push({ role: "user", content: toolResultBlocks });

      // Accumulate partial text
      if (completion.content) {
        finalContent += completion.content + "\n";
      }
    }

    // Forced synthesis pass: we ran out of iterations but the model was
    // still issuing tool calls — without this the user sees nothing useful.
    // One last LLM call with tools disabled, a strict system note, and the
    // accumulated tool results lets the model produce a coherent answer.
    if (iterations >= MAX_TOOL_ITERATIONS && lastCompletionHadToolCalls) {
      log.warn(`Chat: tool-use loop hit max iterations (${MAX_TOOL_ITERATIONS}) — running synthesis pass`);
      try {
        const synthesisSystem = `${systemText}\n\n[BUDGET EXHAUSTED] You have used all ${MAX_TOOL_ITERATIONS} tool-use turns. You MUST now write your final answer using only the tool results already in this conversation. Do NOT request more tools — they are disabled. Be direct and concise.`;
        const synthesis = await this._chatCompletionWithChain(
          { provider, model: llmModel },
          fallbackChain,
          llmMessages,
          { system: synthesisSystem, tools: undefined, attachmentSlots },
        );
        totalTokens += synthesis.tokens_used;
        if (synthesis.content) {
          finalContent = (finalContent ? finalContent + "\n" : "") + synthesis.content;
        }
      } catch (err) {
        log.warn(`Chat: synthesis pass failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (iterations >= MAX_TOOL_ITERATIONS) {
      log.warn(`Chat: tool-use loop hit max iterations (${MAX_TOOL_ITERATIONS})`);
    }

    // A blank bubble tells the user nothing. After tools ran, no text can be
    // the whole answer; with none, the turn failed.
    if (!finalContent.trim() && toolsUsed.length === 0) {
      throw new Error(`${provider.name} returned an empty answer`);
    }

    // 8. Store assistant response (with context metadata)
    const contextUsed = JSON.stringify({
      method: context?.method ?? "none",
      memories: context?.memories.length ?? 0,
      tokens: context?.totalTokens ?? 0,
      tools_used: toolsUsed,
    });

    // Say it in the reply, not only in a server log the user will never see.
    // An answer produced with no tools available reads exactly like one
    // produced with them — right up until you check whether anything happened.
    const replyContent = toolsDropped
      ? `${finalContent}\n\n---\n_Answered without tools: ${provider.name} cannot run a tool loop, so nothing was created, changed or looked up. Attachments force this path; send the message without one to get the full tool loop._`
      : finalContent;

    const assistantMsg = this.storeMessage(
      episodeId,
      "assistant",
      replyContent,
      totalTokens,
      contextUsed,
    );

    // 9. Create Memory nodes in Neo4j (async, fire-and-forget)
    this.createMemoryNodes(episodeId, userMsg, assistantMsg).catch(() => {});

    // 9b. Run entity extraction (async, fire-and-forget)
    if (!options?.skipExtraction) {
      const extractionProvider = this.getExtractionProvider(providerName);
      this.extractionPipeline
        .extract(
          assistantMsg.id,
          episodeId,
          userMessage,
          finalContent,
          extractionProvider,
        )
        .catch((err) => log.warn(`Extraction pipeline error: ${err}`));
    }

    // 10. Update episode node
    this.knowledge
      .updateEpisodeNode(episodeId, {
        message_count: episode.message_count + 2,
      })
      .catch(() => {});

    // 11. Emit events
    this.events.emit("chat.message", {
      episode_id: episodeId,
      message_id: assistantMsg.id,
      role: "assistant",
    });
    this.events.emit("data.changed", { module: "chat", action: "message" });

    // 12. Title from the first exchange, renamed by subject when a titler is wired
    this.titleAfterTurn(episodeId, userMessage || attachmentRecords.map((r) => r.filename).join(", "));

    const contextSummary = context
      ? `${context.method} (${context.memories.length} memories, ${context.totalTokens} tokens)${toolsUsed.length > 0 ? ` + ${toolsUsed.length} tools` : ""}`
      : `episode_history${toolsUsed.length > 0 ? ` + ${toolsUsed.length} tools` : ""}`;

    return {
      message: assistantMsg,
      context_summary: contextSummary,
      tokens_used: totalTokens,
    };
  }

  /**
   * `chatStream` for a provider with no SDK loop. The 3D channel let the top
   * agent run on any connected model but kept sending every turn to the
   * stream endpoint, which refused anything but claude_code: each turn on
   * NVIDIA, MiniMax, Gemini… came back as an error. The turn runs through
   * `chat()` — same storage, tool bridge, fallback chain and attachments as
   * /chat — and its result is replayed as stream events.
   *
   * A warmup only primes the claude_code subprocess; here it would store a
   * throwaway turn and spend a real call, so it does nothing.
   */
  private async chatStreamViaSync(
    episodeId: string,
    userMessage: string,
    sink: ChatStreamSink,
    options: { signal?: AbortSignal; warmup?: boolean; attachmentIds?: string[] },
  ): Promise<{ message: Message | null; tokens_used: number }> {
    if (options.warmup) return { message: null, tokens_used: 0 };
    const res = await this.chat(episodeId, userMessage, { attachmentIds: options.attachmentIds });
    if (options.signal?.aborted) return { message: res.message, tokens_used: res.tokens_used };
    const text = res.message.content ?? "";
    if (text) sink({ type: "assistant_text", text });
    sink({ type: "done", final_text: text, tokens_used: res.tokens_used, message_id: res.message.id });
    return { message: res.message, tokens_used: res.tokens_used };
  }

  // ── Streaming chat (Claude Code SDK loop) ─────────
  /**
   * Streamed chat path used by the dashboard for the full "Claude Code in the
   * browser" experience. Pipes SDK events into `sink`, persists the user
   * message before the loop and the final assistant message (with structured
   * content_blocks) after it, and threads the SDK session id through the
   * episode so tool_use history survives across turns.
   *
   * The live SDK loop exists only for `claude_code`. Every other provider is
   * answered through the synchronous `chat()` path and replayed into `sink`
   * (see chatStreamViaSync), so a client that always streams — the 3D
   * channel does, whatever model it is on — still gets an answer.
   */
  async chatStream(
    episodeId: string,
    userMessage: string,
    sink: ChatStreamSink,
    options: {
      permission?: PermissionRequester;
      signal?: AbortSignal;
      /** When provided, restricts the SDK loop to this exact set of tools.
       *  Use `[]` to disable everything. Omit to keep the default built-in
       *  tools + kernel MCP. Prefer `disallowedTools` for surgical blocking. */
      allowedTools?: string[];
      /** Tools the SDK loop must NOT offer. Useful to strip noisy built-ins
       *  (Bash, ToolSearch, WebFetch…) without listing every kernel MCP tool
       *  by name — the kernel server is registered via mcpServers and stays
       *  reachable as long as it's not in this list. */
      disallowedTools?: string[];
      /** Skip host user settings (plugins + user-scope MCP servers) for this
       *  turn — the session sees only SDK built-ins + the kernel MCP server.
       *  Used by focused chats like the commander panel. */
      isolateSettings?: boolean;
      /** A throwaway turn that only warms the subprocess and the prompt cache:
       *  nothing is stored, the episode's SDK session is neither resumed nor
       *  replaced, and no title, memory or chat events follow. */
      warmup?: boolean;
      /** Uploaded attachments (attachments module) — bound here, all or nothing.
       *  Ignored on a warmup. Earlier turns' attachments are already in the
       *  SDK session this turn resumes, so only this turn's are sent. */
      attachmentIds?: string[];
    } = {},
  ): Promise<{ message: Message | null; tokens_used: number }> {
    const episode = this.getEpisode(episodeId);
    if (!episode) throw new Error(`Episode not found: ${episodeId}`);
    if (episode.status === "archived")
      throw new Error("Cannot chat in an archived episode");

    const providerName = resolveStreamProvider(
      episode.llm_provider, this.defaultProvider, this.config.agents.defaultModelChain,
    );
    if (providerName !== "claude_code" && providerName !== "claude-code") {
      return this.chatStreamViaSync(episodeId, userMessage, sink, options);
    }

    const provider = this.providers.get(providerName) as ChatClaudeCodeProvider | undefined;
    if (!provider) {
      throw new Error(`Provider "${providerName}" not registered`);
    }
    if (!provider.available()) {
      throw new Error(
        "claude_code CLI not available — install Claude Code and run `claude login`.",
      );
    }

    if (options.warmup) return this.warmupStream(provider, providerName, episode, userMessage, sink, options);

    // 1. Persist the user turn so reloads show it. Attachments are bound
    //    first: a bad id refuses the turn before anything is stored.
    const attachmentRecords = this.bindAttachments(options.attachmentIds);
    const userTokens = estimateTokens(userMessage) + estimateAttachmentTokens(attachmentRecords);
    const storedUser = attachmentRecords.length > 0
      ? encodeEnvelope({ text: userMessage, attachments: attachmentRecords.map((r) => r.id) })
      : userMessage;
    const userMsg = this.storeMessage(episodeId, "user", storedUser, userTokens);
    const turnContent = (caps: { vision: boolean; pdf: boolean; video: boolean }): string | ContentBlock[] => {
      if (attachmentRecords.length === 0) return userMessage;
      const blocks = buildAttachmentBlocks(attachmentRecords, caps, 0);
      return userMessage ? [...blocks, { type: "text", text: userMessage }] : blocks;
    };

    // 2. Build the system prompt — same SOUL + identity guard + recall stack
    // the synchronous path uses, so the SDK loop carries the kernel persona.
    // No retrieved-context block here; the episode's own instructions are.
    const systemText = this.buildSystemPrompt({
      identityProvider: providerName,
      modelHint: episode.llm_model ? ` (${episode.llm_model})` : "",
      episodeInstructions: episode.instructions,
    });

    // 3. Drive the SDK loop, accumulating structured blocks for persistence.
    const collectedBlocks: ContentBlock[] = [];
    const wrappedSink: ChatStreamSink = (ev: ChatStreamEvent) => {
      if (ev.type === "assistant_text") {
        collectedBlocks.push({ type: "text", text: ev.text });
      } else if (ev.type === "tool_use") {
        collectedBlocks.push({
          type: "tool_use",
          id: ev.id,
          name: ev.name,
          input: ev.input,
        });
      } else if (ev.type === "tool_result") {
        collectedBlocks.push({
          type: "tool_result",
          tool_use_id: ev.tool_use_id,
          content: ev.content,
          is_error: ev.is_error,
        });
      } else if (ev.type === "session") {
        // Persist the SDK session id so the next turn can resume tool history.
        this.persistSdkSessionId(episodeId, ev.session_id);
      }
      sink(ev);
    };

    let runResult: {
      finalText: string;
      tokensUsed: number;
      stopReason?: string;
      sessionId?: string;
    };
    let sessionId = episode.sdk_session_id || undefined;
    const runTurn = (content: string | ContentBlock[]) => provider.chatCompletionStream(content, wrappedSink, {
      model: episode.llm_model || undefined,
      system: systemText,
      sessionId,
      permission: options.permission,
      cwd: process.env.CHAT_CLAUDE_CWD || process.cwd(),
      signal: options.signal,
      allowedTools: options.allowedTools,
      disallowedTools: options.disallowedTools,
      isolateSettings: options.isolateSettings,
    });
    const content = turnContent(resolveInputCaps(providerName, episode.llm_model));
    try {
      try {
        runResult = await runTurn(content);
      } catch (err) {
        // The conversation the episode resumes is gone from every account (a
        // config dir was reset, or it was never written): every later turn
        // failed the same way and the chat was stuck on that error. Start a
        // new session instead; the episode keeps its messages.
        if (sessionId && collectedBlocks.length === 0 && !options.signal?.aborted && looksLikeMissingSession(err)) {
          log.warn(`Chat stream: session ${sessionId} of episode ${episodeId} is gone — starting a new one`);
          sessionId = undefined;
          this.persistSdkSessionId(episodeId, "");
          runResult = await runTurn(content);
        } else {
          // A refused native block, before anything came back: once more with
          // the attachments as text.
          const native = Array.isArray(content) && hasNativeBlocks(content);
          if (!native || collectedBlocks.length > 0 || options.signal?.aborted || !looksLikeNativeBlockRejection(err)) throw err;
          log.warn(`Chat stream: attachment block refused (${err instanceof Error ? err.message.slice(0, 160) : String(err)}) — retrying with attachments as text`);
          runResult = await runTurn(turnContent(TEXT_ONLY_CAPS));
        }
      }
    } catch (err) {
      // Every Claude Code account (and its fallback model) is out of quota and
      // nothing was shown yet: the rest of the global chain answers this turn
      // as text, rather than the conversation ending on a 429.
      const fallback = err instanceof ClaudeUsageLimitError && !err.partial
        && collectedBlocks.length === 0 && !options.signal?.aborted
        ? await this.answerPastClaudeLimit(episodeId, systemText, err)
        : null;
      if (fallback) {
        wrappedSink({ type: "assistant_text", text: fallback.text });
        runResult = { finalText: fallback.text, tokensUsed: fallback.tokensUsed };
      } else {
        sink({
          type: "error",
          message: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    }

    // 4. Store the final assistant message with full content_blocks JSON so
    //    reloading the page replays the rich tool trace, not just final text.
    const blocksForStorage =
      collectedBlocks.length > 0 ? JSON.stringify(collectedBlocks) : "";
    const finalText = runResult.finalText || extractTextFromBlocks(collectedBlocks);
    const assistantMsg = this.storeMessage(
      episodeId,
      "assistant",
      finalText,
      runResult.tokensUsed,
      JSON.stringify({ method: "claude_code_stream", tools_used: countToolUses(collectedBlocks) }),
      "{}",
      blocksForStorage,
    );

    if (runResult.sessionId) {
      this.persistSdkSessionId(episodeId, runResult.sessionId);
    }

    sink({
      type: "done",
      final_text: finalText,
      tokens_used: runResult.tokensUsed,
      stop_reason: runResult.stopReason,
      message_id: assistantMsg.id,
    });

    this.events.emit("chat.message", {
      episode_id: episodeId,
      message_id: assistantMsg.id,
      role: "assistant",
    });
    this.events.emit("data.changed", { module: "chat", action: "message" });

    // Title from the first exchange — mirrors the sync path so the sidebar
    // reflects the conversation as it grows.
    this.titleAfterTurn(episodeId, userMessage || attachmentRecords.map((r) => r.filename).join(", "));

    // Memory + extraction hooks — best-effort, same as sync chat.
    this.createMemoryNodes(episodeId, userMsg, assistantMsg).catch(() => {});

    return { message: assistantMsg, tokens_used: runResult.tokensUsed };
  }

  /** chatStream's warmup branch: same provider call and system prompt (so the
   *  prompt cache it fills is the one the next real turn reads), but on a
   *  fresh SDK session and with every event but the final one dropped. */
  private async warmupStream(
    provider: ChatClaudeCodeProvider,
    providerName: string,
    episode: Episode,
    userMessage: string,
    sink: ChatStreamSink,
    options: {
      permission?: PermissionRequester;
      signal?: AbortSignal;
      allowedTools?: string[];
      disallowedTools?: string[];
      isolateSettings?: boolean;
    },
  ): Promise<{ message: null; tokens_used: number }> {
    const systemText = this.buildSystemPrompt({
      identityProvider: providerName,
      modelHint: episode.llm_model ? ` (${episode.llm_model})` : "",
      episodeInstructions: episode.instructions,
    });
    try {
      const run = await provider.chatCompletionStream(userMessage, (ev) => {
        if (ev.type === "permission_request") sink(ev);
      }, {
        model: episode.llm_model || undefined,
        system: systemText,
        permission: options.permission,
        cwd: process.env.CHAT_CLAUDE_CWD || process.cwd(),
        signal: options.signal,
        allowedTools: options.allowedTools,
        disallowedTools: options.disallowedTools,
        isolateSettings: options.isolateSettings,
      });
      sink({ type: "done", final_text: "", tokens_used: run.tokensUsed, stop_reason: run.stopReason, message_id: "" });
      return { message: null, tokens_used: run.tokensUsed };
    } catch (err) {
      sink({ type: "error", message: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  }

  private persistSdkSessionId(episodeId: string, sessionId: string): void {
    try {
      this.db
        .prepare("UPDATE chat_episodes SET sdk_session_id = ?, updated_at = ? WHERE id = ?")
        .run(sessionId, isoNow(), episodeId);
    } catch (err) {
      log.warn(
        `chat.persistSdkSessionId: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── Extraction CRUD ───────────────────────────────

  storeExtraction(input: {
    message_id: string;
    entity_type: Extraction["entity_type"];
    entity_id?: string;
    label: string;
    confidence: number;
  }): Extraction {
    const now = isoNow();
    const extraction: Extraction = {
      id: newId(),
      message_id: input.message_id,
      entity_type: input.entity_type,
      entity_id: input.entity_id || "",
      label: input.label,
      confidence: input.confidence,
      created_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO chat_extractions (id, message_id, entity_type, entity_id, label, confidence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        extraction.id,
        extraction.message_id,
        extraction.entity_type,
        extraction.entity_id,
        extraction.label,
        extraction.confidence,
        extraction.created_at,
      );

    return extraction;
  }

  getExtractions(filters?: {
    message_id?: string;
    entity_type?: string;
    limit?: number;
  }): Extraction[] {
    let sql = "SELECT * FROM chat_extractions WHERE 1=1";
    const params: unknown[] = [];

    if (filters?.message_id) {
      sql += " AND message_id = ?";
      params.push(filters.message_id);
    }
    if (filters?.entity_type) {
      sql += " AND entity_type = ?";
      params.push(filters.entity_type);
    }

    sql += " ORDER BY created_at DESC";

    if (filters?.limit) {
      sql += " LIMIT ?";
      params.push(filters.limit);
    }

    return this.db.prepare(sql).all(...params) as Extraction[];
  }

  // ── Memory Management ──────────────────────────────

  async reinforceMemory(memoryId: string): Promise<boolean> {
    if (!this.knowledge.available) return false;
    await this.knowledge.reinforceMemory(memoryId);
    return true;
  }

  async previewContext(
    query: string,
    episodeId: string,
    budget?: number,
  ): Promise<RetrievedContext> {
    return this.contextEngine.retrieve(
      query,
      episodeId,
      budget ?? this.contextBudget,
    );
  }

  // ── Private helpers ───────────────────────────────

  /**
   * The answer to a streamed turn that no Claude Code account could take:
   * the global chain (/models) minus Claude Code, text only — the SDK's tools
   * and session belong to Claude Code. The episode keeps its provider, so the
   * next turn tries the subscription again first. Null when no other provider
   * is set up or every one of them failed too (the 429 then stands).
   */
  private async answerPastClaudeLimit(
    episodeId: string,
    systemText: string,
    limitErr: ClaudeUsageLimitError,
  ): Promise<{ text: string; tokensUsed: number } | null> {
    const chain = (this.config.agents?.defaultModelChain ?? [])
      .filter((l) => canonicalSlug(l.provider) !== "claude-code");
    const first = chain.find((l) => this.providers.get(l.provider)?.available());
    if (!first) return null;
    const history = this.getMessages(episodeId).slice(-this.maxEpisodeMessages);
    const prepared = prepareHistory(history, (ids) => this.attachmentRecords(ids));
    try {
      const completion = await this._chatCompletionWithChain(
        { provider: this.providers.get(first.provider)!, model: first.model || "" },
        chain,
        prepared.messages,
        {
          system: `${systemText}\n\n[NOTE] Claude Code is out of usage quota on every connected account, so this turn runs on another model without tools. Answer from the conversation alone; do not claim to have run, created or changed anything.`,
          tools: undefined,
          attachmentSlots: prepared.slots,
        },
      );
      if (!completion.content) return null;
      log.warn(`Chat stream: Claude Code limited on every account (${limitErr.message.slice(0, 160)}) — answered by the global chain`);
      // Said in the reply: it reads like any other answer otherwise.
      const note = "\n\n---\n_Claude Code no tiene cuota en ninguna cuenta: respondió otro modelo de la cadena, sin herramientas._";
      return { text: completion.content + note, tokensUsed: completion.tokens_used };
    } catch (err) {
      log.warn(`Chat stream: the global chain could not answer past the Claude Code limit: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
      return null;
    }
  }

  /** Try the primary provider+model, then walk through the global fallback chain
   *  (config.agents.defaultModelChain — what the /models page edits). Returns
   *  the first successful completion. Throws the last error only if every link
   *  fails.
   *
   *  Errors that look like 4xx validation are NOT retried (caller mistake);
   *  network/quota/auth errors fall through to the next link. */
  private async _chatCompletionWithChain(
    primary: { provider: ChatLlmProvider; model: string },
    chain: Array<{ provider: string; model: string }>,
    messages: ChatMessage[],
    opts: { system: string; tools?: ToolDefinitionForLlm[]; attachmentSlots?: AttachmentSlot[] },
  ): Promise<{ content: string; tokens_used: number; tool_calls?: import("./types.js").ToolUseBlock[] }> {
    type Link = { provider: ChatLlmProvider; model: string; label: string };
    const links: Link[] = [{ provider: primary.provider, model: primary.model, label: primary.provider.name }];
    // A provider may sit in the chain more than once with different models
    // (NVIDIA's model A, then its model B). A link adds nothing when its
    // provider is already there and it names no model, or one already tried.
    const models = new Map<string, Set<string>>([[primary.provider.name, new Set([primary.model])]]);
    for (const f of chain) {
      const p = this.providers.get(f.provider);
      if (!p) continue;
      const tried = models.get(p.name);
      const model = f.model || "";
      if (tried && (!model || tried.has(model))) continue;
      if (!p.available()) continue;
      if (tried) tried.add(model);
      else models.set(p.name, new Set([model]));
      links.push({ provider: p, model, label: tried ? `${p.name}/${model}` : p.name });
    }

    const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));
    const slots = opts.attachmentSlots ?? [];
    const call = (l: Link, msgs: ChatMessage[]) => l.provider.chatCompletion(msgs, {
      model: l.model || undefined,
      system: opts.system,
      tools: opts.tools,
      caller: "chat",
    });
    return runWithFallbackChain(
      links,
      async (l) => {
        if (slots.length === 0) return call(l, messages);
        // Attachments are rebuilt for each link with that model's caps. The
        // claude_code shim takes blocks only in the prompt it sends and
        // carries the rest of the history as a transcript, so its past turns
        // go as text.
        const historyAsText = canonicalSlug(l.provider.name) === "claude-code";
        const filled = this.filledSlotsFor(slots, resolveInputCaps(l.provider.name, l.model), historyAsText);
        try {
          return await call(l, applySlots(messages, filled));
        } catch (err) {
          if (!filled.native || !looksLikeNativeBlockRejection(err)) throw err;
          // The provider refused a native block (size, format, no vision):
          // once more on the same link with every attachment as text.
          log.warn(`Chat: ${l.label} refused an attachment block (${errMsg(err).slice(0, 160)}) — retrying with attachments as text`);
          return call(l, applySlots(messages, this.filledSlotsFor(slots, TEXT_ONLY_CAPS, historyAsText)));
        }
      },
      {
        // Caller-side schema/tool errors fail identically on every provider —
        // bail immediately so the user sees the real cause, not the last
        // link's echo of the same error.
        isFatal: (err) => {
          const msg = errMsg(err);
          return /\b400\b/.test(msg) &&
            /(invalid|validation|malformed|unrecognized|duplicate function|tool.*schema|parameter)/i.test(msg);
        },
        onLinkFailed: ({ link, error }, { fatal }) => {
          if (!fatal) log.warn(`Chat: link "${link.label}" failed (${errMsg(error).slice(0, 200)}), trying next`);
        },
        onRecovered: (l) => log.info(`Chat: recovered via fallback link "${l.label}"`),
        // All links exhausted — surface a combined diagnostic so the user can see
        // what each provider in the chain rejected and why.
        exhausted: (failures) => {
          const summary = failures
            .map((f, i) => `  [${i + 1}] ${f.link.label}: ${errMsg(f.error).slice(0, 300)}`)
            .join("\n");
          return new Error(`All chat providers failed:\n${summary}`);
        },
      },
    );
  }

  /** Slot contents per (slots, caps) — the tool loop calls the same link
   *  several times per turn, and each fill reads and encodes the files. */
  private slotCache = new WeakMap<readonly AttachmentSlot[], Map<string, FilledSlots>>();

  private filledSlotsFor(slots: AttachmentSlot[], caps: { vision: boolean; pdf: boolean; video: boolean }, historyAsText: boolean): FilledSlots {
    let perCaps = this.slotCache.get(slots);
    if (!perCaps) {
      perCaps = new Map();
      this.slotCache.set(slots, perCaps);
    }
    const key = `${+caps.vision}${+caps.pdf}${+caps.video}${+historyAsText}`;
    let filled = perCaps.get(key);
    if (!filled) {
      filled = fillSlots(slots, caps, { historyAsText });
      perCaps.set(key, filled);
    }
    return filled;
  }

  /** Bind the attachments a message is about to reference (400 on a bad id). */
  private bindAttachments(ids: readonly string[] | undefined): AttachmentRecord[] {
    if (!ids || ids.length === 0) return [];
    const svc = getAttachmentService();
    if (!svc) throw new Error("Attachments are not available in this kernel");
    return svc.bind(ids);
  }

  private attachmentRecords(ids: readonly string[]): AttachmentRecord[] {
    if (ids.length === 0) return [];
    return getAttachmentService()?.getRecords(ids) ?? [];
  }

  /** Attachment ids referenced by an episode's user messages. */
  private episodeAttachmentIds(episodeId: string): string[] {
    const rows = this.db
      .prepare("SELECT content FROM chat_messages WHERE episode_id = ? AND role = 'user' AND content LIKE '{%'")
      .all(episodeId) as Array<{ content: string }>;
    const ids = new Set<string>();
    for (const r of rows) for (const id of parseEnvelope(r.content)?.attachments ?? []) ids.add(id);
    return [...ids];
  }

  /**
   * Messages for the dashboard: each user message whose envelope references
   * attachments gets `attachments: AttachmentMeta[]` (ids that no longer
   * resolve are left out). `content` stays as stored.
   */
  withAttachmentMetas(messages: Message[]): Array<Message & { attachments?: AttachmentMeta[] }> {
    const svc = getAttachmentService();
    if (!svc) return messages;
    return messages.map((m) => {
      if (m.role !== "user") return m;
      const ids = parseEnvelope(m.content)?.attachments ?? [];
      if (ids.length === 0) return m;
      return { ...m, attachments: svc.getRecords(ids).map((r) => svc.toMeta(r)) };
    });
  }

  /**
   * The system prompt both chat paths send: SOUL (+ user systemPrompt) with
   * today's date, then the retrieved-context block (sync path only), distilled
   * recall, the identity guard, the external-content notice and — when given —
   * the episode's instructions,
   * joined by blank lines.
   */
  private buildSystemPrompt(opts: {
    contextText?: string;
    identityProvider: string;
    modelHint: string;
    episodeInstructions?: string;
  }): string {
    const lang = this.config.language;
    const todayStr = localDate();
    const todayLine = promptTodayDate(lang, todayStr);
    // Already-stamped check covers both ES/EN flavors so flipping the kernel
    // language mid-process doesn't double-stamp.
    const alreadyStamped = this.systemPrompt.includes("Today's date") ||
      this.systemPrompt.includes("Fecha de hoy");
    const dynamicSystemPrompt = alreadyStamped
      ? this.systemPrompt
      : `${this.systemPrompt}\n${todayLine}`;

    const systemParts: string[] = [dynamicSystemPrompt];
    if (opts.contextText) {
      systemParts.push(opts.contextText);
    }
    // Inject distilled durable facts (session_stop output). This is what
    // makes the memory layer actually useful at runtime — without it
    // chat_distilled_facts is just a diary the dashboard reads. Best-effort:
    // any failure leaves the prompt unchanged rather than blocking the chat.
    if (this.distiller) {
      try {
        const recall = this.distiller.formatForPrompt(this.memoryRecallLimit);
        if (recall) systemParts.push(recall);
      } catch (err) {
        log.warn(`Memory recall injection failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // Identity guard: the chat episode keeps history across provider switches,
    // so when the user asks "which model are you?" the new provider may parrot
    // a previous response from a different model (e.g. Grok claiming to be
    // Claude because Claude said so earlier in the same chat). Tell each model
    // who it actually is at call time so it answers truthfully.
    systemParts.push(promptChatIdentity(lang, opts.identityProvider, opts.modelHint));
    // Tool results (mails, posts, feeds, peers) arrive inside <external> elements:
    // say once what that means, unless the configured prompt already does.
    if (!dynamicSystemPrompt.includes(EXTERNAL_CONTENT_NOTICE)) systemParts.push(EXTERNAL_CONTENT_NOTICE);
    if (opts.episodeInstructions && opts.episodeInstructions.trim()) {
      const header = byLang(lang, { es: "## Instrucciones del episodio", en: "## Episode instructions", nl: "## Instructies voor de episode" });
      systemParts.push(`${header}\n${opts.episodeInstructions.trim()}`);
    }
    return systemParts.join("\n\n");
  }

  private getExtractionProvider(fallbackName: string): ChatLlmProvider | null {
    // Use extraction-specific model if configured, otherwise fall back
    const extractionModel = this.config.chat.extractionModel;
    if (extractionModel) {
      // Try to find a provider that supports the extraction model
      const provider = resolveProvider(this.providers, this.defaultProvider);
      return provider;
    }
    return resolveProvider(this.providers, fallbackName);
  }

  private async createMemoryNodes(
    episodeId: string,
    userMsg: Message,
    assistantMsg: Message,
  ): Promise<void> {
    if (!this.knowledge.available) return;

    try {
      // Embed both messages with the client chat memory follows (manager.ts).
      const embedder = this.embedder;
      const model = embedder.model;
      const texts = [userMsg.content, assistantMsg.content];
      const vectors: number[][] = await embedder.embed(texts);

      // Create user memory
      await this.knowledge.createMemoryNode({
        id: userMsg.id,
        episode_id: episodeId,
        role: userMsg.role,
        content: userMsg.content,
        embedding: vectors[0],
        embedding_model: model,
        created_at: userMsg.created_at,
      });

      // Create assistant memory
      await this.knowledge.createMemoryNode({
        id: assistantMsg.id,
        episode_id: episodeId,
        role: assistantMsg.role,
        content: assistantMsg.content,
        embedding: vectors[1],
        embedding_model: model,
        created_at: assistantMsg.created_at,
      });

      // Link temporal chain
      const prevId = this.lastMemoryId.get(episodeId);
      if (prevId) {
        await this.knowledge.linkMemoryChain(prevId, userMsg.id);
      }
      await this.knowledge.linkMemoryChain(userMsg.id, assistantMsg.id);
      this.lastMemoryId.set(episodeId, assistantMsg.id);
    } catch (err) {
      log.warn(`Failed to create memory nodes: ${err}`);
    }
  }

  /**
   * An untitled episode gets the first message's 60-char cut right away, so
   * the sidebar is never blank. Then, for titles the system wrote, the titler
   * names it by subject at the counts in TITLE_AT.
   */
  private titleAfterTurn(episodeId: string, userMessage: string): void {
    const ep = this.db
      .prepare("SELECT title, title_auto, message_count FROM chat_episodes WHERE id = ?")
      .get(episodeId) as { title: string; title_auto: number; message_count: number } | undefined;
    if (!ep) return;
    if (!ep.title) {
      const cut = userMessage.length > 60 ? userMessage.slice(0, 57) + "..." : userMessage;
      this.db
        .prepare("UPDATE chat_episodes SET title = ?, title_auto = 1, updated_at = ? WHERE id = ? AND title = ''")
        .run(cut, isoNow(), episodeId);
      ep.title_auto = 1;
    }
    if (this.titler && ep.title_auto === 1 && (TITLE_AT as readonly number[]).includes(ep.message_count)) {
      this.titler.request(episodeId);
    }
  }
}

/** Claude Code could not resume the episode's session: no account holds its transcript. */
export function looksLikeMissingSession(err: unknown): boolean {
  return /No conversation found with session ID/i.test(err instanceof Error ? err.message : String(err));
}
