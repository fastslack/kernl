import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../src/core/db/migrations.js";
import { agentsMigrations } from "../src/modules/agents/migrations.js";
import { QuestionTexts, readTranslation, type QuestionText } from "../src/modules/agents/services/question-texts.js";
import type { SqliteDb } from "../src/core/db/sqlite.js";
import type { KernelConfig } from "../src/core/config.js";
import { AgentService } from "../src/modules/agents/service.js";
import { AgentExecutor } from "../src/modules/agents/executor.js";
import { registerAgentRoutes } from "../src/modules/agents/api-routes.js";
import { EventBus } from "../src/core/event-bus.js";
import { KernelHttpServer } from "../src/core/http-server.js";

const Q = { id: "q1", question: "Reject the draft?", context: "It is old.", chief_note: "", options: [{ label: "Yes" }, { label: "No" }] };
const ES: QuestionText = { question: "¿Rechazás el borrador?", context: "Es viejo.", note: "", options: ["Sí", "No"] };

describe("readTranslation", () => {
  const from = { question: "a", context: "b", note: "", options: ["x", "y"] };
  test("reads JSON wrapped in other text", () => {
    expect(readTranslation(`Here: \`\`\`json\n${JSON.stringify({ ...from, question: "z" })}\n\`\`\``, from)?.question).toBe("z");
  });
  test("a lost part is not a translation", () => {
    for (const bad of [{ options: ["x"] }, { options: ["x", ""] }, { question: "" }, { context: "" }]) {
      expect(readTranslation(JSON.stringify({ ...from, ...bad }), from)).toBeNull();
    }
    expect(readTranslation('{"question": "a", "opt', from)).toBeNull();
  });
});

describe("QuestionTexts", () => {
  let db: SqliteDb;
  let calls: number;
  let reply: string;
  let texts: QuestionTexts;
  beforeEach(() => {
    db = new Database(":memory:") as unknown as SqliteDb;
    runMigrations(db, "agents", agentsMigrations);
    calls = 0;
    reply = JSON.stringify(ES);
    texts = new QuestionTexts(db, async () => { calls++; return { text: reply }; });
  });

  test("asks the model once, then keeps it, per language", async () => {
    expect(texts.kept(Q, "es")).toBeNull();
    expect(await texts.translate(Q, "es")).toEqual(ES);
    expect(await texts.translate(Q, "es")).toEqual(ES);
    expect(texts.kept(Q, "es")).toEqual(ES);
    expect(texts.kept(Q, "nl")).toBeNull();
    expect(calls).toBe(1);
  });

  test("two readers at once share one call", async () => {
    await Promise.all([texts.translate(Q, "es"), texts.translate(Q, "es")]);
    expect(calls).toBe(1);
  });

  test("a note the chief adds later makes the kept text stale", async () => {
    await texts.translate(Q, "es");
    expect(texts.kept({ ...Q, chief_note: "Only you can decide" }, "es")).toBeNull();
  });

  test("a broken reply is not kept", async () => {
    reply = '{"question": "¿Rech';
    expect(await texts.translate(Q, "es")).toBeNull();
    expect(texts.kept(Q, "es")).toBeNull();
  });
});

describe("the questions API", () => {
  let service: AgentService;
  let server: KernelHttpServer;
  let base = "";
  let id = "";
  beforeEach(async () => {
    const db = new Database(":memory:");
    runMigrations(db as unknown as SqliteDb, "agents", agentsMigrations);
    const events = new EventBus();
    service = new AgentService(db as unknown as SqliteDb, events);
    Object.assign(service, { texts: new QuestionTexts(db as unknown as SqliteDb, async () => ({ text: JSON.stringify(ES) })) });
    const agent = service.createAgent({ name: "A" }).id;
    id = service.createQuestion({ from_agent_id: agent, question: Q.question, context: Q.context, options: Q.options, for_operator: true }).id;
    server = new KernelHttpServer({
      config: { dashboard: { port: 0, bind: "127.0.0.1" }, auth: { token: "" }, cors: { allowedOrigins: [] } } as unknown as KernelConfig,
    });
    registerAgentRoutes(server, service, new AgentExecutor(), events);
    expect(await server.start()).toBe(true);
    const addr = server.nodeServer!.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/api/agents/questions`;
  });
  afterEach(() => server.stop());
  const list = async (query: string) => ((await (await fetch(`${base}?${query}`)).json()) as { questions: Array<{ question: string; text?: unknown }> }).questions[0];
  const text = (of: string, lang: string) => fetch(`${base}/${of}/text`, { method: "POST", body: JSON.stringify({ lang }) });

  test("the list brings the translation once there is one, next to the original", async () => {
    expect((await list("lang=es")).text).toBeNull();
    expect(await (await text(id, "es")).json()).toMatchObject({ text: ES });
    expect(await list("lang=es")).toMatchObject({ question: Q.question, text: ES });
    expect("text" in (await list("limit=5"))).toBe(false);
  });

  test("an unknown question or language is refused", async () => {
    expect((await text("nope", "es")).status).toBe(404);
    expect((await text(id, "xx")).status).toBe(400);
  });
});
