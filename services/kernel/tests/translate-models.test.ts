import { describe, it, expect } from "vitest";
import {
  rankTranslateModels, estimate, tierOf, normalizeWorkload, gatherTranslateCandidates,
  type TranslateCandidate,
} from "../src/core/llm/translate-models.js";
import { classifyModel } from "../src/core/llm/model-traits.js";
import { setCredentialSource } from "../src/core/llm/credentials.js";

function cand(provider: string, model: string, over: Partial<TranslateCandidate> = {}): TranslateCandidate {
  return {
    provider, providerName: provider, group: "paid", model, origins: ["enabled"], chainIndex: null,
    price: null, traits: classifyModel(provider, model), ...over,
  };
}
const price = (provider: string, model: string, i: number, o: number) =>
  ({ provider, model, inputPerMTok: i, outputPerMTok: o });

describe("translate models", () => {
  const film = normalizeWorkload(999, 999 * 38);

  it("defaults to a feature film when the caller does not know the size", () => {
    expect(normalizeWorkload(undefined, undefined)).toEqual({ cues: 900, chars: 900 * 38 });
    expect(normalizeWorkload("44", "0").chars).toBe(44 * 38);
  });

  it("reads the size tier from the name", () => {
    expect(tierOf("gpt-5-nano")).toBe("small");
    expect(tierOf("qwen3-1.7b")).toBe("small");
    expect(tierOf("claude-sonnet-5")).toBe("high");
    expect(tierOf("gemini-3.8-flash")).toBe("mid");
    expect(tierOf("claude-haiku-4-5")).toBe("mid");
  });

  it("prices metered models and leaves local ones free", () => {
    const metered = estimate(film, { tier: "mid", reasoning: false, billing: "metered", price: price("openai", "x", 0.1, 0.4), group: "paid" });
    expect(metered.costUsd).toBeGreaterThan(0);
    expect(metered.costUsd).toBeLessThan(0.1);
    const local = estimate(film, { tier: "mid", reasoning: false, billing: "local", price: null, group: "local" });
    expect(local.costUsd).toBe(0);
    expect(local.seconds).toBeGreaterThan(metered.seconds);
    const unpriced = estimate(film, { tier: "mid", reasoning: false, billing: "unpriced", price: null, group: "paid" });
    expect(unpriced.costUsd).toBeNull();
  });

  it("offers five, at most two per provider, recommended first", () => {
    const pool = [
      cand("openai", "gpt-5.6-luna", { price: price("openai", "gpt-5.6-luna", 0.15, 0.6) }),
      cand("openai", "gpt-5.6-terra", { price: price("openai", "gpt-5.6-terra", 2, 8), chainIndex: 0 }),
      cand("openai", "gpt-5.6-mini", { price: price("openai", "gpt-5.6-mini", 0.25, 1) }),
      cand("gemini", "gemini-3.8-flash", { group: "free" }),
      cand("deepseek", "deepseek-flash", { price: price("deepseek", "deepseek-flash", 0.07, 0.28) }),
      cand("claude-code", "sonnet", { group: "subscription" }),
      cand("ollama", "qwen3:8b", { group: "local" }),
    ];
    const out = rankTranslateModels(pool, film);
    expect(out).toHaveLength(5);
    expect(out.filter((o) => o.provider === "openai").length).toBeLessThanOrEqual(2);
    expect(out[0].recommended).toBe(true);
    expect(out.filter((o) => o.recommended)).toHaveLength(1);
    expect(out[0].reasons).toContain("best_value");
    // The cheapest metered one and the local one always make the list.
    expect(out.some((o) => o.model === "deepseek-flash" && o.reasons.includes("cheapest"))).toBe(true);
    expect(out.some((o) => o.billing === "local" && o.reasons.includes("runs_locally"))).toBe(true);
    // Scores descend.
    for (let i = 1; i < out.length; i++) expect(out[i - 1].score).toBeGreaterThanOrEqual(out[i].score);
  });

  it("never offers a non-chat model", () => {
    const out = rankTranslateModels([cand("openai", "text-embedding-3-small"), cand("openai", "gpt-5.6-luna")], film);
    expect(out.map((o) => o.model)).toEqual(["gpt-5.6-luna"]);
  });

  it("drops models the provider stopped listing, retired or blocked", async () => {
    const store: Record<string, unknown> = {
      openai: { connectedAt: "2026-12-01", apiKey: "sk-test", model: "gpt-5-nano", enabledModels: ["gpt-5.6-luna", "gpt-5.6-terra"] },
    };
    setCredentialSource({
      loadConfig: (slug: string) => (store[slug] as Record<string, unknown>) ?? {},
      saveConfig: () => true,
    } as never);
    try {
      const candidates = await gatherTranslateCandidates({
        registry: {
          getRunningSlugs: () => ["openai"],
          getProvider: () => ({ listModels: async () => ["gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-mini"] }) as never,
        },
        store: { list: () => [] },
        getChain: () => [{ provider: "openai", model: "gpt-5-nano" }, { provider: "openai", model: "gpt-5.6-terra" }],
        blocklist: { isBlocked: (_s, m) => m === "gpt-5.6-terra" },
        usable: () => true,
      });
      const models = candidates.map((c) => c.model).sort();
      // gpt-5-nano is no longer listed by the provider (404); terra is blocklisted.
      expect(models).not.toContain("gpt-5-nano");
      expect(models).not.toContain("gpt-5.6-terra");
      expect(models).toContain("gpt-5.6-luna");
    } finally {
      setCredentialSource(null);
    }
  });
});
