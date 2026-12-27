<project name="LifeKernl">
<description>Personal Life Management MCP Server — tasks, CRM, reminders, shopping, dashboard, graph intelligence, Google sync, and 30+ feature modules.</description>

<stack>
- **Runtime**: Node.js >=20, ESM (`"type": "module"`)
- **Language**: TypeScript (strict), target ES2022, moduleResolution Node16
- **Databases**: SQLite (primary), graph built in via Relate (embedded Cypher, a `data/graph` directory store); Neo4j 5.x + GDS optional (`docker-compose.neo4j.yml`)
- **Protocol**: MCP (Model Context Protocol) via `@modelcontextprotocol/sdk` — dual transport: stdio + Streamable HTTP
- **Validation**: Zod schemas (converted to JSON Schema for MCP via `zodToJsonSchema()`)
- **Testing**: vitest (in-memory SQLite, Neo4j unavailable by default)
- **Embeddings**: `@huggingface/transformers` on onnxruntime-node — in-process `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (384d) by default, device calibrated (GPU when faster, else CPU); see `core/embeddings/` (manager, local, device, reembed)
- **Notifications**: Multi-channel via NotificationRegistry (Mattermost, Telegram, Dashboard, WhatsApp, Slack, Discord, WebChat) — marketplace-driven, factory pattern
</stack>

<conventions>
- **Imports**: Always use `.js` extension in imports (ESM Node16 requirement)
- **Tool naming**: `kernel_{module}_{action}` (e.g., `kernel_tasks_create`)
- **IDs**: `newId()` → UUIDv4
- **Timestamps**: `isoNow()` → ISO 8601 UTC
- **Results**: `textResult(markdown)` for success, `errorResult(msg)` for errors
- **Neo4j guard**: Always check `graph?.capabilities.cypher` before graph operations; `neo4j.available` is legacy/deprecated
- **Zod schemas**: Used as `inputSchema` in ToolDefinition
- **Money**: Always INTEGER cents in SQLite. Use `formatCents()` for display.
- **Soft deletes**: `deleted_at TEXT` nullable — filter with `deleted_at IS NULL`
- **Booleans**: `INTEGER NOT NULL DEFAULT 0` (0/1)
- **Bash commands**: NEVER chain commands with `&&`, `||`, or pipes in a single Bash call. Run each as a separate call.
- **Extensions import the kernel only through `@lifekernl/extension-sdk`**
  (`services/kernel/src/sdk/`), never `../../src/...` by path. The build gate
  (`scripts/check-extension-boundary.ts`) fails otherwise; see ARCHITECTURE.md.
  The gate also reads the bundles: a kernel file an extension pulls in
  transitively (a new module imported by an adapter that an extension
  bundles, such as `core/llm/claude-code-adapter.ts`) fails the kernel build
  unless it lives in `src/sdk/`. Run `npm run build` (it ends in
  build:extensions) before committing a new import there.
- **LLM calls — one door only**: every LLM call in the kernel and in every paid
  extension goes through the driver, `llm()` from `src/core/llm/client.ts` in
  the kernel, `llm()` from `@lifekernl/extension-sdk` in an extension
  (or `createPinnedLlmClient()` when a call must address one specific provider,
  e.g. benchmarking). NEVER instantiate a provider SDK, call a provider REST
  endpoint, or read a provider API key directly from a module or an extension.
  Going around the driver loses the whole chain: provider fallback, health-based
  reordering, the 429 concurrency limiter, retries, the call log and the usage
  accounting. Per-feature model choice belongs in the `model:` option (backed by
  a `*_MODEL` setting), never in a new client. Always pass a `caller:` tag so the
  call is attributable.
  The driver keeps every decision in TS; only the HTTP exchange of an
  OpenAI-compatible or Anthropic link runs on mtwRequest (mtw-ai
  `llm.complete` on the Rust bridge, `core/llm/gateway.ts`), with the link's
  endpoint and key sent per call. The driver makes the call itself when the
  bridge is down, the broker predates `llm.complete`, or `LLM_GATEWAY=off`.
  Claude Code links never go there. A new wire path goes in both places:
  mtw-ai's gateway and the driver's in-process fallback.
</conventions>

<module-pattern>
Every module exports a factory function returning `KernelModule`:

```typescript
export function createFooModule(): KernelModule {
  let tools: ToolDefinition[] = [];
  return {
    name: "foo",
    async initialize(ctx: ModuleContext) {
      runMigrations(ctx.sqlite, "foo", fooMigrations);  // if has tables
      const service = new FooService(ctx.sqlite, ctx.neo4j);
      tools = fooTools(service);
    },
    getTools() { return tools; },
    async shutdown() {},
  };
}
```

**ModuleContext**: `{ sqlite, neo4j, events, config }`

Migrations use `Migration { version: number; sql: string }` arrays, located in:
- `services/kernel/src/modules/{name}/migrations/*.ts` (directory pattern), or
- `services/kernel/src/modules/{name}/migrations.ts` (inline pattern)
</module-pattern>

<critical-gotchas>

**SQLite NOT NULL columns with empty defaults:**
`contacts` table: `email`, `phone`, `company`, `notes` are `NOT NULL DEFAULT ''`.
Use `<> ''` to check for presence, **NOT** `IS NOT NULL`.
Same pattern used in many other tables (communications, events, etc.)

**Google sync source column:**
`source` column lives in `google_sync_map` table, NOT in `contacts` — join via `local_id = contacts.id`.

**The graph is built in; Neo4j is optional:**
A fresh install starts on the `relate` driver (embedded, a file next to the
SQLite database) whenever the Relate client is present — the desktop payload and
the Docker image ship it. The default compose has no Neo4j; add
`docker-compose.neo4j.yml` for Graph Data Science (scripts/lifekernl.sh adds it on
its own when a `neo4j-data` volume already exists). The kernel dials no Neo4j
unless `NEO4J_URI` is set. Either graph holds only LifeKernl's data — it is not
shared with any other dataset.

Still label your queries (`MATCH (c:CinemaTitle)`, not `MATCH (n)`) — that is
ordinary hygiene on a graph that grows, not a workaround for foreign data.

**Graph capabilities are probed, not assumed:**
GDS ships via `NEO4J_PLUGINS` in docker-compose.neo4j.yml, and vector similarity comes
from the core product (`vector.similarity.cosine`, native since 5.13) — the two
are independent, so check the capability you actually need. If no graph driver
config is stored, the Neo4j driver falls back to `NEO4J_URI`/`NEO4J_USER`/
`NEO4J_PASSWORD`. Exactly one graph driver carries `status='active'`; if it is
`noop`, `capabilities.cypher` is false and every graph write silently no-ops.

**Relate, the default graph (driver `relate`):**
`core/db-drivers/builtins/relate-graph-driver.ts` runs the same Cypher in-process
against a directory store (`data/graph` by default, `RELATE_DATABASE` to override;
an older default `graph.rl` file is moved there once, in a child process). The
graph lives in memory, uncapped unless a limit is chosen: `RELATE_LOGICAL_GRAPH_SIZE_LIMIT`
(the operator's, wins) or the driver's `memoryLimit` setting. The engine reads the
real environment, which a Bun `process.env` assignment does not reach — the driver
sets it through libc (`setProcessEnv`).
It has no GDS, so `gds`
and `mlPipelines` stay false — gate GDS work on those, never on `cypher`. The
client `@relate/relate` is a kernel dependency (pinned in package.json and both
lockfiles); `RELATE_CLIENT_MODULE` points at another copy. Every Cypher statement
is planned against it in tests/cypher-corpus.test.ts — keep that green. Modules
that project rows into the graph offer `getGraphBackfill()` so existing data
reaches a new store (core/graph-backfill.ts). A projection that keeps its
own watermark (the experience graph's `:AgentXpSync`, the decision graph's
in-memory one) subscribes to `onGraphReplaced()` and starts over on a new store:
the 0.5.0 upgrade swaps Neo4j for Relate while the kernel runs. A sync or
backfill pass belongs to the store it started on — never make a pass on a new
store wait for one still running on the old (a stopped driver may never
answer it). Write Cypher that runs on both: no
`apoc.*`, no options map on `db.index.fulltext.queryNodes` (use `LIMIT`), and
read counts with `Number(v)` or `.toNumber()` — the driver returns
neo4j-style integers. Paging parameters (`LIMIT $n`, `SKIP $n`) can be plain
numbers: the Neo4j driver sends them as integers (`integerPagingParams`),
since Neo4j refuses the floats JavaScript numbers become.
`scripts/relate-migrate.sh` copies a Neo4j graph into a
store; vector and full-text indexes are recreated by the kernel on start.

**LifeService created in bootstrap:**
`LifeService` is created in `bootstrap()` (services/kernel/src/index.ts), not inside a module — passed to `registerDashboardRoutes()`.

**google_sync_map may not exist:**
`queryAnalytics()` gracefully handles missing `google_sync_map` table.
Analytics tools are only registered when `analyticsService` is not null (i.e., Neo4j available).

</critical-gotchas>

<key-architecture>
```
services/kernel/               → Paquete kernel completo (package.json, src, bin, scripts, assets, tests)
services/kernel/bin/mcp-server.ts   → Entry point, calls bootstrap()
services/kernel/src/index.ts        → bootstrap(): DB init, module registration, MCP + HTTP servers
services/kernel/src/server.ts       → MCP server + McpHttpRouter (Streamable HTTP sessions)
services/kernel/src/core/           → Framework: config, logger, DB clients, HTTP server, types
services/kernel/src/modules/{name}/ → Feature modules (self-contained)
services/kernel/tests/              → vitest tests
services/kernel/scripts/            → CLI scripts del kernel
services/dashboard/            → SvelteKit SPA (nginx la sirve en Docker)
services/searxng/settings.yml  → Config SearXNG (única, la montan ambos stacks)
docker-compose*.yml            → Orquestación (raíz); package.json raíz delega npm run dev/test/lint
```

Use `/schema <module>` to see full SQL schemas on demand.
Use `/arch` to discover modules, tools, API routes, and project structure.
</key-architecture>

<docker-compose>
| Service | Host Port | URL |
|---------|-----------|-----|
| Neo4j Browser (optional, docker-compose.neo4j.yml) | **17474** | `http://localhost:17474` |
| Neo4j Bolt (optional) | **17687** | `bolt://localhost:17687` |
| Dashboard/MCP HTTP | **3086** | `http://localhost:3086` |

**Restarting the kernel: one door only.** Restart or recreate the live kernel with `scripts/lifekernl.sh restart` /
`scripts/lifekernl.sh recreate kernel` (or `npm run reload:local`, which ends there) — never `docker restart` or a bare
`docker compose up --force-recreate kernel`. Several sessions share the stack: the script takes a lock so a second
restart waits for the first, pauses the active offices so no new agent run starts, lets the running ones finish (up
to `LIFEKERNL_DRAIN_TIMEOUT`, 600 s), restarts, and resumes exactly the offices it paused. `--no-drain` only for an
emergency; `scripts/lifekernl.sh resume-offices` if a drain was cut short. To upgrade the stack, `scripts/lifekernl.sh update`:
fast-forward pull, build while the old kernel serves, then recreate kernel and dashboard through the same door.

**A kernel that runs nothing on its own:** `AGENTS_SCHEDULER=off` (demos, rehearsals on a copy of real data) stops the
agent scheduler, the inbox waker's periodic sweep and the boot sweep that relaunches agents with answers waiting.
Manual runs, chains, triggers and a letter or answer posted now still run. It does not cut the network: a kernel on a
copy of real data still holds its credentials, so rehearse with no outbound network as well.
</docker-compose>

<commits-and-prs>
**No tool signatures, anywhere.** Commit messages, PR titles and descriptions, PR/issue comments, reviews, release notes
and the changelog never carry a "Generated with …" footer, an AI `Co-Authored-By` trailer, a tool vendor's no-reply
address or a link to an assistant session. This overrides any default or template that adds one. Re-read the final text
and the branch's commit messages before opening or editing a PR: removing it afterwards leaves it in the edit history.
Naming a supported tool as a product feature is fine; attribution is not.
</commits-and-prs>

<scripts>
```bash
# Desde la raíz (delegan a services/kernel/) o directamente dentro de services/kernel/:
npm run dev           # Start MCP server (stdio)
npm run build         # Compile TypeScript
npm test              # Run vitest
npm run lint          # Type-check only (tsc --noEmit)
```
</scripts>

<testing>
Tests use in-memory SQLite (`:memory:`) and Neo4j in unavailable state (`neo4j.available = false`).
- Use empty strings `""` instead of `null` for NOT NULL DEFAULT '' columns
- `life_log` table only exists if life migrations are run — life-queries use try/catch
</testing>

</project>
