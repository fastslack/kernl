import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { AgentService } from "../src/modules/agents/service.js";
import { agentsTools } from "../src/modules/agents/tools.js";
import { EventBus } from "../src/core/event-bus.js";
import { MeetingExecutor, extractMeetingBullets, meetingMemory } from "../assets/extensions/agents/agent-advanced/_module/meeting-executor.js";
import type { Agent } from "../src/modules/agents/types.js";

const SUMMARY = `# Meeting summary
**Status:** nobody used tools.

## 1. Decisions

**Rules**
- **Ship on Friday.** Everyone agreed.
1. Keep the old endpoint.
## 2. Action items
- **Writer**: rewrite the intro by Friday
- **Scout**: find two threads
## 3. Open questions
- Who pays?`;

const isClose = (prompt: string) => /^(Final round|Ronda final)/.test(prompt);
type Reply = string | "hang" | "fail";
let db: InstanceType<typeof Database>, service: AgentService, events: EventBus, executor: MeetingExecutor;
let editor: Agent, writer: Agent, scout: Agent, stranger: Agent;
let calls: Array<{ who: string; prompt: string; system: string }>;
let answer: (who: string, prompt: string) => Reply;

beforeEach(() => {
  db = new Database(":memory:");
  runMigrations(db, "agents", agentsMigrations);
  events = new EventBus();
  service = new AgentService(db, events);
  const add = (name: string, flow_id: string, denied_tools: string[] = []) => service.createAgent({ name, flow_id, denied_tools, provider: "fake", model: "m" });
  // The scout is the oldest: on a tie the caller must still chair.
  scout = add("Scout", "office");
  writer = add("Writer", "office");
  editor = add("Editor", "office");
  stranger = add("Stranger", "other");
  calls = [];
  answer = (_w, prompt) => (isClose(prompt) ? SUMMARY : "I think so");
  const provider = {
    name: "fake",
    available: () => true,
    async chatCompletion(messages: Array<{ content: string }>, opts: { system: string; caller: string }) {
      const who = opts.caller.replace("meeting:", ""), prompt = messages[0]!.content;
      calls.push({ who, prompt, system: opts.system });
      const r = answer(who, prompt);
      if (r === "hang") return new Promise(() => {});
      if (r === "fail") throw new Error("no quota");
      return { content: r, tokens_used: 10 };
    },
  };
  executor = new MeetingExecutor();
  executor.setProviders(new Map([["fake", provider as never]]), "fake");
});
afterEach(() => db.close());

const meet = (over: Record<string, unknown> = {}) => executor.run({
  topic: "What do we ship?", moderator_id: editor.id, attendee_ids: [writer.id, scout.id],
  context: "Budget: 42 euros", travel_ms: 0, ...over,
}, service, events);

describe("a meeting", () => {
  it("is chaired by whoever called it, and everyone reads the caller's context", async () => {
    const result = await meet();
    expect(calls[0]!.who).toBe("Editor");
    expect(calls.find((c) => c.who === "Writer")!.prompt).toContain("Budget: 42 euros");
    expect(result.decisions).toEqual(["**Ship on Friday.** Everyone agreed.", "Keep the old endpoint."]);
    expect(result.action_items).toHaveLength(2);
  });

  it("lets participants cite their last run, never one from another project", async () => {
    const run = service.createRun({ agent_id: writer.id, trigger_type: "manual", goal: "g" });
    service.updateRun(run.id, { status: "completed", result: "Drafted 4 posts, 1 approved" });
    await meet();
    expect(calls.find((c) => c.who === "Writer")!.system).toContain("Drafted 4 posts, 1 approved");
    calls = [];
    db.run("UPDATE agent_runs SET project_id = 'client-a' WHERE id = ?", [run.id]);
    await meet();
    expect(calls.find((c) => c.who === "Writer")!.system).not.toContain("Drafted 4 posts");
  });

  it("goes on without someone who fails or never answers", async () => {
    answer = (who, prompt) => (who === "Writer" ? "hang" : who === "Scout" ? "fail" : isClose(prompt) ? SUMMARY : "ok");
    const result = await meet({ turn_timeout_ms: 30 });
    expect(result.decisions).toHaveLength(2);
    expect(service.getConversation(result.meeting_id)!.status).toBe("closed");
  });

  it("survives a moderator who misses the opening", async () => {
    answer = (who, prompt) => (isClose(prompt) ? SUMMARY : who === "Editor" ? "hang" : "ok");
    expect((await meet({ turn_timeout_ms: 30 })).decisions).toHaveLength(2);
  });

  it("is closed by someone who spoke when the moderator cannot", async () => {
    answer = (who, prompt) => (isClose(prompt) ? (who === "Editor" ? "hang" : SUMMARY) : "ok");
    expect((await meet({ turn_timeout_ms: 30 })).decisions).toHaveLength(2);
  });

  it("closes with what was said once its time is up", async () => {
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    answer = (_w, prompt) => { now += 60_000; return isClose(prompt) ? SUMMARY : "ok"; };
    try {
      const result = await meet({ rounds: 5, budget_ms: 100_000 });
      expect(calls.map((c) => c.who)).toEqual(["Editor", "Writer", "Editor"]);
      expect(result.decisions).toHaveLength(2);
    } finally { Date.now = real; }
  });

  it("leaves each participant what was decided and what they owe", async () => {
    await meet();
    const memory = service.getMemory(writer.id, 1)[0]!.content;
    expect(memory).toContain("You owe:\n- **Writer**: rewrite the intro by Friday");
    expect(memory).toContain("Ship on Friday");
    expect(memory).not.toContain("find two threads");
  });
});

