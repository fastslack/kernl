import { describe, it, expect } from "bun:test";
import { runDetailToLiveEvents, pickLiveRun } from "./live-poll.js";
import { liveEventType } from "./live-steps.js";

describe("runDetailToLiveEvents", () => {
  it("turns stored steps and the run log into LIVE events, newest first", () => {
    const out = runDetailToLiveEvents({
      steps: [
        { step_number: 1, type: "thinking", content: "plan", created_at: "2026-11-27T10:00:01Z" } as any,
        { step_number: 2, type: "tool_call", tool_name: "kernel_twitter_list_posts", tool_input: "{}", created_at: "2026-11-27T10:00:02Z" } as any,
      ],
      events: [{ event_type: "run", event_subtype: "started", raw_data: "{}", created_at: "2026-11-27T10:00:00Z" }],
    }, "agent-1", "run-1");
    expect(out.map((e) => e.event)).toEqual(["agent:flow:step", "agent:flow:step", "agent:flow:run_started"]);
    expect(liveEventType(out[0])).toBe("tool_call");
    expect(out.every((e) => e.data.agent_id === "agent-1" && e.data.run_id === "run-1")).toBe(true);
  });
  it("handles an empty detail", () => {
    expect(runDetailToLiveEvents({}, "a", "r")).toEqual([]);
  });
});

describe("pickLiveRun", () => {
  it("prefers the open run, else the latest", () => {
    expect(pickLiveRun([{ id: "a", status: "completed" }, { id: "b", status: "running" }])?.id).toBe("b");
    expect(pickLiveRun([{ id: "a", status: "completed" }])?.id).toBe("a");
    expect(pickLiveRun([])).toBeNull();
  });
});
