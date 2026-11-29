import { afterEach, describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { z } from "zod";
import { runToolLoop, DONE_CHECK_MARK, type DoneCheckVerdict } from "../src/core/llm/tool-loop.js";
import type { ChatCompletionResult, ChatMessage } from "../src/core/llm/chat-types.js";
import { agentDoneCheck } from "../src/modules/agents/agent-fields.js";
import { runDoneCheck } from "../src/modules/agents/executor/done-check.js";
import { createMetaModule } from "../src/modules/meta/index.js";
import { setCodeSkillStore } from "../src/modules/meta/code-skills.js";
import type { ModuleContext, ToolDefinition, ToolResult } from "../src/core/types.js";

function scripted(script: Array<Partial<ChatCompletionResult>>) {
  let i = 0;
  const seen: ChatMessage[][] = [];
  return {
    seen,
    calls: () => i,
    provider: {
      name: "fake",
      available: () => true,
      async chatCompletion(msgs: ChatMessage[]) {
        seen.push(JSON.parse(JSON.stringify(msgs)));
        const next = script[i++] ?? script[script.length - 1];
        return {
          content: next.content ?? "",
          model: "fake",
          tokens_used: next.tokens_used ?? 10,
          tool_calls: next.tool_calls,
        } as ChatCompletionResult;
      },
    },
  };
}

const budgets = { maxIterations: 10, maxTokens: 1_000_000, maxErrors: 5, timeoutMs: 60_000 };

const toolTurn = (id: string): Partial<ChatCompletionResult> => ({
  content: "",
  tool_calls: [{ type: "tool_use" as const, id, name: "work", input: { id } }],
});

function verdicts(...vs: DoneCheckVerdict[]) {
  const answers: string[] = [];
  let i = 0;
  return {
    answers,
    run: async (answer: string) => {
      answers.push(answer);
      return vs[i++] ?? vs[vs.length - 1];
    },
  };
}

function loop(provider: ReturnType<typeof scripted>["provider"], doneCheck: Parameters<typeof runToolLoop>[0]["doneCheck"], events: unknown[] = []) {
  return runToolLoop({
    provider,
    systemText: "S",
    messages: [{ role: "user", content: "goal" }],
    tools: [{ name: "work", description: "", input_schema: {} }],
    executeTool: async (_n, input) => ({ text: `did ${input.id}`, isError: false }),
    budgets,
    doneCheck,
    hooks: { onDoneCheck: (e) => events.push(e) },
  });
}

describe("runToolLoop done check", () => {
  it("accepts an answer that passes the first time", async () => {
    const s = scripted([toolTurn("a"), { content: "all done" }]);
    const check = verdicts({ ok: true });
    const events: unknown[] = [];
    const res = await loop(s.provider, check, events);

    expect(res.status).toBe("completed");
    expect(res.finalContent).toBe("all done");
    expect(check.answers).toEqual(["all done"]);
    expect(s.calls()).toBe(2);
    expect(events).toEqual([{ ok: true, reason: "", attempt: 1, outcome: "accepted" }]);
  });

  it("sends the exact reason back and accepts the next answer", async () => {
    const s = scripted([{ content: "done" }, toolTurn("b"), { content: "really done" }]);
    const check = verdicts({ ok: false, reason: "3 tasks are still open" }, { ok: true });
    const events: unknown[] = [];
    const res = await loop(s.provider, check, events);

    expect(res.status).toBe("completed");
    expect(res.finalContent).toBe("really done");
    expect(check.answers).toEqual(["done", "really done"]);
    // The second call saw the rejected answer and the reason as a user turn.
    const second = s.seen[1];
    expect(second[second.length - 2]).toEqual({ role: "assistant", content: [{ type: "text", text: "done" }] });
    const feedback = second[second.length - 1];
    expect(feedback.role).toBe("user");
    expect(String(feedback.content)).toStartWith(DONE_CHECK_MARK);
    expect(String(feedback.content)).toContain("3 tasks are still open");
    expect(events).toMatchObject([
      { ok: false, reason: "3 tasks are still open", attempt: 1, outcome: "retry" },
      { ok: true, attempt: 2, outcome: "accepted" },
    ]);
  });

  it("records the rejected answer before the verdict on it", async () => {
    const s = scripted([{ content: "done" }, { content: "done again" }]);
    const order: string[] = [];
    await runToolLoop({
      provider: s.provider,
      systemText: "S",
      messages: [{ role: "user", content: "goal" }],
      tools: [],
      executeTool: async () => ({ text: "", isError: false }),
      budgets,
      doneCheck: verdicts({ ok: false, reason: "not yet" }, { ok: true }),
      hooks: {
        onThought: ({ content }) => order.push(`thought:${content}`),
        onDoneCheck: ({ outcome }) => order.push(`check:${outcome}`),
        onFinal: ({ content }) => order.push(`final:${content}`),
      },
    });
    expect(order).toEqual(["thought:done", "check:retry", "check:accepted", "final:done again"]);
  });

  it("aborts when the same reason comes back twice in a row", async () => {
    const s = scripted([{ content: "done" }, { content: "done, promise" }, { content: "never asked" }]);
    const check = verdicts({ ok: false, reason: "the report file is missing" });
    const events: unknown[] = [];
    const res = await loop(s.provider, { ...check, maxRetries: 5 }, events);

    expect(res.status).toBe("aborted");
    expect(res.abortReason).toBe("Done check failed: the report file is missing");
    expect(s.calls()).toBe(2);
    expect(events).toMatchObject([{ outcome: "retry" }, { outcome: "aborted", attempt: 2 }]);
  });

  it("aborts once the retries run out", async () => {
    const s = scripted([{ content: "a" }, { content: "b" }, { content: "c" }, { content: "d" }]);
    let n = 0;
    const res = await loop(s.provider, { maxRetries: 2, run: async () => ({ ok: false, reason: `missing ${++n}` }) });

    expect(res.status).toBe("aborted");
    expect(res.abortReason).toBe("Done check failed: missing 3");
    expect(s.calls()).toBe(3);
  });

  it("aborts without retrying when the check itself breaks", async () => {
    const s = scripted([{ content: "done" }, { content: "again" }]);
    const res = await loop(s.provider, { run: async () => { throw new Error("no such skill"); } });

    expect(res.status).toBe("aborted");
    expect(res.abortReason).toBe("Done check failed: the check could not run: no such skill");
    expect(s.calls()).toBe(1);
  });

  it("fails a run that ran out of turns before an answer passed", async () => {
    const s = scripted([{ content: "done" }, toolTurn("x")]);
    const check = verdicts({ ok: false, reason: "not yet" }, { ok: false, reason: "synthesis is not enough" });
    const res = await runToolLoop({
      provider: s.provider,
      systemText: "S",
      messages: [{ role: "user", content: "goal" }],
      tools: [{ name: "work", description: "", input_schema: {} }],
      executeTool: async () => ({ text: "ok", isError: false }),
      budgets: { ...budgets, maxIterations: 2 },
      doneCheck: check,
    });
    expect(res.status).toBe("aborted");
    expect(res.abortReason).toStartWith("Done check failed:");
  });

  it("changes nothing when no check is set", async () => {
    const s = scripted([{ content: "done" }]);
    const res = await loop(s.provider, undefined);
    expect(res.status).toBe("completed");
    expect(res.finalContent).toBe("done");
  });
});

describe("agentDoneCheck", () => {
  const vars = (v: Record<string, unknown>) => ({ variables: JSON.stringify(v) });

  it("reads a bare skill name with the default retries", () => {
    expect(agentDoneCheck(vars({ __done_check__: "all-tasks-closed" }))).toEqual({ skill: "all-tasks-closed", vars: {}, maxRetries: 2 });
  });

  it("reads an object, or its JSON text", () => {
    const cfg = { skill: "report-exists", vars: { path: "out.md" }, max_retries: 1 };
    const expected = { skill: "report-exists", vars: { path: "out.md" }, maxRetries: 1 };
    expect(agentDoneCheck(vars({ __done_check__: cfg }))).toEqual(expected);
    expect(agentDoneCheck(vars({ __done_check__: JSON.stringify(cfg) }))).toEqual(expected);
  });

  it("is null when unset or unreadable", () => {
    expect(agentDoneCheck(vars({}))).toBeNull();
    expect(agentDoneCheck(vars({ __done_check__: "" }))).toBeNull();
    expect(agentDoneCheck(vars({ __done_check__: { vars: {} } }))).toBeNull();
    expect(agentDoneCheck({ variables: "not json" })).toBeNull();
  });
});

describe("runDoneCheck with a saved code skill", () => {
  afterEach(() => setCodeSkillStore(null));

  function catalog(): ToolDefinition[] {
    return [
      {
        name: "kernel_tasks_list",
        description: "List tasks.",
        inputSchema: z.object({}),
        async handler() {
          return { content: [{ type: "text" as const, text: "" }], structuredContent: { tasks: [{ done: true }, { done: false }] } };
        },
      },
    ];
  }

  async function setup() {
    const mod = createMetaModule({ getCatalog: catalog });
    await mod.initialize({ sqlite: new Database(":memory:") } as unknown as ModuleContext);
    const tools = new Map(mod.getTools().map((t) => [t.name, t]));
    const call = async (name: string, args: unknown): Promise<ToolResult> => tools.get(name)!.handler(args as never);
    return { call, codeRun: (args: unknown) => call("kernel_code_run", args) };
  }

  it("runs the skill with its vars, the answer and the run id", async () => {
    const { call, codeRun } = await setup();
    await call("kernel_code_skill_save", {
      name: "tasks-closed",
      description: "Every task is done",
      script:
        "const r = await tool('kernel_tasks_list', {}); const open = r.tasks.filter((t) => !t.done).length;" +
        "if (open > input.allowed) return { ok: false, reason: `${open} task(s) still open (run ${input.run_id})` };" +
        "return { ok: input.answer.length > 0 };",
    });
    const cfg = { skill: "tasks-closed", vars: { allowed: 0 }, maxRetries: 2 };
    expect(await runDoneCheck(codeRun, cfg, { answer: "done", run_id: "r1" })).toEqual({ ok: false, reason: "1 task(s) still open (run r1)" });
    expect(await runDoneCheck(codeRun, { ...cfg, vars: { allowed: 1 } }, { answer: "done", run_id: "r1" })).toEqual({ ok: true });
  });

  it("throws for a missing skill or a result of the wrong shape", async () => {
    const { call, codeRun } = await setup();
    const cfg = { skill: "nope", vars: {}, maxRetries: 2 };
    await expect(runDoneCheck(codeRun, cfg, { answer: "", run_id: "r" })).rejects.toThrow(/nope/);
    await call("kernel_code_skill_save", { name: "bad-shape", description: "returns a number", script: "return 1;" });
    await expect(runDoneCheck(codeRun, { ...cfg, skill: "bad-shape" }, { answer: "", run_id: "r" })).rejects.toThrow(/must return/);
  });
});
