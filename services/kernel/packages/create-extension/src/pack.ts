/**
 * `lifekernl-ext pack`: build the backend, stage what ships, stamp the digest,
 * sign it, and write `dist/<slug>-<version>.kernl`.
 *
 * Only what an install needs goes in: the manifest, the built backend,
 * `assets/`, the logo, and README / LICENSE / CHANGELOG.
 * Sources, `node_modules`, `.env` and the like never reach the bundle.
 */

import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { computeBundleSha256, MANIFEST_FILE, tarDirectory } from "./bundle.js";
import { manifestProblems, type Manifest } from "./manifest.js";
import { keyPaths, signPublisherPayload } from "./signing.js";

/** Imports the kernel resolves for the extension instead of the bundle carrying them. */
export const BACKEND_EXTERNALS = ["zod"];

const BACKEND_SOURCES = ["_module/index.ts", "_module/index.js"];
const DOC_FILE_RE = /^(readme|license|licence|changelog|notice)(\.[a-z]+)?$/i;

export interface PackOptions {
  /** The extension project directory. */
  dir: string;
  /** Where the `.kernl` goes. Default `<dir>/dist`. */
  outDir?: string;
  /** Sign with the publisher key. Default true; `dev` packs unsigned. */
  sign?: boolean;
  /** Private key path. Default `~/.config/lifekernl/publisher/<publisher>.key`. */
  keyPath?: string;
}

export interface PackResult {
  bundlePath: string;
  sha256: string;
  sizeBytes: number;
  manifest: Manifest;
  signed: boolean;
}

export class PackError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(problems.length ? `${message}:\n  - ${problems.join("\n  - ")}` : message);
    this.name = "PackError";
  }
}

export async function readProjectManifest(dir: string): Promise<Manifest> {
  const path = join(dir, MANIFEST_FILE);
  if (!existsSync(path)) throw new PackError(`no ${MANIFEST_FILE} in ${dir}`);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf-8"));
  } catch (e) {
    throw new PackError(`${MANIFEST_FILE} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const problems = manifestProblems(raw);
  if (problems.length) throw new PackError(`${MANIFEST_FILE} has problems`, problems);
  return raw as Manifest;
}

/** Bundle `entry` and its imports into one ESM file the kernel's bun can load. */
export async function buildBackend(entry: string, outfile: string): Promise<void> {
  if (typeof Bun === "undefined") throw new PackError("building the backend needs bun — run lifekernl-ext with bun (https://bun.sh)");
  const result = await Bun.build({ entrypoints: [entry], target: "bun", format: "esm", external: BACKEND_EXTERNALS });
  if (!result.success || result.outputs.length === 0) {
    throw new PackError("the backend did not build", result.logs.map((l) => String(l.message ?? l)));
  }
  await Bun.write(outfile, result.outputs[0]!);
}

async function copyShippedFiles(src: string, stage: string, manifest: Manifest): Promise<void> {
  for (const name of await readdir(src)) {
    if (DOC_FILE_RE.test(name)) await cp(join(src, name), join(stage, name));
  }
  if (existsSync(join(src, "assets"))) await cp(join(src, "assets"), join(stage, "assets"), { recursive: true });
  const logo = typeof manifest.logo === "string" ? manifest.logo : null;
  if (logo && !logo.startsWith("/") && !/^https?:/i.test(logo) && existsSync(join(src, logo))) {
    await mkdir(join(stage, logo, ".."), { recursive: true });
    await cp(join(src, logo), join(stage, logo));
  }
}

export async function pack(opts: PackOptions): Promise<PackResult> {
  const dir = resolve(opts.dir);
  const manifest = await readProjectManifest(dir);
  const sign = opts.sign ?? true;
  const keyPath = opts.keyPath ?? keyPaths(manifest.publisher!).privateKey;
  if (sign && !existsSync(keyPath)) {
    throw new PackError(`no signing key at ${keyPath} — run \`lifekernl-ext keygen ${manifest.publisher}\` and register the public key in the developer portal`);
  }

  const stage = await mkdtemp(join(tmpdir(), "kernl-pack-"));
  try {
    await copyShippedFiles(dir, stage, manifest);

    const source = BACKEND_SOURCES.map((s) => join(dir, s)).find((p) => existsSync(p));
    if (source) {
      await mkdir(join(stage, "backend"), { recursive: true });
      await buildBackend(source, join(stage, "backend", "entry.js"));
      manifest.backend = { ...(manifest.backend ?? {}), entry: "backend/entry.js" };
      if (manifest.sdk === undefined) manifest.sdk = 1;
    } else if (manifest.backend) {
      // A backend built some other way: ship it as it is.
      const entry = join(dir, manifest.backend.entry);
      if (!existsSync(entry)) throw new PackError(`backend.entry ${manifest.backend.entry} does not exist and there is no _module/index.ts to build it from`);
      await cp(join(dir, "backend"), join(stage, "backend"), { recursive: true });
    }

    const { integrity: _old, ...unsigned } = manifest;
    await writeFile(join(stage, MANIFEST_FILE), JSON.stringify(unsigned, null, 2));
    const sha256 = await computeBundleSha256(stage);
    const integrity: NonNullable<Manifest["integrity"]> = { sha256 };
    if (sign) {
      integrity.publisher_signature = await signPublisherPayload(
        { publisher: manifest.publisher!, slug: manifest.slug, version: manifest.version, sha256 },
        keyPath,
      );
    }
    const stamped: Manifest = { ...unsigned, integrity };
    await writeFile(join(stage, MANIFEST_FILE), JSON.stringify(stamped, null, 2));

    const outDir = resolve(opts.outDir ?? join(dir, "dist"));
    await mkdir(outDir, { recursive: true });
    const bundlePath = join(outDir, `${manifest.slug}-${manifest.version}.kernl`);
    const sizeBytes = await tarDirectory(stage, bundlePath);
    return { bundlePath, sha256, sizeBytes, manifest: stamped, signed: sign };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
