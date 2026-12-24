import { describe, it, expect } from "bun:test";
import { EventBus } from "../src/core/event-bus.js";
import { agentOperations } from "../src/modules/agents/operations.js";
import { requirementForRpcAction } from "../src/core/permissions.js";

const list = (events: EventBus | null) => agentOperations({ service: null, events })["agents.away.list"]({}) as Promise<{ away: unknown[] }>;

describe("agents.away.list", () => {
  it("collects what each extension answers, and forgets one that stopped", async () => {
    const events = new EventBus();
    const city = (q: any) => { q.add("a", { en: "in the city", es: "en la ciudad" }); q.add("", "nowhere"); };
    events.on("agents:away", city);
    events.on("agents:away", () => { throw new Error("broken extension"); });
    events.on("agents:away", (q) => q.add("b", "at the gym"));
    expect((await list(events)).away).toEqual([
      { agent_id: "a", place: { en: "in the city", es: "en la ciudad" } },
      { agent_id: "b", place: "at the gym" },
    ]);
    events.off("agents:away", city);
    expect((await list(events)).away).toEqual([{ agent_id: "b", place: "at the gym" }]);
  });

  it("answers nobody without extensions, and reading it takes agents:read", async () => {
    expect((await list(new EventBus())).away).toEqual([]);
    expect((await list(null)).away).toEqual([]);
    expect(requirementForRpcAction("agents.away.list")).toEqual({ module: "agents", level: "read" });
  });
});
