import { z } from "zod";
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  type ToolDefinition,
  defineTool,
  textResult,
  errorResult,
  shellCommand,
  getRequestContext,
  limitArg,
} from "@lifekernl/extension-sdk";
import type { RepoService } from "./service.js";
import { RepoService as RepoServiceClass } from "./service.js";
import type { Repo } from "./types.js";
import { gitArgs, showFileArgs } from "./git-args.js";

const execFileAsync = promisify(execFile);

const MAX_EXEC_TIMEOUT = 120_000;       // 2 min hard ceiling
const MAX_READ_BYTES = 200_000;          // 200 KB per read call
const MAX_LIST_ENTRIES = 500;            // entries per list call
const MAX_SEARCH_RESULTS = 200;          // results per search
const MAX_OUTPUT_BYTES = 20_000;         // truncate exec/search output
const MAX_PATCH_BYTES = 60_000;          // a diff/show with the patch

// Files we never traverse — keep search and list responsive.
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", ".turbo",
  ".venv", "venv", "__pycache__", "target", ".cache", "coverage",
  ".pnpm-store", "vendor",
]);

const repoSelectorSchema = {
  id: z.string().optional().describe("Repo id (uuid). One of `id` or `name` is required."),
  name: z.string().optional().describe("Repo name slug (e.g. `kernl`). One of `id` or `name` is required."),
};

/**
 * Which agent is calling, across both executors.
 *
 * The native executor injects `__caller_agent_id` into the tool's args
 * (`AgentExecutor.executeTool`); a subprocess agent arrives over MCP and its
 * id is lifted off `X-Caller-Agent-Id` into the request context. Neither is
 * reachable from outside the process — `stripInternalArgs` removes `__` keys
 * from externally-supplied args, so this cannot be spoofed by an MCP client.
 *
 * An empty string means a human at the dashboard or a kernel-internal call.
 */
export function callerAgentId(args: Record<string, unknown>): string {
  const injected = typeof args.__caller_agent_id === "string" ? args.__caller_agent_id : "";
  return injected || getRequestContext().callerAgentId || "";
}

export function resolveRepoOrError(
  service: RepoService,
  args: { id?: string; name?: string },
  caller = "",
): { ok: true; repo: Repo } | { ok: false; error: string } {
  if (!args.id && !args.name) return { ok: false, error: "Either `id` or `name` is required" };
  const repo = service.resolve(args);
  if (!repo) return { ok: false, error: `Repo not found: ${args.id ?? args.name}` };
  if (!service.canAccess(repo, caller)) {
    // Said plainly rather than disguised as "not found": the caller already
    // supplied the exact name, and an operator reading agent logs needs to see
    // that this was a scope decision, not a typo.
    return { ok: false, error: `Repo "${repo.name}" is not shared with this agent.` };
  }
  return { ok: true, repo };
}

