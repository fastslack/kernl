import { describe, it, expect } from "bun:test";
import { runToolLoop } from "../src/core/llm/tool-loop.js";
import { PiiVault } from "../src/core/pii-vault.js";
import type { ChatCompletionResult, ChatMessage, ContentBlock } from "../src/core/llm/chat-types.js";

function scripted(script: Array<Partial<ChatCompletionResult>>) {
  let i = 0;
  const seen: ChatMessage[][] = [];
  return {
    seen,
    provider: {
      name: "fake",
      available: () => true,
      async chatCompletion(msgs: ChatMessage[]) {
        seen.push(JSON.parse(JSON.stringify(msgs)));
        const next = script[i++] ?? script[script.length - 1];
        return { content: next.content ?? "", model: "fake", tokens_used: 10, tool_calls: next.tool_calls } as ChatCompletionResult;
      },
    },
  };
}

const budgets = { maxIterations: 5, maxTokens: 1_000_000, maxErrors: 5, timeoutMs: 60_000 };
const PNG = "iVBORw0KGgo=";

function run(privacy?: PiiVault) {
  const s = scripted([
    { content: "", tool_calls: [{ type: "tool_use", id: "t1", name: "snap", input: {} }] },
    { content: "looked at it" },
  ]);
  const done = runToolLoop({
    provider: s.provider,
    systemText: "S",
    messages: [{ role: "user", content: "take a picture" }],
    tools: [{ name: "snap", description: "", input_schema: {} }],
    executeTool: async () => ({
      text: "frame captured",
      isError: false,
      images: [{ data: PNG, mimeType: "image/png" }, { data: PNG, mimeType: "image/tiff" }],
    }),
    budgets,
    privacy,
  });
  return { s, done };
}

describe("runToolLoop tool images", () => {
  it("puts a tool's pictures after its results, labelled, skipping types a model cannot read", async () => {
    const { s, done } = run();
    expect((await done).status).toBe("completed");
    const turn = s.seen[1][s.seen[1].length - 1].content as ContentBlock[];
    expect(turn.map((b) => b.type)).toEqual(["tool_result", "text", "image"]);
    expect(turn[1]).toEqual({ type: "text", text: "[Image 1 returned by snap]" });
    expect(turn[2]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } });
  });

  it("withholds them, and says so, when personal-data markers are on", async () => {
    const { s, done } = run(new PiiVault());
    expect((await done).status).toBe("completed");
    const turn = s.seen[1][s.seen[1].length - 1].content as ContentBlock[];
    expect(turn.some((b) => b.type === "image")).toBe(false);
    const result = turn.find((b) => b.type === "tool_result") as { content: string };
    expect(result.content).toContain("frame captured");
    expect(result.content).toContain("2 image(s) withheld");
  });
});
