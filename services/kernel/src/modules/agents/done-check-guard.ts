/**
 * An agent never edits what judges it.
 *
 * A done check (`__done_check__`, agent-fields.ts) is a saved code skill. An
 * agent that may call kernel_code_skill_save (every agent with
 * allowed_tools = [], or one that reaches it through kernel_code_run) could
 * otherwise rewrite the check to `return { ok: true }` — the shortest path to
 * "done" — or delete it. So a skill that is any agent's done check can be
 * saved or deleted only from outside an agent run: a person in the dashboard
 * or an MCP client. Any agent, not only the one it judges: an orchestrator
 * rewriting its worker's check is the same hole one level up.
 */

import type { SqliteDb } from "../../core/db/sqlite.js";
import type { CodeSkillWriteGuard } from "../meta/code-skills.js";
import { agentDoneCheck } from "./agent-fields.js";

/** Names of the agents whose done check is the skill `skill`. */
export function agentsCheckedBy(db: SqliteDb, skill: string): string[] {
  const rows = db
    .prepare("SELECT name, variables FROM agents WHERE variables LIKE '%__done_check__%'")
    .all() as Array<{ name: string; variables: string }>;
  return rows.filter((r) => agentDoneCheck(r)?.skill === skill).map((r) => r.name);
}

export function doneCheckWriteGuard(db: SqliteDb): CodeSkillWriteGuard {
  return (name, callerAgentId) => {
    if (!callerAgentId) return null;
    const judged = agentsCheckedBy(db, name);
    if (judged.length === 0) return null;
    return (
      `Refused: the code skill "${name}" is the done check of ${judged.map((n) => `"${n}"`).join(", ")}. ` +
      "An agent cannot change or delete a done check; a person has to. If the check is wrong, say so in your answer."
    );
  };
}