function formatRepoLine(r: Repo): string {
  const parts = [r.name, `\`${r.path}\``];
  if (r.language) parts.push(`(${r.language})`);
  if (r.default_branch) parts.push(`[${r.default_branch}]`);
  return parts.join(" ");
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n\n[... output truncated at ${max} bytes — ${s.length - max} more bytes follow]`;
}

function listDir(absRoot: string, relStart: string, depth: number, glob?: RegExp): Array<{ rel: string; type: "file" | "dir"; size: number }> {
  const out: Array<{ rel: string; type: "file" | "dir"; size: number }> = [];
  const startAbs = join(absRoot, relStart);
  const stack: Array<{ abs: string; rel: string; remaining: number }> = [
    { abs: startAbs, rel: relStart, remaining: depth },
  ];
  while (stack.length && out.length < MAX_LIST_ENTRIES) {
    const cur = stack.pop()!;
    let entries;
    try { entries = readdirSync(cur.abs, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_LIST_ENTRIES) break;
      if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
      const childRel = cur.rel ? `${cur.rel}/${e.name}` : e.name;
      const childAbs = join(cur.abs, e.name);
      if (e.isDirectory()) {
        if (!glob || glob.test(childRel)) out.push({ rel: childRel, type: "dir", size: 0 });
        if (cur.remaining > 1) stack.push({ abs: childAbs, rel: childRel, remaining: cur.remaining - 1 });
      } else if (e.isFile()) {
        if (glob && !glob.test(childRel)) continue;
        let size = 0;
        try { size = statSync(childAbs).size; } catch { /* unreadable, skip size */ }
        out.push({ rel: childRel, type: "file", size });
      }
    }
  }
  return out;
}

const MAX_MATCH_LINE_CHARS = 300;       // one minified line must not eat the output
const SEARCH_TIMEOUT_MS = 15_000;

export type SearchBackend = "rg" | "grep" | "builtin";

/**
 * How a `kernel_repos_search` glob is carried out, the same for every backend.
 *
 * grep's `--include` (and a slash-less rg `--glob`) only ever sees a file's
 * basename, so a path glob like `app/**\/*.js` matched nothing there. A glob
 * with a slash is split instead: its static leading directories become the
 * search root (`base`), its last segment goes to the tool as the basename
 * filter (`include`), and every hit's repo-relative path is checked against the
 * whole glob (`accepts`). A basename glob searches the whole repo.
 *
 * `skip` is SKIP_DIRS minus any directory the glob names on purpose: asking for
 * `vendor/**\/*.php` must search vendor, and grep's --exclude-dir also applies
 * to the directory given on the command line.
 */
export type SearchGlobPlan =
  | { ok: true; base: string; include?: string; accepts: (relPath: string) => boolean; skip: Set<string> }
  | { ok: false; error: string };

const WILDCARD = /[*?[\]{}]/;

export function planSearchGlob(glob: string | undefined): SearchGlobPlan {
  const g = (glob ?? "").trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (!g) return { ok: true, base: "", accepts: () => true, skip: SKIP_DIRS };
  if (g.startsWith("/") || /^[A-Za-z]:/.test(g)) {
    return { ok: false, error: `glob must be repo-relative, got \`${glob}\`` };
  }
  const segs = g.split("/").filter(Boolean);
  if (segs.some((s) => s === "..")) return { ok: false, error: `glob must stay inside the repo, got \`${glob}\`` };
  if (segs.length === 1) {
    const re = globToRegex(segs[0]);
    return {
      ok: true, base: "", include: segs[0], skip: SKIP_DIRS,
      accepts: (rel) => re.test(rel.slice(rel.lastIndexOf("/") + 1)),
    };
  }
  const last = segs[segs.length - 1];
  const baseSegs: string[] = [];
  for (const s of segs.slice(0, -1)) {
    if (WILDCARD.test(s)) break;
    baseSegs.push(s);
  }
  const re = globToRegex(segs.join("/"));
  const skip = new Set([...SKIP_DIRS].filter((d) => !baseSegs.includes(d)));
  return {
    ok: true,
    base: baseSegs.join("/"),
    include: last === "**" ? undefined : last,
    skip,
    accepts: (rel) => re.test(rel),
  };
}

function clipMatchLine(s: string): string {
  return s.length <= MAX_MATCH_LINE_CHARS ? s : `${s.slice(0, MAX_MATCH_LINE_CHARS)} [… line cut at ${MAX_MATCH_LINE_CHARS} chars]`;
}

/**
 * In-process fallback for `kernel_repos_search` when neither rg nor grep is
 * installed, which is a stock Windows machine. Walks from the glob's base
 * directory with the plan's skip list, matches the plan the same way the
 * external tools' output is filtered, and returns up to `cap` lines in rg's
 * `path:line:text` form (forward slashes, line text clipped). Pass `cap + 1`
 * to learn whether more matches exist.
 */
export function searchInProcess(root: string, pattern: RegExp, glob: string | undefined, cap: number): string[] {
  const plan = planSearchGlob(glob);
  if (!plan.ok) return [];
  const hits: string[] = [];
  const stack: Array<{ abs: string; rel: string }> = [{ abs: join(root, plan.base), rel: plan.base }];
  while (stack.length && hits.length < cap) {
    const cur = stack.pop()!;
    let entries;
    try { entries = readdirSync(cur.abs, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => b.name.localeCompare(a.name)); // popped in name order
    for (const e of entries) {
      const rel = cur.rel ? `${cur.rel}/${e.name}` : e.name;
      const abs = join(cur.abs, e.name);
      if (e.isDirectory()) {
        if (!plan.skip.has(e.name)) stack.push({ abs, rel });
        continue;
      }
      if (!e.isFile()) continue;
      if (!plan.accepts(rel)) continue;
      let text: string;
      try {
        if (statSync(abs).size > MAX_READ_BYTES * 5) continue;
        text = readFileSync(abs, "utf8");
      } catch { continue; }
      if (text.includes("\u0000")) continue; // binary
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < cap; i++) {
        if (pattern.test(lines[i])) hits.push(`${rel}:${clipMatchLine(`${i + 1}:${lines[i]}`)}`);
      }
      if (hits.length >= cap) break;
    }
  }
  return hits;
}

type CappedRun =
  | { kind: "missing" }
  | { kind: "done"; lines: string[]; capped: boolean; timedOut: boolean; code: number | null; stderr: string };

/**
 * Run rg/grep with `--null` output and read it as it streams: keep only the
 * paths the plan accepts, clip each line, and stop the process once `cap + 1`
 * lines are in — nothing ever has to fit in a buffer, and `capped` says the
 * total was cut rather than the per-file `-m` count the tools offer.
 */
function runCapped(
  cmd: string, args: string[], cwd: string, cap: number, accepts: (rel: string) => boolean,
): Promise<CappedRun> {
  return new Promise((resolveRun) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolveRun({ kind: "missing" });
      return;
    }
    const lines: string[] = [];
    let pending = "";
    let stderr = "";
    let capped = false;
    let timedOut = false;
    let settled = false;
    const finish = (r: CappedRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun(r);
    };
    const stop = () => { try { child.kill("SIGKILL"); } catch { /* already gone */ } };
    const timer = setTimeout(() => { timedOut = true; stop(); }, SEARCH_TIMEOUT_MS);

    const take = (record: string) => {
      if (capped || !record) return;
      const nul = record.indexOf("\0");
      if (nul < 0) return;
      const rel = record.slice(0, nul).replace(/\\/g, "/").replace(/^(\.\/)+/, "");
      if (!accepts(rel)) return;
      if (lines.length >= cap) { capped = true; stop(); return; }
      lines.push(`${rel}:${clipMatchLine(record.slice(nul + 1))}`);
    };
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      if (capped) return;
      pending += chunk;
      let nl: number;
      while (!capped && (nl = pending.indexOf("\n")) >= 0) {
        take(pending.slice(0, nl).replace(/\r$/, ""));
        pending = pending.slice(nl + 1);
      }
      if (capped) pending = "";
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk: string) => { if (stderr.length < 4000) stderr += chunk; });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") finish({ kind: "missing" });
      else finish({ kind: "done", lines, capped, timedOut, code: 2, stderr: stderr || String(err.message ?? err) });
    });
    child.on("close", (code: number | null) => {
      if (!capped && pending) take(pending.replace(/\r$/, ""));
      finish({ kind: "done", lines, capped, timedOut, code, stderr });
    });
  });
}

