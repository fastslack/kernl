import type { Tool } from "./tools.js";

/** A prepared statement of the kernel's SQLite database (bun:sqlite). */
export interface SqliteStatement {
  run(...params: any[]): unknown;
  get(...params: any[]): unknown;
  all(...params: any[]): unknown[];
}

/** The kernel's SQLite database (bun:sqlite), shared by every module. Prefix your tables with your slug. */
export interface SqliteDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatement;
  transaction(fn: (...args: any[]) => void): unknown;
}

/** What the kernel gives a module when it starts. */
export interface ModuleContext {
  readonly sqlite: SqliteDatabase;
}

/** A module as the kernel loads it. Build one with `defineModule`. */
export interface Module {
  name: string;
  initialize(ctx: ModuleContext): Promise<void>;
  getTools(): Tool[];
  shutdown(): Promise<void>;
}

export interface Migration {
  version: number;
  sql: string;
}

export interface ModuleSpec<S> {
  /** The module's name. Use the extension's slug. */
  name: string;
  /** Applied in version order before `init`, once each. */
  migrations?: Migration[];
  /** Build what the module runs on (a service, a client) from the kernel's context. */
  init?: (ctx: ModuleContext) => S | Promise<S>;
  tools?: (state: S, ctx: ModuleContext) => Tool[];
  shutdown?: (state: S) => void | Promise<void>;
}

/**
 * Apply a module's pending migrations. Shares the kernel's `_migrations`
 * table, so a migration recorded by either side is never run twice.
 */
export function runMigrations(db: SqliteDatabase, moduleName: string, migrations: Migration[]): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      module      TEXT    NOT NULL,
      version     INTEGER NOT NULL,
      applied_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(module, version)
    )
  `);
  const applied = new Set(
    (db.prepare("SELECT version FROM _migrations WHERE module = ?").all(moduleName) as Array<{ version: number }>).map(
      (r) => r.version,
    ),
  );
  // One transaction per migration, bookkeeping included, so a migration that
  // fails halfway leaves nothing applied.
  const apply = db.transaction((m: Migration) => {
    db.exec(m.sql);
    db.prepare("INSERT INTO _migrations (module, version) VALUES (?, ?)").run(moduleName, m.version);
  }) as (m: Migration) => void;
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (!applied.has(m.version)) apply(m);
  }
}

/**
 * A module from the parts that differ between modules. The backend's entry
 * exports a factory that returns it:
 *
 *     export default function createModule() {
 *       return defineModule({ name: "acme-notes", tools: () => [...] });
 *     }
 */
export function defineModule<S = void>(spec: ModuleSpec<S>): Module {
  let state: { value: S } | null = null;
  let tools: Tool[] = [];
  return {
    name: spec.name,
    async initialize(ctx) {
      if (spec.migrations?.length) runMigrations(ctx.sqlite, spec.name, spec.migrations);
      state = { value: spec.init ? await spec.init(ctx) : (undefined as S) };
      tools = spec.tools ? spec.tools(state.value, ctx) : [];
    },
    getTools: () => tools,
    async shutdown() {
      const current = state;
      state = null;
      tools = [];
      if (spec.shutdown && current) await spec.shutdown(current.value);
    },
  };
}
