import type { AgentStep } from "./types.js";

const oneLine = (s: unknown, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** A tool call in a few words: its plain name and the path, query, command or URL it was given. */
export function toolFocus(name: string, input: string): string {
  const tool = name.replace(/^mcp__[^_]+__/, "").replace(/^kernel_/, "").replace(/_/g, " ");
  let about = "";
  try {
    const j = JSON.parse(input || "{}") as Record<string, unknown>;
    const v = j.path ?? j.file_path ?? j.file ?? j.query ?? j.pattern ?? j.command ?? j.url ?? j.title;
    if (typeof v === "string") about = v;
  } catch { /* not JSON */ }
  return oneLine(about ? `${tool}: ${about}` : tool, 160);
}

/** What an agent is on right now, from its latest steps (newest first): the last tool call, else the last thought. */
export function runFocus(latestFirst: Array<Pick<AgentStep, "type" | "content" | "tool_name" | "tool_input">>): string {
  for (const s of latestFirst) {
    if (s.type === "tool_call" && s.tool_name) return toolFocus(s.tool_name, s.tool_input);
    if ((s.type === "thought" || s.type === "final") && s.content?.trim()) return oneLine(s.content, 200);
  }
  return "";
}
