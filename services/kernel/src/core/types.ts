import type { z } from "zod";
import type { SqliteDb } from "./db/sqlite.js";
import type { Neo4jClient } from "./db/neo4j.js";
import type { GraphDriver } from "./db-drivers/graph-driver.js";
import type { EventBus } from "./event-bus.js";
import type { KernelConfig } from "./config.js";
import type { SystemRegistry } from "./system-registry.js";
import type { Notifier } from "./notify/notifier.js";
import type { KernelHttpServer } from "./http-server.js";
import type { LicenseService } from "./license/index.js";

/**
 * Shape returned by every tool handler — matches MCP CallToolResult.
 *
 * `content` stays text-only for back-compat. The two optional fields below
 * are the surface the protocol team has been pushing in the talk:
 *   * `structuredContent` — typed JSON payload paired with `outputSchema`.
 *     Lets clients on protocol ≥ 2025-03-26 parse results without regex.
 *   * `_meta.ui` — opt-in MCP-application content. A web client (Claude
 *     Desktop, ChatGPT) renders it; CLI clients ignore it.
 */
export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  structuredContent?: unknown;
  /** UI content for "MCP applications". Rendered by clients that opt in. */
  ui?: { mimeType: string; body: string };
  /**
   * Pictures the tool returns (an MCP server's image content, a video frame…), base64. Kept beside `content` so
   * text-only readers stay as they are; MCP clients get them as image content, and a native agent's model sees them.
   */
  images?: ToolImage[];
}

export interface ToolImage {
  data: string;
  mimeType: string;
}

/**
 * Single tool exposed to the MCP client.
 *
 * `outputSchema` is optional. Tools that set it get a `structuredContent`
 * field appended to their response and become first-class for programmatic
 * tool calling (the model knows the shape of the return value without
 * having to parse free text). `tags` are consumed by the meta module's
 * `kernel_tool_search` for progressive discovery.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: z.ZodType<unknown>;
  outputSchema?: z.ZodType<unknown>;
  tags?: string[];
  /**
   * Side-effects manifest declared by the tool. Convention:
   * `"<resource>.<verb>:<count>"` (e.g. `"email.sent:3"`,
   * `"calendar.event.created:1"`). Empty / absent for read-only tools.
   * Surfaces in the signed attestation receipt — see `core/attestation.ts`.
   */
  sideEffects?: string[];
  /**
   * What a user's role must grant to call this tool, `<module>:<read|write>`.
   * Absent: read off the name (`kernel_tasks_list` → `tasks:read`; see
   * core/permissions.ts). Set it when the name says the wrong thing.
   */
  permission?: string;
  /**
   * Publishes or sends something outside LifeKernl (post, email, message, upload).
   * Runs that work for a project never get these — they draft through
   * kernel_outbox_propose and a human approves. See src/modules/projects.
   */
  outbound?: boolean;
  /**
   * Static cost metadata for this tool. Optional; when present, the MCP
   * server enforces it pre-flight against any `_meta.budget` the client
   * sent, and updates rolling p50 stats post-flight (see
   * `core/cost-router.ts`). Tools that omit this default to "unknown
   * cost" — clients with strict budgets can decide to refuse them.
   */
  cost?: ToolCost;
  /**
   * Optional inverse pointer. When a plan executor needs to roll back
   * (a later node failed, this node already ran), it looks up `inverse`
   * and invokes that tool with args derived from this call's
   * (input, output). Without an `inverse`, a non-reversible tool ran and
   * cannot be undone — the executor flags `rollback_attempted` but
   * leaves the rest of the plan in a partial-completion state.
   *
   * The inverse tool MUST itself be declared in the catalog at execute
   * time. We don't enforce that statically (the catalog is built late)
   * but the rollback path emits a clear failure if the lookup misses.
   */
  inverse?: ToolInverse;
  handler: (args: unknown) => Promise<ToolResult>;
}

export interface ToolInverse {
  /** Name of another registered tool that undoes this one. */
  tool: string;
  /**
   * Source for the inverse's input. Default `"output"`:
   *   * `"input"`  → pass this call's original `args` (idempotent
   *                 inverses, e.g. delete-by-id when the original
   *                 received the id directly).
   *   * `"output"` → pass this call's structuredContent (typical:
   *                 create returns `{id}`, delete consumes `{id}`).
   */
  argsFrom?: "input" | "output";
}

/**
 * Cost shape for a single tool. p50 numbers are the *expected* cost of
 * one invocation; the server's instrumentation refines these over time
 * via a rolling-window in `tool_cost_history`.
 */
