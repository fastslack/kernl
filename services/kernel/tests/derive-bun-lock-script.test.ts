/**
 * scripts/derive-bun-lock-package-lock.mjs — npm-lockfile view of bun.lock
 * for the CVE scanner.
 *
 * The derived file is committed and the scanner reads it, so a copy that
 * falls behind bun.lock silently audits an old dependency tree. The output
 * records which bun.lock/package.json it came from, and `--check` fails
 * (without writing) when the committed copy is missing or stale. CI runs it.
 */

import { describe, it, expect, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const SCRIPT = resolve(import.meta.dir, "../scripts/derive-bun-lock-package-lock.mjs");

const scratch: string[] = [];
afterEach(() => {
  while (scratch.length > 0) rmSync(scratch.pop()!, { recursive: true, force: true });
});

function bunLock(version: string): string {
  return `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "demo",
      "dependencies": {
        "left-pad": "^1.0.0",
      },
    },
  },
  "packages": {
    "left-pad": ["left-pad@${version}", "", {}, "sha512-test"],
  },
}
`;
}

function fixture(version = "1.3.0") {
  const dir = mkdtempSync(join(tmpdir(), "derive-bun-lock-test-"));
  scratch.push(dir);
  writeFileSync(join(dir, "bun.lock"), bunLock(version));
  writeFileSync(join(dir, "package.json"), `{"name":"demo","dependencies":{"left-pad":"^1.0.0"}}\n`);
  return { dir, lock: join(dir, "bun.lock"), out: join(dir, "bun.lock.package-lock.json") };
}

function run(...args: string[]) {
  return spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
}

const sha = (p: string) => `sha256:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;

describe("derive-bun-lock-package-lock", () => {
  it("records the sha256 of the bun.lock and package.json it was derived from", () => {
    const f = fixture();
    expect(run(f.lock).status).toBe(0);
    const out = JSON.parse(readFileSync(f.out, "utf8"));
    expect(out.derivedFrom).toEqual({ "bun.lock": sha(f.lock), "package.json": sha(join(f.dir, "package.json")) });
    expect(out.packages["node_modules/left-pad"].version).toBe("1.3.0");
  });

  it("--check passes on a fresh copy and changes nothing", () => {
    const f = fixture();
    run(f.lock);
    const before = readFileSync(f.out);
    const res = run("--check", f.lock);
    expect(res.status).toBe(0);
    expect(readFileSync(f.out).equals(before)).toBe(true);
  });

  it("--check fails with a diff when bun.lock changed after deriving", () => {
    const f = fixture("1.3.0");
    run(f.lock);
    const stale = readFileSync(f.out);
    writeFileSync(f.lock, bunLock("1.3.1"));
    const res = run("--check", f.lock);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("STALE");
    expect(res.stderr).toContain('+      "version": "1.3.1"');
    expect(readFileSync(f.out).equals(stale)).toBe(true); // --check never writes
  });

  it("--check fails when only package.json changed", () => {
    const f = fixture();
    run(f.lock);
    writeFileSync(join(f.dir, "package.json"), `{"name":"demo","dependencies":{"left-pad":"^1.3.0"}}\n`);
    expect(run("--check", f.lock).status).toBe(1);
  });

  it("--check fails when the derived file is missing, without creating it", () => {
    const f = fixture();
    const res = run("--check", f.lock);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("MISSING");
    expect(existsSync(f.out)).toBe(false);
  });
it("marks every entry with an explicit boolean dev: prod/shared/peer/orphan false, dev-only true", () => {
    const dir = mkdtempSync(join(tmpdir(), "derive-bun-lock-test-"));
    scratch.push(dir);
    const lock = join(dir, "bun.lock");
    writeFileSync(lock, `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "demo",
      "dependencies": { "app": "^1.0.0" },
      "devDependencies": { "tool": "^1.0.0" },
    },
  },
  "packages": {
    "app": ["app@1.0.0", "", { "dependencies": { "shared": "^1.0.0" }, "peerDependencies": { "peer": "^1.0.0" } }, "sha512-a"],
    "orphan": ["orphan@1.0.0", "", {}, "sha512-o"],
    "peer": ["peer@1.0.0", "", {}, "sha512-p"],
    "shared": ["shared@1.0.0", "", {}, "sha512-s"],
    "tool": ["tool@1.0.0", "", { "dependencies": { "shared": "^1.0.0", "devonly": "^1.0.0" } }, "sha512-t"],
    "devonly": ["devonly@1.0.0", "", {}, "sha512-d"],
    "tool/shared": ["shared@2.0.0", "", {}, "sha512-s2"],
  },
}
`);
    const res = run(lock);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("dev-only 3, prod 3, shared 0, orphans 1");
    const pkgs = JSON.parse(readFileSync(join(dir, "bun.lock.package-lock.json"), "utf8")).packages;
    const dev = Object.fromEntries(Object.entries(pkgs).filter(([k]) => k).map(([k, v]: [string, any]) => [k, v.dev]));
    expect(dev).toEqual({
      "node_modules/app": false,
      "node_modules/peer": false, // peers count as prod
      "node_modules/shared": false,
      "node_modules/orphan": false, // unreachable: conservative, still scanned
      "node_modules/tool": true,
      "node_modules/devonly": true,
      "node_modules/tool/node_modules/shared": true, // nested copy only the dev tool resolves
    });
  });

  it("a package reachable from both prod and dev roots is dev:false", () => {
    const dir = mkdtempSync(join(tmpdir(), "derive-bun-lock-test-"));
    scratch.push(dir);
    const lock = join(dir, "bun.lock");
    writeFileSync(lock, `{
  "lockfileVersion": 1,
  "workspaces": { "": { "name": "demo", "dependencies": { "a": "1" }, "devDependencies": { "b": "1" } } },
  "packages": {
    "a": ["a@1.0.0", "", { "dependencies": { "c": "1" } }, "sha512-a"],
    "b": ["b@1.0.0", "", { "dependencies": { "c": "1" } }, "sha512-b"],
    "c": ["c@1.0.0", "", {}, "sha512-c"],
  },
}
`);
    const res = run(lock);
    expect(res.stdout).toContain("dev-only 1, prod 2, shared 1, orphans 0");
    const pkgs = JSON.parse(readFileSync(join(dir, "bun.lock.package-lock.json"), "utf8")).packages;
    expect(pkgs["node_modules/c"].dev).toBe(false);
    expect(pkgs["node_modules/b"].dev).toBe(true);
  });
});

