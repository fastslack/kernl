import { describe, expect, it } from "bun:test";
import { MARKER_NOTE, PiiVault, ibanValid, luhnValid } from "../src/core/pii-vault.js";
import { runToolLoop, type LoopCheckpoint } from "../src/core/llm/tool-loop.js";
import { toolFailureWarnings } from "../src/modules/agents/executor/system-prompt.js";
import type { ChatCompletionOptions, ChatCompletionResult, ChatMessage } from "../src/core/llm/chat-types.js";

describe("PiiVault", () => {
  it("swaps each distinct value for a numbered marker and back", () => {
    const v = new PiiVault();
    const masked = v.pseudonymize("Write to ana@example.com and bob@example.org, cc ANA@example.com. Call +34 600 123 456.");
    expect(masked).toBe("Write to [EMAIL_1] and [EMAIL_2], cc [EMAIL_1]. Call [PHONE_1].");
    expect(masked).not.toContain("example");
    expect(v.restore("Sent to [EMAIL_1] and [PHONE_1]")).toBe("Sent to ana@example.com and +34 600 123 456");
    expect(v.stats()).toMatchObject({ markers: 3, substitutions: 4, byType: { EMAIL: 2, PHONE: 1 } });
  });

  it("leaves numbers that only look like a card or an IBAN", () => {
    const v = new PiiVault();
    // A millisecond timestamp fails Luhn; a hex chunk of an id fails mod-97.
    expect(v.pseudonymize("at 1764331200001 id ab12cdef")).toBe("at 1764331200001 id ab12cdef");
    expect(v.pseudonymize("card 4111 1111 1111 1111")).toBe("card [CARD_1]");
    expect(v.pseudonymize("iban GB82WEST12345698765432")).toBe("iban [IBAN_1]");
    // As people write it, in groups of four — and the same account either way.
    expect(v.pseudonymize("cuenta ES91 2100 0418 4502 0005 1332, o ES9121000418450200051332")).toBe("cuenta [IBAN_2], o [IBAN_2]");
    expect(v.pseudonymize("ref AB12 3456 7890 1234")).toBe("ref AB12 3456 7890 1234");
    // Cut short by a preview: it fails mod-97 but still names the bank and account.
    expect(v.pseudonymize("Cuenta: ES91 2100 0418")).toBe("Cuenta: [IBAN_3]");
    expect(v.pseudonymize("Cuenta: ES91 2100 04")).toBe("Cuenta: [IBAN_4]");
    // One group is not enough to tell it from a code.
    expect(v.pseudonymize("lote ES91 2100")).toBe("lote ES91 2100");
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(ibanValid("GB82WEST12345698765432")).toBe(true);
    expect(ibanValid("GB82WEST12345698765433")).toBe(false);
  });

  it("restores through nested tool arguments and leaves unknown markers alone", () => {
    const v = new PiiVault();
    v.pseudonymize("ana@example.com");
    expect(v.restoreDeep({ to: ["[EMAIL_1]"], body: { text: "hi [EMAIL_1] [EMAIL_9]" }, n: 3 })).toEqual({
      to: ["ana@example.com"],
      body: { text: "hi ana@example.com [EMAIL_9]" },
      n: 3,
    });
  });

  it("picks up where a snapshot left off", () => {
    const a = new PiiVault();
    a.pseudonymize("ana@example.com");
    const b = new PiiVault(undefined, a.snapshot());
    expect(b.pseudonymize("ana@example.com, zoe@example.com")).toBe("[EMAIL_1], [EMAIL_2]");
    expect(b.restore("[EMAIL_1]")).toBe("ana@example.com");
  });
});

describe("system prompt history", () => {
  it("masks a value before cutting it, so half of it cannot slip through", () => {
    const v = new PiiVault();
    // The email straddles the 200-character cut of the last error.
    const lastError = `${"x".repeat(185)} contact ana.ejemplo@example.com for access`;
    const ctx = {
      agent: { allowed_tools: JSON.stringify(["kernel_mail_send"]) },
      service: { getToolFailures: () => [{ tool: "kernel_mail_send", runs: 3, failedRuns: 2, lastError }] },
      lang: "en",
    } as unknown as Parameters<typeof toolFailureWarnings>[0];
    const plain = toolFailureWarnings(ctx) as string;
    expect(plain).toContain("contact ana.ej\n");
    const masked = toolFailureWarnings({ ...ctx, mask: (t) => v.pseudonymize(t) }) as string;
    expect(masked).not.toContain("ana.ej");
    // The cut lands inside the marker, which is dropped rather than half-written.
    expect(masked).toContain("contact \n</external>");
    const whole = toolFailureWarnings({
      ...ctx,
      service: { getToolFailures: () => [{ tool: "kernel_mail_send", runs: 3, failedRuns: 2, lastError: "write ana.ejemplo@example.com" }] },
      mask: (t: string) => v.pseudonymize(t),
    } as unknown as typeof ctx) as string;
    expect(whole).toContain("write [EMAIL_1]");
  });
});