export interface ToolCost {
  /** Median tokens consumed (input + output). 0 when not LLM-backed. */
  tokens_p50?: number;
  /** Median dollar cost per call. */
  usd_p50?: number;
  /** Median wall-clock latency in milliseconds. */
  latency_p50_ms?: number;
  /** Whether the tool can be undone after running. Drives plan-level
   *  approval gates (see #5) — non-reversible tools require explicit
   *  user confirmation. Default: false (assume destructive). */
  reversible?: boolean;
  /** Whether identical inputs produce identical outputs. Memory layer
   *  uses this to decide whether to short-circuit repeats. */
  cacheable?: boolean;
}

/**
 * One MCP resource a module exposes — read-only piece of context the model
 * (or a human) can list and fetch on demand. Cheaper than a tool when the
 * payload is purely informational (workspace analyses, skill files, agent
 * directory snapshots) — the model doesn't need an inference round-trip to
 * read it; the harness can pull it directly.
 */
export interface ResourceListing {
  /** Fully-qualified URI. The scheme MUST match the provider's `scheme`. */
  uri: string;
  /** Human-readable label shown in resource pickers. */
  name: string;
  /** Optional one-line description. */
  description?: string;
  /** MIME type of the body returned by `read()`. Defaults to text/markdown. */
  mimeType?: string;
}

export interface ResourceContent {
  uri: string;
  mimeType?: string;
  /** Text body. Set this OR `blob` (base64) — never both. */
  text?: string;
  blob?: string;
}

/**
 * A bundle of resources sharing a URI scheme. Modules return one or more of
 * these from `getResources()`. The MCP server dispatches `resources/read` by
 * URL scheme; `list()` is called for `resources/list` and the results are
 * concatenated across providers.
 */
export interface ResourceProvider {
  /** URI scheme this provider owns, e.g. `kernel-analysis`, `kernel-skill`. */
  scheme: string;
  /** Enumerate every readable resource. Should be cheap — the catalog is
   *  fetched on every `resources/list` call. */
  list(): Promise<ResourceListing[]>;
  /** Resolve a URI to its body. Return null when the URI is unknown — the
   *  server converts that into a structured "not found" error. */
  read(uri: string): Promise<ResourceContent | null>;
}

/** Context injected into every module at init time */
export interface ModuleContext {
  sqlite: SqliteDb;
  /**
   * Legacy direct Neo4j connector. Stays for now — the ~40 modules that use
   * it keep working unchanged. Migrate to `graph` (below) at your own pace;
   * deletion happens once every consumer is ported.
   * @deprecated Use `graph` (GraphDriver) instead; guard with `graph?.capabilities.cypher`.
   */
  neo4j: Neo4jClient;
  /**
   * Active graph driver from the DbDriverRegistry, or null when no driver
   * is active or the active driver isn't ready. This is a LIVE getter — it
   * reflects the current state of `/extensions` toggles, so consumers that
   * read it per-call automatically pick up backend switches without a
   * restart. Capture once at init time only if you want a frozen snapshot.
   *
   * Canonical guard for graph operations: `ctx.graph?.capabilities.cypher` (replaces legacy `neo4j.available`).
   *
   * Migration cheat-sheet:
   *   ctx.neo4j.available           → ctx.graph?.capabilities.cypher
   *   ctx.neo4j.run(cypher, params) → ctx.graph?.run(cypher, params)
   *   ctx.neo4j.withSession(fn)     → ctx.graph?.withSession(fn)
   * GDS-using code should additionally gate on `ctx.graph?.capabilities.gds`.
   */
  graph: GraphDriver | null;
  events: EventBus;
  config: KernelConfig;
  systemRegistry: SystemRegistry;
  notifier: Notifier;
  /**
   * Pro license gate. Free modules ignore this entirely. Pro modules
   * call `ctx.license.has('pro:<module>')` inside `initialize()` to decide
   * whether to register real tools or stub tools that direct users to
   * lifekernl.com/pricing. Authoring docs for pro modules are maintained
   * outside this repository.
   */
  license: LicenseService;
  /**
   * Resolve sibling modules (typically extensions) by their registered name.
   * For extensions, the name is `ext:<slug>`. Returns null if the module is
   * not yet registered or not active. Use this in `initialize()` to wire
   * cross-extension dependencies (e.g. `trading` resolving `api-registry`).
   */
  getModule?: (name: string) => KernelModule | null;
}

