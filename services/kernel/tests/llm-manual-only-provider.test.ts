import { describe, it, expect, afterEach } from "bun:test";
import { buildLlmConfig } from "../src/core/llm/client.js";
import { setCredentialSource } from "../src/core/llm/credentials.js";
import { ChatOpenAiProvider } from "../src/core/llm/chat-openai.js";
import { PROVIDER_CATALOG, fallbackOrder, isManualOnly } from "../src/core/llm/provider-catalog.js";
import { resolveProvider } from "../src/core/llm/provider-resolution.js";
import { gatherTranslateCandidates } from "../src/core/llm/translate-models.js";
import { buildModelChain } from "../src/modules/agents/executor/model-chain.js";
import { AgentExecutor } from "../src/modules/agents/executor.js";
import { manualOnlyLead } from "../src/modules/chat/service.js";
import type { ChatLlmProvider } from "../src/core/llm/chat-adapters.js";
import type { KernelConfig } from "../src/core/config.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; setCredentialSource(null); });

const connected = (...slugs: string[]) => setCredentialSource({
  loadConfig: (s) => (slugs.includes(s) ? { apiKey: "k", connectedAt: "t" } : {}),
  saveConfig: () => true,
});
const cfg = (chain: Array<{ provider: string; model: string }> = []) =>
  ({ agents: { defaultModelChain: chain }, chat: { defaultProvider: "", defaultModel: "" } }) as unknown as KernelConfig;
const fake = (name: string, available = true) => ({ name, available: () => available, getDefaultModel: () => "m" }) as unknown as ChatLlmProvider;
const only = (...ps: ChatLlmProvider[]) => new Map(ps.map((p) => [p.name, p]));

describe("a manual-only provider (FreeAI)", () => {
  it("is the only one, and not in the fallback order", () => {
    expect(PROVIDER_CATALOG.filter((e) => e.manualOnly).map((e) => e.slug)).toEqual(["freeai"]);
    expect(isManualOnly("freeai")).toBe(true);
    expect(fallbackOrder()).not.toContain("freeai");
  });

  it("says in every language that providers may train on the data", () => {
    const e = PROVIDER_CATALOG.find((x) => x.slug === "freeai")!;
    for (const l of ["es", "en", "nl"] as const) {
      expect(e.tag[l]).toMatch(/entrenar|train/);
      expect(e.notice?.[l]).toMatch(/entrenar|train/);
    }
  });

  it("does not fill an empty llm() chain, and works when the chain names it", () => {
    connected("freeai", "groq");
    const c = buildLlmConfig(cfg());
    expect([c.slug, ...(c.fallbackChain ?? []).map((l) => l.slug)]).toEqual(["groq"]);
    expect(buildLlmConfig(cfg([{ provider: "freeai", model: "" }])).slug).toBe("freeai");
  });

  it("answers the chat only when it is the one requested", () => {
    const freeai = fake("freeai");
    expect(resolveProvider(only(fake("nvidia", false), freeai), "nvidia")).toBeNull();
    expect(resolveProvider(only(freeai), "freeai")).toBe(freeai);
  });

  it("answers a chat that names no provider when it leads the chain, and only then", () => {
    const link = { provider: "freeai", model: "auto/chat:free" };
    expect(manualOnlyLead([link])).toEqual(link);
    expect(manualOnlyLead([{ provider: "groq", model: "" }, link])).toBeNull();
    expect(manualOnlyLead([{ provider: "claude_code", model: "" }])).toBeNull();
    expect(manualOnlyLead(undefined)).toBeNull();
  });

  it("is not an agent's last resort, but runs when the agent names it", () => {
    const base = { agentName: "a", globalChain: [], providers: only(fake("nvidia", false), fake("freeai")), defaultProvider: "nvidia", toolCount: 1 };
    expect(buildModelChain({ ...base, agentChain: [{ provider: "nvidia", model: "" }] }).ok).toBe(false);
    const named = buildModelChain({ ...base, agentChain: [{ provider: "freeai", model: "" }] });
    expect(named.ok && named.chain.map((l) => l.provider.name)).toEqual(["freeai"]);
  });

  it("is not tried when an agent's provider runs out of quota", async () => {
    let called = false;
    const freeai = Object.assign(fake("freeai"), { chatCompletion: async () => { called = true; throw new Error("no"); } });
    const retry = (AgentExecutor.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>).retryOnOtherProviders;
    const failed = fake("nvidia");
    expect(await retry.call({ providers: only(failed, freeai) }, { agent: { name: "a" } }, failed, 0)).toBeNull();
    expect(called).toBe(false);
  });

  it("is not suggested for translation unless the chain names it", async () => {
    connected("freeai");
    const gather = (chain: Array<{ provider: string; model: string }>) => gatherTranslateCandidates({
      registry: { getProvider: () => undefined, getRunningSlugs: () => [] }, store: { list: () => [] }, getChain: () => chain, usable: () => true,
    });
    expect(await gather([])).toEqual([]);
    expect((await gather([{ provider: "freeai", model: "" }])).map((c) => c.provider)).toContain("freeai");
  });
});

describe("parallel_tool_calls", () => {
  const send = async (slug: string, skipReasoning = false) => {
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_u: unknown, init: { body: string }) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await new ChatOpenAiProvider("k", "https://x/v1", "m", slug).chatCompletion(
      [{ role: "user", content: "hi" }],
      { tools: [{ name: "t", description: "d", input_schema: { type: "object", properties: {} } }], skipReasoning },
    );
    return body;
  };
  it("is left out for FreeAI, which refuses it, and kept for everyone else", async () => {
    const f = await send("freeai");
    expect(f.tools).toHaveLength(1);
    expect(f).not.toHaveProperty("parallel_tool_calls");
    expect((await send("groq")).parallel_tool_calls).toBe(false);
  });
  it("turns reasoning off only when asked, and only where the API takes it", async () => {
    expect((await send("freeai", true)).reasoning).toEqual({ enabled: false });
    expect(await send("freeai")).not.toHaveProperty("reasoning");
    expect(await send("groq", true)).not.toHaveProperty("reasoning");
  });
});
