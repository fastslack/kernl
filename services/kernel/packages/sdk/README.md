# @lifekernl/sdk

The stable API for writing [LifeKernl](https://lifekernl.com) extensions.

```bash
bun add -d @lifekernl/sdk zod
```

Everything here keeps its shape for as long as `SDK_MAJOR` (1) stays the same.
The package does not depend on the kernel: `log` reaches the running kernel
through the host it installs at boot, and the rest is plain code that
`lifekernl-ext pack` bundles into your backend. `zod` is provided by the kernel at
runtime: zod 4 in every LifeKernl after 0.6.1. Schemas written with zod 3 keep
working, with two differences to know: an object must carry a bare
`z.unknown()` or `z.any()` key unless it is `.optional()`, and `.default(v)`
returns `v` as is, without running it through the inner schema.

## A module

```ts
import { z } from "zod";
import { defineModule, defineTool, json } from "@lifekernl/sdk";

export default function createModule() {
  return defineModule({
    name: "acme-notes",
    migrations: [{ version: 1, sql: "CREATE TABLE IF NOT EXISTS acme_notes_notes (id INTEGER PRIMARY KEY, text TEXT)" }],
    init: (ctx) => ({ db: ctx.sqlite }),
    tools: ({ db }) => [
      defineTool({
        name: "acme_notes_list",
        description: "List the notes.",
        permission: "acme-notes:read",
        input: z.object({}),
        run: () => json(db.prepare("SELECT * FROM acme_notes_notes").all()),
      }),
    ],
    shutdown: () => {},
  });
}
```

## API

| Export | What it is |
|---|---|
| `defineModule(spec)` | A module from `name`, `migrations`, `init(ctx)`, `tools(state, ctx)` and `shutdown(state)`. The backend's default export is a factory returning it. |
| `defineTool(spec)` | A tool from `name`, `description`, `input` (zod), `run(args)`, and optional `permission`, `outbound`, `sideEffects`, `tags`. Arguments are validated; errors become error results. |
| `text(s)`, `json(value)`, `error(message)` | Tool results. |
| `log` | `debug`, `info`, `warn`, `error`, into the kernel's log. |
| `runMigrations(db, name, migrations)` | What `defineModule` runs for you; shares the kernel's `_migrations` table. |
| `HttpError`, `isHttpError` | An error with an HTTP status. |
| `SDK_MAJOR`, `KernlHostVersionError` | The contract version, and the error when a kernel speaks another one. |
| Types | `Module`, `ModuleContext` (`sqlite`), `SqliteDatabase`, `Tool`, `ToolResult`, `ToolSpec`, `ModuleSpec`, `Migration`, `Logger`. |

`ModuleContext` gives a module the kernel's SQLite database (bun:sqlite).
More of the kernel will be opened here as it becomes stable.

The guides are in [docs/extensions](../../../../docs/extensions/README.md).