/**
 * A self-describing scheduled agent driver contributed by a module/extension.
 *
 * This is the "CMS plugin" channel for builtin (no-LLM) agents: each module
 * ships its own drivers instead of the kernel hardcoding wrappers per
 * extension. The kernel collects them post-init (see
 * `ModuleRegistry.collectAgentDrivers()`), merges `run` closures into the
 * scheduler/executor builtin-handler map keyed by `handler`, and upserts an
 * `agents` row (+ cron schedule) for every def that declares a `cron` via the
 * generic seeder (`src/modules/agents/seed-driver-agents.ts`).
 *
 * `handler` must stay stable — existing DB rows resolve by `builtin_handler`.
 * `run` closes over the owning module's own services; it must return a short
 * result string for the agent run log, or an `AgentDriverFailure` when the
 * work did not succeed.
 */

/**
 * Explicit failure signal from a driver/builtin handler.
 *
 * A driver that returns a plain string is always recorded as a SUCCESSFUL run.
 * When the work failed (dead upstream, bad credentials, unparseable feed) the
 * driver must say so — either by throwing or by returning this shape — so the
 * run is stored as `failed`, the consecutive-failure counter advances, and the
 * agent gets auto-paused instead of burning its cron slot forever.
 */
export interface AgentDriverFailure {
  ok: false;
  /** Short, single-line reason. Lands in `agent_runs.error` and in the alert to the top agent. */
  error: string;
  /** Optional long body kept in `agent_runs.result` for the UI (hints, remediation, raw payload). */
  detail?: string;
}

/** What a driver/builtin handler may return: result text (= success) or an explicit failure. */
export type AgentDriverResult = string | AgentDriverFailure;

export interface AgentDriver {
  /** Stable handler id, e.g. "cinema:cache-warmer". Matches agents.builtin_handler. */
  handler: string;
  /** Human name for the seeded agent row. */
  name: string;
  description: string;
  /** Cron expression. When present the generic seeder creates/repairs the agent + schedule. */
  cron?: string;
  /** Flow (office) name to group the agent under. Defaults to "Automations". */
  flow?: string;
  /** Per-run timeout for the seeded agent row. Defaults to 120s. */
  timeout_ms?: number;
  /**
   * Retired: keep the handler, stop scheduling it, and deactivate any agent
   * row that still carries this id.
   *
   * For a driver whose upstream is gone rather than whose code is wrong —
   * a tracker mirror that stopped answering, an API that shut down. Deleting
   * the driver outright is worse in two ways: the existing `agents` row keeps
   * its schedule and, with no handler left to match, the scheduler falls
   * through to the LLM executor and burns tokens running an agent with an
   * empty prompt; and the run history stops being readable. Retiring parks
   * the row (inactive, off the office floor) while keeping the history and
   * the handler, so an operator who supplies a working mirror can re-enable
   * it by hand and have it actually work.
   */
  retired?: boolean;
  /**
   * The handler body — no LLM. Returns a result string for the run log, or
   * `{ ok: false, error }` when the work failed. Throwing counts as a failure too.
   */
  run: () => Promise<AgentDriverResult>;
}