describe("runToolLoop with privacy", () => {
  it("shows the model markers only and hands tools the real values", async () => {
    const seen: Array<{ msgs: ChatMessage[]; opts: ChatCompletionOptions }> = [];
    const turns: Array<Partial<ChatCompletionResult>> = [
      { content: "", tool_calls: [{ type: "tool_use", id: "t1", name: "lookup", input: { email: "[EMAIL_1]" } }] },
      { content: "", tool_calls: [{ type: "tool_use", id: "t2", name: "send", input: { to: "[PHONE_1]", text: "hi [EMAIL_1]" } }] },
      { content: "Texted [PHONE_1] about [EMAIL_1]." },
    ];
    let i = 0;
    const provider = {
      name: "fake",
      available: () => true,
      async chatCompletion(msgs: ChatMessage[], opts: ChatCompletionOptions) {
        seen.push({ msgs: JSON.parse(JSON.stringify(msgs)), opts });
        const next = turns[i++];
        return { content: next.content ?? "", model: "fake", tokens_used: 10, tool_calls: next.tool_calls } as ChatCompletionResult;
      },
    };
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
    const logged: string[] = [];
    const checkpoints: LoopCheckpoint[] = [];
    const result = await runToolLoop({
      provider,
      systemText: "Owner: owner@example.com",
      messages: [{ role: "user", content: "Text the contact behind ana@example.com" }],
      tools: [
        { name: "lookup", description: "find a contact", input_schema: {} },
        { name: "send", description: "send a text", input_schema: {} },
      ],
      executeTool: async (name, input) => {
        calls.push({ name, input });
        return { text: name === "lookup" ? "Ana, phone +34 600 123 456" : "sent", isError: false };
      },
      budgets: { maxIterations: 10, maxTokens: 1_000_000, maxErrors: 5, timeoutMs: 60_000 },
      privacy: new PiiVault(),
      hooks: {
        onToolResult: (p) => logged.push(p.text),
        onCheckpoint: (c) => checkpoints.push(JSON.parse(JSON.stringify(c))),
      },
    });

    const sentToModel = JSON.stringify(seen);
    expect(sentToModel).not.toContain("@example.");
    expect(sentToModel).not.toContain("600 123");
    expect(seen[0].opts.system).toBe(`Owner: [EMAIL_1]\n\n${MARKER_NOTE}`);
    expect(seen[0].msgs[0].content).toBe("Text the contact behind [EMAIL_2]");
    expect(sentToModel).toContain("Ana, phone [PHONE_1]");

    // Markers in the first call's arguments map to the system prompt's email:
    // the vault numbers values in the order it meets them.
    expect(calls[0]).toEqual({ name: "lookup", input: { email: "owner@example.com" } });
    expect(calls[1]).toEqual({ name: "send", input: { to: "+34 600 123 456", text: "hi owner@example.com" } });
    expect(logged[0]).toBe("Ana, phone +34 600 123 456");
    expect(result.finalContent).toBe("Texted +34 600 123 456 about owner@example.com.");
    expect(result.privacy).toMatchObject({ markers: 3 });

    const last = checkpoints[checkpoints.length - 1];
    expect(JSON.stringify(last.messages)).not.toContain("@example.");
    expect(last.piiVault).toContainEqual(["[PHONE_1]", "+34 600 123 456"]);
  });

  it("counts the tool definitions it sends and what each tool put in the history", async () => {
    let i = 0;
    const provider = {
      name: "fake",
      available: () => true,
      async chatCompletion() {
        const turn = i++ === 0
          ? { content: "", tool_calls: [{ type: "tool_use" as const, id: "a", name: "work", input: {} }] }
          : { content: "done" };
        return { model: "fake", tokens_used: 10, ...turn } as ChatCompletionResult;
      },
    };
    const tools = [{ name: "work", description: "x".repeat(400), input_schema: {} }];
    const result = await runToolLoop({
      provider,
      systemText: "s",
      messages: [{ role: "user", content: "go" }],
      tools,
      executeTool: async () => ({ text: "y".repeat(800), isError: false }),
      budgets: { maxIterations: 10, maxTokens: 1_000_000, maxErrors: 5, timeoutMs: 60_000 },
    });
    const perCall = Math.ceil(JSON.stringify(tools).length / 4);
    expect(result.context).toEqual({ llmCalls: 2, toolDefTokens: 2 * perCall, toolResultTokens: { work: 200 } });
    expect(result.privacy).toBeUndefined();
  });
});
