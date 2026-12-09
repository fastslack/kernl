/**
 * kernel_repos_search — path globs, skipped directories and the result cap.
 *
 * Three ways it misled its callers:
 * - `app/**\/*.js` went to `grep --include`, which only ever sees a file's
 *   basename, so a path glob answered "No matches" without saying why.
 * - with no glob, grep walked node_modules and overflowed its output buffer,
 *   so a plain search came back "search failed".
 * - `max_results` went to `-m` / `--max-count`, which count per file, so a
 *   cap of 5 could return thousands of lines.
 *
 * The container ships without rg, so grep is the path that runs in
 * production; every backend is pinned here so the three stay consistent.
 */
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { runMigrations } from "../src/core/db/migrations.js";
import { reposMigrations } from "../assets/extensions/productivity/repos/_module/migrations/001_repos.js";
import { repoAccessMigrations } from "../assets/extensions/productivity/repos/_module/migrations/002_repo_access.js";
import { RepoService } from "../assets/extensions/productivity/repos/_module/service.js";
import {
  repoTools,
  searchRepo,
  planSearchGlob,
  type SearchBackend,
} from "../assets/extensions/productivity/repos/_module/tools.js";

function has(cmd: string): boolean {
  try { execFileSync(cmd, ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "repos-search-"));
  const put = (rel: string, body: string) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put("app/main.js", "const needle = 1;\n");
  put("app/lib/util.js", "export function needle() {}\n");
  put("app/lib/util.ts", "export const needle = 'ts';\n");
  put("app/lib/deep/inner.js", "// needle deep\n");
  put("src/other.js", "needle other\n");
  // Minified: one enormous line.
  put("app/min.js", "var a=0;".repeat(1000) + "needle" + "var b=1;".repeat(1000) + "\n");
  // Dependencies: must never be walked, and big enough to blow a 2 MB buffer.
  put("node_modules/pkg/index.js", "needle in deps\n".repeat(200_000));
  put("vendor/lib/thing.js", "needle vendored\n");
  // Many hits across several files, for the cap.
  for (let i = 0; i < 4; i++) put(`many/f${i}.txt`, "hit line\n".repeat(50));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("planSearchGlob", () => {
  it("a basename glob searches the whole repo", () => {
    const p = planSearchGlob("*.ts");
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.base).toBe("");
    expect(p.include).toBe("*.ts");
    expect(p.accepts("app/lib/util.ts")).toBe(true);
    expect(p.accepts("app/lib/util.js")).toBe(false);
  });

  it("a path glob splits into a directory and a basename pattern", () => {
    const p = planSearchGlob("app/**/*.js");
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.base).toBe("app");
    expect(p.include).toBe("*.js");
    expect(p.accepts("app/main.js")).toBe(true);
    expect(p.accepts("app/lib/deep/inner.js")).toBe(true);
    expect(p.accepts("src/other.js")).toBe(false);
    expect(p.accepts("app/lib/util.ts")).toBe(false);
  });

  it("the static prefix stops at the first wildcard segment", () => {
    const p = planSearchGlob("app/*/deep/*.js");
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.base).toBe("app");
    expect(p.accepts("app/lib/deep/inner.js")).toBe(true);
    expect(p.accepts("app/lib/util.js")).toBe(false);
  });

  it("refuses a glob that leaves the repo", () => {
    expect(planSearchGlob("../other/*.js").ok).toBe(false);
    expect(planSearchGlob("/etc/*.conf").ok).toBe(false);
  });
});

const backends: SearchBackend[] = ["grep", "builtin"];
if (has("rg")) backends.push("rg");

for (const backend of backends) {
  describe(`searchRepo via ${backend}`, () => {
    const run = (query: string, glob: string | undefined, cap = 100) =>
      searchRepo(root, query, glob, cap, [backend]);

    it("honours a path glob instead of answering No matches", async () => {
      const res = await run("needle", "app/**/*.js");
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.backend).toBe(backend);
      const paths = res.lines.map((l) => l.split(":")[0]).sort();
      expect(paths).toEqual(["app/lib/deep/inner.js", "app/lib/util.js", "app/main.js", "app/min.js"]);
    });

    it("a one-level path glob stays in that directory", async () => {
      const res = await run("needle", "app/*.js");
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.lines.map((l) => l.split(":")[0]).sort()).toEqual(["app/main.js", "app/min.js"]);
    });

    it("a path glob into a directory that does not exist is an error, not No matches", async () => {
      const res = await run("needle", "nope/**/*.js");
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error).toContain("nope");
    });

    it("with no glob, skips node_modules and the rest of the skip list", async () => {
      const res = await run("needle", undefined);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.lines.some((l) => l.startsWith("node_modules/"))).toBe(false);
      expect(res.lines.some((l) => l.startsWith("vendor/"))).toBe(false);
      expect(res.lines.some((l) => l.startsWith("src/other.js:1:"))).toBe(true);
    });

    it("a glob that names a skipped directory still searches it", async () => {
      const res = await run("needle", "vendor/**/*.js");
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.lines).toEqual(["vendor/lib/thing.js:1:needle vendored"]);
    });

    it("max_results caps the total, not the count per file, and says so", async () => {
      const res = await run("hit", "many/*.txt", 5);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.lines.length).toBe(5);
      expect(res.capped).toBe(true);
    });

    it("an uncapped result is not flagged as capped", async () => {
      const res = await run("needle", "src/*.js", 5);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.lines).toEqual(["src/other.js:1:needle other"]);
      expect(res.capped).toBe(false);
    });

    it("cuts a minified line down", async () => {
      const res = await run("needle", "app/min.js");
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.lines.length).toBe(1);
      expect(res.lines[0].length).toBeLessThan(400);
      expect(res.lines[0].startsWith("app/min.js:1:")).toBe(true);
    });
  });
}

describe("kernel_repos_search tool", () => {
  let db: InstanceType<typeof Database>;
  let service: RepoService;
  beforeAll(() => {
    db = new Database(":memory:");
    runMigrations(db as never, "repos", [...reposMigrations, ...repoAccessMigrations]);
    service = new RepoService(db as never);
    const res = service.create({ name: "acme", path: root });
    if (!res.ok) throw new Error(res.error);
  });
  afterAll(() => db.close());

  const tool = () => repoTools(service).find((t) => t.name === "kernel_repos_search")!;
  const text = (r: { content: Array<{ text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

  it("reports the cap in its output", async () => {
    const r = await tool().handler({ name: "acme", query: "hit", glob: "many/*.txt", max_results: 3 });
    expect(r.isError).toBeFalsy();
    const out = text(r);
    expect(out.match(/many\/f\d\.txt:\d+:hit line/g)?.length).toBe(3);
    expect(out).toContain("max_results");
  });

  it("a path glob into a missing directory is an explicit error", async () => {
    const r = await tool().handler({ name: "acme", query: "needle", glob: "nope/**/*.js" });
    expect(r.isError).toBe(true);
  });

  it("finds matches through a path glob", async () => {
    const r = await tool().handler({ name: "acme", query: "needle", glob: "app/**/*.js" });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("app/lib/deep/inner.js:1:");
  });
});
