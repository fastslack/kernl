/**
 * Live check of prompt caching on the Claude chat adapter: runs a real
 * multi-turn tool loop against the Anthropic API and shows, turn by turn,
 * how much of the prompt was read back from the cache.
 *
 *   ANTHROPIC_API_KEY=sk-ant-... bun scripts/smoke-prompt-cache.ts [model]
 *
 * Exit 0 when every turn after the first reads the earlier prefix from the
 * cache, including the turns that carry the budget warning (it must not
 * break the prefix). Costs a few cents: ~6 calls on a ~5k-token prompt.
 *
 * It pins the adapter directly (like a benchmark), not through llm(): the
 * point is to see the exact request this adapter builds.
 */
import { ChatClaudeProvider } from "../src/core/llm/chat-claude.js";
import { runToolLoop } from "../src/core/llm/tool-loop.js";
import type { ChatCompletionResult, ChatMessage, ChatCompletionOptions } from "../src/core/llm/chat-types.js";

const key = process.env.ANTHROPIC_API_KEY ?? "";
if (!key) {
  console.error("Set ANTHROPIC_API_KEY.");
  process.exit(2);
}
const model = process.argv[2] ?? "claude-sonnet-4-5";

// Past every model's minimum cacheable prefix (4096 tokens on the smallest).
const filler = Array.from({ length: 220 }, (_, i) =>
  `Rule ${i + 1}: keep the record of step ${i + 1} exactly as the tool returns it, without paraphrase.`,
).join("\n");
const systemText = `You are a test agent. Follow the task exactly.\n\n${filler}`;

const inner = new ChatClaudeProvider(key, model);
type Turn = { input: number; cacheRead: number; cacheWrite: number; output: number; note: boolean };
const turns: Turn[] = [];
const provider = {
  name: "claude",
  available: () => true,
  getDefaultModel: () => model,
  async chatCompletion(messages: ChatMessage[], opts?: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const r = await inner.chatCompletion(messages, opts);
    const last = messages[messages.length - 1];
    turns.push({
      input: r.input_tokens ?? 0,
      cacheRead: r.cache_read_tokens ?? 0,
      cacheWrite: r.cache_write_tokens ?? 0,
      output: r.output_tokens ?? 0,
      note: Array.isArray(last?.content) && last.content.some((b) => b.type === "text" && b.text.startsWith("[BUDGET")),
    });
    return r;
  },
};

const result = await runToolLoop({
  provider,
  systemText,
  model,
  messages: [{
    role: "user",
    content: "Call the `step` tool with n=1, then n=2, then n=3, then n=4, then n=5, one call per turn. " +
      "After the fifth result, answer with the five codes joined by commas.",
  }],
  tools: [{
    name: "step",
    description: "Returns the code for step n.",
    input_schema: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
  }],
  executeTool: async (_name, input) => ({ text: `code-${Number(input.n) * 7}`, isError: false }),
  budgets: { maxIterations: 7, maxTokens: 500_000, maxErrors: 3, timeoutMs: 180_000, maxOutputTokens: 512 },
  caller: "smoke:prompt-cache",
});

console.log(`model ${model}, ${turns.length} turns, status ${result.status}`);
console.log("turn  input  cache_read  cache_write  output  budget_note");
turns.forEach((t, i) =>
  console.log(`${String(i + 1).padStart(4)}  ${String(t.input).padStart(5)}  ${String(t.cacheRead).padStart(10)}  ${String(t.cacheWrite).padStart(11)}  ${String(t.output).padStart(6)}  ${t.note ? "yes" : ""}`),
);
const sent = turns.reduce((s, t) => s + t.input + t.cacheRead + t.cacheWrite, 0);
const read = turns.reduce((s, t) => s + t.cacheRead, 0);
const written = turns.reduce((s, t) => s + t.cacheWrite, 0);
const uncached = turns.reduce((s, t) => s + t.input, 0);
// Input-price units: what the prompt cost with the cache vs. without it.
const withCache = uncached + read * 0.1 + written * 1.25;
console.log(`prompt tokens ${sent}: ${read} read from cache, ${written} written, ${uncached} uncached`);
console.log(`prompt cost with cache ≈ ${Math.round((withCache / sent) * 100)}% of the same run without it`);
console.log(`final: ${result.finalContent.slice(0, 120)}`);

const misses = turns.slice(1).filter((t) => t.cacheRead === 0);
if (turns.length < 3 || misses.length > 0) {
  console.error(`FAIL: ${misses.length} turn(s) after the first read nothing from the cache.`);
  process.exit(1);
}
if (!turns.some((t) => t.note)) console.warn("note: no turn carried the budget warning this time.");
console.log("OK: every turn after the first read the prefix from the cache.");
