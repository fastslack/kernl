import type { Migration } from "../../core/db/migrations.js";

export const metaMigrations: Migration[] = [
  {
    version: 1,
    sql: `
      -- kernel_code_run scripts kept for reuse (kernel_code_skill_*).
      CREATE TABLE IF NOT EXISTS meta_code_skills (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        description  TEXT NOT NULL DEFAULT '',
        script       TEXT NOT NULL,
        -- JSON object: input name → what the caller passes in vars.
        params       TEXT NOT NULL DEFAULT '{}',
        created_by   TEXT NOT NULL DEFAULT '',
        uses         INTEGER NOT NULL DEFAULT 0,
        failures     INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL,
        deleted_at   TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS meta_code_skills_name
        ON meta_code_skills(name) WHERE deleted_at IS NULL;

      -- What context-saving features save (core/llm/context-metrics.ts).
      CREATE TABLE IF NOT EXISTS meta_context_metrics (
        day      TEXT NOT NULL,
        kind     TEXT NOT NULL,
        subject  TEXT NOT NULL,
        events   INTEGER NOT NULL DEFAULT 0,
        sent     INTEGER NOT NULL DEFAULT 0,
        baseline INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, kind, subject)
      );
    `,
  },
];
