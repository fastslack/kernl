import { expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { notifyRetirements, retirement, recordShutdown } from "../src/core/llm/model-retirements.js";
import { createCatalogProvider } from "../src/core/llm/providers/index.js";
import { describeChainLink } from "../src/core/llm/chain-status.js";

it("keeps notices scoped to an exact provider and model, independent of health", () => {
  expect(retirement("openai", "gpt-5-nano-2025-08-07", Date.parse("2026-12-11"))).toMatchObject({ retired: true, replacement: "gpt-6-luna" });
  expect(retirement("claude-code", "gpt-5-nano")).toBeUndefined();
  expect(retirement("openai", "gpt-5-nano-preview")).toBeUndefined();
  const link = describeChainLink({ slug: "openai", provider: "openai", model: "gpt-4o-mini", available: true }, false);
  expect(link.retirement?.date).toBe("2027-01-14");
  expect(link.status).toBe("standby");
});

it("reads shutdown dates from provider listings without changing model ids", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => Response.json({ data: [{ id: "sample", shutdown_date: "2029-04-20" }] })) as unknown as typeof fetch;
    const p = createCatalogProvider("openai")();
    p.configure({ apiKey: "fixture" });
    await p.start();
    expect(await p.listModels!()).toEqual(["sample"]);
    expect(retirement("openai", "sample")?.date).toBe("2029-04-20");
    recordShutdown("openai", "sample", "2028-02-31");
    expect(retirement("openai", "sample")?.date).toBe("2029-04-20");
  } finally { globalThis.fetch = original; }
});

it("retries undelivered alerts and sends each stage once across discovery runs", async () => {
  const db = new Database(":memory:");
  try {
    const links = [{ provider: "openai", model: "gpt-4o-mini" }, { provider: "claude-code", model: "sonnet" }];
    const calls: string[] = [];
    const run = (days: number) => notifyRetirements(db, links, async n => {
      calls.push(n.body);
      return calls.length > 1;
    }, Date.parse("2027-01-14") - days * 86400000);
    for (const days of [60, 60, 59, 30, 30, 15, 7, 6, 1, 0, -1]) await run(days);
    expect(calls).toHaveLength(6);
    expect(calls[0]).toContain("gpt-6-luna");
    expect(calls[0]).not.toContain("sonnet");
    expect(calls.at(-1)).toContain("retirado");
  } finally { db.close(); }
});
