import { describe, it, expect } from "bun:test";
import { runDetailToLiveEvents, runDetailToHistorySteps, pickLiveRun } from "./live-poll.js";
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

describe("runDetailToHistorySteps", () => {
  it("merges steps and the run log oldest first, numbered from 1", () => {
    const out = runDetailToHistorySteps({
      steps: [
        { step_number: 7, type: "tool_call", tool_name: "kernel_tasks_list", tool_input: "{}", created_at: "2026-11-27T10:00:02Z" },
        { step_number: 8, type: "thinking", content: "plan", created_at: "2026-11-27T10:00:01Z" },
      ],
      events: [{ event_type: "run", event_subtype: "started", raw_data: "{}", created_at: "2026-11-27T10:00:00Z" }],
    }, "run-1");
    expect(out.map((s) => s.step_number)).toEqual([1, 2, 3]);
    expect(out.map((s) => s.is_event)).toEqual([true, false, false]);
    expect(out[1].type).toBe("thinking");
    expect(out[2].tool_name).toBe("kernel_tasks_list");
  });
  it("handles an empty detail", () => {
    expect(runDetailToHistorySteps({}, "r")).toEqual([]);
  });
});

describe("pickLiveRun", () => {
  it("prefers the open run, else the latest", () => {
    expect(pickLiveRun([{ id: "a", status: "completed" }, { id: "b", status: "running" }])?.id).toBe("b");
    expect(pickLiveRun([{ id: "a", status: "completed" }])?.id).toBe("a");
    expect(pickLiveRun([])).toBeNull();
  });
});