/** Contract every module must implement */
export interface KernelModule {
  name: string;
  initialize(ctx: ModuleContext): Promise<void>;
  getTools(): ToolDefinition[];
  /** Optional — modules can expose read-only resources alongside their tools.
   *  Backward-compatible: existing modules return `undefined` (no resources). */
  getResources?(): ResourceProvider[];
  /**
   * Optional — modules can expose RPC actions to register on the
   * `mtwRequest` channel (browser ↔ kernel WebSocket). Replaces the prior
   * pattern of bootstrap importing each module's `rpc-actions.ts` directly.
   * Backward-compatible: existing modules return `undefined`.
   */
  getRpcActions?():
    | import("./mtw/rpc-handler.js").RpcAction[]
    | Promise<import("./mtw/rpc-handler.js").RpcAction[]>;
  /**
   * Optional — extensions contribute their slice of dashboard RPC actions.
   * The bootstrap collects these after loadActiveExtensions() and registers
   * them with mtwRpc, same pattern as getRpcActions().
   *
   * Deps are passed-in services the slice needs. Each extension declares
   * its own deps shape — keep it tight (don't accept the whole kitchen sink).
   */
  getDashboardRpcActions?(deps?: any): import("./mtw/rpc-handler.js").RpcAction[];
  /**
   * Optional — modules can register snapshot query handlers for the
   * mtwRequest publisher's channel switch. Each entry maps a channel name
   * to an async function that returns the snapshot payload. This lets the
   * bootstrap avoid hardcoding a `switch (channel)` block for every
   * built-in module.
   */
  getQueryChannels?(): Record<string, () => Promise<unknown> | unknown> | undefined;
  /**
   * Optional — extensions contribute named agent handlers. Bootstrap collects
   * these post-loadActiveExtensions() and the builtin-handlers factory queries
   * the registry by handler name instead of dynamic-importing extension paths.
   *
   * Each entry: handler name (matches the `kind` field in agent_handlers table)
   * → factory that returns the handler instance. Lazy: only built when the
   * agent runs. The returned shape is opaque — builtin-handlers narrows it
   * to the expected helper bundle (e.g. `{ analyzeStrategy, executeTrades }`).
   */
  getAgentHandlers?(): Record<string, () => Promise<unknown>>;
  /**
   * Optional — modules contribute complete scheduled agent drivers (handler id
   * + metadata + ready-to-run closure). Bootstrap collects these after
   * loadActiveExtensions() via `ModuleRegistry.collectAgentDrivers()`, merges
   * the `run` closures into the scheduler/executor builtin-handler map, and
   * feeds the defs to the generic driver seeder so each def with a `cron`
   * gets an idempotent `agents` row. Complements `getAgentHandlers()` (the
   * lazy code-bundle channel) — a module can use either or both.
   */
  getAgentDrivers?(): AgentDriver[];
  /**
   * Optional — data retention policies for the tables this module owns. The
   * storage module collects them on every run (so toggling an extension adds
   * or removes its rows), shows them on /system?tab=storage and applies the
   * enabled ones nightly. See `RetentionPolicy`.
   */
  getRetentionPolicies?(): RetentionPolicy[];
  /**
   * Optional — the share of the graph database this module fills, with the
   * knobs the user gets on /system?tab=storage to bound it: which sources go
   * in and how many items at most. See `GraphBudget`.
   */
  getGraphBudgets?(): GraphBudget[];
  /**
   * Optional — rebuild this module's slice of the graph from its own tables.
   * Modules write graph nodes as rows change; anything that existed before
   * the graph was on (an install that ran on the no-op driver, a new store
   * after switching drivers) never reached it. The kernel runs each backfill
   * once per store and records it there (core/graph-backfill.ts).
   */
  getGraphBackfill?(): GraphBackfill | undefined;
  shutdown(): Promise<void>;
}

// ── Graph budgets ────────────────────────────────────────

/** What the user set for one budget on the storage page. */
export interface GraphLimits {
  /** Source keys whose items stay out of the graph. */
  excludedSources: string[];
  /** Most items the graph may hold; null = no limit. */
  maxItems: number | null;
  /**
   * The graph reached the size ceiling: let nothing new in until it is back
   * under. Items already there stay.
   */
  frozen: boolean;
}

export interface GraphBudgetStatus {
  /** Items the graph holds for this module right now. */
  inGraph: number;
  /** Items the limits keep out (still in SQLite). */
  keptOut: number;
  /** Node counts by label, for the page. */
  nodes: Record<string, number>;
}

export interface GraphBudgetApplyResult {
  removed: number;
  readmitted: number;
  orphansRemoved: number;
}

/**
 * A module's footprint in the graph database, and how to bound it. The storage
 * module stores the limits, measures the database and calls `apply` nightly
 * (and when the user asks); the module decides which items those limits keep.
 */
export interface GraphBudget {
  /** Stable id, namespaced by owner: "cinema.graph". */
  id: string;
  label: string;
  /** What an item is, as a key the dashboard words ("titles"). */
  unit: string;
  /** Choices for the item ceiling (null, "no limit", is always offered too). */
  capOptions: number[];
  /** Sources the user can leave out, with how many items each brings. */
  sources(db: SqliteDb): Array<{ key: string; count: number }>;
  status(db: SqliteDb, graph: GraphDriver | null): Promise<GraphBudgetStatus>;
  /** Bring the graph in line with `limits`: drop what falls out, readmit what came back. */
  apply(db: SqliteDb, graph: GraphDriver, limits: GraphLimits): Promise<GraphBudgetApplyResult>;
}

// ── Data retention ───────────────────────────────────────

