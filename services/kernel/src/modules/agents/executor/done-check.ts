/**
 * The agent's deterministic done check (`__done_check__`, agent-fields.ts).
 *
 * A native run ends when the model stops calling tools, so the model alone
 * decides it is done, and the grading after the run is another model that
 * tends to be generous. A done check is a saved code skill the agent cannot
 * edit mid-run: it reads state through tools and says `{ ok, reason }`. The
 * loop (core/llm/tool-loop.ts, `doneCheck`) hands a failed reason back to the
 * model and lets it carry on.
 */

import type { ToolResult } from "../../../core/types.js";
import type { DoneCheckVerdict } from "../../../core/llm/tool-loop.js";
import type { AgentDoneCheck } from "../agent-fields.js";

export type ToolHandler = (args: unknown) => Promise<ToolResult>;

/** Wall-clock limit for one check: the kernel_code_run maximum. */
const DONE_CHECK_TIMEOUT_MS = 30_000;

function textOf(result: ToolResult): string {
  return result.content.map((c) => c.text).join("\n").trim();
}

/**
 * Run the check's skill through `codeRun` (the agent-scoped kernel_code_run,
 * so the skill reaches only the agent's own tools). The skill sees its vars
 * plus `answer` (the final text) and `run_id` as `input`. Throws when the
 * skill cannot run or returns something other than `{ ok: boolean }` — a
 * broken check never lets an answer through.
 */
export async function runDoneCheck(
  codeRun: ToolHandler,
  cfg: AgentDoneCheck,
  extra: { answer: string; run_id: string },
): Promise<DoneCheckVerdict> {
  const result = await codeRun({
    skill: cfg.skill,
    vars: { ...cfg.vars, ...extra },
    timeoutMs: DONE_CHECK_TIMEOUT_MS,
  });
  if (result.isError) {
    throw new Error(`skill "${cfg.skill}" failed: ${textOf(result).slice(0, 300) || "no output"}`);
  }
  const value = (result.structuredContent as { result?: unknown } | undefined)?.result;
  if (!value || typeof value !== "object" || typeof (value as { ok?: unknown }).ok !== "boolean") {
    throw new Error(`skill "${cfg.skill}" must return { ok: boolean, reason?: string }, got ${JSON.stringify(value)?.slice(0, 200)}`);
  }
  const v = value as { ok: boolean; reason?: unknown };
  return { ok: v.ok, ...(v.reason !== undefined ? { reason: String(v.reason) } : {}) };
}