export type RepoSearchResult =
  | { ok: true; backend: SearchBackend; lines: string[]; capped: boolean; timedOut: boolean }
  | { ok: false; error: string };

/**
 * The search behind `kernel_repos_search`. Tries the backends in order — rg,
 * then grep, then the in-process walk — and gives all three the same glob
 * plan, skip list and total cap. `backends` is narrowed by tests to pin one.
 */
export async function searchRepo(
  root: string,
  query: string,
  glob: string | undefined,
  cap: number,
  backends: SearchBackend[] = ["rg", "grep", "builtin"],
): Promise<RepoSearchResult> {
  const plan = planSearchGlob(glob);
  if (!plan.ok) return { ok: false, error: plan.error };
  if (plan.base) {
    let isDir = false;
    try { isDir = statSync(join(root, plan.base)).isDirectory(); } catch { /* missing */ }
    if (!isDir) {
      return { ok: false, error: `glob \`${glob}\`: directory \`${plan.base}\` does not exist in this repo` };
    }
  }
  const target = plan.base || ".";
  let lastError = "";

  for (const backend of backends) {
    if (backend === "builtin") {
      let pattern: RegExp;
      try { pattern = new RegExp(query); } catch { return { ok: false, error: `invalid pattern: ${query}` }; }
      const hits = searchInProcess(root, pattern, glob, cap + 1);
      return { ok: true, backend, lines: hits.slice(0, cap), capped: hits.length > cap, timedOut: false };
    }

    const args = backend === "rg"
      ? ["-n", "--null", "--no-heading", "--color", "never",
        ...(plan.include ? ["--glob", plan.include] : []),
        ...[...plan.skip].flatMap((d) => ["--glob", `!${d}`]),
        "--", query, target]
      // --null, not -Z: BSD grep (macOS) reads -Z as --decompress.
      : ["-rnEI", "--null", "--color=never",
        ...(plan.include && !/[{}]/.test(plan.include) ? [`--include=${plan.include}`] : []),
        ...[...plan.skip].map((d) => `--exclude-dir=${d}`),
        "--", query, target];
    const run = await runCapped(backend, args, root, cap, plan.accepts);
    if (run.kind === "missing") continue;
    // Exit 1 = no matches. Exit 2 with hits = some file unreadable, keep the
    // hits. A process we stopped (cap, timeout) has a signal, not a code.
    if (run.capped || run.timedOut || run.lines.length > 0 || run.code === 0 || run.code === 1) {
      return { ok: true, backend, lines: run.lines, capped: run.capped, timedOut: run.timedOut };
    }
    lastError = `${backend} exited ${run.code}: ${run.stderr.trim() || "no output"}`;
    // rg failing (bad regex dialect, odd build) is not final — grep may still answer.
    if (backend === "grep") return { ok: false, error: `search failed: ${lastError}` };
  }
  return { ok: false, error: lastError ? `search failed: ${lastError}` : "no search backend available" };
}

