/** OpenAI chat/completions adapter — OpenAI itself and every compatible API
 *  (NVIDIA, Groq, Gemini, xAI, DeepSeek, Ollama, …), keyed by `name`. */
import type { ChatMessage, ChatCompletionResult, ChatCompletionOptions, ToolUseBlock } from "./chat-types.js";
import { ADAPTER_TIMEOUT_MS, truncateTools, type ChatLlmProvider } from "./chat-provider.js";
import { kernelMessagesToOpenAi, kernelMessagesToResponsesInput } from "./chat-messages.js";
import { applyModelQuirks, getCatalogEntry } from "./provider-catalog.js";
import { stripReasoning } from "./strip-reasoning.js";
import { retryWithBackoff } from "./retry.js";
import { isQuotaExhaustion, markProviderExhausted } from "./provider-quota.js";

// ── OpenAI ───────────────────────────────────────────

const OPENAI_DEFAULT_BASE = "https://api.openai.com/v1";
const OPENAI_DEFAULT_MODEL = "gpt-4o-mini";

export class ChatOpenAiProvider implements ChatLlmProvider {
  readonly name: string;

  constructor(
    protected apiKey: string,
    protected baseUrl: string = OPENAI_DEFAULT_BASE,
    protected defaultModel: string = OPENAI_DEFAULT_MODEL,
    name: string = "openai",
  ) {
    this.name = name;
  }

  getDefaultModel(): string { return this.defaultModel; }

  available(): boolean {
    return this.apiKey.length > 0;
  }

