/**
 * Recognising "this failed because the LLM isn't set up" so the UI can offer
 * the fix instead of only naming the problem.
 *
 * The kernel already writes the instruction into the error ("Configure a
 * provider that supports tools (Settings → AI)") but prose is not a button:
 * the 3D flow truncates the card preview at 140 characters — exactly where the
 * instruction lives — and nothing anywhere links to the screen.
 *
 * The signatures are the kernel's own strings; see `llm-error.test.ts`, which
 * quotes them verbatim so a reword on the kernel side fails a test here rather
 * than quietly dropping the chip.
 */

/** Deep link to the card that actually configures providers. */
export const LLM_SETTINGS_HREF = "/settings?section=ai&card=providers";

/** Errors that can only mean "no usable LLM is configured". */
const CONFIG_SIGNATURES = [
  /no (?:available )?llm provider/i,
  /no llm provider is configured/i,
  /provider not configured/i,
];

/**
 * Auth and quota failures. On their own these say nothing — a tool calling a
 * third-party API gets 401s all day — so they only count when the same text
 * also names the LLM layer.
 */
const CREDENTIAL_SIGNATURES = [
  /\b401\b/,
  /unauthorized/i,
  /invalid api[_ -]?key/i,
  /insufficient_quota/i,
  /quota exceeded/i,
];

const LLM_CONTEXT = /\b(llm|provider|api[_ -]?key|anthropic|openai|openrouter|gemini|grok|claude_code)\b/i;

/** True when the failure is the LLM configuration, not the work being done. */
export function isLlmConfigError(text: string | null | undefined): boolean {
  if (!text) return false;
  if (CONFIG_SIGNATURES.some((re) => re.test(text))) return true;
  return CREDENTIAL_SIGNATURES.some((re) => re.test(text)) && LLM_CONTEXT.test(text);
}

/** Why a chat turn got no answer, or null when the text is not an LLM failure. */
export type ChatErrorCode = "kernel" | "auth" | "quota" | "busy" | "model" | "timeout" | "too_long" | "empty" | "network" | "no_tools" | "no_session" | "checking" | "not_ready";

const LLM_FAILURE = /API error \d{3}|All chat providers failed|did not respond in \d+ms/;
const CHAT_RULES: Array<[RegExp, ChatErrorCode]> = [
  [/not logged in|\/login\b|no active session|oauth session expired/i, "no_session"],
  [/returned an empty answer/i, "empty"],
  [/no (?:available )?llm provider|provider not configured/i, "not_ready"],
  [/model_access_denied/i, "model"],
  [/API error 40[13]\b.*?(?:credit|quota|billing|spending)/i, "quota"],
  [/API error 40[13]\b|invalid[_ -]?api[_ -]?key|unauthenticated/i, "auth"],
  [/API error (?:402|429)\b|insufficient[_ ]?(?:quota|balance)|rate[_ ]?limit/i, "quota"],
  [/API error 413\b|request_too_large|output_limit_exceeded|context_length_exceeded|(?:maximum|max) context length|(?:prompt|input) is too long/i, "too_long"],
  [/API error 404\b|model_not_found|model_not_free|model[^\n]{0,60}(?:not found|does not exist|not available)/i, "model"],
  [/API error 5\d\d\b|overloaded|no_free_candidates/i, "busy"],
  [/timed? ?out|did not respond|TimeoutError|AbortError/i, "timeout"],
  [/unable to connect|ECONN|ENOTFOUND|getaddrinfo|fetch failed|socket|network/i, "network"],
];

/**
 * The gate answers `llm_not_configured` with the readiness verdict in the body;
 * everything else arrives as the provider's own text.
 */
export function chatErrorCode(text: string, body?: { reason?: string; detail?: string }): ChatErrorCode | null {
  if (text === "llm_not_configured") {
    if (body?.reason === "unknown") return "checking";
    if (body?.reason === "no-tool-call" || body?.reason === "no-tool-capable") return "no_tools";
    if (body?.reason === "no-provider" || !body?.reason) return "not_ready";
    const code = match(body.detail ?? "");
    return code ?? (body.reason === "auth" ? "auth" : "network");
  }
  // The browser's own words when LifeKernl does not answer (Chrome, Safari, Firefox).
  if (/^(Failed to fetch|Load failed|NetworkError when attempting)/i.test(text)) return "kernel";
  // The first provider in the list is the one the user picked.
  const own = /\[1\] ([^\n]*)/.exec(text)?.[1] ?? text;
  const code = match(own);
  if (code === "empty" || code === "not_ready" || code === "no_session") return code;
  return LLM_FAILURE.test(text) ? code : null;
}

const match = (text: string): ChatErrorCode | null => CHAT_RULES.find(([re]) => re.test(text))?.[1] ?? null;

/** Failures fixed in Settings; the rest are fixed by sending again. */
export const needsAiSettings = (code: ChatErrorCode): boolean =>
  ["auth", "quota", "model", "no_tools", "no_session", "not_ready"].includes(code);
