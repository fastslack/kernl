/**
 * Code skills: kernel_code_run scripts kept for reuse.
 *
 * A script that worked once (list-then-filter, a weekly roll-up, a cleanup)
 * is saved under a name with a description and the inputs it reads from
 * `input`. Later, any agent or MCP client runs it with
 * `kernel_code_run({ skill: "<name>", vars: {...} })` instead of writing
 * it again: the script never travels through the model a second time, only
 * its name and its vars do.
 *
 * Scripts run exactly like inline ones: same sandbox, same static gate,
 * same catalog. An agent's scoped kernel_code_run reaches only the tools
 * that agent may call, so a saved skill cannot widen what a caller can do.
 */

import { z } from "zod";
import type { SqliteDb } from "../../core/db/sqlite.js";
import type { ToolDefinition, ToolResult } from "../../core/types.js";
import { errorResult, isoNow, newId, structuredResult } from "../../core/helpers.js";
import { defineTool } from "../../core/tool-builder.js";
import { getRequestContext } from "../../core/request-context.js";
import { assertScriptAllowed } from "./code-runner.js";

export interface CodeSkill {
  id: string;
  name: string;
  description: string;
  script: string;
  params: Record<string, string>;
  created_by: string;
  uses: number;
  failures: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

interface CodeSkillRow extends Omit<CodeSkill, "params"> {
  params: string;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/;

function parseRow(row: CodeSkillRow): CodeSkill {
  let params: Record<string, string> = {};
  try {
    params = JSON.parse(row.params) as Record<string, string>;
  } catch {
    params = {};
  }
  return { ...row, params };
}

export class CodeSkillStore {
  constructor(private readonly db: SqliteDb) {}

  get(name: string): CodeSkill | null {
    const row = this.db
      .prepare("SELECT * FROM meta_code_skills WHERE name = ? AND deleted_at IS NULL")
      .get(name) as CodeSkillRow | undefined;
    return row ? parseRow(row) : null;
  }

