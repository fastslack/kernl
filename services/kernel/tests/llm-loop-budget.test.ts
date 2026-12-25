import { describe, it, expect } from "bun:test";
import { runToolLoop, type LlmLoopConfig } from "../src/modules/chat/llm-loop.js";
import type { ChatCompletionResult, ChatMessage } from "../src/modules/chat/types.js";

/**
 * Build a fake ChatLlmProvider that returns scripted completions in order.
 * Each script entry is one turn's response. The caller can inspect the
 * `system` it received per turn via the `seenSystems` array.
 */
function fakeProvider(
  script: Array<Partial<ChatCompletionResult> & { content?: string }>,
  seenSystems: Array<string | undefined>,
  seenToolsFlag: Array<boolean>,
) {
  let i = 0;
  return {
    name: "fake",
    available: () => true,
    async chatCompletion(_msgs: ChatMessage[], opts?: { system?: string; tools?: unknown }) {
      seenSystems.push(opts?.system);
      seenToolsFlag.push(!!opts?.tools);
      const next = script[i++] ?? script[script.length - 1];
      return {
        content: next.content ?? "",
        model: next.model ?? "fake",
        tokens_used: next.tokens_used ?? 1,
        tool_calls: next.tool_calls,
      } as ChatCompletionResult;
    },
  };
}

describe("llm-loop iteration budget warnings", () => {
  it("does not inject any warning at low iteration count", async () => {
    const seen: Array<string | undefined> = [];
    const seenTools: boolean[] = [];
    const config: LlmLoopConfig = {
      provider: fakeProvider([{ content: "done" }], seen, seenTools),
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      executeTool: async () => ({ text: "", isError: false }),
      budgets: { maxIterations: 10, maxTokens: 1_000_000, maxErrors: 5, timeoutMs: 60_000 },
    };
    await runToolLoop(config);
    expect(seen.length).toBe(1);
    expect(seen[0]).toBe("BASE");
    expect(seen[0]).not.toContain("BUDGET");
  });

  it("injects caution at 70% threshold", async () => {
    const seen: Array<string | undefined> = [];
    const seenTools: boolean[] = [];
    // Force loop to 7/10 by emitting tool_calls until then, then a final.
    const toolTurn: Partial<ChatCompletionResult> = {
      content: "thinking",
      tool_calls: [{ type: "tool_use", id: "t1", name: "noop", input: {} }],
    };
    const finalTurn: Partial<ChatCompletionResult> = { content: "done" };
    const config: LlmLoopConfig = {
      provider: fakeProvider(
        [toolTurn, toolTurn, toolTurn, toolTurn, toolTurn, toolTurn, finalTurn],
        seen,
        seenTools,
      ),
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "noop", description: "noop", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      // Bump the loop threshold so duplicate tool calls don't abort early
      budgets: {
        maxIterations: 10,
        maxTokens: 1_000_000,
        maxErrors: 5,
        timeoutMs: 60_000,
        toolLoopThreshold: 999,
      },
    };
    await runToolLoop(config);
    // Iteration 7 → 70% → caution warning expected
    expect(seen[6]).toContain("[BUDGET:");
    // Iteration 1-6 → no warning
    for (let i = 0; i < 6; i++) expect(seen[i]).not.toContain("BUDGET");
  });

  it("injects warning at 90% threshold and runs synthesis pass on overflow", async () => {
    const seen: Array<string | undefined> = [];
    const seenTools: boolean[] = [];
    const toolTurn: Partial<ChatCompletionResult> = {
      content: "calling",
      tool_calls: [{ type: "tool_use", id: "t1", name: "noop", input: {} }],
    };
    // Always emit tool calls — the loop will hit maxIterations
    const synth: Partial<ChatCompletionResult> = { content: "FINAL ANSWER FROM SYNTHESIS" };
    // 5 tool turns + 1 synthesis turn = 6 calls. fakeProvider falls back to
    // last entry if it runs out, but we want explicit synth distinct from tool turns.
    const config: LlmLoopConfig = {
      provider: fakeProvider(
        [toolTurn, toolTurn, toolTurn, toolTurn, toolTurn, synth],
        seen,
        seenTools,
      ),
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "noop", description: "noop", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      budgets: {
        maxIterations: 5,
        maxTokens: 1_000_000,
        maxErrors: 5,
        timeoutMs: 60_000,
        toolLoopThreshold: 999,
      },
    };
    const result = await runToolLoop(config);

    // 5 main loop turns + 1 synthesis turn = 6 calls observed
    expect(seen.length).toBe(6);
    // Last call (synthesis) had tools disabled
    expect(seenTools[5]).toBe(false);
    // Synthesis system should contain the budget exhausted marker
    expect(seen[5]).toContain("[BUDGET EXHAUSTED]");
    // Final content includes synthesis output
    expect(result.finalContent).toContain("FINAL ANSWER FROM SYNTHESIS");
    expect(result.hitMaxIterations).toBe(true);
  });

  it("falls back to legacy stub if synthesis pass throws", async () => {
    const seen: Array<string | undefined> = [];
    const seenTools: boolean[] = [];
    let calls = 0;
    const failingProvider = {
      name: "failing",
      available: () => true,
      async chatCompletion(_msgs: ChatMessage[], opts?: { system?: string; tools?: unknown }) {
        seen.push(opts?.system);
        seenTools.push(!!opts?.tools);
        calls++;
        if (calls <= 3) {
          // First 3 calls: emit tool_use to keep the loop running
          return {
            content: "",
            model: "f",
            tokens_used: 1,
            tool_calls: [{ type: "tool_use" as const, id: `t${calls}`, name: "noop", input: {} }],
          } as ChatCompletionResult;
        }
        // 4th call (synthesis pass) throws
        throw new Error("synthesis network error");
      },
    };
    const config: LlmLoopConfig = {
      provider: failingProvider,
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "noop", description: "noop", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      budgets: {
        maxIterations: 3,
        maxTokens: 1_000_000,
        maxErrors: 5,
        timeoutMs: 60_000,
        toolLoopThreshold: 999,
      },
    };
    const result = await runToolLoop(config);
    expect(result.finalContent).toContain("[Reached maximum iterations]");
    expect(result.hitMaxIterations).toBe(true);
  });
});

