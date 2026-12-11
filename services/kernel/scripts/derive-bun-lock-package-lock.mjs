#!/usr/bin/env node
// Derive a package-lock.json (lockfileVersion 3) equivalent from bun.lock.
//
// Read-only transformation: bun.lock is never modified and nothing is
// installed. The output exists so tools that only understand npm lockfiles
// (e.g. OSV-Scanner, used by the CVE watch scanner) can audit the dependency
// tree that the Docker image installs with `bun install --frozen-lockfile`.
//
// Usage (from services/kernel):
//   node scripts/derive-bun-lock-package-lock.mjs [--check] [bun.lock] [out.json]
// Defaults: bun.lock -> bun.lock.package-lock.json (next to the input).
// Deterministic: same bun.lock + package.json always yield byte-identical output.
//
// The output records the sha256 of the bun.lock and package.json it was derived
// from (`derivedFrom`), so the file itself says which sources it matches.
// --check regenerates in memory and compares byte for byte against the
// committed output without writing anything: exit 0 when identical, exit 1
// (with a diff) when the committed copy is missing or stale. CI runs it so the
// derived file can never silently fall behind bun.lock.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_REGISTRY = "https://registry.npmjs.org/";
const DEP_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies", "optionalPeers"];

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const check = args.includes("--check");
const positional = args.filter((a) => a !== "--check");
const input = resolve(positional[0] ?? join(here, "..", "bun.lock"));
const output = resolve(positional[1] ?? `${input}.package-lock.json`);
const manifest = join(dirname(input), "package.json");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** bun.lock is JSON with trailing commas: drop commas that precede } or ]. */
function parseBunLock(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    if (c === ",") {
      let j = i + 1;
      while (/\s/.test(text[j] ?? "")) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += c;
  }
  return JSON.parse(out);
}

/** "a/@s/b/c" -> ["a", "@s/b", "c"]: a bun.lock key is a path of package names. */
function splitKey(key) {
  const parts = key.split("/");
  const names = [];
  for (let i = 0; i < parts.length; i++) {
    names.push(parts[i].startsWith("@") ? `${parts[i]}/${parts[++i]}` : parts[i]);
  }
  return names;
}

/** "@scope/name@1.2.3" -> { name: "@scope/name", version: "1.2.3" } */
function splitIdent(ident) {
  const at = ident.lastIndexOf("@");
  if (at <= 0) return null;
  return { name: ident.slice(0, at), version: ident.slice(at + 1) };
}

function tarballUrl(registry, name, version) {
  const base = registry.endsWith("/") ? registry : `${registry}/`;
  const file = name.startsWith("@") ? name.split("/")[1] : name;
  return `${base}${name}/-/${file}-${version}.tgz`;
}

function sortObject(obj) {
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
}

const lockBytes = readFileSync(input);
const lock = parseBunLock(lockBytes.toString("utf8"));
if (lock.lockfileVersion !== 1) {
  throw new Error(`unsupported bun.lock lockfileVersion ${lock.lockfileVersion} (expected 1)`);
}

const rootWs = lock.workspaces?.[""] ?? {};
const packages = {
  "": {
    name: rootWs.name,
    ...Object.fromEntries(
      ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
        .filter((f) => rootWs[f])
        .map((f) => [f, sortObject(rootWs[f])]),
    ),
  },
};
const unmapped = [];

for (const key of Object.keys(lock.packages ?? {}).sort()) {
  const entry = lock.packages[key];
  const [ident, registry, meta, integrity] = Array.isArray(entry) ? entry : [];
  const parsed = typeof ident === "string" ? splitIdent(ident) : null;
  // Only plain registry packages have the [ident, registry, meta, integrity] shape;
  // workspace/git/file/tarball entries would need other handling: report, don't guess.
  if (!parsed || /^(workspace|github|git\+|file|link|https?):/.test(parsed.version)) {
    unmapped.push({ key, reason: `not a registry package entry: ${JSON.stringify(ident)}` });
    continue;
  }
  const names = splitKey(key);
  const path = names.map((n) => `node_modules/${n}`).join("/");
  const pkg = {};
  if (parsed.name !== names.at(-1)) pkg.name = parsed.name; // npm alias
  pkg.version = parsed.version;
  pkg.resolved = tarballUrl(registry || DEFAULT_REGISTRY, parsed.name, parsed.version);
  if (typeof integrity === "string" && integrity) pkg.integrity = integrity;
  for (const f of DEP_FIELDS) {
    if (meta?.[f] && Object.keys(meta[f]).length) {
      pkg[f] = Array.isArray(meta[f]) ? [...meta[f]].sort() : sortObject(meta[f]);
    }
  }
  packages[path] = pkg;
}

