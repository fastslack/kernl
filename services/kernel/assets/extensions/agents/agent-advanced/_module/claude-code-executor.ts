/**
 * ClaudeCodeExecutor — delegates an agent run to the Claude Agent SDK.
 *
 * Usage model: agents with `executor_type = 'claude_code'` run here. The SDK
 * lanza un subproceso (Claude Code CLI embebido) con tools built-in (Bash,
 * Read, Edit, Write, Grep, Glob, Task, WebFetch, WebSearch) + MCPs opcionales,
 * en un workspace propio (`data/workspaces/agent-<id>/`).
 *
 * The progress signal (system messages, tool calls, tool results, final text)
 * is translated into the same events the native AgentExecutor emits
 * (`agent:flow:run_started`, `agent:flow:step`, `agent:flow:run_completed`) y
 * is persisted via `service.addStep` / `service.logEvent`, so the 3D UI and
 * dashboard never notice the engine swap.
 *
 * What it deliberately does NOT include (to keep coding agents lightweight):
 * - Office inbox, fleet-wide directory, hierarchy — the SDK is fed by
 *   su propio cwd/sandbox, estos constructos sociales aplican al native flow.
 * - Auto-eval / reflection — can be bolted on later via a post-run hook.
 * - Declarative chains — fired from the router (AgentExecutor) when needed.
 */