describe("reading the summary", () => {
  it("understands Spanish and Dutch headings and an inline bold one", () => {
    expect(extractMeetingBullets("1. **Decisiones** — tomadas\n- Una sola cosa\n2. **Acciones**\n- **Ana**: escribe", "decision")).toEqual(["Una sola cosa"]);
    expect(extractMeetingBullets("## Actiepunten\n- **Jan**: schrijven\n## Open vragen\n- Wie betaalt?", "action")).toEqual(["**Jan**: schrijven"]);
  });
  it("a summary with no sections is remembered as it is", () => {
    expect(meetingMemory("Ana", "Meeting", "We agreed.", [], [])).toBe("Meeting — We agreed.");
  });
});

describe("kernel_agents_call_meeting", () => {
  const call = async (args: Record<string, unknown>, caller = editor) => {
    const quick = { run: (r: never, s: never, e: never) => executor.run({ ...(r as object), travel_ms: 0 } as never, s, e) };
    const tool = agentsTools(service, {} as never, events, () => quick as never).find((t) => t.name === "kernel_agents_call_meeting")!;
    const r = await tool.handler({ topic: "What do we ship?", attendee_ids: ["Writer", "Scout"], __caller_agent_id: caller.id, ...args });
    return { text: r.content.map((c) => ("text" in c ? c.text : "")).join(""), isError: r.isError === true };
  };

  it("takes names, and refuses one that does not exist instead of meeting without them", async () => {
    expect((await call({})).text).toContain("Ship on Friday");
    expect(await call({ attendee_ids: ["Writer", "Nobody"] })).toMatchObject({ isError: true });
  });

  it("does not hold the same meeting twice, unless it is urgent", async () => {
    await call({});
    calls = [];
    const again = await call({ topic: "what do we SHIP" });
    expect(again.text).toContain("already met");
    expect(again.text).toContain("Ship on Friday");
    expect(calls).toHaveLength(0);
    expect((await call({ attendee_ids: ["Writer"] })).text).toContain("Meeting completed");
    expect((await call({ urgency: "urgent" })).text).toContain("Meeting completed");
  });

  it("never answers with what the same agents decided for another project", async () => {
    await call({});
    db.run("UPDATE agent_runs SET project_id = 'client-a' WHERE trigger_payload LIKE '%meeting%'");
    const again = await call({});
    expect(again.text).toContain("Meeting completed");
  });

  it("a meeting with no model to run on does not leave its participants busy", async () => {
    executor.setProviders(new Map(), "");
    expect((await call({})).text).toContain("no LLM provider");
    expect(service.listConversations({ kind: "meeting", status: "open" })).toHaveLength(0);
  });

  it("a meeting that failed can be called again", async () => {
    answer = () => "fail";
    await call({});
    answer = () => SUMMARY;
    expect((await call({})).text).toContain("Meeting completed");
  });

  it("does not pull someone out of another meeting", async () => {
    service.createConversation({ kind: "meeting", topic: "x", participants: [writer.id, stranger.id], initiator_agent_id: stranger.id });
    expect((await call({})).text).toContain("Writer is in another meeting");
  });

  it("an agent kept from writing to colleagues only meets with its own office", async () => {
    const sealed = service.createAgent({ name: "Sealed", flow_id: "office", denied_tools: ["kernel_agents_post_to_colleague"], provider: "fake" });
    expect(await call({ attendee_ids: ["Writer", stranger.id] }, sealed)).toMatchObject({ isError: true });
    expect(calls).toHaveLength(0);
    expect((await call({ attendee_ids: ["Writer"] }, sealed)).text).toContain("Meeting completed");
    expect((await call({ attendee_ids: ["Stranger"] })).text).toContain("Meeting completed");
  });
});
