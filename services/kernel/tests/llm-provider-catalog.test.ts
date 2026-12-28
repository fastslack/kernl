import { describe, it, expect } from "bun:test";
import {
  PROVIDER_CATALOG, getCatalogEntry, canonicalSlug, fallbackOrder,
  chatCompletionsUrl, modelsUrl, quirksFor, applyModelQuirks,
} from "../src/core/llm/provider-catalog.js";

describe("provider catalog", () => {
  it("has the 22 providers with unique slugs and aliases", () => {
    const slugs = PROVIDER_CATALOG.map((e) => e.slug);
    expect(slugs).toEqual([
      "nvidia", "gemini", "groq", "openrouter", "cerebras", "mistral", "freeai",
      "ollama", "lmstudio", "openai-compatible",
      "claude", "openai", "deepseek", "grok", "minimax", "together", "fireworks", "moonshot", "qwen", "zai", "xiaomi",
      "claude-code",
    ]);
    const all = PROVIDER_CATALOG.flatMap((e) => [e.slug, ...e.aliases]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("recommends exactly one provider, NVIDIA", () => {
    expect(PROVIDER_CATALOG.filter((e) => e.recommended).map((e) => e.slug)).toEqual(["nvidia"]);
  });

  it("every entry is complete in every language", () => {
    for (const e of PROVIDER_CATALOG) {
      for (const l of ["es", "en", "nl"] as const) {
        expect(e.blurb[l].length).toBeGreaterThan(10);
        expect(e.tag[l].length).toBeGreaterThan(0);
        expect(e.pricing[l].length).toBeGreaterThan(0);
        expect(e.steps[l].length).toBeGreaterThanOrEqual(2);
      }
      expect(e.steps.es.length).toBe(e.steps.en.length);
      expect(e.steps.nl.length).toBe(e.steps.en.length);
      for (const r of e.regions ?? []) for (const l of ["es", "en", "nl"] as const) expect(r.label[l].length).toBeGreaterThan(0);
      expect(e.logo).toMatch(/^\/api\/extensions\/brand\/[a-z0-9-]+\.svg$/);
      if (e.keyHint) expect(() => new RegExp(e.keyHint!)).not.toThrow();
    }
  });

  it("cloud providers use https and carry a key page and a recommended model", () => {
    for (const e of PROVIDER_CATALOG.filter((x) => x.needsKey)) {
      expect(e.baseUrl).toMatch(/^https:\/\//);
      expect(e.keyUrl).toMatch(/^https:\/\//);
      expect(e.models.recommended).toBeTruthy();
    }
  });

  it("local providers need no key and know where to probe", () => {
    for (const slug of ["ollama", "lmstudio", "openai-compatible"]) {
      const e = getCatalogEntry(slug)!;
      expect(e.needsKey).toBe(false);
      expect(e.localProbe?.hosts).toContain("host.docker.internal");
    }
  });

  it("resolves aliases to canonical slugs", () => {
    expect(canonicalSlug("anthropic")).toBe("claude");
    expect(canonicalSlug("claude_code")).toBe("claude-code");
    expect(canonicalSlug("xai")).toBe("grok");
    expect(canonicalSlug("nim")).toBe("nvidia");
    expect(canonicalSlug("unknown-thing")).toBe("unknown-thing");
    expect(getCatalogEntry("nim")?.slug).toBe("nvidia");
  });

  it("falls back recommended → free → paid → local → subscription", () => {
    expect(fallbackOrder()).toEqual([
      "nvidia", "gemini", "groq", "openrouter", "cerebras", "mistral",
      "claude", "openai", "deepseek", "grok", "minimax", "together", "fireworks", "moonshot", "qwen", "zai", "xiaomi",
      "ollama", "lmstudio", "openai-compatible", "claude-code",
    ]);
  });

  it("joins endpoint paths without doubling or losing segments", () => {
    expect(chatCompletionsUrl("https://api.deepseek.com")).toBe("https://api.deepseek.com/chat/completions");
    expect(chatCompletionsUrl("https://generativelanguage.googleapis.com/v1beta/openai/"))
      .toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(chatCompletionsUrl("https://x/v1/chat/completions")).toBe("https://x/v1/chat/completions");
    expect(modelsUrl("https://integrate.api.nvidia.com/v1/")).toBe("https://integrate.api.nvidia.com/v1/models");
  });

  it("carries the Nemotron quirks and nothing for unknown models", () => {
    const q = quirksFor("nvidia", "nvidia/nemotron-3-super-120b-a12b");
    expect(q?.extraBody).toEqual({ chat_template_kwargs: { force_nonempty_content: true } });
    expect(q?.temperature).toBe(1);
    expect(quirksFor("nvidia", "some/other-model")).toBeUndefined();
    expect(quirksFor("nim", "nvidia/nemotron-3-super-120b-a12b")).toBeDefined();
  });

  it("drops the caller's sampling for Kimi models, whose sampling is fixed", () => {
    const body: Record<string, unknown> = { model: "kimi-k2.6", temperature: 0.2, top_p: 0.9 };
    applyModelQuirks(body, "moonshot", "kimi-k2.6");
    expect(body.temperature).toBeUndefined();
    expect(body.top_p).toBeUndefined();
    const other: Record<string, unknown> = { temperature: 0.2 };
    applyModelQuirks(other, "mistral", "mistral-small-latest");
    expect(other.temperature).toBe(0.2);
  });

  it("turns MiMo's thinking off, since its reasoning is not sent back in a tool loop", () => {
    const body: Record<string, unknown> = { model: "mimo-v2.6-pro" };
    applyModelQuirks(body, "xiaomi", "mimo-v2.6-pro");
    expect(body.thinking).toEqual({ type: "disabled" });
  });

  it("resolves the new aliases", () => {
    expect(canonicalSlug("kimi")).toBe("moonshot");
    expect(canonicalSlug("dashscope")).toBe("qwen");
    expect(canonicalSlug("glm")).toBe("zai");
    expect(canonicalSlug("mimo")).toBe("xiaomi");
  });
});