/**
 * What a policy's data is, which decides its default and how the storage page
 * presents it:
 *   - operational: logs, polls, history the product writes about itself.
 *   - cache: anything rebuilt on demand.
 *   - reference: catalogs re-ingestable from their upstream.
 *   - personal: the user's own data (mail, feeds, LLM runs) — never on by default.
 */
export type RetentionKind = "operational" | "cache" | "reference" | "personal";

export interface RetentionRunContext {
  db: SqliteDb;
  /** Retention in days chosen by the user, or null for a policy without an age cut. */
  days: number | null;
  /** ISO timestamp `days` ago, or null when `days` is null. */
  cutoff: string | null;
  /** Upper bound of rows one `purge` call may delete. */
  batchSize: number;
}

export interface RetentionPolicy {
  /** Stable id, namespaced by owner: "agents.scheduled-runs", "rss.items". */
  id: string;
  label: string;
  /** One line shown under the label: what is deleted and what is always kept. */
  description: string;
  kind: RetentionKind;
  /** Tables whose weight this policy accounts for (size estimates only). */
  tables: string[];
  /** Default retention in days; null = no age cut (the policy decides what goes). */
  defaultDays: number | null;
  /** Choices offered in the UI. Defaults to [7, 14, 30, 60, 90, 180, 365]. */
  dayOptions?: number[];
  /** Whether the policy runs before the user touches it. */
  defaultEnabled: boolean;
  /** Rows the policy would delete right now with these settings. Read-only. */
  estimate(rc: RetentionRunContext): number;
  /**
   * Delete at most `rc.batchSize` eligible rows and return how many went. The
   * runner calls it again until it returns less than the batch size, so a
   * policy never holds the write lock for long.
   */
  purge(rc: RetentionRunContext): number;
  /** Optional work after the last batch (e.g. rebuilding an FTS index). */
  afterPurge?(rc: RetentionRunContext, deleted: number): void;
  /**
   * For data that a background collector keeps adding (catalog ingesters):
   * a ceiling the user sets on the storage page. The collector reads it with
   * `retentionCap()` from the SDK and parks itself once the count reaches it.
   */
  capacity?: RetentionCapacity;
}

export interface RetentionCapacity {
  /** What `count` counts, as a key the dashboard words ("titles"). */
  unit: string;
  /** Current amount, e.g. live titles in the catalog. */
  count(db: SqliteDb): number;
  /** Ceiling before the user picks one; null = no limit. */
  defaultCap: number | null;
  /** Choices offered in the UI (null, "no limit", is always offered too). */
  capOptions: number[];
}

// ── Extension System (self-registering modules) ──────────

/** A single dashboard data channel that a module can register */
export interface DashboardChannel {
  name: string;
  /**
   * `params` only arrives from an office panel's `channel` source (string
   * values the panel declared); the dashboard route and the publisher call
   * without it. Treat it as untrusted input.
   */
  query: (db: SqliteDb, neo4j: Neo4jClient, params?: Record<string, string>) => Promise<unknown> | unknown;
}

/** Navigation item for the frontend sidebar */
export type LocalizedText = string | Record<string, string>;

export interface DashboardNavItem {
  id: string;
  /** Plain string, or a `{ locale: text }` map when the manifest localizes it.
   *  The dashboard resolves it; the kernel only carries it. */
  label: LocalizedText;
  icon: string;
  group: string;
  order?: number;
  /**
   * URL override. If set, clicking the item navigates here instead of `/${id}`.
   * Supports query strings (e.g. "/commander?path=/app/data").
   */
  path?: string;
  /**
   * If set, this item is a sub-tab that renders only when `parent` is the
   * current top-level view. Lets extensions add intra-page tabs without
   * touching the hardcoded sub-tab UI of the owning page.
   */
  parent?: string;
  /**
   * Backing module this nav item requires to be active. Suite stubs declare
   * nav for features whose id doesn't match their module id (e.g. `mail` →
   * `ext:comms`) or that ship no backend at all (`house`, `cameras`). The
   * dashboard hides the item unless this module is present in the manifest's
   * `modules` list, so the sidebar reflects only installed features. Omit for
   * items whose id already resolves (matching module, extPage, or core route).
   */
  requires?: string;
  /**
   * The module or extension that contributed the item, filled in by the
   * dashboard registry. The dashboard hides an item from a user whose roles
   * grant no read on it (a hint only: the kernel checks every call).
   */
  module?: string;
}

/** Top-level sidebar group. Extensions can contribute new groups dynamically. */
export interface DashboardNavGroup {
  id: string;
  /** Plain string, or a `{ locale: text }` map — see DashboardNavItem.label. */
  label: LocalizedText;
  icon: string;
  order?: number;
  /** If true, clicking the group header opens this specific view instead of the first. */
  defaultView?: string;
}