// --- H1: mark dev-only packages (npm semantics) ---------------------------
/** Resolve `dep` as required from install path `fromNames` (node resolution). */
function resolveDep(fromNames, dep) {
  for (let i = fromNames.length; i >= 0; i--) {
    const p = [...fromNames.slice(0, i), dep].map((n) => `node_modules/${n}`).join("/");
    if (packages[p]) return p;
  }
  return null;
}
function namesOf(path) {
  return path ? path.split("node_modules/").filter(Boolean).map((s) => s.replace(/\/$/, "")) : [];
}
function edges(pkg) {
  const out = new Set();
  for (const f of DEP_FIELDS) {
    const v = pkg?.[f];
    if (!v) continue;
    for (const n of Array.isArray(v) ? v : Object.keys(v)) out.add(n);
  }
  return out;
}
function reach(rootPath, rootDeps) {
  const seen = new Set();
  const stack = [];
  for (const d of rootDeps) {
    const p = resolveDep([], d);
    if (p) stack.push(p);
  }
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    const from = namesOf(p);
    for (const d of edges(packages[p])) {
      const r = resolveDep(from, d);
      if (r && !seen.has(r)) stack.push(r);
    }
  }
  return seen;
}
const prodRoots = ["dependencies", "optionalDependencies", "peerDependencies"]
  .flatMap((f) => Object.keys(rootWs[f] ?? {}));
const devRoots = Object.keys(rootWs.devDependencies ?? {});
const prodSet = reach("", prodRoots);
const devSet = reach("", devRoots);
let devOnly = 0, shared = 0, orphans = 0;
for (const p of Object.keys(packages)) {
  if (!p) continue;
  // Analista CVE contract: EVERY entry carries an explicit boolean `dev`.
  // Reachable from prod (incl. shared prod+dev) => dev:false.
  if (prodSet.has(p)) { packages[p].dev = false; if (devSet.has(p)) shared++; continue; }
  if (devSet.has(p)) { packages[p].dev = true; devOnly++; continue; }
  packages[p].dev = false; orphans++; // conservative: scanner treats as prod
}
console.log(`dev-only ${devOnly}, prod ${prodSet.size}, shared ${shared}, orphans ${orphans}`);
// --------------------------------------------------------------------------

const result = {
  name: rootWs.name,
  lockfileVersion: 3,
  requires: true,
  derivedFrom: {
    [basename(input)]: `sha256:${sha256(lockBytes)}`,
    ...(existsSync(manifest) ? { "package.json": `sha256:${sha256(readFileSync(manifest))}` } : {}),
  },
  packages,
};
const text = `${JSON.stringify(result, null, 2)}\n`;
const count = Object.keys(packages).length - 1;

if (check) {
  const current = existsSync(output) ? readFileSync(output) : null;
  if (current && current.equals(Buffer.from(text))) {
    console.log(`up to date: ${output} (${count} packages)`);
  } else {
    console.error(current ? `STALE: ${output} does not match ${input}` : `MISSING: ${output}`);
    const tmp = mkdtempSync(join(tmpdir(), "derive-bun-lock-"));
    const fresh = join(tmp, basename(output));
    writeFileSync(fresh, text);
    const diff = spawnSync("diff", ["-u", current ? output : "/dev/null", fresh], { encoding: "utf8" });
    const lines = (diff.stdout || "").split("\n");
    console.error(lines.slice(0, 200).join("\n"));
    if (lines.length > 200) console.error(`... (${lines.length - 200} more diff lines)`);
    rmSync(tmp, { recursive: true, force: true });
    console.error(`regenerate: node ${process.argv[1]} ${positional.join(" ")}`.trimEnd());
    process.exitCode = 1;
  }
} else {
  writeFileSync(output, text);
  console.log(`derived ${count} packages -> ${output}`);
}
if (unmapped.length) {
  console.error(`unmapped ${unmapped.length} entries:`);
  for (const u of unmapped) console.error(`  ${u.key}: ${u.reason}`);
  process.exitCode ||= 2;
}