  list(query = ""): CodeSkill[] {
    const rows = this.db
      .prepare("SELECT * FROM meta_code_skills WHERE deleted_at IS NULL ORDER BY uses DESC, name")
      .all() as CodeSkillRow[];
    const q = query.trim().toLowerCase();
    const skills = rows.map(parseRow);
    if (!q) return skills;
    const words = q.split(/\s+/);
    return skills.filter((s) => {
      const hay = `${s.name} ${s.description}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  /** Create, or replace the script of the skill with that name. */
  save(input: { name: string; description: string; script: string; params?: Record<string, string>; createdBy?: string }): { skill: CodeSkill; created: boolean } {
    const now = isoNow();
    const existing = this.get(input.name);
    const params = JSON.stringify(input.params ?? {});
    if (existing) {
      this.db
        .prepare("UPDATE meta_code_skills SET description = ?, script = ?, params = ?, updated_at = ? WHERE id = ?")
        .run(input.description, input.script, params, now, existing.id);
      return { skill: this.get(input.name)!, created: false };
    }
    this.db
      .prepare(
        `INSERT INTO meta_code_skills (id, name, description, script, params, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(newId(), input.name, input.description, input.script, params, input.createdBy ?? "", now, now);
    return { skill: this.get(input.name)!, created: true };
  }

  delete(name: string): boolean {
    const res = this.db
      .prepare("UPDATE meta_code_skills SET deleted_at = ? WHERE name = ? AND deleted_at IS NULL")
      .run(isoNow(), name) as { changes: number };
    return res.changes > 0;
  }

  recordUse(name: string, ok: boolean): void {
    this.db
      .prepare(
        `UPDATE meta_code_skills SET uses = uses + 1, failures = failures + ?, last_used_at = ?
         WHERE name = ? AND deleted_at IS NULL`,
      )
      .run(ok ? 0 : 1, isoNow(), name);
  }
}

// The meta module's tools are built before it initializes (tests use them
// without a database), so they reach the store through this accessor.
let store: CodeSkillStore | null = null;

export function setCodeSkillStore(s: CodeSkillStore | null): void {
  store = s;
}

export function getCodeSkillStore(): CodeSkillStore | null {
  return store;
}

const NOT_READY = "Code skills are not available: the meta module has no database yet.";

/**
 * Says why the caller may not save or delete the skill `name`, or null when
 * it may. `callerAgentId` is "" outside an agent run (a person, an MCP
 * client). The agents module sets one so a skill that is an agent's done
 * check cannot be rewritten by an agent (see agents/done-check-guard.ts).
 */
export type CodeSkillWriteGuard = (name: string, callerAgentId: string) => string | null;

let writeGuard: CodeSkillWriteGuard | null = null;

export function setCodeSkillWriteGuard(g: CodeSkillWriteGuard | null): void {
  writeGuard = g;
}

function refusedWrite(name: string): string | null {
  return writeGuard?.(name, getRequestContext().callerAgentId ?? "") ?? null;
}

const SaveInput = z.object({
  name: z
    .string()
    .regex(NAME_RE)
    .describe("Short slug, lowercase letters, digits, - and _ (e.g. `overdue-tasks-by-project`). Saving an existing name replaces its script."),
  description: z
    .string()
    .min(1)
    .max(500)
    .describe("What the script does and returns, written so a search finds it."),
  script: z.string().min(1).max(64 * 1024).describe("The kernel_code_run script, reading its inputs from `input`."),
  params: z
    .record(z.string(), z.string())
    .optional()
    .describe("Inputs the script reads from `input`: name → what to pass."),
});

const NameInput = z.object({ name: z.string().describe("The skill's name.") });

const ListInput = z.object({
  query: z.string().optional().describe("Words that must all appear in the name or description."),
});

function summary(s: CodeSkill) {
  return { name: s.name, description: s.description, params: s.params, uses: s.uses, failures: s.failures, last_used_at: s.last_used_at };
}

export function buildCodeSkillTools(): ToolDefinition[] {
  return [
    defineTool({
      name: "kernel_code_skill_save",
      description:
        "Save a kernel_code_run script that worked, so it can be run again by name with " +
        "`kernel_code_run({ skill, vars })` instead of being written again. Put the values " +
        "that change between runs in `input` and list them in `params`.",
      schema: SaveInput,
      tags: ["meta", "code", "skills"],
      handler: async (input): Promise<ToolResult> => {
        const s = getCodeSkillStore();
        if (!s) return errorResult(NOT_READY);
        const refusal = refusedWrite(input.name);
        if (refusal) return errorResult(refusal);
        try {
          assertScriptAllowed(input.script);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
        const { skill, created } = s.save({ ...input, createdBy: getRequestContext().callerAgentId });
        return structuredResult({ ...summary(skill), created });
      },
    }),
    defineTool({
      name: "kernel_code_skill_list",
      description: "List saved kernel_code_run scripts (name, description, inputs, uses). Run one with `kernel_code_run({ skill, vars })`.",
      schema: ListInput,
      tags: ["meta", "code", "skills"],
      handler: async (input): Promise<ToolResult> => {
        const s = getCodeSkillStore();
        if (!s) return errorResult(NOT_READY);
        const skills = s.list(input.query ?? "").map(summary);
        return structuredResult({ skills, total: skills.length });
      },
    }),
    defineTool({
      name: "kernel_code_skill_get",
      description: "Read the script of a saved code skill, to check it or to start a new one from it.",
      schema: NameInput,
      tags: ["meta", "code", "skills"],
      handler: async (input): Promise<ToolResult> => {
        const s = getCodeSkillStore();
        if (!s) return errorResult(NOT_READY);
        const skill = s.get(input.name);
        if (!skill) return errorResult(`No code skill named "${input.name}".`);
        return structuredResult({ ...summary(skill), script: skill.script });
      },
    }),
    defineTool({
      name: "kernel_code_skill_delete",
      description: "Delete a saved code skill.",
      schema: NameInput,
      tags: ["meta", "code", "skills"],
      handler: async (input): Promise<ToolResult> => {
        const s = getCodeSkillStore();
        if (!s) return errorResult(NOT_READY);
        const refusal = refusedWrite(input.name);
        if (refusal) return errorResult(refusal);
        if (!s.delete(input.name)) return errorResult(`No code skill named "${input.name}".`);
        return structuredResult({ deleted: input.name });
      },
    }),
  ];
}