/** Maps a module's tool prefix to the WS channels it should refresh */
export interface ModuleChannelMapping {
  moduleKey: string;
  channels: string[];
}

/** Static HTML page served by a module */
export interface DashboardPage {
  /** URL path, e.g. "/lights-setup" */
  path: string;
  /** Absolute path to the HTML file on disk */
  filePath: string;
}

/**
 * A custom tab an extension contributes to the 3D agent/office panel.
 * The metadata (id/label/match/order) travels declaratively via the manifest;
 * the dashboard binds `id` → a Svelte component through its panel-tab registry.
 */
export interface AgentPanelTab {
  /** Unique id; also the registry key the dashboard uses to bind the component. */
  id: string;
  /** Tab button label (may include an emoji). */
  label: string;
  /**
   * When to show the tab. `office` matches the selected flow/office name.
   * Omit `match` entirely to show the tab on every agent panel.
   */
  match?: { office?: string };
  /** Sort order among contributed tabs (lower first). Default 100. */
  order?: number;
}

// ── Dashboard calendar ───────────────────────────────

/** One entry of the dashboard calendar: a cell on the day grid or a row of the overdue list. */
export interface CalendarEvent {
  id: string;
  type: string;
  title: string;
  /** `HH:MM`, or null for all-day entries. Overdue entries may carry a full timestamp. */
  time: string | null;
  color: string;
  extra: string | null;
}

/** A calendar event placed on a day of the grid. */
export interface CalendarSourceEvent extends CalendarEvent {
  /** Day it lands on, `YYYY-MM-DD`. */
  date: string;
}

/** The window a calendar source is asked for: `YYYY-MM-DD`, `end` exclusive. */
export interface CalendarWindow {
  start: string;
  end: string;
}

export interface CalendarSourceResult {
  /** Events inside the window, in the order they appear within their day. */
  events: CalendarSourceEvent[];
  /** Entries for the overdue list (things due before the window, or before now). */
  overdue?: CalendarEvent[];
}

/**
 * Something that puts entries on the dashboard calendar. The dashboard owns
 * the grid (window, merge, system processes); each module that owns dated
 * rows contributes a source through `DashboardDescriptor.calendarSources`,
 * so the dashboard never reads another module's tables.
 *
 * A source must not throw when its tables are missing (its extension not
 * installed): it yields nothing — use `safeAll`/`safeGet`.
 */
export interface CalendarSource {
  /** Unique id, e.g. the module name. */
  id: string;
  /**
   * Position among all sources. Within a day, events keep the order of their
   * sources (lower first), and the overdue list is built the same way. See
   * `queryCalendar()` for the numbers already taken.
   */
  order: number;
  query(db: SqliteDb, window: CalendarWindow): CalendarSourceResult;
}

/** Descriptor returned by self-registering modules */
export interface DashboardDescriptor {
  nav?: DashboardNavItem[];
  /** New sidebar groups contributed by this module. Merged before the hardcoded defaults. */
  navGroups?: DashboardNavGroup[];
  channels?: DashboardChannel[];
  channelMappings?: ModuleChannelMapping[];
  registerRoutes?: (server: KernelHttpServer, db: SqliteDb, neo4j: Neo4jClient) => void;
  stores?: string[];
  fetchEndpoints?: Array<{ url: string; store: string }>;
  /** Static HTML pages this module serves */
  pages?: DashboardPage[];
  /** Custom tabs contributed to the 3D agent/office panel. */
  agentPanelTabs?: AgentPanelTab[];
  /** Entries this module puts on the dashboard calendar (`queryCalendar`). */
  calendarSources?: CalendarSource[];
}

/** Module that can optionally provide dashboard integration */
export interface ExtensibleModule extends KernelModule {
  getDashboardDescriptor?(): DashboardDescriptor | null;
}

/** A module's one-off rebuild of its graph projection from SQLite. */
export interface GraphBackfill {
  /** Stable name, recorded in the graph once the backfill has run. */
  name: string;
  /** Bump to run it again on every store (e.g. when the projection gains a property). */
  version: number;
  /** Lower runs first — modules whose nodes others link to (tasks, contacts) go early. Default 50. */
  order?: number;
  run(graph: import("./db-drivers/graph-driver.js").GraphDriver): Promise<{ nodes: number; relationships: number }>;
}
