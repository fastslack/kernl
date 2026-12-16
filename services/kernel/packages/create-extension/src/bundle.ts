/**
 * The `.kernl` format, as the kernel reads it.
 *
 * A `.kernl` is a gzipped tar of the extension directory, `extension.json` at
 * its root. `integrity.sha256` is a digest over every other file (path and
 * content hash, sorted) plus the manifest itself without `integrity`, keys
 * sorted. This file is a copy of that algorithm from the kernel's
 * `modules/extensions/bundle.ts`, because this package must not depend on the
 * kernel; tests/public-sdk-contract.test.ts checks both give the same digest.
 */

import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const MANIFEST_FILE = "extension.json";

/** Every file under `dir`, relative, POSIX slashes, sorted. */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (abs: string): Promise<void> => {
    for (const entry of await readdir(abs, { withFileTypes: true })) {
      const child = join(abs, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) out.push(relative(dir, child).split(sep).join("/"));
    }
  };
  await walk(dir);
  return out.sort();
}

/** JSON with object keys sorted at every depth, undefined values dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

const sha256Hex = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** The digest the kernel recomputes at install and compares with `integrity.sha256`. */
export async function computeBundleSha256(dir: string): Promise<string> {
  const digest = createHash("sha256");
  for (const rel of await listFiles(dir)) {
    if (rel === MANIFEST_FILE) continue;
    digest.update(`${rel}\0${sha256Hex(await readFile(join(dir, rel)))}\n`);
  }
  const { integrity: _dropped, ...rest } = JSON.parse(await readFile(join(dir, MANIFEST_FILE), "utf-8")) as Record<
    string,
    unknown
  >;
  digest.update(`${MANIFEST_FILE}\0${sha256Hex(canonicalJson(rest))}\n`);
  return digest.digest("hex");
}

/** `tar` on Windows lives in System32; everywhere else it is on PATH. */
function tarBinary(): string {
  if (process.platform !== "win32") return "tar";
  return join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
}

/**
 * Tar and gzip the contents of `dir` (no wrapper folder) into `outPath`.
 * Short POSIX flags only: GNU tar, bsdtar and busybox all read them.
 */
export async function tarDirectory(dir: string, outPath: string): Promise<number> {
  await execFileAsync(tarBinary(), ["-c", "-z", "-f", outPath, "-C", dir, "."], {
    timeout: 120_000,
    // Without this, macOS's tar adds an AppleDouble `._name` member per file,
    // which Linux extracts as real files and the integrity check then fails.
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  return (await stat(outPath)).size;
}
