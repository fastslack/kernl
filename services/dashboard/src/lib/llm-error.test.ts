/**
 * An agent run that dies because no LLM is configured used to be a dead end:
 * the kernel writes "Configure a provider that supports tools (Settings → AI)"
 * into the error text, the 3D flow prints that text — truncated at 140 chars,
 * so the instruction was the part that got cut — and the reader is left to find
 * the screen on their own.
 *
 * This is the recogniser behind the "Configure LLM →" chip. The strings below
 * are copied verbatim from the kernel, so a change on that side breaks a test
 * here rather than silently dropping the chip.
 */

import { describe, it, expect } from "bun:test";
import { chatErrorCode, isLlmConfigError, needsAiSettings, LLM_SETTINGS_HREF } from "./llm-error.js";

describe("isLlmConfigError", () => {
  it("catches a chain with no tool-capable provider", () => {
    // services/kernel/src/modules/agents/executor.ts
    const text =
      "No LLM provider in the chain can run tool calls. Dropped: claude_code. " +
      'Configure a provider that supports tools (Settings → AI), or set this agent\'s executor to "claude_code" to use the CLI\'s own tool loop.';
    expect(isLlmConfigError(text)).toBe(true);
  });

  it("catches a chain with no provider at all", () => {
    expect(isLlmConfigError("No available LLM provider for chain: (default)/(default)")).toBe(true);
  });

  it("catches the readiness verdict", () => {
    expect(isLlmConfigError("No LLM provider is configured. Add an API key or sign in to one.")).toBe(true);
  });

  it("catches a provider that was never set up", () => {
    expect(isLlmConfigError("Provider not configured")).toBe(true);
  });

  it("catches a provider rejecting the key", () => {
    expect(isLlmConfigError("openai: 401 Unauthorized — invalid api key")).toBe(true);
    expect(isLlmConfigError("anthropic provider returned insufficient_quota")).toBe(true);
  });

  it("stays out of failures that have nothing to do with the LLM", () => {
    expect(isLlmConfigError("Failed to add feed: UNIQUE constraint failed: rss_feeds.slug")).toBe(false);
    expect(isLlmConfigError("No reply after 5 min. The run may still be going")).toBe(false);
    expect(isLlmConfigError("")).toBe(false);
    expect(isLlmConfigError(undefined)).toBe(false);
  });

  it("does not claim a bare 401 from some other API", () => {
    // A tool hitting a third-party endpoint fails like this all the time; it is
    // not a reason to send the reader to the provider settings.
    expect(isLlmConfigError("GET https://api.example.com/v2/items — 401 Unauthorized")).toBe(false);
  });
});

describe("chatErrorCode", () => {
  const all = (s: string) => chatErrorCode(`All chat providers failed:\n  [1] ${s}`);
  it("names what FreeAI answers", () => {
    expect(all('freeai: freeai API error 401: {"error":{"code":"unauthenticated"}}')).toBe("auth");
    expect(all('freeai: freeai API error 400: {"error":{"code":"model_not_free","message":"x is not on the free list."}}')).toBe("model");
    expect(all('freeai: freeai API error 503: {"error":{"code":"no_free_candidates"}}')).toBe("busy");
    expect(all("freeai: freeai API error 429: slow down")).toBe("quota");
    expect(all("freeai: The operation timed out.")).toBe("timeout");
    expect(all("freeai: Unable to connect. Is the computer able to access the url?")).toBe("network");
    expect(chatErrorCode("freeai returned an empty answer")).toBe("empty");
    expect(all("grok: grok API error 403: used all available credits")).toBe("quota");
    expect(all("openai: openai API error 400: context_length_exceeded")).toBe("too_long");
    expect(all('freeai: freeai API error 413: {"error":{"code":"request_too_large"}}')).toBe("too_long");
    expect(all('freeai: freeai API error 403: {"error":{"code":"model_access_denied"}}')).toBe("model");
    expect(all('freeai: freeai API error 429: {"error":{"code":"task_limit"}}')).toBe("quota");
  });
  it("reports the provider the user picked, not the last fallback", () => {
    expect(chatErrorCode("All chat providers failed:\n  [1] freeai: freeai API error 503: x\n  [2] groq: groq API error 401: y")).toBe("busy");
  });
  it("reads the reason behind the readiness gate", () => {
    const gate = (reason?: string, detail?: string) => chatErrorCode("llm_not_configured", { reason, detail });
    expect(gate("no-provider")).toBe("not_ready");
    expect(gate("unknown")).toBe("checking");
    expect(gate("no-tool-call")).toBe("no_tools");
    expect(gate("auth", "freeai API error 401: no")).toBe("auth");
    expect(gate("error", "freeai did not respond in 20000ms")).toBe("timeout");
    expect(gate("error", "freeai API error 503: no")).toBe("busy");
    expect(chatErrorCode("llm_not_configured")).toBe("not_ready");
  });
  it("tells LifeKernl being down from the AI being down", () => {
    for (const s of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) expect(chatErrorCode(s)).toBe("kernel");
  });
  it("leaves other failures alone and sends only fixable ones to Settings", () => {
    expect(chatErrorCode("Cannot chat in an archived episode")).toBeNull();
    expect(chatErrorCode("Unconfirmed")).toBeNull();
    expect(needsAiSettings("auth")).toBe(true);
    expect(needsAiSettings("busy")).toBe(false);
  });
});

describe("LLM_SETTINGS_HREF", () => {
  it("lands on the providers card, not just the AI section", () => {
    expect(LLM_SETTINGS_HREF).toBe("/settings?section=ai&card=providers");
  });
});