import { letterIds, learnSkillPrefetch, prefetchBlock } from "./run-prefetch.js";
import { letterKind } from "./turn-budget.js";
import { modelChoice } from "./model-trial.js";
import { mkdirSync, existsSync, readdirSync, statSync, chmodSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  query,
  type McpServerConfig,
  type Options,
  type PermissionMode,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";

import {
  log,
  findClaudeCli,
  claudeAuthEnv,
  toPermissionRulePath,
  logLlmStart,
  logLlmEnd,
  logLlmFail,
  recordLlmCall,
  sdkResultUsage,
  type SdkModelUsage,
  isoNow,
  getProviderConfig,
  safeJson,
  type KernelConfig,
  type EventBus,
  type SandboxDriverRegistry,
  type SandboxHandle,
  type SandboxRunOptions,
  localDate,
  resolveDefaultSocketPath as resolveKernelMcpSocketPath,
  resolveMcpBridgePath,
  chooseKernelMcpTransport,
  hostPathReachable,
  EXTERNAL_CONTENT_NOTICE,
  ClaudeLimitObserver,
  ClaudeUsageLimitError,
  ClaudeAccessError,
  isClaudeAccessError,
  claudeLimitFallback,
  rememberClaudeLimit,
  rememberClaudeAccountDown,
  routeAroundClaudeLimit,
  getClaudeModelLimit,
  pickClaudeRoute,
  isClaudeAccountDown,
  primaryClaudeAccountId,
  listClaudeAccounts,
  claudeAccountDir,
  claudeSessionStamp,
  claudeSessionRenewed,
  type ClaudeSessionStamp,
  readClaudeIdentity,
  beginLlmCall,
  focusSkillFile,
  settleClaudeStream,
  spawnClaudeCodeWithFileStdio,
  CLAUDE_STREAM_AFTER_RESULT_MS,
} from "@lifekernl/extension-sdk";
import { createNativeCodingTools, nativeFallbackBindSource } from "./native-coding-tools.js";
import { failureNote } from "./failure-note.js";
import { RESUME_PROMPT, SESSION_RESUME_PROMPT, findTranscript, handOverTranscript, removeTranscript, transcriptRunsRoot } from "./claude-resume.js";
import type { Agent, AgentRun, AgentFlow } from "../../../../../src/modules/agents/types.js";
import type { AgentService } from "../../../../../src/modules/agents/service.js";
import { seedOfficeHome, officeHomeGuidance } from "../../../../../src/modules/agents/office-home.js";
import type { ExecutionResult } from "../../../../../src/modules/agents/executor.js";
import { resolveAgentSystemPrompt, resolveAgentLanguage } from "../../../../../src/modules/agents/i18n.js";
import {
  promptTodayDate,
  promptClaudeCodeWorkInstructions,
  promptStyleDirective,
} from "../../../../../src/core/i18n/prompts.js";
import type { WorkspaceService } from "./workspace-service.js";

const ASK_SUPERVISOR = "mcp__kernel__kernel_agents_ask_supervisor";
const SKILL_LOAD = "mcp__kernel__kernel_skill_load";

/**
 * Tools an explicit allow-list must not hide (an empty list already means "all"): every agent may ask the chief,
 * and one with skills attached may read them. A denied tool stays denied. Names in SDK form.
 */
export function impliedTools(allowed: string[], denied: string[], hasSkills: boolean): string[] {
  if (allowed.length === 0) return [];
  return [ASK_SUPERVISOR, ...(hasSkills ? [SKILL_LOAD] : [])].filter((t) => !allowed.includes(t) && !denied.includes(t));
}

export interface ClaudeCodeExecuteParams {
  agent: Agent;
  goal: string;
  run: AgentRun;
  service: AgentService;
  events?: EventBus;
  depth?: number;
  /** Let the caller continue an untouched run through other providers. */
  allowProviderFallback?: boolean;
}

/** Shape of an optional per-agent MCP config injected through `variables`. */
interface AgentVariablesMcp {
  __mcp_servers__?: Record<string, McpServerConfig>;
  __permission_mode__?: PermissionMode;
  __additional_directories__?: string[];
  __env__?: Record<string, string>;
  /**
   * @deprecated OAuth (CLI subscription) is now the default whenever the
   * `claude` binary is available. This flag is kept only for backward compat
   * and has no effect beyond the default behavior.
   */
  __prefer_oauth__?: boolean;
  /**
   * Opt-in to force the billable Anthropic API key even when the Claude Code
   * CLI is logged in. Only set this for agents that must run headless on a
   * machine without the CLI session (CI, remote deploys). Default: false —
   * OAuth is preferred to avoid double-charging your Max/Pro subscription.
   */
  __prefer_api_key__?: boolean;
  /**
   * OS-level sandbox via bubblewrap. Default: true. Pass `false` to disable it
   * (e.g. deploy agents that need broad access to the container FS).
   */
  __sandbox__?: boolean;
  /**
   * @deprecated Use `__sandbox_driver__` instead.
   * When true, defaults to the "docker" driver for backward compat.
   */
  __container_sandbox__?: boolean;
  /**
   * Selects a sandbox driver from SandboxDriverRegistry. Built-in values:
   *   - "docker"        → Docker container (isolation via namespaces)
   *   - "cubesandbox"   → CubeSandbox MicroVM (KVM, sub-60ms cold start)
   *   - undefined / ""  → no sandbox (runs in host namespace)
   * Custom drivers from extensions use whatever slug the manifest declares.
   */
  __sandbox_driver__?: string;
  /**
   * Imagen Docker del sandbox. Default `oven/bun:1` (bun/node/git).
   * Drivers that model workspaces as templates/snapshots ignore this.
   */
  __sandbox_image__?: string;
  /** Snapshot / template id for drivers that support snapshot-clone workspaces. */
  __sandbox_snapshot__?: string;
  /** Per-run config overrides passed through to the driver. */
  __sandbox_config__?: Record<string, unknown>;
  /** Bloquea toda salida a red del subprocess. Default: false. */
  __no_network__?: boolean;
  /**
   * Docker network the sandboxed run joins, overriding
   * $KERNEL_AGENT_DOCKER_NETWORK (default `kernl_default`).
   */
  __sandbox_network__?: string;
  /**
   * Lista de skills de Claude Code a cargar dentro del sandbox. Se resuelven
   * from ~/.claude/skills/ and the host plugins. The CLI auto-discovers them
   * una vez montados en $HOME/.claude/skills/<name>/.
   * Ej: ["frontend-design", "find-skills"]
   */
  __skills__?: string[];
  /**
   * List of Claude Code plugins to load into the sandbox. Accepts the format
   * "<marketplace>/<plugin>", or just "<plugin>" (searched across all marketplaces).
   * Se bind-mountan al container y se pasan al SDK via Options.plugins con
   * `type: 'local'`. Un plugin trae skills + agents + commands + hooks juntos.
   * Ej: ["claude-plugins-official/frontend-design", "matware/e2e-runner"]
   */
  __plugins__?: string[];
  /**
   * The agent's default workspace. Used when the run payload carries no
   * `workspace`. Handy for agents dedicated to one specific project.
   * Ej: "my-project" → cwd será data/workspaces/my-project/
   */
  __workspace__?: string;
  /**
   * Absolute path the agent uses as its cwd, instead of a workspace under
   * `data/workspaces/`. Useful when an agent is dedicated to driving a
   * project that lives outside the kernel (e.g. a landing page in another repo).
   *
   * Takes precedence over the payload's `workspace` and over `__workspace__`.
   * The path must exist and be absolute; otherwise we fall back to a workspace.
   * Ej: "/home/you/projects/some-landing"
   */
  __cwd_path__?: string;
  /**
   * Controls how the agent inherits user-scope config (`~/.claude.json` +
   * `~/.claude/settings.json`):
   *
   *   - `'isolate'` (default) → passes `settingSources: []` to the SDK. The agent
   *     ignores `~/.claude.json` + `~/.claude/settings.json` entirely and
   *     it only uses what we hand it explicitly (`mcpServers`, `plugins`).
   *     This is the default because when the kernel runs in a container the
   *     plugins/MCPs del host suelen fallar al arrancar (faltan tokens,
   *     puertos en uso) y el CLI dispara su guard "Uncaught exception loop
   *     detected (10 in 5000ms)" → a silent exit 1. Isolating the user-scope
   *     settings avoids that cascade.
   *
   *   - `'inherit'` → passes `settingSources: ['user']` to the SDK. The agent sees
   *     user-scope MCPs/plugins plus whatever overrides it declares here. Turn
   *     it on only when the agent genuinely needs the host marketplaces and
   *     you know the plugins will start up clean.
   */
  __settings_mode__?: "inherit" | "isolate";
}

/**
 * Whitelist for components interpolated into filesystem paths (and previously
 * shell commands) — agent IDs, marketplace/plugin/skill names. Anything with a
 * slash, dot, control char, or shell metacharacter is rejected outright. Length
 * cap mirrors the existing `__workspace__` regex for symmetry.
 */
/** Passes of one run add up per model: a resumed or rotated run spends on several. */
function addSdkUsage(into: SdkModelUsage[], more: SdkModelUsage[]): SdkModelUsage[] {
  const out = into.map((u) => ({ ...u }));
  for (const u of more) {
    const found = out.find((o) => o.model === u.model);
    if (!found) { out.push({ ...u }); continue; }
    found.inputTokens += u.inputTokens;
    found.outputTokens += u.outputTokens;
    found.cacheReadTokens += u.cacheReadTokens;
    found.cacheWriteTokens += u.cacheWriteTokens;
    if (u.costUsd !== undefined) found.costUsd = (found.costUsd ?? 0) + u.costUsd;
  }
  return out;
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/**
 * Hosts treated as "kernel-local" — i.e. the kernel's own HTTP server.
 * Anything else routed through `KERNEL_MCP_URL` or `vars.__mcp_servers__`
 * would let an agent be steered at an arbitrary endpoint, turning the
 * MCP channel into an SSRF + tool-poisoning vector.
 */
/**
 * Cap on a reply saved to the agent's memory: the same 20 000 as the native
 * executor's MEMORY_REPLY_MAX. The chat panel reads its thread from that
 * memory, and the 2000 this used to cut every longer answer mid-sentence.
 */
const MEMORY_REPLY_MAX = 20_000;

/** How long a CLI stream may stay open after its result (KERNEL_CLAUDE_STREAM_AFTER_RESULT_MS overrides). */
function afterResultMs(): number {
  const raw = Number(process.env.KERNEL_CLAUDE_STREAM_AFTER_RESULT_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : CLAUDE_STREAM_AFTER_RESULT_MS;
}

const KERNEL_LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "kernel"]);

/** Where every sandbox driver mounts the agent's cwd (and sets its workdir). */
const SANDBOX_WORKSPACE_PATH = "/workspace";
// The reason sandbox transcript dirs are left open is logged once per process.
let warnedOpenTranscriptDir = false;

function isLocalMcpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return KERNEL_LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function resolveKernelMcpUrl(port?: number): string {
  // The kernel serves /mcp on its own HTTP port (config.dashboard.port), which
  // is 3086 in the native packages — the old hard-coded 3087 only matched the
  // container. 127.0.0.1 rather than localhost: on Windows localhost can
  // resolve to ::1 first while the kernel listens on IPv4.
  // Without an explicit port, the one this kernel listens on: DASHBOARD_PORT,
  // else 3086, as config.dashboard.port reads it (Docker sets DASHBOARD_PORT).
  // A bare 3087 sent the agents of a kernel on 3086 (or a demo on 3187) to
  // whatever else held 3087 — on one machine, an SSH tunnel to another LifeKernl.
  const own = Number.parseInt(process.env.DASHBOARD_PORT ?? "", 10);
  const fallback = `http://127.0.0.1:${port ?? (Number.isFinite(own) && own > 0 ? own : 3086)}/mcp`;
  const raw = process.env.KERNEL_MCP_URL ?? fallback;
  if (!isLocalMcpUrl(raw)) {
    log.error(`SECURITY: KERNEL_MCP_URL "${raw}" is not a local kernel endpoint. Falling back to ${fallback}.`);
    return fallback;
  }
  return raw;
}

/** Pick the MCP transport the subprocess will use to talk back to the kernel.
 *
 *  Two sandbox shapes need different transports:
 *
 *  1. Bwrap-inside-kernel (no sandbox driver, default for chat + most agents):
 *     The Agent SDK wraps the CLI in `bwrap --unshare-net`. HTTP to
 *     `localhost:3087` is unreachable — only Unix sockets survive
 *     (`allowAllUnixSockets: true`). Use the stdio bridge.
 *
 *  2. Docker sandbox (driverSlug = "docker", "cubesandbox", etc.):
 *     The SDK sandbox is DISABLED (sandbox: undefined) because the docker
 *     container is the actual boundary. The container's network is the
 *     compose bridge — `http://kernel:3087/mcp` resolves to the kernel
 *     service. Plain HTTP works; the stdio bridge does NOT (the bridge
 *     script is on the kernel container's FS, not bind-mounted into the
 *     agent container).
 *
 *  Override default via KERNEL_MCP_TRANSPORT={stdio,http}.
 */
/** The stdio bridge script this install actually has — `bin/mcp-stdio-bridge.ts`
 *  in a checkout, `mcp-stdio-bridge.js` beside the built entry in the image —
 *  or "" when it ships none. Same lookup the chat adapter uses. */
function existingKernelMcpBridgePath(): string {
  return resolveMcpBridgePath(process.env.KERNEL_MCP_BRIDGE);
}

/** Bridge path for spawning and for the bwrap bind dirs; falls back to the
 *  checkout location so those dirs never collapse to "/". */
function kernelMcpBridgePath(): string {
  return existingKernelMcpBridgePath() || `${process.cwd()}/bin/mcp-stdio-bridge.ts`;
}

function resolveKernelMcpServerConfig(caller: {
  agentId: string;
  runId: string;
  depth: number;
  usingDockerSandbox: boolean;
  /** The kernel's own HTTP port (config.dashboard.port), where /mcp is served. */
  kernelPort?: number;
}): McpServerConfig {
  const explicit = process.env.KERNEL_MCP_TRANSPORT?.toLowerCase();
  // The stdio bridge needs what the native packages lack: the .ts bridge
  // script (they ship only the bundled mcp-server.js and run with cwd = the
  // user's data dir) and, on Windows, a Unix socket under /tmp. Without it
  // every kernel tool silently vanished from the run and the agent improvised
  // with its built-ins. Fall back to HTTP whenever stdio cannot work.
  const transport = explicit
    ?? (caller.usingDockerSandbox
      ? "http"
      : chooseKernelMcpTransport({ bridgePath: existingKernelMcpBridgePath() }));
  if (transport === "http") {
    // Inside the docker sandbox container, `localhost:3087` loops back to
    // the agent container itself. We default to `kernel:3087` (the compose
    // service DNS), which only resolves when the agent container joins the
    // compose network — the executor takes care of that via `runOpts.network`
    // when usingDockerSandbox is true. Override via KERNEL_MCP_URL_FROM_SANDBOX
    // for non-compose topologies.
    const httpUrl = caller.usingDockerSandbox
      ? (process.env.KERNEL_MCP_URL_FROM_SANDBOX ?? "http://kernel:3087/mcp")
      : resolveKernelMcpUrl();
    // The kernel's HTTP API is fail-closed: without an Authorization header
    // /mcp answers 401, the "kernel" MCP server never finishes initializing,
    // and EVERY mcp__kernel__* tool is silently missing from the run — the
    // agent still starts, finds only its built-ins, and improvises. The token
    // is the same secret this process already holds; bootstrap republishes it
    // to KERNEL_AUTH_TOKEN precisely so the children it spawns can present it
    // (see core/bootstrap/databases.ts). Omitted when auth is disabled, so an
    // unauthenticated kernel keeps working.
    const authToken = process.env.KERNEL_AUTH_TOKEN?.trim();
    log.info(`claude_code MCP: http transport for agent=${caller.agentId.slice(0,8)} url=${httpUrl} sandbox=${caller.usingDockerSandbox ? "docker" : "bwrap-or-none"} auth=${authToken ? "bearer" : "none"}`);
    return {
      type: "http" as const,
      url: httpUrl,
      headers: {
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        "X-Caller-Agent-Id": caller.agentId,
        "X-Caller-Run-Id": caller.runId,
        "X-Caller-Depth": String(caller.depth),
      },
    };
  }
  // Bridge script lives next to bin/mcp-server.ts. The kernel module is
  // checked into the repo so cwd-relative path is stable across containers.
  const bridgePath = kernelMcpBridgePath();
  log.info(`claude_code MCP: stdio bridge for agent=${caller.agentId.slice(0,8)} bin=${process.execPath} bridge=${bridgePath} socket=${resolveKernelMcpSocketPath()}`);
  return {
    type: "stdio" as const,
    command: process.execPath, // same Node/Bun the kernel runs on
    args: [bridgePath, resolveKernelMcpSocketPath()],
    env: {
      KERNEL_CALLER_AGENT_ID: caller.agentId,
      KERNEL_CALLER_RUN_ID: caller.runId,
      KERNEL_CALLER_DEPTH: String(caller.depth),
      KERNEL_MCP_SOCKET: resolveKernelMcpSocketPath(),
      KERNEL_MCP_BRIDGE_DEBUG: process.env.KERNEL_MCP_BRIDGE_DEBUG ?? "",
    },
  };
}

/**
 * Filter user-supplied MCP server map. By default we drop anything whose URL
 * isn't local — agents shouldn't be able to inject arbitrary remote MCP
 * endpoints (each one is effectively a tool source the LLM is told to trust).
 * Operators can opt back in with KERNEL_ALLOW_REMOTE_AGENT_MCP=1.
 */
function sanitizeUserMcpServers(
  raw: Record<string, McpServerConfig> | undefined,
): Record<string, McpServerConfig> {
  if (!raw || typeof raw !== "object") return {};
  const allowRemote = process.env.KERNEL_ALLOW_REMOTE_AGENT_MCP === "1";
  const out: Record<string, McpServerConfig> = {};
  for (const [name, cfg] of Object.entries(raw)) {
    if (name === "kernel") {
      // Reserved — the kernel binding is injected by the executor.
      log.warn(`agents: __mcp_servers__ tried to override "kernel"; ignored.`);
      continue;
    }
    if (!isSafeIdentifier(name)) {
      log.warn(`agents: __mcp_servers__ key "${name}" rejected (must match /^[A-Za-z0-9_-]{1,64}$/).`);
      continue;
    }
    const url = (cfg as { url?: unknown })?.url;
    if (typeof url === "string" && url && !isLocalMcpUrl(url) && !allowRemote) {
      log.warn(`agents: __mcp_servers__["${name}"] points at non-local URL "${url}"; ignored. Set KERNEL_ALLOW_REMOTE_AGENT_MCP=1 to allow.`);
      continue;
    }
    out[name] = cfg;
  }
  return out;
}

/**
 * Declarative workspace: the office home must match its spec before the agent
 * starts — repos cloned, files seeded. A home that can't be prepared fails the
 * run with the reason instead of letting the agent work in a half-built
 * folder. The spec's MCP servers and skills join the agent's own (mutating
 * `vars`); on a name clash the agent's wins.
 */
export async function prepareOfficeWorkspace(
  service: AgentService,
  runId: string,
  flowId: string,
  vars: Pick<AgentVariablesMcp, "__mcp_servers__" | "__skills__">,
): Promise<void> {
  const prepared = await service.prepareFlowWorkspace(flowId);
  if (!prepared) return;
  const { result, spec } = prepared;
  if (!result.ready) {
    service.setRunCondition(runId, {
      type: "WorkspaceReady", status: "False", reason: "SetupFailed", message: result.errors.join("; "),
    });
    throw new Error(`Workspace not ready: ${result.errors.join("; ")}`);
  }
  const did = [...result.cloned.map((p) => `cloned ${p}`), ...result.written.map((p) => `wrote ${p}`)];
  service.setRunCondition(runId, {
    type: "WorkspaceReady", status: "True", reason: did.length > 0 ? "Prepared" : "AlreadyPrepared",
    message: did.join(", "),
  });
  vars.__mcp_servers__ = {
    ...(spec.mcp_servers as Record<string, McpServerConfig>),
    ...(vars.__mcp_servers__ ?? {}),
  };
  vars.__skills__ = [...new Set([...(vars.__skills__ ?? []), ...spec.skills])];
}

/**
 * The project block for a run's prompt and the project's home dir to expose
 * to the agent (src/modules/projects). null when the run has no project or
 * the projects module is not wired.
 */
/**
 * Which escape hatches a run gets. A run for a project must not reach the
 * outside except through the outbox, so it drops the agent's own MCP servers
 * and inherited user settings, and gets Bash only when the agent lists it
 * explicitly in allowed_tools (the operator's deliberate choice). WebFetch
 * only reads.
 */
/**
 * Which sandbox driver a run uses: `__sandbox_driver__`, else the legacy
 * `__container_sandbox__` (docker), else the instance default. `"none"` opts
 * out of the default: an agent with no Bash and no file writes (the question
 * investigator) needs no container, and outside one its permission rules are
 * what the SDK enforces — with a driver they are dropped for bypassPermissions.
 */
export function resolveSandboxDriverSlug(
  vars: { __sandbox_driver__?: string; __container_sandbox__?: boolean },
  instanceDefault: string | undefined,
): string | null {
  const explicit = (vars.__sandbox_driver__ ?? "").trim();
  if (explicit === "none") return null;
  if (explicit !== "") return explicit;
  if (vars.__container_sandbox__) return "docker";
  // Instance-wide default. Without it, an agent only ran sandboxed if it
  // thought to ask for a driver by name — and an agent created by another
  // agent never does. It asked for `__sandbox__: false` instead, hit the
  // hard-deny, and the operator's only obvious way out was to switch the
  // deny off globally. Setting a default here means "sandboxed" is what you
  // get for free and unsandboxed stays the deliberate exception.
  const fallback = (instanceDefault ?? "").trim();
  return fallback !== "" ? fallback : null;
}

export function toolPolicy(input: {
  usingSandbox: boolean;
  allowUnsandboxedBash: boolean;
  allowed: ReadonlySet<string>;
  projectRun: boolean;
}): { includeBash: boolean; includeWebFetch: boolean; userMcpServers: boolean; inheritSettings: boolean } {
  const { usingSandbox, allowUnsandboxedBash, allowed, projectRun } = input;
  return {
    includeBash: projectRun ? allowed.has("Bash") : usingSandbox || allowUnsandboxedBash || allowed.has("Bash"),
    includeWebFetch: usingSandbox || allowed.has("WebFetch"),
    userMcpServers: !projectRun,
    inheritSettings: !projectRun,
  };
}

export function projectRunContext(
  service: AgentService,
  agent: Agent,
  run: { project_id: string | null },
): { block: string; homeDir: string } | null {
  if (!run.project_id) return null;
  return service.getProjectGate()?.context?.(agent.flow_id ?? "", run.project_id) ?? null;
}

export class ClaudeCodeExecutor {
  private configRef: KernelConfig | null = null;
  private wsService: WorkspaceService | null = null;
  private sandboxRegistry: SandboxDriverRegistry | null = null;
  /** runId → AbortController, for external cancellation. */
  private activeRuns = new Map<string, AbortController>();
  /**
   * `${runId}:${tool_use_id}` → tool name, from each tool_use block until its
   * tool_result arrives (then dropped). The SDK pairs the two by that id; see
   * resolveToolNameFromResult.
   */
  private toolUseNames = new Map<string, string>();
  /**
   * runId → the model turns already counted and the run's token total so far.
   * The SDK sends one assistant message per content block, each repeating its
   * turn's `usage` under the same message id: count a turn once, on its first
   * block, so the stream can show what each post cost.
   */
  private turnTokens = new Map<string, { seen: Set<string>; total: number }>();
  /** Cached path to the Claude Code CLI — null = already searched, not found. */
  private cachedClaudeBin: string | null | undefined = undefined;
  /**
   * Auto-eval bridge — eval service + native executor (which owns the
   * autoEvaluate impl). Both injected at module init. Wiring via the native
   * executor avoids duplicating the SEPL grading + learnings extraction logic.
   */
  private evalService: import("./eval-service.js").AgentEvalService | null = null;
  private nativeExecutor: import("../../../../../src/modules/agents/executor.js").AgentExecutor | null = null;

  setConfig(config: KernelConfig): void {
    this.configRef = config;
  }

  setEvalService(evalService: import("./eval-service.js").AgentEvalService): void {
    this.evalService = evalService;
  }

  /** What the office already knows about the tickets a run names (./ticket-dossier.ts). */
  private dossiers: import("./ticket-dossier.js").TicketDossiers | null = null;
  setDossiers(d: import("./ticket-dossier.js").TicketDossiers): void {
    this.dossiers = d;
  }

  /** Bash output ceilings learned per agent (./output-budget.ts). */
  private outputBudgets: import("./output-budget.js").OutputBudgets | null = null;
  setOutputBudgets(o: import("./output-budget.js").OutputBudgets): void {
    this.outputBudgets = o;
  }

  /** The agent switched off one of the learned savings with a `false` variable. */
  private optedOut(agent: Agent, key: string): boolean {
    try { const v = (JSON.parse(agent.variables || "{}") as Record<string, unknown>)[key]; return v === false || v === "false"; }
    catch { return false; }
  }

  /** Turn budgets learned per kind of letter (./turn-budget.ts). */
  private turnBudgets: import("./turn-budget.js").TurnBudgets | null = null;
  setTurnBudgets(t: import("./turn-budget.js").TurnBudgets): void {
    this.turnBudgets = t;
  }

  /** The prompt block of ./run-prefetch.ts, or "" (opt out: variable `__prefetch__: false`). */
  private prefetch(agent: Agent, goal: string, service: AgentService): string {
    let raw: Record<string, unknown> = {};
    try { raw = JSON.parse(agent.variables || "{}") as Record<string, unknown>; } catch { /* defaults */ }
    if (raw.__prefetch__ === false || raw.__prefetch__ === "false") return "";
    const ids = new Set(letterIds(goal));
    const letters = ids.size
      ? service.getUnreadInbox(agent.id, 50).filter((m) => ids.has(m.id)).map((m) => ({
          id: m.id, subject: m.subject, body: m.body,
          from: m.from_agent_id === "__top_agent__" ? "Chief" : service.getAgent(m.from_agent_id)?.name ?? m.from_agent_id,
        }))
      : [];
    // A run that answers letters writes to colleagues: hand it the office's exact names.
    const directory = letters.length && agent.flow_id
      ? service.listAgents({ active: true }).filter((a) => a.flow_id === agent.flow_id && a.id !== agent.id).map((a) => ({ name: a.name, id: a.id }))
      : [];
    // The skill files this agent loads in most of its recent runs of the same kind of letter.
    const skills: Array<{ slug: string; file?: string; text: string }> = [];
    const kind = letterKind(goal);
    const resolver = this.nativeExecutor?.getSkillResolver?.() ?? null;
    if (kind && resolver) {
      const runs = service.listRuns({ agent_id: agent.id, limit: 80 }).filter((r) => r.status !== "running" && letterKind(r.goal ?? "") === kind).slice(0, 20);
      const steps = runs.flatMap((r) => service.getSteps(r.id).filter((st) => st.type === "tool_call").map((st) => ({ run_id: r.id, tool_name: st.tool_name, tool_input: st.tool_input })));
      for (const sk of learnSkillPrefetch(steps, runs.length)) {
        const raw = sk.file ? resolver.readFile(sk.slug, sk.file) : resolver.resolve(sk.slug)?.body ?? null;
        // A file grown into a long lessons log comes focused on this run's letters, as kernel_skill_load does.
        const text = raw && sk.file ? focusSkillFile(raw, `${goal}\n${letters.map((l) => `${l.subject}\n${l.body}`).join("\n")}`) : raw;
        if (text) skills.push({ ...sk, text });
      }
    }
    return prefetchBlock({ letters, directory, skills });
  }

  /** The model each run started with, for its turn sample (model-trial.ts learns from them). */
  private runModels = new Map<string, string>();

  /**
   * The model this run starts on: the agent's, or — when it opted in with `__cheap_model__` — the cheaper one,
   * as learned for this kind of letter (model-trial.ts).
   */
  private modelFor(agent: Agent, goal: string, runId: string): string {
    const usual = agent.model || "claude-opus-4-6";
    let model = usual;
    try {
      const raw = JSON.parse(agent.variables || "{}") as Record<string, unknown>;
      const cheap = typeof raw.__cheap_model__ === "string" ? raw.__cheap_model__.trim() : "";
      const kind = letterKind(goal);
      if (cheap && cheap !== usual && kind && this.turnBudgets) {
        // Runs recorded before the model was kept ran on the agent's own model.
        const history = this.turnBudgets.historyFor(agent.id, kind).map((h) => ({ ...h, model: h.model || usual }));
        const pick = modelChoice(history, usual, cheap);
        model = pick.model;
        if (pick.reason !== "usual") log.info(`claude-code: ${agent.name} ${kind} → ${pick.model} (${pick.reason})`);
      }
    } catch { /* the agent's own model */ }
    this.runModels.set(runId, model);
    return model;
  }

  /** The run's turn budget: learned for its kind of letter unless the agent opts out (`__adaptive_turns__: false`). */
  private maxTurnsFor(agent: Agent, goal: string): number {
    const base = agent.max_iterations ?? 50;
    if (!this.turnBudgets) return base;
    try {
      const raw = JSON.parse(agent.variables || "{}") as Record<string, unknown>;
      if (raw.__adaptive_turns__ === false || raw.__adaptive_turns__ === "false") return base;
      return this.turnBudgets.budgetFor(agent.id, goal, base);
    } catch { return base; }
  }

  setNativeExecutor(executor: import("../../../../../src/modules/agents/executor.js").AgentExecutor): void {
    this.nativeExecutor = executor;
  }

  setWorkspaceService(ws: WorkspaceService): void {
    this.wsService = ws;
  }

  setSandboxRegistry(registry: SandboxDriverRegistry): void {
    this.sandboxRegistry = registry;
  }

  cancelRun(runId: string): boolean {
    const ctrl = this.activeRuns.get(runId);
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  getActiveRunIds(): string[] {
    return [...this.activeRuns.keys()];
  }

  async prepareNativeFallbackTools(params: ClaudeCodeExecuteParams) {
    const { agent, run, service } = params;
    const vars = this.parseVariables(agent);
    const { cwd } = this.resolveCwd(agent, run, service);
    const allowed = this.parseJsonArray(agent.allowed_tools);
    const denied = this.parseJsonArray(agent.denied_tools);
    const slug = this.resolveDriverSlug(vars);
    const policy = toolPolicy({ usingSandbox: !!slug, allowUnsandboxedBash: process.env.KERNEL_ALLOW_UNSANDBOXED_BASH === "1", allowed: new Set(allowed), projectRun: !!run.project_id });
    let executablePath = "/bin/sh";
    let cleanup: (() => Promise<void>) | undefined;
    if (slug) {
      const registry = this.sandboxRegistry;
      if (!registry || !registry.hasFactory(slug)) throw new Error(`Native coding fallback: sandbox driver ${slug} unavailable`);
      if (!registry.getDriver(slug) && !await registry.startDriver(slug)) throw new Error(`Native coding fallback: sandbox ${slug} failed to start: ${registry.lastStartError}`);
      if (!registry.getDriver(slug)?.capabilities.exec) throw new Error(`Native coding fallback: sandbox ${slug} cannot execute commands`);
      const env = Object.fromEntries(Object.entries(vars.__env__ ?? {}).filter(([key]) => !/(API_KEY|TOKEN|SECRET|PASSWORD|AUTH)/i.test(key)));
      const handle = await registry.prepareRun(slug, {
        runId: `${run.id}-native`, workspace: { kernelPath: cwd, hostPath: hostPathFromKernel(cwd), snapshotId: vars.__sandbox_snapshot__ },
        extraMounts: [
          ...(cwd.startsWith("/") && cwd !== "/workspace" && (!cwd.startsWith("/app/") || hostPathFromKernel(cwd)) ? [{ host: nativeFallbackBindSource(cwd, hostPathFromKernel(cwd)), container: cwd }] : []),
          ...(vars.__additional_directories__ ?? []).filter(dir => existsSync(dir)).map(dir => ({ host: nativeFallbackBindSource(dir, hostPathFromKernel(dir)), container: dir, readonly: true })),
        ],
        env, image: vars.__sandbox_image__, entryCommand: '"$@"',
        network: vars.__no_network__ ? "none" : vars.__sandbox_network__ || process.env.KERNEL_AGENT_DOCKER_NETWORK || "kernl_default",
      });
      executablePath = handle.executablePath;
      cleanup = () => registry.cleanup(handle);
    } else {
      // An SDK bubblewrap policy cannot protect native subprocesses. Require an
      // actual driver unless the original agent deliberately opted out.
      if (vars.__sandbox__ !== false || process.env.KERNEL_ALLOW_UNSANDBOXED_AGENTS !== "1") {
        throw new Error("Native coding fallback requires a sandbox driver; SDK OS sandbox is unavailable for native tools");
      }
    }
    // An unsandboxed session still uses a shell executable wrapper contract.
    // /usr/bin/env forwards ['sh','-c',command] without nesting sh as a script.
    if (!slug) executablePath = "/usr/bin/env";
    const session = createNativeCodingTools({ executablePath, cwd, allowed, denied, includeBash: policy.includeBash, fsRoots: [cwd, ...(vars.__additional_directories__ ?? [])], timeoutMs: agent.timeout_ms, cleanup });
    return { ...session, prompt: `Coding fallback workspace: ${slug ? "/workspace" : cwd}. Use Bash, Read, Edit, Write, Glob and Grep when available to carry out the assigned work. Acknowledging a message alone does not complete a development assignment.` };
  }

  async execute(params: ClaudeCodeExecuteParams): Promise<ExecutionResult> {
    const { agent, goal, run, service, events } = params;

    // Run.depth is set when a chain spawns this run (kernel_agents_invoke or
    // _run from inside another agent). The MCP transport sends it back to the
    // kernel via X-Caller-Depth so the next hop can keep counting.
    const currentDepth = Math.max(0, Number((run as { depth?: number }).depth ?? 0));

    const abortController = new AbortController();
    this.activeRuns.set(run.id, abortController);

    let stepNumber = 0;
    let totalTokens = 0;
    let finalText = "";
    let errorMsg = "";
    // Capture the `claude` subprocess stderr so that when the process dies
    // muera sin emitir un mensaje SDK útil (ej. "Credit balance is too low",
    // problemas de auth, sandbox failures), el operador vea el motivo real
    // instead of the generic "Claude Code process exited with code 1".
    const stderrLines: string[] = [];

    // Emit the same event AgentExecutor does so the 3D UI reuses its handlers
    events?.emit("agent:flow:run_started", {
      agent_id: agent.id,
      agent_name: agent.name,
      run_id: run.id,
      goal: goal.slice(0, 8000),
      trigger_type: run.trigger_type,
    });
    service.logEvent({
      run_id: run.id,
      agent_id: agent.id,
      agent_name: agent.name,
      event_type: "run",
      event_subtype: "started",
      detail: `[claude-code] ${goal.slice(0, 180)}`,
      raw_data: { goal: goal.slice(0, 8000), trigger_type: run.trigger_type, engine: "claude_code" },
    });

    // Handle returned by the sandbox driver. Cleaned up in the `finally`.
    let sandboxHandle: SandboxHandle | null = null;
    // Transcripts kept so a run cut by the usage limit can resume on another
    // account. Sessions were never persisted before, so the `finally` removes
    // them again: the ones under account dirs and the sandbox's per-run dir.
    const persistedTranscripts: Array<{ dir: string; cwd: string; sessionId: string }> = [];
    const keepTranscript = (dir: string, cwd: string, sessionId: string) => {
      if (!persistedTranscripts.some((t) => t.dir === dir && t.sessionId === sessionId)) {
        persistedTranscripts.push({ dir, cwd, sessionId });
      }
    };
    let transcriptRunDir: string | null = null;
    // Hoisted to execute()'s scope so the diagnostic probe in the catch can
    // reproduce the exact auth/cwd config the SDK used.
    let cwdResolved = "";
    let claudeBinResolved: string | undefined;
    let useOAuthResolved = false;
    let apiKeyResolved = "";
    let childEnvResolved: Record<string, string | undefined> = {};

    try {
      const { cwd, officeHomeFlow, cwdFallback } = this.resolveCwd(agent, run, service);
      cwdResolved = cwd;
      if (cwdFallback) {
        // The fallback keeps the run alive, but the operator has to see that
        // it is not working where the agent was pointed: a step in LIVE and
        // History, not just a log line.
        const stepNum = ++stepNumber;
        const note = `⚠️ No se usó la carpeta de trabajo ${cwdFallback.requested}: ${cwdFallback.reason} Este run trabaja en ${cwd}.`;
        service.addStep({ run_id: run.id, step_number: stepNum, type: "error", content: note });
        events?.emit("agent:flow:step", {
          agent_id: agent.id,
          agent_name: agent.name,
          run_id: run.id,
          step_number: stepNum,
          type: "error",
          content_preview: note,
        });
        service.logEvent({
          run_id: run.id,
          agent_id: agent.id,
          agent_name: agent.name,
          event_type: "step",
          event_subtype: "cwd_fallback",
          detail: note.slice(0, 200),
          raw_data: { step_number: stepNum, requested: cwdFallback.requested, fallback: cwd, reason: cwdFallback.reason },
        });
      }
      const vars = this.parseVariables(agent);
      if (officeHomeFlow) await prepareOfficeWorkspace(service, run.id, officeHomeFlow.id, vars);
      let systemPrompt = await this.buildSystemPrompt(agent, goal, service, run.project_id ?? null, run.id, events);
      // When the agent inherited its office home (no per-agent cwd override),
      // tell it where it is and where to persist office knowledge.
      if (officeHomeFlow) {
        // Name the path the agent will actually see. In a sandbox the home is
        // mounted at /workspace (docker-driver.ts, cube-driver.ts) and the
        // kernel-side path does not exist in there: given `/app/data/...`,
        // the agent spent its first turns on "No such file or directory" and
        // then fell back to guessing.
        const homeForAgent = this.resolveDriverSlug(vars) ? SANDBOX_WORKSPACE_PATH : cwd;
        systemPrompt += "\n\n" + officeHomeGuidance(officeHomeFlow, homeForAgent, resolveAgentLanguage(agent, this.configRef));
        if (officeHomeFlow.id !== agent.flow_id) {
          const own = service.getFlow(agent.flow_id ?? "")?.name ?? "your";
          systemPrompt +=
            `\nYou belong to the ${own} office, a team shared by several projects. This run works for a project whose own office is ` +
            `**${officeHomeFlow.name}**, so you work in ITS home: save every document, note and decision here, ` +
            `never in your own office's home, and keep them about this project only.`;
        }
      }
      // Working for a project: its block goes in the prompt and its home dir
      // is exposed next to the cwd (additionalDirectories below).
      const projectCtx = projectRunContext(service, agent, run);
      if (projectCtx) systemPrompt += "\n\n" + projectCtx.block;

      // Default auth: if the `claude` CLI is logged in we use OAuth (the
      // user's Max/Pro subscription), so they aren't billed per token while
      // already paying monthly. We only fall back to the API key when:
      //   - the CLI isn't installed / isn't logged in, or
      //   - the agent explicitly asks for `__prefer_api_key__ = true`
      //     (e.g. headless deploys with no CLI session).
      const apiKey = getProviderConfig("claude").apiKey;
      apiKeyResolved = apiKey;
      const claudeBin = this.findClaudeCodeBinary();
      claudeBinResolved = claudeBin;
      const useOAuth = vars.__prefer_api_key__ ? false : !!claudeBin;
      useOAuthResolved = useOAuth;

      if (!useOAuth && !apiKey) {
        throw new Error(
          "claude_code executor: no auth available. " +
          "Install the Claude Code CLI and log in (`claude login`) to use your subscription, " +
          "or set ANTHROPIC_API_KEY if you'd rather be billed per token.",
        );
      }

      const rawAllowed = this.parseJsonArray(agent.allowed_tools);
      const rawDenied = this.parseJsonArray(agent.denied_tools);

      // The Claude Code SDK exposes MCP tools as `mcp__<server>__<tool>`. The
      // kernel itself is registered (below) as MCP server "kernel" — so all
      // its tools (kernel_*, plus bridge-forwarded mcp_<bridge>_*) become
      // `mcp__kernel__<original-name>` on the SDK side. Built-in Claude tools
      // (Read, Bash, Edit, Write, Glob, Grep, WebFetch, WebSearch, Task,
      // ToolSearch, NotebookEdit, MultiEdit, SlashCommand, etc.) start with
      // an uppercase letter and pass through unchanged.
      const translateTool = (name: string): string => {
        if (!name) return name;
        // Already in SDK format → leave alone
        if (name.startsWith("mcp__")) return name;
        // Built-in Claude tools start with capital letter
        if (/^[A-Z]/.test(name)) return name;
        // Anything else (kernel_*, mcp_*) → kernel-prefixed MCP form
        return `mcp__kernel__${name}`;
      };
      const allowed = rawAllowed.map(translateTool);
      const denied = rawDenied.map(translateTool);

      allowed.push(...impliedTools(allowed, denied, this.parseJsonArray(agent.skills_json ?? "").length > 0));

      // Env inherited by the subprocess. When going through OAuth we strip API
      // keys from the environment so the CLI falls back to ~/.claude.json creds.
      const childEnv: Record<string, string | undefined> = {
        ...process.env,
        CLAUDE_AGENT_SDK_CLIENT_APP: "kernl/0.1",
        ...(vars.__env__ ?? {}),
      };
      // Bash output ceiling learned from this agent's own outputs (./output-budget.ts), unless it sets one itself.
      if (this.outputBudgets && !vars.__env__?.BASH_MAX_OUTPUT_LENGTH && !this.optedOut(agent, "__output_cap__")) {
        try { const cap = this.outputBudgets.capFor(agent.id); if (cap) childEnv.BASH_MAX_OUTPUT_LENGTH = String(cap); } catch { /* the CLI default */ }
      }
      childEnvResolved = childEnv;

      // Which subscription account and model this run starts on. Accounts are
      // subscriptions, so an API-key run stays on the primary as before. With
      // every route limited, the run still makes today's single attempt (on
      // the primary) so it fails with the usage-limit error the chain expects.
      // The agent's model, or the cheaper one it may try for this kind of letter (model-trial.ts).
      const requestedModel = this.modelFor(agent, goal, run.id);
      const primaryAccount = primaryClaudeAccountId();
      let route = (useOAuth ? pickClaudeRoute(requestedModel) : null)
        ?? { accountId: primaryAccount, model: routeAroundClaudeLimit(requestedModel) };
      // Continuing a cut run on another account resumes its conversation,
      // which needs the CLI to keep the transcript. With a single account
      // there is nowhere to resume, and sessions stay unpersisted as before.
      const resumable = useOAuth && listClaudeAccounts().length > 1;
      const pastedToken = getProviderConfig("claude-code").oauthToken;
      // A token that reached the env some other way (process env, __env__)
      // belongs to the primary as much as a pasted one does.
      const inheritedToken = childEnv.CLAUDE_CODE_OAUTH_TOKEN;
      const authFor = (accountId: string) => {
        const auth = claudeAuthEnv({ oauthToken: pastedToken, accountId });
        // claudeAuthEnv decides which account owns the token; it can only add
        // it, so on any other account the inherited one is taken out here.
        const tokenAccount = auth.CLAUDE_CONFIG_DIR === claudeAuthEnv({ oauthToken: pastedToken }).CLAUDE_CONFIG_DIR;
        return { auth, tokenAccount };
      };
      // The token the pass under way runs on, to tell a renewed session from a dead one.
      let sessionUsed: ClaudeSessionStamp | null = null;
      const stampSession = (accountId: string = route.accountId) => {
        sessionUsed = useOAuth ? claudeSessionStamp(claudeAccountDir(accountId)) : null;
      };
      const applyChildAuth = (accountId: string) => {
        const { auth, tokenAccount } = authFor(accountId);
        childEnv.CLAUDE_CODE_OAUTH_TOKEN = tokenAccount ? inheritedToken : undefined;
        Object.assign(childEnv, auth);
      };

      if (useOAuth) {
        childEnv.ANTHROPIC_API_KEY = undefined;
        childEnv.ANTHROPIC_AUTH_TOKEN = undefined;
        // One session for everything: the one AI connections signs in, under
        // LifeKernl's own config dir — the dir "Probar" and the chat use. Agents
        // used to borrow the operator's host login in Docker (HOME=$HOST_HOME,
        // the ~/.claude bind-mount), so they kept running on that subscription
        // while AI connections said Claude Code was not connected. Without a
        // LifeKernl session the CLI now answers "Not logged in", which the agent
        // panel turns into the sign-in. On Windows the credential sits in
        // Credential Manager keyed by this dir, so it has to match exactly.
        // Each pass re-applies this for the account it runs on.
        applyChildAuth(route.accountId);
      } else if (apiKey) {
        childEnv.ANTHROPIC_API_KEY = apiKey;
      }

      // Permission allow-list pura — con `permissionMode: 'dontAsk'`, cualquier
      // any tool/path not listed here is denied automatically. Read/Edit/Write/
      // Glob/Grep are scoped to the agent's cwd plus any extra declared paths.
      // `//abs/path/**` (and `//c/...` on Windows): a rule with a single
      // leading slash anchors at the settings source, not the filesystem root,
      // so `Read(/app/data/ws/**)` never matched the agent's own workspace.
      const cwdGlob = `${toPermissionRulePath(cwd)}/**`;
      // Always include the dirs holding (a) the kernel MCP Unix socket and
      // (b) the stdio bridge script — otherwise the SDK can't spawn the
      // bridge inside its bwrap and the bridge can't see the socket, so
      // every kernel_* tool call fails silently. Cheap, idempotent: the SDK
      // de-dupes additionalDirectories internally.
      const mcpSocketDir = resolveKernelMcpSocketPath().replace(/\/[^/]+$/, "") || "/";
      const bridgePath = kernelMcpBridgePath();
      const bridgeDir = bridgePath.replace(/\/[^/]+$/, "") || "/";
      const extraDirs = [
        mcpSocketDir,
        bridgeDir,
        ...(vars.__additional_directories__ ?? []),
        ...(projectCtx ? [projectCtx.homeDir] : []),
      ];
      const extraAllows: string[] = [];
      for (const d of extraDirs) {
        const g = `${toPermissionRulePath(d)}/**`;
        extraAllows.push(`Read(${g})`, `Edit(${g})`, `Write(${g})`, `Grep(${g})`, `Glob(${g})`);
      }

      // Sandbox driver dispatch. Back-compat:
      //   - `__sandbox_driver__` is the new way to pick a backend.
      //   - `__container_sandbox__: true` without a driver → defaults to "docker".
      const driverSlug = this.resolveDriverSlug(vars);
      let executableToUse = claudeBin;
      const usingSandbox = !!driverSlug;

      // Refuse to run with `__sandbox__: false` unless the operator opted in.
      // Without sandbox + with Bash allowed = host RCE. Default policy: hard-deny.
      if (vars.__sandbox__ === false && !usingSandbox && process.env.KERNEL_ALLOW_UNSANDBOXED_AGENTS !== "1") {
        return {
          status: "failed",
          result: "",
          error: "agent declared __sandbox__: false but KERNEL_ALLOW_UNSANDBOXED_AGENTS is not set",
          steps_count: 0,
          tokens_used: 0,
        };
      }

      // Bash and WebFetch are known escape hatches when there is no sandbox/bwrap.
      // Without a sandbox they're only allowed when the agent asked for them
      // explicitly in `allowed_tools` (the signal that the operator accepts the
      // risk), or when KERNEL_ALLOW_UNSANDBOXED_BASH=1. This stops a freshly
      // created agent from inheriting Bash(*) by accident.
      const allowedSet = new Set(rawAllowed);
      const allowUnsandboxedBash = process.env.KERNEL_ALLOW_UNSANDBOXED_BASH === "1";
      const policy = toolPolicy({ usingSandbox, allowUnsandboxedBash, allowed: allowedSet, projectRun: !!run.project_id });
      const { includeBash, includeWebFetch } = policy;
      // The SDK's OS sandbox is bubblewrap/Seatbelt, which Windows does not
      // have; with failIfUnavailable:false the run used to carry on unsandboxed
      // without a word. It is still allowed (same Bash policy as any run with
      // no sandbox, above), but the log now says what that means.
      const osSandboxMissing = !usingSandbox && process.platform === "win32";
      if (osSandboxMissing) {
        log.warn(
          `ClaudeCodeExecutor: agent "${agent.name}" runs with NO sandbox on Windows (no sandbox driver, no OS sandbox). ` +
          (includeBash
            ? "Bash is allowed and runs as this Windows user on the host"
            : "Bash is not allowed (add it to allowed_tools or set KERNEL_ALLOW_UNSANDBOXED_BASH=1 to grant it)") +
          "; file tools are limited by permission rules only.",
        );
      }
      const permissionAllow = [
        `Read(${cwdGlob})`,
        `Edit(${cwdGlob})`,
        `Write(${cwdGlob})`,
        `Glob(${cwdGlob})`,
        `Grep(${cwdGlob})`,
        ...(includeBash ? ["Bash(*)"] : []),
        ...(includeWebFetch ? ["WebFetch(*)"] : []),
        "WebSearch(*)",
        "Task(*)",
        ...extraAllows,
        // Whitelist every MCP/kernel tool the agent listed in allowed_tools.
        // Without this, dontAsk mode silently denies them even though they
        // appear in `allowedTools` — `allowedTools` filters the catalog, but
        // `settings.permissions.allow` is the actual gate on each invocation.
        // Empty allowed_tools → fall back to a wildcard so kernel tools work
        // out of the box (matches the native executor's "no list = all
        // tools" semantics).
        ...(allowed.length > 0 ? allowed : ["mcp__kernel__*"]),
      ];

      // Kept so a switch of account can prepare the sandbox again on the new
      // account's session (the driver mounts one account's credentials).
      let sandboxRunOpts: SandboxRunOptions | null = null;
      let sandboxEnvFor: (accountId: string) => Record<string, string | undefined> = () => ({});
      if (driverSlug) {
        if (!this.sandboxRegistry) {
          throw new Error(
            `Agent "${agent.name}" requested sandbox driver "${driverSlug}" ` +
              `but SandboxDriverRegistry is not wired`,
          );
        }
        if (!this.sandboxRegistry.hasFactory(driverSlug)) {
          throw new Error(
            `Sandbox driver "${driverSlug}" not available. Installed: ` +
              `${this.sandboxRegistry.getAvailableSlugs().join(", ") || "(none)"}`,
          );
        }
        if (!this.sandboxRegistry.getDriver(driverSlug)) {
          // Registry has the factory but the driver isn't running — try to start it.
          const ok = await this.sandboxRegistry.startDriver(driverSlug);
          if (!ok) {
            throw new Error(
              `Sandbox driver "${driverSlug}" failed to start: ` +
                (this.sandboxRegistry.lastStartError ?? "unknown"),
            );
          }
        }

        // Minimal env — only what the claude CLI actually needs.
        const sandboxEnv: Record<string, string | undefined> = {
          CLAUDE_AGENT_SDK_CLIENT_APP: `kernl/0.1-sandboxed-${driverSlug}`,
          ...(vars.__env__ ?? {}),
        };
        if (!useOAuth && apiKey) {
          sandboxEnv.ANTHROPIC_API_KEY = apiKey;
        }
        // A pasted setup-token is LifeKernl's session too; the driver mounts the
        // credential file of the dashboard sign-in, never the host's.
        // Only the primary's: another account runs on its own mounted session.
        const inheritedSandboxToken = sandboxEnv.CLAUDE_CODE_OAUTH_TOKEN;
        sandboxEnvFor = (accountId: string) => {
          const env = { ...sandboxEnv };
          if (!useOAuth) return env;
          const { auth, tokenAccount } = authFor(accountId);
          env.CLAUDE_CODE_OAUTH_TOKEN = tokenAccount ? auth.CLAUDE_CODE_OAUTH_TOKEN ?? inheritedSandboxToken : undefined;
          return env;
        };

        const skillMounts: Array<{ name: string; hostPath: string }> = [];
        for (const name of vars.__skills__ ?? []) {
          const hostPath = this.resolveSkillHostPath(name, agent.id);
          if (hostPath) {
            skillMounts.push({ name, hostPath });
            log.info(`ClaudeCodeExecutor: skill "${name}" → ${hostPath}`);
          } else {
            log.warn(`ClaudeCodeExecutor: skill "${name}" no se encontró`);
          }
        }
        const pluginMounts: Array<{ name: string; hostPath: string }> = [];
        for (const ref of vars.__plugins__ ?? []) {
          const hit = this.resolvePluginHostPath(ref, agent.id);
          if (hit) {
            pluginMounts.push({ name: hit.name, hostPath: hit.path });
            log.info(`ClaudeCodeExecutor: plugin "${ref}" → ${hit.path} (${hit.scope})`);
          } else {
            log.warn(`ClaudeCodeExecutor: plugin "${ref}" no se encontró`);
          }
        }

        // Default network: join the kernel's compose network when present so
        // the agent container can reach the kernel via the `kernel` service
        // DNS for MCP HTTP. Operators can override per-agent with
        // `__sandbox_network__` or globally with $KERNEL_AGENT_DOCKER_NETWORK.
        const defaultNetwork = process.env.KERNEL_AGENT_DOCKER_NETWORK ?? "kernl_default";
        const network = vars.__no_network__
          ? "none"
          : (typeof vars.__sandbox_network__ === "string" && vars.__sandbox_network__
              ? vars.__sandbox_network__
              : defaultNetwork);
        // The sandbox's HOME dies with its container; the transcript a resume
        // needs lives in a per-run dir every container of this run mounts.
        if (resumable) {
          const dir = join(transcriptRunsRoot(this.configRef?.sqlite.path), run.id);
          try {
            mkdirSync(dir, { recursive: true });
            // Private when the sandbox writes as the kernel's own uid; open
            // otherwise, or the sandbox user could not write its transcript.
            const sandboxUid = this.sandboxRegistry.getDriver(driverSlug)?.sandboxUid?.() ?? null;
            const sameUid = sandboxUid !== null && typeof process.getuid === "function" && sandboxUid === process.getuid();
            chmodSync(dir, sameUid ? 0o700 : 0o777);
            if (!sameUid && !warnedOpenTranscriptDir) {
              warnedOpenTranscriptDir = true;
              log.warn(`ClaudeCodeExecutor: sandbox transcript dirs are world-writable (0777): driver "${driverSlug}" ${sandboxUid === null ? "does not say which uid it runs as" : `runs as uid ${sandboxUid}, the kernel as ${process.getuid?.() ?? "unknown"}`}`);
            }
            transcriptRunDir = dir;
          } catch (err) {
            log.warn(`ClaudeCodeExecutor: no transcript dir for run ${run.id} (it will not be resumed on another account): ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        const runOpts: SandboxRunOptions = {
          runId: run.id,
          workspace: {
            kernelPath: cwd,
            hostPath: hostPathFromKernel(cwd),
            snapshotId: vars.__sandbox_snapshot__,
          },
          env: sandboxEnvFor(route.accountId),
          network,
          image: vars.__sandbox_image__,
          skillMounts,
          pluginMounts,
          ...(useOAuth ? { claudeAccountId: route.accountId } : {}),
          ...(transcriptRunDir ? { transcriptDir: transcriptRunDir } : {}),
        };
        sandboxRunOpts = runOpts;

        sandboxHandle = await this.sandboxRegistry.prepareRun(driverSlug, runOpts);
        stampSession();
        executableToUse = sandboxHandle.executablePath;
        log.info(
          `ClaudeCodeExecutor: sandbox driver "${driverSlug}" active for run ${run.id} → ${sandboxHandle.instanceId}`,
        );
      }

      // Plugins para pasar al SDK:
      //   - Sandboxed: point at the bind-mounts inside the container (/plugins/<name>).
      //   - Host: if the agent declared __plugins__, pass them with an absolute
      //     host path so they load even when the SDK is in isolate mode or the
      //     plugin sits in an agent-private workspace (which the SDK won't discover).
      //   - Host + no explicit __plugins__ + inherit mode: return undefined
      //     so the SDK uses its own `~/.claude/plugins/` auto-discovery.
      const sdkPlugins = (() => {
        const refs = vars.__plugins__ ?? [];
        if (refs.length === 0) return undefined;
        if (usingSandbox) {
          return refs
            .map(ref => {
              const hit = this.resolvePluginHostPath(ref, agent.id);
              if (!hit) return null;
              return { type: "local" as const, path: `/plugins/${hit.name}` };
            })
            .filter((x): x is { type: "local"; path: string } => x !== null);
        }
        return refs
          .map(ref => this.resolvePluginHostPath(ref, agent.id))
          .filter((h): h is { path: string; name: string; scope: "agent" | "user" } => h !== null)
          .map(h => ({ type: "local" as const, path: h.path }));
      })();

      // Capture the CLI stderr — essential for diagnosing auth/billing failures
      // (e.g. "Credit balance is too low") that would otherwise stay hidden
      // behind the generic "process exited with code 1".
      const onStderr = (data: string) => {
        const trimmed = data.trim();
        if (!trimmed) return;
        stderrLines.push(trimmed);
        // Cap de 8KB — protege el log si el CLI escupe MB de errores.
        if (stderrLines.join("\n").length > 8_192) {
          stderrLines.splice(0, stderrLines.length / 2);
        }
      };
      // The CLI's stdout goes to a file the kernel reads, not to a pipe: under
      // load the kernel stopped reading a run's stdout pipe (19/11, the result
      // left unread in the socket) and the run hung. KERNEL_CLAUDE_FILE_STDIO=0
      // goes back to the SDK's own spawn.
      const fileStdio = process.env.KERNEL_CLAUDE_FILE_STDIO !== "0";

      const options: Options = {
        abortController,
        model: requestedModel,
        cwd,
        maxTurns: this.maxTurnsFor(agent, goal),
        systemPrompt: { type: "preset", preset: "claude_code", append: systemPrompt },
        plugins: sdkPlugins && sdkPlugins.length > 0 ? sdkPlugins : undefined,
        // `dontAsk` → tools sin regla allow = DENEGADOS.
        // With an active sandbox driver we can be less strict — the
        // the sandbox is the real boundary, so bypassPermissions lets everything through.
        permissionMode: vars.__permission_mode__ ?? (usingSandbox ? "bypassPermissions" : "dontAsk"),
        allowDangerouslySkipPermissions: usingSandbox,
        allowedTools: allowed.length > 0 ? allowed : undefined,
        disallowedTools: denied.length > 0 ? denied : undefined,
        // Always inject the kernel itself as the "kernel" MCP server so all
        // kernel_* and mcp_* tools (the latter forwarded through the kernel's
        // own mcp-bridge) are reachable from inside the Claude Code SDK loop.
        // KERNEL_MCP_URL env override is for sandbox/remote deployments where
        // the kernel's HTTP API isn't on localhost:3087.
        mcpServers: {
          kernel: resolveKernelMcpServerConfig({
            agentId: agent.id,
            runId: run.id,
            depth: currentDepth,
            usingDockerSandbox: usingSandbox,
            kernelPort: this.configRef?.dashboard?.port,
          }),
          ...(policy.userMcpServers ? sanitizeUserMcpServers(vars.__mcp_servers__) : {}),
        },
        additionalDirectories: extraDirs,
        // Control de herencia del user-scope (~/.claude.json + settings.json).
        // Default → [] (isolate). When the kernel runs in a container, the
        // plugins/MCPs declarados en `~/.claude/settings.json` del host suelen
        // fallar al arrancar (puertos en uso, tokens ausentes) y disparan el
        // guard "Uncaught exception loop detected" del CLI → exit 1 mudo.
        // We only inherit when the agent asks for it explicitly via
        // __settings_mode__: 'inherit'.
        settingSources: policy.inheritSettings && vars.__settings_mode__ === "inherit" ? ["user"] : [],
        // Kept only when the run may have to resume on another account.
        persistSession: resumable,
        pathToClaudeCodeExecutable: executableToUse,
        env: childEnv,
        // The SDK's own spawn feeds `stderr`; the file-backed one, `onStderr`.
        stderr: onStderr,
        ...(fileStdio
          ? { spawnClaudeCodeProcess: (spawnOpts) => spawnClaudeCodeWithFileStdio(spawnOpts, { onStderr }) }
          : {}),
        // Rules only when there is NO driver — the sandbox already isolates.
        settings: usingSandbox
          ? undefined
          : { permissions: { allow: permissionAllow } },
        // OS-level bwrap sandbox — complements the rules when there is no driver.
        // With an active driver, bwrap is redundant.
        sandbox: (usingSandbox || vars.__sandbox__ === false || osSandboxMissing) ? undefined : {
          enabled: true,
          failIfUnavailable: false,
          autoAllowBashIfSandboxed: true,
          network: vars.__no_network__
            ? { allowLocalBinding: false }
            : { allowLocalBinding: true, allowAllUnixSockets: true },
        },
      };

      const llmCaller = `claude_code:${agent.name}`;
      // A model (or account) known to be over its usage limit is not tried
      // again until it resets: the route picked above already skips it.
      let llmModel = route.model;
      // Only worth a row when there is more than one account to tell apart.
      if (useOAuth && listClaudeAccounts().length > 1) {
        const account = claudeAccountName(route.accountId);
        service.logEvent({
          run_id: run.id, agent_id: agent.id, agent_name: agent.name,
          event_type: "step", event_subtype: "claude_account",
          detail: `Claude Code account: ${account}`, raw_data: { account },
        });
        events?.emit("agent:flow:step", {
          agent_id: agent.id, agent_name: agent.name, run_id: run.id,
          type: "claude_account", account, content_preview: `Claude Code account: ${account}`,
        });
      }
      if (llmModel !== requestedModel || route.accountId !== primaryAccount) {
        const reason = getClaudeModelLimit(requestedModel, Date.now(), primaryAccount)?.detail ?? "Configured model is still usage limited";
        const fields = {
          from_provider: "claude_code", from_model: requestedModel, to_provider: "claude_code", to_model: llmModel, reason,
          ...(useOAuth ? { from_account: claudeAccountName(primaryAccount), to_account: claudeAccountName(route.accountId) } : {}),
        };
        events?.emit("agent:flow:model_fallback", { agent_id: agent.id, agent_name: agent.name, run_id: run.id, ...fields });
        service.logEvent({
          run_id: run.id, agent_id: agent.id, agent_name: agent.name,
          event_type: "step", event_subtype: "model_fallback",
          detail: "from_account" in fields && fields.from_account !== fields.to_account
            ? `${requestedModel} (${fields.from_account}) → ${llmModel} (${fields.to_account}): ${reason}`
            : `${requestedModel} → ${llmModel}: ${reason}`,
          raw_data: fields,
        });
      }
      const llmStartedAt = Date.now();
      let llmTurns = 0;
      let lastTurnAt = llmStartedAt;
      logLlmStart({
        slug: "claude_code",
        model: llmModel,
        // Goal is the only "message" the SDK sees up-front; tool count isn't
        // exposed by the SDK so we report 0 here (the CLI selects its own).
        messageCount: 1,
        toolCount: (allowed?.length ?? 0),
        caller: llmCaller,
        preview: goal,
      });

      let usage: SdkModelUsage[] = [];

      // Move the run to another (account, model) before its next pass. False
      // when the sandbox could not be prepared on the new account: the caller
      // then ends the run the way it would have without a route to go to.
      const moveTo = async (
        next: { accountId: string; model: string },
        why: { text: string; reason: string; raw: Record<string, unknown>; resumed?: boolean; renewed?: boolean },
      ): Promise<boolean> => {
        // The sandbox mounts one account's session: a new account (or the same
        // one, its session renewed) needs it prepared again. Either nothing ran in it yet (`produced` is false)
        // or the run resumes, and its transcript is in the per-run dir the
        // new container mounts as well.
        if (sandboxRunOpts && sandboxHandle && this.sandboxRegistry && driverSlug && (next.accountId !== route.accountId || why.renewed)) {
          await this.sandboxRegistry.cleanup(sandboxHandle).catch((err) => {
            log.warn(`ClaudeCodeExecutor: sandbox cleanup failed: ${String(err)}`);
          });
          sandboxHandle = null;
          try {
            sandboxRunOpts = { ...sandboxRunOpts, env: sandboxEnvFor(next.accountId), claudeAccountId: next.accountId };
            sandboxHandle = await this.sandboxRegistry.prepareRun(driverSlug, sandboxRunOpts);
            stampSession(next.accountId);
            options.pathToClaudeCodeExecutable = sandboxHandle.executablePath;
          } catch (err) {
            log.warn(`ClaudeCodeExecutor: agent "${agent.name}" — sandbox could not be prepared on account ${claudeAccountName(next.accountId)}: ${err instanceof Error ? err.message : String(err)}`);
            return false;
          }
        }
        const accounts = useOAuth
          ? { from_account: claudeAccountName(route.accountId), to_account: claudeAccountName(next.accountId) }
          : null;
        const where = accounts && accounts.from_account !== accounts.to_account
          ? { from: ` on ${accounts.from_account}`, to: ` on ${accounts.to_account}` }
          : { from: "", to: "" };
        const verb = why.resumed ? "resuming the conversation on" : "retrying on";
        const resumed = why.resumed ? { resumed: true } : {};
        log.warn(`ClaudeCodeExecutor: agent "${agent.name}" — ${llmModel}${where.from} ${why.text}, ${verb} ${next.model}${where.to}`);
        service.logEvent({
          run_id: run.id,
          agent_id: agent.id,
          agent_name: agent.name,
          event_type: "step",
          event_subtype: "model_fallback",
          detail: `${llmModel}${where.from} ${why.text} — ${verb} ${next.model}${where.to}`,
          raw_data: { from: llmModel, to: next.model, ...accounts, ...why.raw, ...resumed },
        });
        events?.emit("agent:flow:model_fallback", {
          agent_id: agent.id, agent_name: agent.name, run_id: run.id,
          from_provider: "claude_code", from_model: llmModel,
          to_provider: "claude_code", to_model: next.model, reason: why.reason,
          ...accounts,
          ...resumed,
        });
        route = next;
        llmModel = next.model;
        return true;
      };

      // One pass per (account, model). The usage limit does not throw: the CLI
      // answers with the notice as text and a "success" result, which used to
      // close the run as completed with the notice as its result.
      // The CLI session a resumed pass continues, and the limit that ended the
      // pass it continues; set at most once per run.
      let resumedSession: string | null = null;
      let resumeHit: NonNullable<ClaudeLimitObserver["hit"]> | null = null;
      // Instead of a limit, the cut a resumed pass continues can be a session
      // that died mid-run: the run's error should the resume get nowhere.
      let resumeDeadSession: string | null = null;
      const resuming = () => resumeHit !== null || resumeDeadSession !== null;
      // The account dir the cut pass left its transcript in (outside a sandbox):
      // a resume that has to move on again hands it over from there.
      let transcriptSourceDir: string | undefined;
      // Whether a pass on `accountId` will find `session`'s transcript. In a
      // sandbox it is in the per-run dir every container mounts; otherwise it
      // is copied into that account's config dir.
      const transcriptReadyFor = (accountId: string, session: string, fromDir: string | undefined): boolean => {
        if (usingSandbox) {
          return transcriptRunDir !== null && findTranscript(transcriptRunDir, SANDBOX_WORKSPACE_PATH, session) !== null;
        }
        const toDir = authFor(accountId).auth.CLAUDE_CONFIG_DIR;
        // The same account again (its session was renewed): the transcript is already there.
        if (toDir && fromDir === toDir) return findTranscript(join(toDir, "projects"), cwd, session) !== null;
        if (!fromDir || !toDir || !handOverTranscript(fromDir, toDir, cwd, session)) return false;
        keepTranscript(toDir, cwd, session);
        return true;
      };
      // Ends the run with the usage limit: the cut every path short of a
      // finished pass comes back to.
      const cutWithLimit = (hit: NonNullable<ClaudeLimitObserver["hit"]>, produced: boolean) => {
        const limitError = new ClaudeUsageLimitError(hit, llmModel);
        limitError.partial = produced;
        errorMsg = limitError.message;
        recordLlmCall({
          slug: "claude-code",
          model: llmModel,
          ok: false,
          latencyMs: Date.now() - llmStartedAt,
          errorKind: "exhausted",
          errorMsg,
          caller: `agent:${agent.name}`,
          startedAt: llmStartedAt,
        }, { silent: true });
        if (params.allowProviderFallback && !produced && !abortController.signal.aborted) throw limitError;
      };
      // The error a run ends with when its account's session died after it
      // did work and no other account could continue it.
      const deadSessionError = (accountId: string, message: string) =>
        `Claude Code session of account "${claudeAccountName(accountId)}" died during the run and no other account could continue it: ${message.slice(0, 600)} — reconnect that account in Settings → AI.`;
      // Ends the run like the cut a resumed pass replaced.
      // The account refreshed its session while this pass held a copy of the old
      // token, which that revoked: nothing is wrong with the account, so it is
      // not set aside and the run goes on there with the new token. Each time
      // takes a token newer than the one the pass had, so it cannot loop.
      const sessionRenewed = async () =>
        useOAuth && !abortController.signal.aborted
        && await claudeSessionRenewed(claudeAccountDir(route.accountId), sessionUsed);
      const RENEWED = { text: "had its session renewed", raw: { error: "session_renewed" }, renewed: true };
      const endAsCut = () => {
        if (resumeHit) cutWithLimit(resumeHit, true);
        else if (resumeDeadSession) errorMsg = resumeDeadSession;
      };
      const noteAccountDown = (accountId: string, message: string) => {
        const dead = claudeAccountName(accountId);
        rememberClaudeAccountDown(accountId);
        service.logEvent({
          run_id: run.id, agent_id: agent.id, agent_name: agent.name,
          event_type: "step", event_subtype: "claude_account_down",
          detail: `Claude Code session of ${dead} failed: ${message.slice(0, 160)}`,
          raw_data: { account: dead, error: message.slice(0, 2000) },
        });
        events?.emit("agent:flow:step", {
          agent_id: agent.id, agent_name: agent.name, run_id: run.id,
          type: "claude_account_down", account: dead, content_preview: `Claude Code session of ${dead} failed`,
        });
      };
      for (;;) {
        options.model = llmModel;
        if (useOAuth) applyChildAuth(route.accountId);
        // A sandbox holds the copy it was prepared with; outside one the CLI reads the file now.
        if (!usingSandbox) stampSession();
        // Stopped between the hand-over and the resumed call: end as the cut would have.
        if (resuming() && abortController.signal.aborted) {
          endAsCut();
          break;
        }
        // Only this pass's diagnostics may explain how it ends.
        stderrLines.length = 0;
        const limit = new ClaudeLimitObserver();
        // A resumed pass carries the work of the pass it continues: it is
        // never started over. `resumeOutput` tells whether it did any of its own.
        let produced = resumedSession !== null;
        let resumeOutput = false;
        let passSession: string | null = null;
        // A resumed pass that fails before doing anything new ends like the
        // cut it replaced, not with its own error.
        let resumeFailure: { message: string; access: boolean } | null = null;
        const q = query({
          prompt: resumedSession ? (resumeHit ? RESUME_PROMPT : SESSION_RESUME_PROMPT) : goal,
          options,
        });
        // Shown in the LIVE pill for as long as this pass runs, whatever ends it.
        // beginLlmCall rather than trackLlmCall: a kernel llm() call made while
        // the pass runs is a call of its own and must still show.
        const endInFlight = beginLlmCall({ slug: "claude-code", model: llmModel, caller: `agent:${agent.name}` });
        // An account whose session is dead (its credentials file is there, so it
        // read as connected; or a refresh elsewhere revoked it mid-run) must
        // not end a run another account can take: the run moves on — starting
        // over when nothing was done yet, resuming its conversation otherwise —
        // and the account sits out a while. The primary too: with a single
        // account there is nowhere to go and today's handling stays.
        const canLeaveDeadAccount = () =>
          useOAuth && listClaudeAccounts().length > 1 && !abortController.signal.aborted;
        let deadSession: { message: string; thrown?: unknown } | null = null;
        // A dead session the CLI reported only as an error result's text,
        // with no throw and no error subtype (`errorMsg` stays empty then).
        let resultAuthError = "";

        try {
          // Never waits on the query forever: agents.stop ends the loop even
          // when no message comes, and a stream still open a while after its
          // result is closed (the run has its answer).
          const stream = settleClaudeStream(q, {
            signal: abortController.signal,
            afterResultMs: afterResultMs(),
            onCut: (why) => {
              if (why === "no_end_after_result") {
                log.warn(`ClaudeCodeExecutor: agent "${agent.name}" run ${run.id} — the CLI stream did not end ${Math.round(afterResultMs() / 1000)}s after its result; closing it`);
              } else {
                log.info(`ClaudeCodeExecutor: agent "${agent.name}" run ${run.id} — stopped; closing the CLI stream`);
              }
            },
          });
          for await (const msg of stream) {
            if (abortController.signal.aborted) break;
            if (msg.type === "system" && msg.subtype === "init" && typeof msg.session_id === "string") {
              passSession = msg.session_id;
              // In a sandbox the transcript is in the per-run dir instead.
              if (resumable && !usingSandbox && childEnv.CLAUDE_CONFIG_DIR) {
                keepTranscript(childEnv.CLAUDE_CONFIG_DIR, cwd, passSession);
              }
            }
            // Before the limit check: the result that reports the limit still
            // carries what the pass spent, and a resumed run adds to it.
            if (msg.type === "result") {
              usage = addSdkUsage(usage, sdkResultUsage(msg, llmModel));
              const said = (msg as { is_error?: boolean; result?: unknown }).is_error ? (msg as { result?: unknown }).result : null;
              if (typeof said === "string" && isClaudeAccessError(said)) resultAuthError = said;
            }
            if (limit.observe(msg)) continue;
            // The CLI words a dead session as an assistant message too; that is not work done.
            if (msg.type === "assistant" && !isClaudeAccessError(JSON.stringify(msg.message?.content ?? ""))) {
              produced = true;
              resumeOutput = true;
            }
            // Each `assistant` message is one LLM turn — log it so the operator
            // can see the SDK loop progress at the same granularity as the
            // OpenAI-shaped providers' instrumentProvider wrapper.
            if (msg.type === "assistant") {
              llmTurns++;
              const now = Date.now();
              const turnMs = now - lastTurnAt;
              lastTurnAt = now;
              const blocks = (msg.message?.content ?? []) as Array<{ type: string }>;
              const toolCalls = blocks.filter((b) => b.type === "tool_use").length;
              logLlmEnd({
                slug: "claude_code",
                model: llmModel,
                durationMs: turnMs,
                toolCalls,
                caller: `${llmCaller}/turn-${llmTurns}`,
              });
            }
            const handled = this.handleMessage(msg, { agent, run, service, events, stepNumberRef: () => ++stepNumber });
            if (handled.tokensAdded) totalTokens += handled.tokensAdded;
            if (handled.finalText != null) finalText = handled.finalText;
            if (handled.errorText) errorMsg = handled.errorText;
          }
        } catch (err) {
          // The CLI may exit non-zero after reporting the limit; the limit is the cause.
          if (!limit.hit) {
            const message = err instanceof Error ? err.message : String(err);
            const kind = isClaudeAccessError(message) ? "auth" : "transient";
            logLlmFail({
              slug: "claude_code",
              model: llmModel,
              durationMs: Date.now() - llmStartedAt,
              kind,
              message,
              caller: llmCaller,
            });
            recordLlmCall({
              slug: "claude-code",
              model: llmModel,
              ok: false,
              latencyMs: Date.now() - llmStartedAt,
              errorKind: kind,
              errorMsg: message,
              caller: `agent:${agent.name}`,
              startedAt: llmStartedAt,
            }, { silent: true });
            if (resuming() && !resumeOutput) resumeFailure = { message, access: kind === "auth" };
            else if (kind === "auth" && canLeaveDeadAccount()) deadSession = { message, thrown: err };
            else if (kind === "auth" && produced && useOAuth && !abortController.signal.aborted) {
              // Work was done and there is no other account: say whose session to reconnect.
              throw new Error(deadSessionError(route.accountId, message));
            } else {
              // No model of the subscription can run: only another provider can.
              if (kind === "auth" && params.allowProviderFallback && !produced && !abortController.signal.aborted) {
                throw new ClaudeAccessError(message, llmModel);
              }
              throw err;
            }
          }
        } finally {
          endInFlight();
        }
        // A resumed pass that ended without any output is a failed resume even
        // when it reported no error: finishing "completed" would hide that the
        // work stopped at A's limit.
        if (!resumeFailure && resuming() && !resumeOutput && !limit.hit && !abortController.signal.aborted) {
          // A signed-out CLI can say so only as its result text ("Not logged in").
          const said = errorMsg || (isClaudeAccessError(finalText) ? finalText : "");
          resumeFailure = said
            ? { message: said, access: isClaudeAccessError(said) }
            : { message: "the resumed conversation produced no output", access: false };
        }
        if (resumeFailure && resuming() && resumedSession) {
          log.warn(`ClaudeCodeExecutor: agent "${agent.name}" — resumed conversation failed on ${claudeAccountName(route.accountId)} before doing anything: ${resumeFailure.message.slice(0, 200)}`);
          finalText = "";
          if (resumeFailure.access) {
            if (await sessionRenewed()
              && transcriptReadyFor(route.accountId, resumedSession, transcriptSourceDir)
              && await moveTo({ ...route }, { ...RENEWED, reason: resumeFailure.message, resumed: true })) {
              errorMsg = "";
              continue;
            }
            noteAccountDown(route.accountId, resumeFailure.message);
            // The account's session is dead, not the conversation: it goes on
            // on the next account that can take it, with the same model. Each
            // dead account sits out, so this ends once no route is left.
            const next = pickClaudeRoute(requestedModel);
            if (next && next.model === llmModel && next.accountId !== route.accountId
              && !isClaudeAccountDown(next.accountId)
              && !abortController.signal.aborted
              && transcriptReadyFor(next.accountId, resumedSession, transcriptSourceDir)
              && await moveTo(next, { text: "could not use its session", reason: resumeFailure.message, raw: { error: "session" }, resumed: true })) {
              // The dead pass's text is not the run's error.
              errorMsg = "";
              continue;
            }
          }
          endAsCut();
          break;
        }
        const passAuthError = errorMsg && isClaudeAccessError(errorMsg) ? errorMsg : resultAuthError;
        if (!deadSession && !limit.hit && passAuthError && canLeaveDeadAccount()) {
          deadSession = { message: passAuthError };
        }
        if (deadSession && await sessionRenewed()) {
          const again = { ...RENEWED, reason: deadSession.message };
          if (!produced) {
            if (await moveTo({ ...route }, again)) {
              errorMsg = "";
              finalText = "";
              continue;
            }
          } else if (resumable && passSession && transcriptReadyFor(route.accountId, passSession, childEnv.CLAUDE_CONFIG_DIR)) {
            const fromDir = childEnv.CLAUDE_CONFIG_DIR;
            const deadMessage = deadSessionError(route.accountId, deadSession.message);
            if (await moveTo({ ...route }, { ...again, resumed: true })) {
              transcriptSourceDir = fromDir;
              resumedSession = passSession;
              options.resume = passSession;
              resumeHit = null;
              resumeDeadSession = deadMessage;
              errorMsg = "";
              if (isClaudeAccessError(finalText)) finalText = "";
              continue;
            }
          }
        }
        if (deadSession) {
          noteAccountDown(route.accountId, deadSession.message);
          const next = pickClaudeRoute(requestedModel);
          // An account set aside (this one, or one that died earlier in the
          // run) is only offered back when every account is: no route then.
          const usable = next && next.accountId !== route.accountId && !isClaudeAccountDown(next.accountId) ? next : null;
          if (!produced) {
            if (usable && await moveTo(usable, { text: "could not use its session", reason: deadSession.message, raw: { error: "session" } })) {
              // The failed pass's text is not the run's answer.
              errorMsg = "";
              finalText = "";
              continue;
            }
          } else {
            // The pass did work: it is never started over, only continued in
            // its own conversation on another account with the same model —
            // what a usage limit hit mid-run does.
            const deadMessage = deadSessionError(route.accountId, deadSession.message);
            if (usable && usable.model === llmModel && resumable && passSession) {
              if (transcriptReadyFor(usable.accountId, passSession, childEnv.CLAUDE_CONFIG_DIR)) {
                const fromDir = childEnv.CLAUDE_CONFIG_DIR;
                if (await moveTo(usable, { text: "lost its session", reason: deadSession.message, raw: { error: "session" }, resumed: true })) {
                  transcriptSourceDir = fromDir;
                  resumedSession = passSession;
                  options.resume = passSession;
                  // Should the resume get nowhere, the run ends with this
                  // session's death, not with an older limit.
                  resumeHit = null;
                  resumeDeadSession = deadMessage;
                  // The dead pass's text is neither the run's error nor its answer.
                  errorMsg = "";
                  if (isClaudeAccessError(finalText)) finalText = "";
                  continue;
                }
              } else {
                log.warn(`ClaudeCodeExecutor: agent "${agent.name}" — transcript of session ${passSession} could not be handed over; the run cannot resume on another account`);
              }
            }
            // Nowhere to continue: the work stops here, and the operator is
            // told which account to reconnect.
            if (isClaudeAccessError(finalText)) finalText = "";
            if (deadSession.thrown !== undefined) throw new Error(deadMessage);
            errorMsg = deadMessage;
            break;
          }
          // Nowhere else to go: end exactly as a dead session always has.
          if (deadSession.thrown !== undefined) {
            if (params.allowProviderFallback && !produced && !abortController.signal.aborted) {
              throw new ClaudeAccessError(deadSession.message, llmModel);
            }
            throw deadSession.thrown;
          }
        }
        // A dead session after work on the only account, reported through the result.
        if (!limit.hit && passAuthError && produced && useOAuth
          && !abortController.signal.aborted) {
          if (isClaudeAccessError(finalText)) finalText = "";
          errorMsg = deadSessionError(route.accountId, passAuthError);
          break;
        }
        // Same dead session, reported through the result instead of a throw.
        if (!limit.hit && errorMsg && isClaudeAccessError(errorMsg)
          && params.allowProviderFallback && !produced && !abortController.signal.aborted) {
          throw new ClaudeAccessError(errorMsg, llmModel);
        }
        if (!limit.hit) break;

        rememberClaudeLimit(llmModel, limit.hit, Date.now(), route.accountId);
        // Only a run that has not done anything yet (and was not stopped) can
        // start over elsewhere: the same model on the next account first, then
        // the fallback model. An API-key run has no accounts to move across.
        let next: { accountId: string; model: string } | null = null;
        if (!produced && !abortController.signal.aborted) {
          if (useOAuth) next = pickClaudeRoute(requestedModel);
          else {
            const model = claudeLimitFallback(llmModel);
            next = model ? { accountId: route.accountId, model } : null;
          }
          // A hit the limit store did not block would loop on the same route.
          if (next && next.accountId === route.accountId && next.model === llmModel) next = null;
        }
        // A run that already did work is never started over; it can only
        // continue its own conversation on another account with the same
        // model, once per run. Anything short of that cuts it as before.
        let resume: string | null = null;
        if (produced && resumable && resumedSession === null && passSession && !abortController.signal.aborted) {
          const candidate = pickClaudeRoute(requestedModel);
          if (candidate && candidate.model === llmModel && candidate.accountId !== route.accountId) {
            if (transcriptReadyFor(candidate.accountId, passSession, childEnv.CLAUDE_CONFIG_DIR)) {
              transcriptSourceDir = childEnv.CLAUDE_CONFIG_DIR;
              next = candidate;
              resume = passSession;
            } else {
              log.warn(`ClaudeCodeExecutor: agent "${agent.name}" — transcript of session ${passSession} could not be handed over; the run cannot resume on another account`);
            }
          }
        }
        const hit = limit.hit;
        if (next && !(await moveTo(next, {
          text: "hit its usage limit",
          reason: hit.detail,
          raw: {
            limit_type: hit.limitType ?? hit.kind,
            resets_at: hit.resetsAt ? new Date(hit.resetsAt).toISOString() : null,
          },
          resumed: resume !== null,
        }))) next = null;
        if (next && resume) {
          resumedSession = resume;
          resumeHit = hit;
          options.resume = resume;
          // Whatever the cut pass left is not the resumed pass's error.
          errorMsg = "";
        }
        if (!next) {
          cutWithLimit(limit.hit, produced);
          break;
        }
      }

      // Token usage per model for the whole run, so agent spend shows up
      // next to chat and pipelines instead of only in agent_runs.tokens_used.
      for (const u of usage) {
        recordLlmCall({
          slug: "claude-code",
          model: u.model,
          ok: true,
          latencyMs: Date.now() - llmStartedAt,
          inputTokens: u.inputTokens,
          outputTokens: u.outputTokens,
          cacheReadTokens: u.cacheReadTokens,
          cacheWriteTokens: u.cacheWriteTokens,
          costUsd: u.costUsd,
          caller: `agent:${agent.name}`,
          startedAt: llmStartedAt,
        }, { silent: true });
      }

      // Loop closed cleanly — emit one summary line covering the whole run.
      logLlmEnd({
        slug: "claude_code",
        model: llmModel,
        durationMs: Date.now() - llmStartedAt,
        tokens: totalTokens,
        caller: `${llmCaller}/total · ${llmTurns} turns`,
        preview: finalText,
      });

      const status: ExecutionResult["status"] = errorMsg ? "failed" : "completed";

      // If we failed with "exited with code" (the SDK reports this through the
      // message pump rather than as a throw), run the diagnostic probe so the
      // operator sees the real cause (auth, billing, sandbox, etc).
      if (status === "failed" && errorMsg && /exited with code|terminated by signal/i.test(errorMsg)) {
        const stderrTail = stderrLines.length > 0 ? stderrLines.slice(-10).join("\n") : "";
        let probed = stderrTail
          || this.probeClaudeError(claudeBinResolved, useOAuthResolved, apiKeyResolved, cwdResolved, childEnvResolved);
        if (!probed && claudeBinResolved) {
          const authHint = useOAuthResolved
            ? "OAuth (Max/Pro sub). If the balance is low the CLI dies silently."
            : "API key. If the key is invalid or the balance is low the CLI dies silently.";
          probed = `subprocess murió sin output — ${authHint}\nReproducí a mano:\n  ${reproduceCommand(cwdResolved, claudeBinResolved, useOAuthResolved)}`;
        }
        if (probed) {
          errorMsg = `${errorMsg}\n${probed}`;
          log.error(`ClaudeCodeExecutor: agent "${agent.name}" failed: ${errorMsg}`);
        }
      }

      const execResult: ExecutionResult = {
        status,
        result: finalText,
        error: errorMsg,
        steps_count: stepNumber,
        tokens_used: totalTokens,
      };

      events?.emit("agent:flow:run_completed", {
        agent_id: agent.id,
        agent_name: agent.name,
        run_id: run.id,
        status: execResult.status,
        steps_count: execResult.steps_count,
        tokens_used: execResult.tokens_used,
        result_preview: execResult.result.slice(0, 200),
        error: execResult.error,
      });
      service.logEvent({
        run_id: run.id,
        agent_id: agent.id,
        agent_name: agent.name,
        event_type: "run",
        event_subtype: "completed",
        detail: `[claude-code] ${execResult.status}: ${execResult.steps_count} steps, ${execResult.tokens_used} tokens`,
        raw_data: {
          status: execResult.status,
          steps_count: execResult.steps_count,
          tokens_used: execResult.tokens_used,
          engine: "claude_code",
          // HISTORY opens this event into the same detail LIVE shows.
          result_preview: execResult.result.slice(0, 500),
          ...(execResult.error ? { error: execResult.error } : {}),
        },
        tokens_used: execResult.tokens_used,
      });

      if (run.trigger_type === "manual") {
        if (execResult.result) {
          // Same cap as the native executor: the chat panel reads its thread from
          // this memory, and 2000 cut every longer answer mid-sentence.
          service.addMemory(agent.id, "assistant", execResult.result.slice(0, MEMORY_REPLY_MAX), run.id, run.project_id ?? null);
        } else if (execResult.status === "failed") {
          // A failed run used to write NOTHING here, and the chat panel only
          // falls back to the run row when the thread has no agent message at
          // all — so the second failure onward vanished completely. The
          // operator saw their message, no reply, and no error: an agent that
          // had simply stopped answering. Persisting the failure like the
          // native executor does puts it in the thread, permanently, for every
          // client rather than only the tab that happened to be watching.
          service.addMemory(agent.id, "assistant", failureNote(execResult.error), run.id, run.project_id ?? null);
        }
      }

      // Auto-eval — same closed-loop the native executor does, gated on
      // setNativeExecutor() + setEvalService() being wired during init.
      // tools_used is empty for now: the grader uses goal/result/error/steps
      // for its score; tools list is only a context hint.
      if (this.nativeExecutor && this.evalService?.isEnabled()) {
        try {
          await this.nativeExecutor.runAutoEvaluate(agent, run, goal, execResult, [], service, events);
        } catch (e) {
          log.warn(`claude_code auto-eval failed for run ${run.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      return execResult;
    } catch (err) {
      // Preserve the typed handoff before completion events, memory or evaluation.
      if (params.allowProviderFallback && (err instanceof ClaudeUsageLimitError || err instanceof ClaudeAccessError) && !err.partial) throw err;
      // err may not be an Error instance (some SDK rejects come through as
      // pass strings or plain objects). We build a robust baseMsg.
      let baseMsg = "";
      if (err instanceof Error) baseMsg = err.message || err.toString();
      else if (typeof err === "string") baseMsg = err;
      else if (err && typeof err === "object") baseMsg = JSON.stringify(err);
      else baseMsg = String(err);
      if (!baseMsg) baseMsg = "Claude Code SDK threw without a message";

      // If the stderr callback managed to collect something, use it. Otherwise
      // we run ONE diagnostic probe reproducing the same config and
      // capturing its raw stderr. That surfaces messages like
      // "Credit balance is too low" que el SDK come.
      // An error the CLI reported itself (its error result, a dead session)
      // already names the cause: nothing is appended to it. The probe in
      // particular is a fresh `claude -p ping` that, once the session works
      // again, answers "Pong…", which then read as part of this run's error.
      const reportedByCli = /returned an error result/i.test(baseMsg) || isClaudeAccessError(baseMsg);
      let extra = !reportedByCli && stderrLines.length > 0 ? stderrLines.slice(-10).join("\n") : "";
      if (!extra && !reportedByCli) {
        extra = this.probeClaudeError(claudeBinResolved, useOAuthResolved, apiKeyResolved, cwdResolved, childEnvResolved);
      }
      // Si el subprocess murió mudo (caso típico: auth/billing/sandbox issues
      // which the CLI only reports in interactive mode), hand the operator
      // the exact command to run to see the real reason.
      if (!extra && claudeBinResolved && /exited with code|terminated by signal/i.test(baseMsg)) {
        const authHint = useOAuthResolved
          ? "OAuth (Max/Pro sub). If the balance is low the CLI dies silently."
          : "API key. If the key is invalid or the balance is low the CLI dies silently.";
        extra = `subprocess died with no output — ${authHint}\nReproduce it by hand to see why:\n  ${reproduceCommand(cwdResolved, claudeBinResolved, useOAuthResolved)}`;
      }
      const msg = extra ? `${baseMsg}\n${extra}` : baseMsg;
      log.error(`ClaudeCodeExecutor: agent "${agent.name}" failed: ${msg}`);

      stepNumber++;
      service.addStep({
        run_id: run.id,
        step_number: stepNumber,
        type: "error",
        content: msg,
      });
      events?.emit("agent:flow:step", {
        agent_id: agent.id,
        agent_name: agent.name,
        run_id: run.id,
        step_number: stepNumber,
        type: "error",
        content_preview: msg.slice(0, 400),
      });
      events?.emit("agent:flow:run_completed", {
        agent_id: agent.id,
        agent_name: agent.name,
        run_id: run.id,
        status: "failed",
        steps_count: stepNumber,
        tokens_used: totalTokens,
        result_preview: finalText.slice(0, 200),
        error: msg,
      });
      service.logEvent({
        run_id: run.id,
        agent_id: agent.id,
        agent_name: agent.name,
        event_type: "run",
        event_subtype: "completed",
        detail: `[claude-code] failed: ${msg.slice(0, 180)}`,
        raw_data: {
          status: "failed", steps_count: stepNumber, tokens_used: totalTokens, engine: "claude_code",
          result_preview: finalText.slice(0, 500), error: msg,
        },
        tokens_used: totalTokens,
      });

      // Same reasoning as the non-throwing failure above: without this the
      // thread stays silent and the operator has no way to learn the run died.
      if (run.trigger_type === "manual") {
        service.addMemory(agent.id, "assistant", failureNote(msg), run.id, run.project_id ?? null);
      }

      const failedExecResult: ExecutionResult = {
        status: "failed",
        result: finalText,
        error: msg,
        steps_count: stepNumber,
        tokens_used: totalTokens,
      };

      // Auto-eval the failure too — extracting an "AVOID" learning from a
      // failed run is exactly the signal we want to capture for next time.
      if (this.nativeExecutor && this.evalService?.isEnabled()) {
        try {
          await this.nativeExecutor.runAutoEvaluate(agent, run, goal, failedExecResult, [], service, events);
        } catch (e) {
          log.warn(`claude_code auto-eval (failed-path) failed for run ${run.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      return failedExecResult;
    } finally {
      this.activeRuns.delete(run.id);
      this.turnTokens.delete(run.id);
      if (sandboxHandle && this.sandboxRegistry) {
        await this.sandboxRegistry.cleanup(sandboxHandle).catch((err) => {
          log.warn(`ClaudeCodeExecutor: sandbox cleanup failed: ${String(err)}`);
        });
      }
      for (const t of persistedTranscripts) {
        try { removeTranscript(t.dir, t.cwd, t.sessionId); } catch (err) {
          log.warn(`ClaudeCodeExecutor: transcript cleanup failed: ${String(err)}`);
        }
      }
      if (transcriptRunDir) {
        try { rmSync(transcriptRunDir, { recursive: true, force: true }); } catch (err) {
          log.warn(`ClaudeCodeExecutor: transcript dir cleanup failed: ${String(err)}`);
        }
      }
    }
  }

  // ── Message dispatch ───────────────────────────────

  private handleMessage(
    msg: SDKMessage,
    ctx: {
      agent: Agent;
      run: AgentRun;
      service: AgentService;
      events?: EventBus;
      stepNumberRef: () => number;
    },
  ): { tokensAdded?: number; finalText?: string | null; errorText?: string } {
    const { agent, run, service, events, stepNumberRef } = ctx;

    if (msg.type === "assistant") {
      const content = msg.message.content ?? [];
      // This turn's tokens ride on the first post of the turn; the rest carry the running total only.
      const acc = this.turnTokens.get(run.id) ?? { seen: new Set<string>(), total: 0 };
      this.turnTokens.set(run.id, acc);
      const turnId = (msg.message as { id?: string }).id ?? "";
      const u = (msg.message as { usage?: { input_tokens?: number; output_tokens?: number } }).usage;
      let turnTokens = 0;
      if (turnId && u && !acc.seen.has(turnId)) {
        acc.seen.add(turnId);
        turnTokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0);
        acc.total += turnTokens;
      }
      const tokenFields = () => {
        const f = { ...(turnTokens ? { tokens: turnTokens } : {}), tokens_total: acc.total };
        turnTokens = 0;
        return f;
      };
      for (const block of content) {
        if (block.type === "text") {
          const text = block.text ?? "";
          if (!text.trim()) continue;
          const stepNum = stepNumberRef();
          service.addStep({ run_id: run.id, step_number: stepNum, type: "thought", content: text });
          events?.emit("agent:flow:step", {
            agent_id: agent.id,
            agent_name: agent.name,
            run_id: run.id,
            step_number: stepNum,
            type: "thought",
            content_preview: text.slice(0, 2000),
            ...tokenFields(),
          });
          service.logEvent({
            run_id: run.id,
            agent_id: agent.id,
            agent_name: agent.name,
            event_type: "step",
            event_subtype: "thought",
            detail: text.slice(0, 200),
            raw_data: { step_number: stepNum },
          });
        } else if (block.type === "tool_use") {
          const toolName = block.name ?? "";
          const toolInput = (block.input as Record<string, unknown>) ?? {};
          const toolUseId = (block as { id?: string }).id;
          if (toolUseId) this.toolUseNames.set(`${run.id}:${toolUseId}`, toolName);
          const stepNum = stepNumberRef();
          service.addStep({
            run_id: run.id,
            step_number: stepNum,
            type: "tool_call",
            tool_name: toolName,
            tool_input: toolInput,
          });
          events?.emit("agent:flow:step", {
            agent_id: agent.id,
            agent_name: agent.name,
            run_id: run.id,
            step_number: stepNum,
            type: "tool_call",
            tool_name: toolName,
            content_preview: JSON.stringify(toolInput).slice(0, 800),
            ...tokenFields(),
          });
          service.logEvent({
            run_id: run.id,
            agent_id: agent.id,
            agent_name: agent.name,
            event_type: "step",
            event_subtype: "tool_call",
            detail: toolName,
            raw_data: { step_number: stepNum, tool_name: toolName, tool_input: toolInput },
          });
        }
      }
      return {};
    }

    if (msg.type === "user") {
      const content = msg.message.content;
      if (!Array.isArray(content)) return {};
      for (const block of content) {
        if (typeof block === "object" && block !== null && "type" in block && block.type === "tool_result") {
          const toolResultText = this.extractToolResultText(block);
          const isError = Boolean((block as { is_error?: boolean }).is_error);
          const toolName = this.resolveToolNameFromResult(block, ctx);
          const stepNum = stepNumberRef();
          // The error flag rides in the result row's tool_input, as the
          // native recorder does (run-recorder.ts). Without it the LIVE and
          // HISTORY tabs fall back to guessing from the text, and a refusal
          // like `No agent named "X" found in your office` reads as success.
          service.addStep({
            run_id: run.id,
            step_number: stepNum,
            type: "tool_result",
            tool_name: toolName,
            tool_input: { is_error: isError },
            tool_output: toolResultText,
          });
          events?.emit("agent:flow:step", {
            agent_id: agent.id,
            agent_name: agent.name,
            run_id: run.id,
            step_number: stepNum,
            type: "tool_result",
            tool_name: toolName,
            content_preview: toolResultText.slice(0, 2000),
            is_error: isError,
            tokens_total: this.turnTokens.get(run.id)?.total ?? 0,
          });
          service.logEvent({
            run_id: run.id,
            agent_id: agent.id,
            agent_name: agent.name,
            event_type: "step",
            event_subtype: "tool_result",
            detail: `${toolName}: ${toolResultText.slice(0, 150)}`,
            raw_data: { step_number: stepNum, tool_name: toolName, is_error: isError },
          });
        }
      }
      return {};
    }

    if (msg.type === "result") {
      // How many turns it really took, by kind of letter: what the next run's budget is learned from.
      try {
        const turns = Number((msg as { num_turns?: number }).num_turns ?? 0);
        this.turnBudgets?.record({ runId: run.id, agentId: agent.id, goal: run.goal ?? "", turns, ok: msg.subtype === "success", maxed: msg.subtype === "error_max_turns",
          model: this.runModels.get(run.id) ?? agent.model ?? "" });
        this.runModels.delete(run.id);
      } catch { /* a budget not learned only costs the default */ }
      const tokens = msg.usage
        ? (msg.usage.input_tokens ?? 0) + (msg.usage.output_tokens ?? 0)
        : 0;
      if (msg.subtype === "success") {
        const finalTxt = msg.result ?? "";
        if (finalTxt.trim()) {
          const stepNum = stepNumberRef();
          service.addStep({ run_id: run.id, step_number: stepNum, type: "final", content: finalTxt, tokens });
          events?.emit("agent:flow:step", {
            agent_id: agent.id,
            agent_name: agent.name,
            run_id: run.id,
            step_number: stepNum,
            type: "final",
            content_preview: finalTxt.slice(0, 2000),
            // `tokens` here would be the whole session's usage, not this post's: the run total goes on DONE.
            tokens_total: this.turnTokens.get(run.id)?.total ?? 0,
          });
          service.logEvent({
            run_id: run.id,
            agent_id: agent.id,
            agent_name: agent.name,
            event_type: "step",
            event_subtype: "final",
            detail: finalTxt.slice(0, 200),
            raw_data: { step_number: stepNum },
            tokens_used: tokens,
          });
        }
        return { tokensAdded: tokens, finalText: finalTxt };
      }
      // Error subtypes: error_during_execution | error_max_turns | error_max_budget_usd | ...
      const errText = msg.errors?.join("; ") || msg.subtype;
      return { tokensAdded: tokens, errorText: errText };
    }

    return {};
  }

  // ── Helpers ─────────────────────────────────────────

  /**
   * The `claude` CLI to run, cached because the scan runs on every run. Same
   * resolution as the chat provider and the sign-in command (findClaudeCli in
   * the SDK): $CLAUDE_CODE_PATH → PATH → $HOST_CLAUDE_CLI (the host CLI
   * bind-mounted into a container) → the installers' locations → the CLI
   * bundled with LifeKernl. Returns undefined when there is none.
   */
  private findClaudeCodeBinary(): string | undefined {
    if (this.cachedClaudeBin !== undefined) return this.cachedClaudeBin ?? undefined;
    this.cachedClaudeBin = findClaudeCli();
    return this.cachedClaudeBin ?? undefined;
  }

  private resolveCwd(
    agent: Agent,
    run: AgentRun,
    service?: AgentService,
  ): { cwd: string; officeHomeFlow: AgentFlow | null; cwdFallback?: { requested: string; reason: string } } {
    // Prioridad:
    //   1. __cwd_path__ in the agent's variables (absolute path outside the kernel)
    //   2. workspace in the run's trigger_payload (per-run override)
    //   3. __workspace__ in the agent's variables (agent default)
    //   4. the office home (inherited) — service.resolveFlowHome(flow_id); for a
    //      shared office working for a project, the project's own office home
    //   5. fallback: data/workspaces/agent-<id>/
    const vars = this.parseVariables(agent);
    let cwdFallback: { requested: string; reason: string } | undefined;
    if (vars.__cwd_path__) {
      const p = vars.__cwd_path__;
      // isAbsolute, not startsWith("/"): `C:\code\proj` is absolute too, and was
      // silently swapped for the workspace fallback. Reachable, not just
      // existing: in Docker a folder outside every host mount can exist inside
      // the container (an old mkdir) and its writes never reach the host.
      const reach = hostPathReachable(p);
      if (reach.ok && reach.exists) {
        return { cwd: p, officeHomeFlow: null };
      }
      cwdFallback = {
        requested: p,
        reason: reach.ok ? `${p} no existe.` : reach.reason,
      };
      log.warn(
        `ClaudeCodeExecutor: __cwd_path__="${p}" inválido (${cwdFallback.reason}) — cae a workspace fallback`,
      );
    }

    let subdir = `agent-${agent.id}`;
    let isCustom = false;
    try {
      const payload = JSON.parse(run.trigger_payload || "{}");
      if (typeof payload?.workspace === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(payload.workspace)) {
        subdir = payload.workspace;
        isCustom = true;
      } else if (vars.__workspace__ && /^[A-Za-z0-9_-]{1,64}$/.test(vars.__workspace__)) {
        subdir = vars.__workspace__;
        isCustom = true;
      }
    } catch { /* ignore malformed payload */ }

    // No per-agent / per-run override → inherit the office home (step 4). The
    // home is a kernel workspace by default or a host git repo once promoted.
    // We seed the folder convention here (lazy, idempotent) so it only touches
    // disk at real run-time, never during flow creation or tests.
    if (!isCustom && service && agent.flow_id) {
      try {
        // A shared office (Ventas…) working for a project writes into that
        // project's office, so each project's documents stay with it.
        const homeFlowId = (run.project_id && service.getProjectGate()?.homeOffice?.(agent.flow_id, run.project_id)) || agent.flow_id;
        const home = service.resolveFlowHome(homeFlowId);
        // A promoted office repo the kernel cannot see falls through to the
        // workspace below, reported like an unreachable __cwd_path__.
        const repoReach = home?.kind === "git" ? hostPathReachable(home.path) : null;
        if (home && repoReach && !(repoReach.ok && repoReach.exists) && !cwdFallback) {
          cwdFallback = { requested: home.path, reason: repoReach.ok ? `${home.path} no existe.` : repoReach.reason };
        }
        if (home && (!repoReach || (repoReach.ok && repoReach.exists))) {
          mkdirSync(home.path, { recursive: true });
          try { seedOfficeHome(home.path, home.flow); } catch { /* non-fatal */ }
          return { cwd: home.path, officeHomeFlow: home.flow, cwdFallback };
        }
      } catch (err) {
        log.warn(`ClaudeCodeExecutor: resolveFlowHome failed for flow ${agent.flow_id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const root = resolve(process.cwd(), "data", "workspaces", subdir);
    mkdirSync(root, { recursive: true });

    // Auto-register the workspace in the registry so it shows up in the
    // dashboard's "Workspaces" tab. We use the subdir as the id (stable,
    // human-readable, matches the on-disk path). Custom workspaces only; the
    // default `agent-<id>` stays implicit and isn't listed there.
    if (isCustom && this.wsService) {
      try {
        if (!this.wsService.get(subdir)) {
          this.wsService.create({
            id: subdir,
            name: subdir,
            owner_flow_id: agent.flow_id || "",
            description: `Auto-registered by the claude_code executor (agent: ${agent.name})`,
          });
          log.info(`ClaudeCodeExecutor: registered workspace "${subdir}" for flow ${agent.flow_id}`);
        }
      } catch (err) {
        log.warn(`ClaudeCodeExecutor: no se pudo registrar workspace "${subdir}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { cwd: root, officeHomeFlow: null, cwdFallback };
  }

  /**
   * Diagnostic probe: when the SDK dies with "exited with code 1" and leaves
   * us no stderr, reproduce the same auth + cwd combination with a minimal
   * prompt and capture whatever the CLI writes to stderr. A short timeout
   * (8s) keeps this from adding much latency to the failure path.
   *
   * Surfaces common errors the SDK swallows, in particular:
   *   - "Credit balance is too low" (cuenta sin créditos)
   *   - "Invalid API key" / "Not logged in"
   *   - errores de sandbox o de mounts
   */
  private probeClaudeError(
    claudeBin: string | undefined,
    useOAuth: boolean,
    apiKey: string,
    cwd: string,
    parentEnv: Record<string, string | undefined>,
  ): string {
    if (!claudeBin || !existsSync(claudeBin)) {
      log.warn(`probeClaudeError: skipping — bin ${claudeBin} not found`);
      return "";
    }
    try {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(parentEnv)) {
        if (typeof v === "string") env[k] = v;
      }
      if (useOAuth) {
        delete env.ANTHROPIC_API_KEY;
        delete env.ANTHROPIC_AUTH_TOKEN;
      } else if (apiKey) {
        env.ANTHROPIC_API_KEY = apiKey;
      }
      const result = spawnSync(claudeBin, ["-p", "ping"], {
        cwd: existsSync(cwd) ? cwd : process.cwd(),
        env,
        timeout: 8_000,
        encoding: "utf-8",
        input: "", // close stdin — without this the CLI can sit waiting for input
      });
      const stderr = (result.stderr || "").trim();
      const stdout = (result.stdout || "").trim();
      // The CLI sometimes writes the error to stdout (e.g. "Credit balance is too low").
      const out = stderr || stdout;
      if (!out) return "";
      // Capped at 600 chars — enough for the cause, without filling the agent_runs table.
      return out.length > 600 ? out.slice(0, 600) + "…" : out;
    } catch {
      return "";
    }
  }

  private async buildSystemPrompt(
    agent: Agent, goal: string, service?: AgentService, projectId: string | null = null,
    runId = "", events?: EventBus | null,
  ): Promise<string> {
    const lang = resolveAgentLanguage(agent, this.configRef);
    const base = resolveAgentSystemPrompt(agent, lang);
    const parts: string[] = [];
    if (base) parts.push(base);
    parts.push(EXTERNAL_CONTENT_NOTICE);
    parts.push(promptTodayDate(lang, localDate()));
    parts.push(promptClaudeCodeWorkInstructions(lang));

    // Same nudge the native executor gets from the directory block
    // (AgentService.buildDirectoryBlock), which this prompt leaves out.
    const denied = this.parseJsonArray(agent.denied_tools);
    if (!denied.includes("kernel_agents_ask_supervisor") && !denied.includes("mcp__kernel__kernel_agents_ask_supervisor")) {
      parts.push(
        "## Asking the chief\n" +
          "- `kernel_agents_ask_supervisor({ question, context, options })` — when you are in doubt (unclear requirements, priorities, or a decision you are not authorized to make), ask the chief instead of guessing. Exactly 4 concrete options, your preferred one first. Keep working on what doesn't depend on it; the answer comes back on its own. Never re-ask an answered question.",
      );
    }

    // The skills attached to it, as the native prompt lists them: without the index the agent cannot know their slugs.
    const skills = this.parseJsonArray(agent.skills_json ?? "");
    if (skills.length > 0 && !denied.includes("kernel_skill_load") && !denied.includes(SKILL_LOAD)) {
      const index = this.nativeExecutor?.getSkillResolver?.()?.buildPromptIndex(skills);
      if (index) parts.push(index.trim());
    }

    // Answers to its own questions that came back while it was busy. This
    // executor skips the office inbox on purpose, but these are the replies
    // the agent asked for: without them a Claude Code agent asked the chief,
    // got an answer filed in its inbox, and never saw it. Marked read here so
    // the answer queue does not relaunch it with the same ones.
    if (service) {
      try {
        const answers = service
          .getUnreadInbox(agent.id, 20)
          .filter((m) => m.from_agent_id === "__top_agent__" && m.subject.startsWith("ANSWER:"));
        if (answers.length > 0) {
          parts.push(
            "## Answers to your earlier questions\n" +
              "These arrived while you were busy. Act on them; do not re-ask.\n\n" +
              answers.map((m) => m.body).join("\n\n---\n\n"),
          );
          service.markInboxRead(answers.map((m) => m.id));
        }
      } catch { /* inbox table missing in tests / fresh DB — non-fatal */ }
    }

    // The learnings, as the native prompt has them: its own ranked by the goal (by meaning when semantic ranking is on)
    // and what other agents learned, recorded for the run so grading credits or blames only what the prompt carried,
    // and shown on the run's timeline. Done here by hand, they were ranked by keywords only, never recorded (grading
    // moved every lesson of the agent on each run) and never shown, and the shared ones never came.
    if (service) {
      try {
        parts.push(...(await service.promptLearningsFor({ agent, runId, goal, projectId, lang, config: this.configRef, events })));
      } catch { /* learnings table missing in tests / fresh DB — non-fatal */ }
    }

    // What the run always fetches first (its letters, the office directory, its usual skill files), already fetched.
    if (service) {
      try {
        const block = this.prefetch(agent, goal, service);
        if (block) parts.push(block);
      } catch { /* non-fatal: the run fetches them itself */ }
    }

    // Back on a ticket the office already worked on: start from what it knows instead of re-exploring it.
    if (this.dossiers) {
      try {
        const block = this.dossiers.promptBlock(agent.flow_id || agent.id, projectId, goal);
        if (block) parts.push(block);
      } catch { /* non-fatal: a run without its dossier only costs more */ }
    }

    // Recency-biased language reinforcement — claude_code preset has its own
    // English-heavy system text, so we close with an explicit STYLE rule.
    parts.push(promptStyleDirective(lang));

    return parts.join("\n\n");
  }

  private parseVariables(agent: Agent): AgentVariablesMcp {
    let raw: Record<string, unknown> = {};
    try {
      const v = JSON.parse(agent.variables || "{}");
      if (typeof v === "object" && v !== null) raw = v as Record<string, unknown>;
    } catch { /* invalid json */ }

    // `variables` is a Record<string,string> coming from the dashboard form, so
    // campos estructurados (__env__, __mcp_servers__, __additional_directories__)
    // arrive JSON-encoded and have to be reparsed.
    const unpack = <T>(key: string): T | undefined => {
      const v = raw[key];
      if (v == null) return undefined;
      // Malformed JSON reads as "not set".
      if (typeof v === "string") return safeJson<T | undefined>(v, undefined);
      return v as T;
    };
    const boolVar = (key: string, defaultVal: boolean): boolean => {
      const v = raw[key];
      if (v === undefined) return defaultVal;
      return v === true || v === "true";
    };
    return {
      __prefer_oauth__: boolVar("__prefer_oauth__", false),
      __prefer_api_key__: boolVar("__prefer_api_key__", false),
      __sandbox__: boolVar("__sandbox__", true),
      __container_sandbox__: boolVar("__container_sandbox__", false),
      __sandbox_driver__: typeof raw.__sandbox_driver__ === "string" ? raw.__sandbox_driver__ : undefined,
      __sandbox_snapshot__: typeof raw.__sandbox_snapshot__ === "string" ? raw.__sandbox_snapshot__ : undefined,
      __sandbox_config__: unpack<Record<string, unknown>>("__sandbox_config__"),
      __no_network__: boolVar("__no_network__", false),
      __sandbox_image__: typeof raw.__sandbox_image__ === "string" ? raw.__sandbox_image__ : undefined,
      __permission_mode__: typeof raw.__permission_mode__ === "string"
        ? (raw.__permission_mode__ as PermissionMode)
        : undefined,
      __env__: unpack<Record<string, string>>("__env__"),
      __additional_directories__: unpack<string[]>("__additional_directories__"),
      __mcp_servers__: unpack<Record<string, McpServerConfig>>("__mcp_servers__"),
      __skills__: unpack<string[]>("__skills__"),
      __plugins__: unpack<string[]>("__plugins__"),
      __workspace__: typeof raw.__workspace__ === "string" ? raw.__workspace__ : undefined,
      __cwd_path__: typeof raw.__cwd_path__ === "string" ? raw.__cwd_path__ : undefined,
    };
  }

  /**
   * Pick a sandbox driver slug from agent variables. Prefers the explicit
   * `__sandbox_driver__`; falls back to the legacy `__container_sandbox__`
   * boolean (which defaults to "docker"). Returns `null` when no sandbox
   * is requested.
   */
  private resolveDriverSlug(vars: AgentVariablesMcp): string | null {
    return resolveSandboxDriverSlug(vars, process.env.AGENTS_DEFAULT_SANDBOX_DRIVER);
  }

  /**
   * Resolve a plugin name to its path on the host. Accepts:
   *   - "<marketplace>/<plugin>"  (ej. "claude-plugins-official/frontend-design")
   *   - "<plugin>"                 (searched across every marketplace)
   *
   * Lookup order:
   *   1. data/agents/<agentId>/plugins/<name>/  (per-agent private)
   *   2. ~/.claude/plugins/marketplaces/<mk>/plugins/<name>/ (user-scope shared)
   *
   * Returns scope='agent' when resolved in the private workspace, 'user' when
   * in user-scope. Callers use this to decide whether Options.plugins must be
   * passed explicitly (private plugins aren't auto-discovered by the SDK).
   */
  private resolvePluginHostPath(
    pluginRef: string,
    agentId?: string,
  ): { path: string; name: string; scope: "agent" | "user" } | null {
    let marketplace: string | undefined;
    let pluginName: string;
    if (pluginRef.includes("/")) {
      const [mp, pl] = pluginRef.split("/", 2);
      marketplace = mp;
      pluginName = pl;
    } else {
      pluginName = pluginRef;
    }

    // Reject any component that could escape the plugin tree (path traversal / shell metas).
    // Plugins / marketplaces are short identifiers, never paths.
    if (!isSafeIdentifier(pluginName) || (marketplace !== undefined && !isSafeIdentifier(marketplace))) {
      return null;
    }

    // 1) Agent-private
    if (agentId && isSafeIdentifier(agentId)) {
      const privatePath = resolve(process.cwd(), "data/agents", agentId, "plugins", pluginName);
      if (existsSync(privatePath)) {
        return { path: privatePath, name: pluginName, scope: "agent" };
      }
    }

    // 2) User-scope marketplaces
    const home = process.env.HOST_HOME ?? homedir();
    const marketplacesDir = resolve(home, ".claude", "plugins", "marketplaces");
    if (!existsSync(marketplacesDir)) return null;

    try {
      const mps = marketplace
        ? [marketplace]
        : readdirSync(marketplacesDir, { withFileTypes: true })
            .filter((d) => d.isDirectory() && isSafeIdentifier(d.name))
            .map((d) => d.name);
      for (const mp of mps) {
        if (!isSafeIdentifier(mp)) continue;
        const candidatePath = resolve(marketplacesDir, mp, "plugins", pluginName);
        if (existsSync(candidatePath)) return { path: candidatePath, name: pluginName, scope: "user" };
      }
    } catch { /* ignore — no marketplaces dir or unreadable */ }
    return null;
  }

  /**
   * Resolve a skill name to its host path. Lookup order:
   *   1. data/agents/<agentId>/skills/<name>/  (per-agent private)
   *   2. ~/.claude/skills/<name>/              (user-level)
   *   3. ~/.claude/plugins/marketplaces/.../plugins/x/skills/<name>/ (plugin)
   * Returns null if not found.
   */
  private resolveSkillHostPath(skillName: string, agentId?: string): string | null {
    // skillName is interpolated into filesystem paths and previously into a shell command.
    // Reject anything that isn't a plain identifier — no slashes, dots, or shell metas.
    if (!isSafeIdentifier(skillName)) return null;

    // 1) Agent-private
    if (agentId && isSafeIdentifier(agentId)) {
      const privatePath = resolve(process.cwd(), "data/agents", agentId, "skills", skillName);
      if (existsSync(privatePath)) return privatePath;
    }

    const home = process.env.HOST_HOME ?? homedir();
    // 2) user-level
    const userPath = resolve(home, ".claude", "skills", skillName);
    if (existsSync(userPath)) return userPath;
    // 3) plugin-provided: scan ~/.claude/plugins/marketplaces/*/plugins/*/skills/<name>
    //    (native walk, no shell — previously used `find` with shell interpolation).
    const marketplacesRoot = resolve(home, ".claude", "plugins", "marketplaces");
    try {
      if (!existsSync(marketplacesRoot)) return null;
      for (const mp of readdirSync(marketplacesRoot, { withFileTypes: true })) {
        if (!mp.isDirectory() || !isSafeIdentifier(mp.name)) continue;
        const pluginsRoot = resolve(marketplacesRoot, mp.name, "plugins");
        if (!existsSync(pluginsRoot)) continue;
        for (const plugin of readdirSync(pluginsRoot, { withFileTypes: true })) {
          if (!plugin.isDirectory() || !isSafeIdentifier(plugin.name)) continue;
          const skillPath = resolve(pluginsRoot, plugin.name, "skills", skillName);
          try {
            if (existsSync(skillPath) && statSync(skillPath).isDirectory()) {
              return skillPath;
            }
          } catch { /* ignore unreadable entry */ }
        }
      }
    } catch { /* no marketplaces tree, no skill */ }
    return null;
  }

  private parseJsonArray(raw: string): string[] {
    try {
      let parsed = JSON.parse(raw || "[]");
      if (typeof parsed === "string") parsed = JSON.parse(parsed);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  private extractToolResultText(block: unknown): string {
    if (typeof block !== "object" || block === null) return "";
    const b = block as { content?: unknown };
    if (typeof b.content === "string") return b.content;
    if (Array.isArray(b.content)) {
      return b.content
        .map((c) => {
          if (typeof c === "string") return c;
          if (typeof c === "object" && c !== null && "text" in c && typeof (c as { text: unknown }).text === "string") {
            return (c as { text: string }).text;
          }
          return "";
        })
        .filter(Boolean)
        .join("\n");
    }
    return "";
  }

  /**
   * The tool_result block only carries `tool_use_id`, not the name. We resolve it
   * by querying the most recent tool_call step just persisted for this run.
   * Not pretty, but it avoids keeping a map in memory.
   */
  private resolveToolNameFromResult(
    block: unknown,
    ctx: { run: AgentRun; service: AgentService },
  ): string {
    const id = typeof block === "object" && block !== null && "tool_use_id" in block
      ? String((block as { tool_use_id: unknown }).tool_use_id ?? "")
      : "";
    // The id is the pairing. Labelling a result with the LAST tool called
    // breaks as soon as a turn carries two calls: the chief's "Agent Scout
    // updated." was recorded as ToolSearch's output.
    const key = `${ctx.run.id}:${id}`;
    const named = id ? this.toolUseNames.get(key) : undefined;
    if (named !== undefined) {
      this.toolUseNames.delete(key);
      return named;
    }
    // An id we never saw (or none): the last call is the best guess left.
    const steps = ctx.service.getSteps(ctx.run.id);
    for (let i = steps.length - 1; i >= 0; i--) {
      if (steps[i].type === "tool_call") return steps[i].tool_name;
    }
    return id || "unknown";
  }
}

/**
 * Translate a path inside the kernel container (e.g. `/app/data/...`) to its
 * equivalent on the Docker host. Needed for Docker-in-Docker bind-mounts and
 * for any driver that ultimately hands paths to the host daemon.
 *
 * Returns "" when `HOST_KERNEL_ROOT` is unset. Handing the daemon the raw
 * `/app/data/...` path is what broke sandboxed runs on a named-volume stack:
 * the host has no such directory, so the daemon created an empty root-owned
 * one and mounted it as /workspace — the agent couldn't write its cwd, wrote
 * to the sandbox's /tmp instead and lost everything when the `--rm` container
 * exited. Empty lets the driver resolve the kernel path itself.
 */
function hostPathFromKernel(p: string): string {
  const hostRoot = process.env.HOST_KERNEL_ROOT;
  if (hostRoot && p.startsWith("/app/")) {
    return p.replace(/^\/app/, hostRoot);
  }
  return "";
}

/**
 * The one-line "run it yourself" command shown when the CLI dies without
 * output. cmd.exe has no `VAR=value cmd` prefix and needs `cd /d` to change
 * drive, so the POSIX form did nothing useful when pasted on Windows.
 */
function reproduceCommand(cwd: string, bin: string, useOAuth: boolean): string {
  if (process.platform === "win32") {
    const key = useOAuth ? "" : `set "ANTHROPIC_API_KEY=%ANTHROPIC_API_KEY%" && `;
    return `cd /d "${cwd}" && ${key}"${bin}" -p "ping"`;
  }
  return `cd ${cwd} && ${useOAuth ? "" : "ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY "}${bin} -p "ping"`;
}


/**
 * How a Claude Code account is named in run events: its label, else the
 * subscription's email, else its id (the operator may not have named it).
 */
function claudeAccountName(id: string): string {
  const label = listClaudeAccounts().find((a) => a.id === id)?.label.trim();
  if (label) return label;
  return readClaudeIdentity(claudeAccountDir(id))?.email ?? id;
}