  async chatCompletion(
    messages: ChatMessage[],
    opts?: ChatCompletionOptions,
  ): Promise<ChatCompletionResult> {
    const model = opts?.model || this.defaultModel;
    if (usesResponsesApi(this.name, model, (opts?.tools?.length ?? 0) > 0)) return this.responsesCompletion(messages, model, opts);
    const url = `${this.baseUrl.replace(/\/+$/, "")}/chat/completions`;

    const apiMessages: Array<Record<string, unknown>> = [];
    if (opts?.system) {
      apiMessages.push({ role: "system", content: opts.system });
    }
    apiMessages.push(...kernelMessagesToOpenAi(messages));

    const body: Record<string, unknown> = {
      model,
      max_tokens: opts?.max_tokens ?? 4096,
      messages: apiMessages,
    };
    if (opts?.temperature !== undefined) body.temperature = opts.temperature;
    // Per-model request tweaks the provider documents (sampling, template
    // flags). The caller's own temperature still wins.
    applyModelQuirks(body, this.name, model);
    if (opts?.skipReasoning && getCatalogEntry(this.name)?.reasoningSwitch) body.reasoning = { enabled: false };
    // Pass tools in OpenAI format if provided (sequential tool calls only).
    // truncateTools applies the right cap per slug — openai 128, grok 64,
    // nvidia 64 (Grok/NVIDIA inherit ChatOpenAiProvider but pass their
    // own `this.name` so the right cap kicks in).
    if (opts?.tools && opts.tools.length > 0) {
      const tools = truncateTools(this.name, opts.tools);
      body.tools = tools.map(t => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.input_schema },
      }));
      if (!getCatalogEntry(this.name)?.omitParallelToolCalls) body.parallel_tool_calls = false;
    }
    fitOpenAiParams(body, this.name, model);

    const resp = await retryWithBackoff(
      () => fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ADAPTER_TIMEOUT_MS),
      }),
      opts?.onRateLimitWait,
    );

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      const message = `${this.name} API error ${resp.status}: ${errBody}`;
      // Out of quota for the day → bench the provider so resolveProvider falls
      // back. A plain 429 is a rate limit and only backs off (provider-health).
      if (isQuotaExhaustion(message)) markProviderExhausted(this.name);
      throw new Error(message);
    }

    const data = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
      model?: string;
      usage?: { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
    };

    const msg = data.choices?.[0]?.message;
    // Reasoning models on these endpoints (Nemotron, DeepSeek, Kimi, MiniMax)
    // can prepend a <think> block; it is scratchpad, never the answer.
    const content = stripReasoning(msg?.content ?? "");
    const tokens = data.usage?.total_tokens ?? 0;

    // Parse OpenAI-format tool_calls
    const toolCalls: ToolUseBlock[] = [];
    if (msg?.tool_calls && msg.tool_calls.length > 0) {
      for (const tc of msg.tool_calls) {
        try {
          toolCalls.push({
            type: "tool_use",
            id: tc.id || `oai-${Date.now()}`,
            name: tc.function.name,
            input: JSON.parse(tc.function.arguments || "{}"),
          });
        } catch { /* skip malformed */ }
      }
    }

    return {
      content,
      model: data.model ?? model,
      tokens_used: tokens,
      input_tokens: data.usage?.prompt_tokens,
      output_tokens: data.usage?.completion_tokens,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    };
  }

  /**
   * The same turn on the Responses API (/v1/responses), for the models that refuse tools on chat/completions while
   * they reason (see usesResponsesApi). Stateless like the chat path: the whole conversation goes every time and
   * nothing is stored at OpenAI.
   */
  private async responsesCompletion(messages: ChatMessage[], model: string, opts?: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/responses`;
    const body = buildResponsesBody(messages, model, opts, truncateTools(this.name, opts?.tools ?? []));
    const resp = await retryWithBackoff(
      () => fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ADAPTER_TIMEOUT_MS),
      }),
      opts?.onRateLimitWait,
    );
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      const message = `${this.name} API error ${resp.status}: ${errBody}`;
      if (isQuotaExhaustion(message)) markProviderExhausted(this.name);
      throw new Error(message);
    }
    return parseResponsesResult(await resp.json(), model);
  }
}

/**
 * From GPT-5.6 on, OpenAI's models reason by default and chat/completions refuses function tools while they do; they do
 * not take reasoning_effort "none" either (only low…xhigh). A turn with tools to one of them goes to /v1/responses,
 * where the model reasons and calls tools in the same turn. Turns without tools stay on chat/completions.
 */
export function usesResponsesApi(slug: string, model: string, hasTools: boolean): boolean {
  return slug === "openai" && hasTools && NO_TOOLS_WHILE_REASONING.test(model);
}

/** The Responses request for a kernel conversation: system text as instructions, tools flat, no custom sampling. */
export function buildResponsesBody(
  messages: ChatMessage[], model: string, opts: ChatCompletionOptions | undefined,
  tools: Array<{ name: string; description: string; input_schema?: Record<string, unknown> }>,
): Record<string, unknown> {
  const { instructions, input } = kernelMessagesToResponsesInput(messages);
  const system = [opts?.system, instructions].filter((x): x is string => !!x).join("\n\n");
  const body: Record<string, unknown> = {
    model,
    input,
    // The cap covers the reasoning as well as the answer (see fitOpenAiParams).
    max_output_tokens: Math.max(opts?.max_tokens ?? 4096, REASONING_MIN_TOKENS),
    store: false,
  };
  if (system) body.instructions = system;
  if (tools.length > 0) {
    // Responses functions are strict unless told otherwise: every property becomes required and the model fills
    // the optional ones with "" or [] (Editroom's set_marker read marker_id "" as "edit marker ''" and failed).
    body.tools = tools.map((t) => ({
      type: "function", name: t.name, description: t.description,
      parameters: t.input_schema ?? { type: "object", properties: {} },
      strict: false,
    }));
    body.parallel_tool_calls = false;
  }
  return body;
}

/** A Responses answer as a kernel result: the message text, the function calls as tool_use, reasoning left out. */
export function parseResponsesResult(data: unknown, model: string): ChatCompletionResult {
  const d = data as {
    output?: Array<{ type: string; content?: Array<{ type: string; text?: string }>; call_id?: string; id?: string; name?: string; arguments?: string }>;
    model?: string;
    status?: string;
    usage?: { total_tokens?: number; input_tokens?: number; output_tokens?: number };
  };
  let content = "";
  const toolCalls: ToolUseBlock[] = [];
  for (const item of d.output ?? []) {
    if (item.type === "message") {
      for (const c of item.content ?? []) if (c.type === "output_text" && typeof c.text === "string") content += c.text;
    } else if (item.type === "function_call") {
      try {
        toolCalls.push({ type: "tool_use", id: item.call_id || item.id || `oai-${Date.now()}`, name: item.name ?? "", input: JSON.parse(item.arguments || "{}") });
      } catch { /* skip malformed */ }
    }
  }
  return {
    content,
    model: d.model ?? model,
    tokens_used: d.usage?.total_tokens ?? 0,
    input_tokens: d.usage?.input_tokens,
    output_tokens: d.usage?.output_tokens,
    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
  };
}

/**
 * OpenAI's own API changed two request parameters under LifeKernl's feet:
 *
 *   - `max_tokens` is refused by the reasoning models (GPT-5, o1/o3/o4…):
 *     "Unsupported parameter: 'max_tokens' … Use 'max_completion_tokens'".
 *     Every chat model on api.openai.com accepts `max_completion_tokens`, so
 *     the official provider always gets that name.
 *   - The same reasoning models only take the default sampling: a
 *     `temperature` other than 1 (or a `top_p`) is a 400 too.
 *   - Their token cap covers the reasoning as well as the answer: a probe
 *     asking for 1024 tokens got them all spent thinking and came back empty.
 *     They get a floor of REASONING_MIN_TOKENS; only what is used is billed.
 *   - From GPT-6 on, the models reason by default and chat/completions refuses
 *     function tools while they do: a turn with tools goes to /v1/responses
 *     instead (usesResponsesApi).
 *
 * OpenAI-compatible providers (NVIDIA, Groq, OpenRouter, LM Studio…) keep
 * `max_tokens`: several of them do not know the newer name.
 */

/** Models that reason before answering and only accept default sampling. */
const REASONING = /^(gpt-([5-9]|[1-9]\d)|o[1-9])(\b|[-.])/i;
/**
 * Models that refuse tools on chat/completions while reasoning (GPT-5.6 and later): see usesResponsesApi.
 * gpt-5.6-terra answers 400 "Function tools with reasoning_effort are not supported … in /v1/chat/completions".
 */
const NO_TOOLS_WHILE_REASONING = /^gpt-(5\.([6-9]|\d{2,})|[6-9]|[1-9]\d)(\b|[-.])/i;
const REASONING_MIN_TOKENS = 8192;

export function fitOpenAiParams(body: Record<string, unknown>, slug: string, model: string): void {
  if (slug !== "openai") return;
  if ("max_tokens" in body) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
  }
  if (REASONING.test(model)) {
    if (body.temperature !== undefined && body.temperature !== 1) delete body.temperature;
    delete body.top_p;
    const cap = Number(body.max_completion_tokens);
    if (Number.isFinite(cap) && cap < REASONING_MIN_TOKENS) body.max_completion_tokens = REASONING_MIN_TOKENS;
  }
}
