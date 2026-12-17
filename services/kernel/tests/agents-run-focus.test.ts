import { describe, it, expect } from "bun:test";
import { runFocus, toolFocus } from "../src/modules/agents/run-focus.js";

describe("what an agent is on right now", () => {
  it("the last tool call, by its plain name and what it was given", () => {
    expect(runFocus([
      { type: "tool_result", content: "ok", tool_name: "Bash", tool_input: "" },
      { type: "tool_call", content: "", tool_name: "mcp__acme__kernel_repos_read", tool_input: JSON.stringify({ path: "src/app.ts" }) },
    ])).toBe("repos read: src/app.ts");
  });
  it("else the last thought, on one line; nothing when there is nothing", () => {
    expect(runFocus([{ type: "thought", content: "Reviso\n  el   formulario", tool_name: "", tool_input: "" }])).toBe("Reviso el formulario");
    expect(runFocus([])).toBe("");
  });
  it("input that is not JSON keeps just the tool", () => {
    expect(toolFocus("kernel_web_search", "not json")).toBe("web search");
  });
});