describe("llm-loop token budget", () => {
  // Usage is only known after a call; checking the running total alone let
  // the crossing turn run in full (174k on a 150k budget).
  it("stops before a call the last turn's size says would cross the budget", async () => {
    const seen: Array<string | undefined> = [];
    const seenTools: boolean[] = [];
    const toolTurn = (n: number): Partial<ChatCompletionResult> => ({
      content: "", tokens_used: 30,
      tool_calls: [{ type: "tool_use", id: `t${n}`, name: "noop", input: { n } }],
    });
    const r = await runToolLoop({
      provider: fakeProvider([toolTurn(1), toolTurn(2), toolTurn(3), toolTurn(4), { content: "done" }], seen, seenTools),
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "noop", description: "noop", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      budgets: { maxIterations: 20, maxTokens: 100, maxErrors: 5, timeoutMs: 60_000 },
    });
    expect(seen.length).toBe(3);
    expect(r.totalTokens).toBe(90);
    expect(r.status).toBe("aborted");
    expect(r.abortReason).toMatch(/^Token budget would be exceeded/);
  });

  it("still lets a turn that fits run", async () => {
    const seen: Array<string | undefined> = [];
    const seenTools: boolean[] = [];
    const r = await runToolLoop({
      provider: fakeProvider([
        { content: "", tokens_used: 30, tool_calls: [{ type: "tool_use", id: "t1", name: "noop", input: {} }] },
        { content: "done", tokens_used: 30 },
      ], seen, seenTools),
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "noop", description: "noop", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      budgets: { maxIterations: 20, maxTokens: 60, maxErrors: 5, timeoutMs: 60_000 },
    });
    expect(r.status).toBe("completed");
    expect(r.totalTokens).toBe(60);
  });

  // A long research run used to spend its whole budget on tool calls and end
  // with no answer at all; the last turn that fits goes to the synthesis.
  it("keeps the last turn that fits for a final answer without tools", async () => {
    const seen: Array<string | undefined> = [];
    const seenTools: boolean[] = [];
    const toolTurn = (n: number): Partial<ChatCompletionResult> => ({
      content: "", tokens_used: 30,
      tool_calls: [{ type: "tool_use", id: `t${n}`, name: "noop", input: { n } }],
    });
    const r = await runToolLoop({
      provider: fakeProvider([toolTurn(1), toolTurn(2), { content: "THE ANSWER", tokens_used: 30 }], seen, seenTools),
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "noop", description: "noop", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      budgets: { maxIterations: 20, maxTokens: 100, maxErrors: 5, timeoutMs: 60_000 },
    });
    expect(seen.length).toBe(3);
    expect(seenTools[2]).toBe(false);
    expect(seen[2]).toContain("token budget");
    expect(r.status).toBe("completed");
    expect(r.finalContent).toContain("THE ANSWER");
    expect(r.totalTokens).toBe(90);
  });

  /** Two tool turns, then the final-answer call, which `final` answers. */
  async function runToWrapUp(final: () => Partial<ChatCompletionResult>) {
    const seenMaxTokens: Array<number | undefined> = [];
    let turn = 0;
    const r = await runToolLoop({
      provider: {
        name: "fake",
        available: () => true,
        async chatCompletion(_msgs: ChatMessage[], opts?: { max_tokens?: number }) {
          seenMaxTokens.push(opts?.max_tokens);
          turn++;
          const next = turn <= 2
            ? { tool_calls: [{ type: "tool_use" as const, id: `t${turn}`, name: "noop", input: { turn } }] }
            : final();
          return { content: "", model: "fake", tokens_used: 30, ...next } as ChatCompletionResult;
        },
      },
      systemText: "BASE",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "noop", description: "noop", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      budgets: { maxIterations: 20, maxTokens: 100, maxErrors: 5, timeoutMs: 60_000, maxOutputTokens: 16_384 },
    });
    return { r, seenMaxTokens };
  }

  // Without it the adapter's 4096 default applied, and a reasoning model
  // could spend all of it thinking.
  it("gives the final answer the same output limit as the other turns", async () => {
    const { r, seenMaxTokens } = await runToWrapUp(() => ({ content: "THE ANSWER" }));
    expect(seenMaxTokens).toEqual([16_384, 16_384, 16_384]);
    expect(r.status).toBe("completed");
  });

  it("says why when the final answer call fails", async () => {
    const { r } = await runToWrapUp(() => { throw new Error("upstream 503"); });
    expect(r.status).toBe("aborted");
    expect(r.abortReason).toContain("the final answer call failed: upstream 503");
    expect(r.abortReason).not.toContain("came back empty");
  });

  it("still reports an answer that really came back empty", async () => {
    const { r } = await runToWrapUp(() => ({ content: "" }));
    expect(r.status).toBe("aborted");
    expect(r.abortReason).toContain("the final answer came back empty");
  });
});
