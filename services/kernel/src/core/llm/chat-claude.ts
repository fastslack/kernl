/** Anthropic Messages API chat adapter (API key, metered). */
import type { ChatMessage, ChatCompletionResult, ChatCompletionOptions, ToolUseBlock } from "./chat-types.js";
import { ADAPTER_TIMEOUT_MS, truncateTools, type ChatLlmProvider } from "./chat-provider.js";
import { retryWithBackoff } from "./retry.js";
import { isQuotaExhaustion, markProviderExhausted } from "./provider-quota.js";

// ── Claude ───────────────────────────────────────────

const CLAUDE_API_URL = "https://api.anthropic.com/v1/messages";
export const CLAUDE_DEFAULT_MODEL = "claude-sonnet-4-20250514";

/**
 * Prompt caching. A tool loop re-sends the tools, the system prompt and the
 * whole history on every turn; marked here, everything up to a mark is read
 * back from Anthropic's cache at a tenth of the input price for 5 minutes.
 * Three of the four marks a request may carry: the tool list, the system
 * prompt and the history. A prompt shorter than the model's minimum is
 * simply not cached, so the marks cost nothing on small calls.
 */
const CACHE_POINT = { cache_control: { type: "ephemeral" } } as const;

/**
 * The history mark goes on the last tool result of the last message, or on
 * its last block when it has none. A note the loop adds for one turn only
 * (the budget warning, see withTurnNote) comes after the tool results, so it
 * stays outside the cached prefix that the next turn will send again.
 */
export function withHistoryCachePoint(messages: ChatMessage[]): Array<{ role: string; content: unknown }> {
  const out: Array<{ role: string; content: unknown }> = messages.map((m) => ({ role: m.role, content: m.content }));
  const last = out[out.length - 1];
  if (!last) return out;
  const blocks: Array<Record<string, unknown>> = typeof last.content === "string"
    ? [{ type: "text", text: last.content }]
    : (last.content as Array<Record<string, unknown>>).map((b) => ({ ...b }));
  if (blocks.length === 0) return out;
  let at = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].type === "tool_result") { at = i; break; }
  }
  if (at < 0) at = blocks.length - 1;
  // An empty text block cannot carry a mark (the API refuses it).
  if (blocks[at].type === "text" && !blocks[at].text) return out;
  blocks[at] = { ...blocks[at], ...CACHE_POINT };
  last.content = blocks;
  return out;
}

export class ChatClaudeProvider implements ChatLlmProvider {
  readonly name = "claude";

  constructor(
    private apiKey: string,
    private defaultModel: string = CLAUDE_DEFAULT_MODEL,
  ) {}

  getDefaultModel(): string { return this.defaultModel; }

  available(): boolean {
    return this.apiKey.length > 0;
  }

  async chatCompletion(
    messages: ChatMessage[],
    opts?: ChatCompletionOptions,
  ): Promise<ChatCompletionResult> {
    const model = opts?.model || this.defaultModel;

    // Claude API separates system from messages
    const systemMessages = messages.filter((m) => m.role === "system");
    const chatMessages = messages.filter((m) => m.role !== "system");
    const system =
      opts?.system ||
      systemMessages
        .map((m) => (typeof m.content === "string" ? m.content : ""))
        .filter(Boolean)
        .join("\n\n") ||
      undefined;

    const body: Record<string, unknown> = {
      model,
      max_tokens: opts?.max_tokens ?? 4096,
      ...(system && { system: [{ type: "text", text: system, ...CACHE_POINT }] }),
      messages: withHistoryCachePoint(chatMessages),
      ...(opts?.temperature !== undefined && {
        temperature: opts.temperature,
      }),
    };

    // Add tools if provided. Force sequential tool use — parallel tool_use
    // has been observed to make agents repeat identical batch calls instead
    // of processing results between turns. Truncate to Claude's safe cap
    // so a misconfigured `allowed_tools: []` agent doesn't bloat the system
    // prompt past the context window.
    if (opts?.tools && opts.tools.length > 0) {
      const sent = truncateTools("claude", opts.tools);
      body.tools = sent.map((t, i) => (i === sent.length - 1 ? { ...t, ...CACHE_POINT } : t));
      body.tool_choice = { type: "auto", disable_parallel_tool_use: true };
    }


    const resp = await retryWithBackoff(
      () => fetch(CLAUDE_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": this.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ADAPTER_TIMEOUT_MS),
      }),
      opts?.onRateLimitWait,
    );

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      const message = `Claude API error ${resp.status}: ${errBody}`;
      if (isQuotaExhaustion(message)) markProviderExhausted("claude");
      throw new Error(message);
    }

    const data = (await resp.json()) as {
      content: Array<{
        type: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      model: string;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
      stop_reason?: string;
    };

    // Extract text content
    const content = data.content
      ?.filter((c) => c.type === "text")
      ?.map((c) => c.text ?? "")
      .join("") ?? "";

    // Extract tool_use blocks
    const toolCalls: ToolUseBlock[] = data.content
      ?.filter((c) => c.type === "tool_use")
      ?.map((c) => ({
        type: "tool_use" as const,
        id: c.id!,
        name: c.name!,
        input: c.input ?? {},
      })) ?? [];

    // input_tokens counts only what came after the last cache hit; the
    // prompt the model read is all three. Budgets (and the run's tokens_used)
    // measure the prompt, as they did before caching and as OpenAI's
    // prompt_tokens does; the call log keeps the split for the cost.
    const tokens =
      (data.usage?.input_tokens ?? 0) +
      (data.usage?.cache_read_input_tokens ?? 0) +
      (data.usage?.cache_creation_input_tokens ?? 0) +
      (data.usage?.output_tokens ?? 0);

    return {
      content,
      model: data.model ?? model,
      tokens_used: tokens,
      input_tokens: data.usage?.input_tokens,
      output_tokens: data.usage?.output_tokens,
      cache_read_tokens: data.usage?.cache_read_input_tokens,
      cache_write_tokens: data.usage?.cache_creation_input_tokens,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
      stop_reason: data.stop_reason,
    };
  }
}