function globToRegex(glob: string): RegExp {
  // Minimal glob → regex: `*` (within a segment), `**` (any depth; `**/` also
  // matches zero directories, so `app/**/*.js` covers `app/x.js`), `?` (one
  // char), `{a,b}` alternatives, literal everything else. Operator-only tool
  // so we keep it permissive instead of importing a full glob lib.
  const build = (braces: boolean): string => {
    let re = "";
    let depth = 0;
    for (let i = 0; i < glob.length; i++) {
      const c = glob[i];
      if (c === "*") {
        if (glob[i + 1] === "*") {
          i++;
          if (glob[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*";
        } else re += "[^/]*";
      } else if (c === "?") re += "[^/]";
      else if (braces && c === "{") { depth++; re += "(?:"; }
      else if (braces && c === "}" && depth > 0) { depth--; re += ")"; }
      else if (braces && c === "," && depth > 0) re += "|";
      else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return depth === 0 ? re : "";
  };
  const withBraces = build(true);
  return new RegExp(`^${withBraces || build(false)}$`);
}

export function repoTools(service: RepoService, visibleRoots: string[] = []): ToolDefinition[] {
  return [
    // ── kernel_repos_register ─────────────────────────────────
    defineTool({
      name: "kernel_repos_register",
      description:
        "Register an existing local repository (or any project directory) into the kernel registry. " +
        "The repo stays where it is on disk — only its path + metadata are stored. " +
        "On register we probe `.git/` for the remote URL and default branch (best-effort).",
      schema: z.object({
        name: z.string().describe("Short slug, lowercase + digits + `-`/`_`. Used as a friendly handle in later calls."),
        path: z.string().describe("ABSOLUTE filesystem path to the repo root."),
        description: z.string().optional(),
        tags: z.string().optional().describe("Comma-separated free-form tags."),
        shared: z.boolean().optional().describe("If false, only the Repos Office sees this repo. Default true."),
      }),
      handler: async (a) => {
        const res = service.create(a, { visibleRoots });
        if (!res.ok) return errorResult(res.error);
        const r = res.repo;
        const lines = [
          `Registered repo **${r.name}**`,
          `  Path:    \`${r.path}\``,
          r.remote_url ? `  Remote:  ${r.remote_url}` : null,
          r.default_branch ? `  Branch:  ${r.default_branch}` : null,
          r.language ? `  Language: ${r.language}` : null,
          `  Shared:  ${r.shared ? "yes (any office)" : "no (private)"}`,
          `  ID:      ${r.id}`,
        ].filter(Boolean);
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_repos_list ─────────────────────────────────────
    defineTool({
      name: "kernel_repos_list",
      description:
        "List registered repos. Filter by tag or substring query (matches name/description/path). " +
        "Returns ID + name + path for each result.",
      schema: z.object({
        tag: z.string().optional(),
        query: z.string().optional().describe("Substring match across name, description, path."),
        limit: limitArg(200, "Default 50."),
      }),
      handler: async (a) => {
        // Scoped, not filtered after the fact: a repo this agent cannot reach
        // never enters the payload, so its name and path do not leak into a
        // model's context on the way to being dropped.
        const rows = service.listForCaller(
          callerAgentId(a),
          { tag: a.tag, query: a.query, limit: a.limit ?? 50 },
        );
        if (rows.length === 0) return textResult("No repos registered. Use `kernel_repos_register` to add one.");
        const lines = rows.map((r) => `- ${formatRepoLine(r)} — id=${r.id}${r.description ? `\n    ${r.description}` : ""}`);
        return textResult(`${rows.length} repo(s):\n\n${lines.join("\n")}`);
      },
    }),

    // ── kernel_repos_get ──────────────────────────────────────
    defineTool({
      name: "kernel_repos_get",
      description: "Get full details + a freshly probed git status (branch, head sha, dirty flag) for one repo.",
      schema: z.object({ ...repoSelectorSchema }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, a, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        const repo = r.repo;
        let branch = "", head = "", dirty: "clean" | "dirty" | "unknown" = "unknown";
        try {
          branch = (await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repo.path, timeout: 3000 })).stdout.trim();
          head = (await execFileAsync("git", ["rev-parse", "--short", "HEAD"], { cwd: repo.path, timeout: 3000 })).stdout.trim();
          const status = (await execFileAsync("git", ["status", "--porcelain"], { cwd: repo.path, timeout: 3000 })).stdout.trim();
          dirty = status.length > 0 ? "dirty" : "clean";
        } catch { /* not a git repo — leave fields blank */ }
        service.touch(repo.id);
        const lines = [
          `# ${repo.name}`,
          `Path: \`${repo.path}\``,
          repo.description ? `Description: ${repo.description}` : null,
          repo.tags ? `Tags: ${repo.tags}` : null,
          repo.language ? `Language: ${repo.language}` : null,
          repo.remote_url ? `Remote: ${repo.remote_url}` : null,
          repo.default_branch ? `Default branch: ${repo.default_branch}` : null,
          branch ? `Current branch: ${branch} (${head})` : null,
          dirty !== "unknown" ? `Working tree: ${dirty}` : null,
          `Shared: ${repo.shared ? "yes" : "no"} | Registered: ${repo.created_at}`,
          `ID: ${repo.id}`,
        ].filter(Boolean);
        return textResult(lines.join("\n"));
      },
    }),

    // ── kernel_repos_update ───────────────────────────────────
    defineTool({
      name: "kernel_repos_update",
      description: "Update editable metadata (name, description, tags, shared flag). Path is immutable — re-register to move.",
      schema: z.object({
        ...repoSelectorSchema,
        name: z.string().optional(),
        description: z.string().optional(),
        tags: z.string().optional(),
        shared: z.boolean().optional(),
      }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, { id: a.id, name: a.name }, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        const updated = service.update(r.repo.id, {
          name: a.name,
          description: a.description,
          tags: a.tags,
          shared: a.shared,
        });
        if (!updated) return errorResult("Update failed (race condition?)");
        return textResult(`Repo **${updated.name}** updated.`);
      },
    }),

    // ── kernel_repos_unregister ───────────────────────────────
    defineTool({
      name: "kernel_repos_unregister",
      description:
        "Remove a repo from the registry. Files on disk are NEVER touched — this only forgets the pointer. " +
        "Re-register with the same path to bring it back.",
      schema: z.object({ ...repoSelectorSchema }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, a, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        service.unregister(r.repo.id);
        return textResult(`Unregistered repo **${r.repo.name}** (path \`${r.repo.path}\` untouched).`);
      },
    }),

    // ── kernel_repos_list_files ───────────────────────────────
    defineTool({
      name: "kernel_repos_list_files",
      description:
        "List files inside a registered repo, relative to its root. Skips `node_modules`, `.git`, `dist`, `build`, virtualenvs etc. " +
        "Use a glob like `src/**/*.ts` to filter.",
      schema: z.object({
        ...repoSelectorSchema,
        path: z.string().optional().describe("Subdirectory inside the repo. Default: repo root."),
        depth: z.number().optional().describe("Max recursion depth. Default 3, max 8."),
        glob: z.string().optional().describe("Optional glob (`*`, `**`, `?`) matched against the relative path."),
      }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, { id: a.id, name: a.name }, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        const jailed = RepoServiceClass.jailPath(r.repo, a.path ?? "");
        if (!jailed.ok) return errorResult(jailed.error);
        if (!existsSync(jailed.abs)) return errorResult(`subdirectory does not exist: ${a.path}`);
        const depth = Math.min(8, Math.max(1, a.depth ?? 3));
        const glob = a.glob ? globToRegex(a.glob) : undefined;
        const relStart = relative(r.repo.path, jailed.abs) || "";
        const entries = listDir(r.repo.path, relStart, depth, glob);
        service.touch(r.repo.id);
        if (entries.length === 0) return textResult(`No files matched in \`${r.repo.name}/${relStart || ""}\`.`);
        const lines = entries.map((e) => `${e.type === "dir" ? "📁" : "📄"} ${e.rel}${e.type === "file" && e.size > 0 ? ` (${e.size}B)` : ""}`);
        const more = entries.length >= MAX_LIST_ENTRIES ? `\n\n_…stopped at ${MAX_LIST_ENTRIES} entries. Narrow with \`glob\` or \`path\`._` : "";
        return textResult(`### ${r.repo.name}/${relStart || ""}\n\n${lines.join("\n")}${more}`);
      },
    }),

    // ── kernel_repos_read ─────────────────────────────────────
    defineTool({
      name: "kernel_repos_read",
      description:
        "Read a file from a registered repo, relative to its root. " +
        "Large files (>200 KB) are returned in chunks — pass `offset` to page. " +
        "With `ref` (a branch, tag or sha, e.g. `origin/develop`) it reads the file as committed there, " +
        "not the working tree — which may be on another branch or carry uncommitted changes.",
      schema: z.object({
        ...repoSelectorSchema,
        file: z.string().describe("Repo-relative path, e.g. `src/index.ts`."),
        offset: z.number().optional().describe("Starting byte offset (default 0)."),
        ref: z.string().optional().describe("Read the file at this ref instead of the working tree."),
      }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, { id: a.id, name: a.name }, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        const jailed = RepoServiceClass.jailPath(r.repo, a.file);
        if (!jailed.ok) return errorResult(jailed.error);
        let raw;
        if (a.ref) {
          const args = showFileArgs(a.ref, relative(r.repo.path, jailed.abs));
          if (!args.ok) return errorResult(args.error);
          try {
            raw = (await execFileAsync("git", args.argv, { cwd: r.repo.path, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
          } catch (err) {
            const e = err as { stderr?: string; message?: string };
            return errorResult(`git show ${a.ref}:${a.file} failed: ${(e.stderr || e.message || String(err)).trim()}`);
          }
        } else {
          if (!existsSync(jailed.abs)) return errorResult(`file not found: ${a.file}`);
          let st;
          try { st = statSync(jailed.abs); } catch (e) { return errorResult(`stat failed: ${String(e)}`); }
          if (!st.isFile()) return errorResult(`not a file: ${a.file}`);
          try { raw = readFileSync(jailed.abs, "utf8"); } catch (e) { return errorResult(`read failed: ${String(e)}`); }
        }
        const total = raw.length;
        const start = Math.max(0, Math.min(total, Math.floor(a.offset ?? 0)));
        const end = Math.min(total, start + MAX_READ_BYTES);
        const chunk = raw.slice(start, end) || "(empty)";
        let suffix = "";
        if (end < total) suffix = `\n\n[... ${total - end} more bytes — call again with offset=${end}. Total: ${total} chars.]`;
        service.touch(r.repo.id);
        return textResult(`### ${r.repo.name}:${a.file}${a.ref ? ` @ ${a.ref}` : ""}${start > 0 ? ` (chars ${start}–${end} of ${total})` : ""}\n\n\`\`\`\n${chunk}${suffix}\n\`\`\``);
      },
    }),

    // ── kernel_repos_write ────────────────────────────────────
    defineTool({
      name: "kernel_repos_write",
      description:
        "Write (or overwrite) a file in a registered repo. Creates intermediate directories. " +
        "The repo MUST exist; the file path must stay inside the repo root.",
      schema: z.object({
        ...repoSelectorSchema,
        file: z.string().describe("Repo-relative path."),
        content: z.string().describe("Full file content. Replaces existing content if the file exists."),
      }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, { id: a.id, name: a.name }, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        const jailed = RepoServiceClass.jailPath(r.repo, a.file);
        if (!jailed.ok) return errorResult(jailed.error);
        try {
          mkdirSync(dirname(jailed.abs), { recursive: true });
          writeFileSync(jailed.abs, a.content, "utf8");
        } catch (e) {
          return errorResult(`write failed: ${String(e)}`);
        }
        service.touch(r.repo.id);
        return textResult(`Wrote ${a.content.length} bytes to **${r.repo.name}**:${a.file}.`);
      },
    }),

    // ── kernel_repos_search ───────────────────────────────────
    defineTool({
      name: "kernel_repos_search",
      description:
        "Search for a string inside a registered repo. Uses `rg` (ripgrep) when available, falls back to `grep -rE`, " +
        "then to a built-in search. Dependency and build directories (node_modules, .git, dist, build, vendor, …) " +
        "are skipped unless the glob names them. Each line is cut at 300 chars; output is truncated at ~20 KB.",
      schema: z.object({
        ...repoSelectorSchema,
        query: z.string().describe("Pattern. Treated as a regex by ripgrep/grep."),
        glob: z.string().optional().describe(
          "Restrict to files matching this glob. A name glob (`*.ts`) matches at any depth; a path glob " +
          "(`app/**/*.js`, `src/*/index.ts`) is matched against the repo-relative path and searches only under " +
          "its leading directory, which must exist.",
        ),
        max_results: z.number().optional().describe("Total matching lines returned across all files. Default 100, max 200."),
      }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, { id: a.id, name: a.name }, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        if (!a.query) return errorResult("query required");
        const cap = Math.min(MAX_SEARCH_RESULTS, Math.max(1, a.max_results ?? 100));
        const res = await searchRepo(r.repo.path, a.query, a.glob, cap);
        if (!res.ok) return errorResult(res.error);
        service.touch(r.repo.id);
        const where = a.glob ? ` (glob \`${a.glob}\`)` : "";
        if (res.lines.length === 0) {
          return textResult(res.timedOut
            ? `Search for \`${a.query}\` in **${r.repo.name}**${where} timed out after ${SEARCH_TIMEOUT_MS / 1000}s with no matches — narrow it with a glob.`
            : `No matches for \`${a.query}\` in **${r.repo.name}**${where}.`);
        }
        const via = res.backend === "rg" ? "" : res.backend === "grep" ? " (grep)" : " (built-in search)";
        const notes: string[] = [];
        if (res.capped) notes.push(`Showing the first ${cap} matching lines (max_results=${cap}); more exist — narrow the query or glob.`);
        if (res.timedOut) notes.push(`Search stopped after ${SEARCH_TIMEOUT_MS / 1000}s; results are partial.`);
        const head = `### Matches in ${r.repo.name}${via}${notes.length ? `\n\n${notes.join("\n")}` : ""}`;
        return textResult(`${head}\n\n\`\`\`\n${truncate(res.lines.join("\n"), MAX_OUTPUT_BYTES)}\n\`\`\``);
      },
    }),

    // ── kernel_repos_exec ─────────────────────────────────────
    defineTool({
      name: "kernel_repos_exec",
      description:
        "Run a shell command in a registered repo's working directory (HOST exec, NOT sandboxed). " +
        "Default timeout 60s (max 120s). Output is truncated at ~20 KB. " +
        "Use for builds, tests, linters, git commands. The operator has authorized exec access for any repo in the registry.",
      schema: z.object({
        ...repoSelectorSchema,
        command: z.string().describe("Full shell command, e.g. `bun install`, `bun test`, `git status`."),
        timeout_ms: z.number().optional().describe("Default 60000, max 120000."),
      }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, { id: a.id, name: a.name }, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        const cmd = (a.command ?? "").trim();
        if (!cmd) return errorResult("command required");
        const timeout = Math.min(MAX_EXEC_TIMEOUT, a.timeout_ms ?? 60_000);
        try {
          // sh -c on POSIX, cmd.exe /d /s /c on Windows, where `sh` does not exist.
          const shell = shellCommand(cmd);
          const { stdout, stderr } = await execFileAsync(shell.file, shell.args, {
            cwd: r.repo.path,
            timeout,
            maxBuffer: 2 * 1024 * 1024,
            env: { ...process.env },
            windowsVerbatimArguments: shell.windowsVerbatimArguments,
          });
          service.touch(r.repo.id);
          const combined = (stdout + (stderr ? `\n--- stderr ---\n${stderr}` : "")).trim();
          return textResult(`### Exec in ${r.repo.name}\n\`$ ${cmd}\`\n\n\`\`\`\n${truncate(combined || "(no output)", MAX_OUTPUT_BYTES)}\n\`\`\``);
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string; message?: string; code?: number };
          const combined = `${e.stdout ?? ""}${e.stderr ? `\n${e.stderr}` : ""}`.trim();
          return errorResult(`Command failed (exit ${e.code ?? "?"}):\n${truncate(combined || e.message || String(err), MAX_OUTPUT_BYTES)}`);
        }
      },
    }),

    // ── kernel_repos_git ──────────────────────────────────────
    defineTool({
      name: "kernel_repos_git",
      description:
        "Run a read-only git operation against a registered repo. Supported ops: `status`, `diff`, `log`, `branch`, `show`. " +
        "`ref` takes a ref or a range: `log` with `origin/stable..origin/develop` lists what develop has and stable does not; " +
        "`grep` filters `log` by message (e.g. an issue number). `patch: true` returns the diff itself on `diff`/`show`. " +
        "Use `kernel_repos_exec` with `git ...` for anything that mutates (commit, push, checkout).",
      schema: z.object({
        ...repoSelectorSchema,
        op: z.enum(["status", "diff", "log", "branch", "show"]).describe("Which git op to run."),
        ref: z.string().optional().describe("For `diff`/`log`/`show`: the ref or range (default: HEAD)."),
        path: z.string().optional().describe("For `diff`/`log`: restrict to this path."),
        limit: limitArg(200, "For `log`: max commits (default 20)."),
        grep: z.string().optional().describe("For `log`: only commits whose message contains this text (case-insensitive)."),
        patch: z.boolean().optional().describe("For `diff`/`show`: include the patch, not just the file list (capped)."),
      }),
      handler: async (a) => {
        const r = resolveRepoOrError(service, { id: a.id, name: a.name }, callerAgentId(a));
        if (!r.ok) return errorResult(r.error);
        const cwd = r.repo.path;
        if (a.path && (a.op === "diff" || a.op === "log")) {
          const j = RepoServiceClass.jailPath(r.repo, a.path);
          if (!j.ok) return errorResult(j.error);
        }
        const built = gitArgs({ op: a.op, ref: a.ref, path: a.op === "diff" || a.op === "log" ? a.path : undefined, limit: a.limit, grep: a.grep, patch: a.patch });
        if (!built.ok) return errorResult(built.error);
        const argv = built.argv;
        const cap = a.patch ? MAX_PATCH_BYTES : MAX_OUTPUT_BYTES;
        try {
          const { stdout, stderr } = await execFileAsync("git", argv, { cwd, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
          service.touch(r.repo.id);
          const combined = (stdout + (stderr ? `\n--- stderr ---\n${stderr}` : "")).trim();
          return textResult(`### git ${a.op} — ${r.repo.name}\n\n\`\`\`\n${truncate(combined || "(no output)", cap)}\n\`\`\``);
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string; message?: string };
          const combined = `${e.stdout ?? ""}${e.stderr ? `\n${e.stderr}` : ""}`.trim();
          return errorResult(`git ${a.op} failed:\n${truncate(combined || e.message || String(err), MAX_OUTPUT_BYTES)}`);
        }
      },
    }),
  ];
}
