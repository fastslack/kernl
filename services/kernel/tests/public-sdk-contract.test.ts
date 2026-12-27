/**
 * The public packages (packages/sdk, packages/create-extension) copy parts of
 * the kernel instead of importing them, because an author installs them
 * without the kernel. This file is where the copies are held to the
 * original: the types fit, the host slot and brands match, the digest is the
 * same, and an extension made with `lifekernl-ext init` + `pack` installs, loads
 * and runs in a real ExtensionService.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { generateKeyPairSync, webcrypto } from "node:crypto";
import { z } from "zod";

import * as pub from "../packages/sdk/src/index.js";
import { init } from "../packages/create-extension/src/init.js";
import { pack } from "../packages/create-extension/src/pack.js";
import { computeBundleSha256 as cliSha256 } from "../packages/create-extension/src/bundle.js";
import { canonicalPublisherPayload } from "../packages/create-extension/src/signing.js";

import { SDK_MAJOR, setHost, getHost, installedHost, type KernlHost } from "../src/sdk/host.js";
import { isHttpError } from "../src/sdk/http-error.js";
import { runMigrations as kernelRunMigrations } from "../src/sdk/migrations.js";
import type { KernelModule, ModuleContext, ToolDefinition } from "../src/core/types.js";
import { computeBundleSha256 as kernelSha256 } from "../src/modules/extensions/bundle.js";
import { communityNamingProblem } from "../src/modules/extensions/review-signature.js";
import { runMigrations as runCoreMigrations } from "../src/core/db/migrations.js";
import { extensionsMigrations } from "../src/modules/extensions/migrations.js";
import { ExtensionService } from "../src/modules/extensions/service.js";
import { registerExtensionsRoutes } from "../src/modules/extensions/api-routes.js";
import type { InstallerDeps } from "../src/modules/extensions/installer.js";

// ── types: checked by `tsc --noEmit` (bun run lint), not at runtime ─────
// A public module and tool must be what the kernel loads, and the context the
// kernel passes must satisfy the public one.
const _module: KernelModule = pub.defineModule({ name: "x" });
const _tool: ToolDefinition = pub.defineTool({ name: "x_t", description: "d", input: z.object({}), run: () => "ok" });
const _ctx: pub.ModuleContext = {} as ModuleContext;
void _module; void _tool; void _ctx;

const KERNEL_ROOT = resolve(import.meta.dir, "..");
// Under the kernel root, so an installed backend resolves `zod` from the
// kernel's node_modules the way it does inside a real install.
let work: string;

beforeAll(async () => {
  work = join(KERNEL_ROOT, `.tmp-sdk-contract-${process.pid}`);
  await mkdir(work, { recursive: true });
});
afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

describe("@lifekernl/sdk against the kernel's SDK", () => {
  // The test preload installs a host; put it back for the files after this one.
  const previous = installedHost();
  afterEach(() => setHost(previous));

  it("speaks the same SDK major", () => {
    expect(pub.SDK_MAJOR).toBe(SDK_MAJOR);
  });

  it("logs through the host the kernel installs", () => {
    const seen: string[] = [];
    const host = {
      ...getHost(),
      log: { debug() {}, info: (m: string) => seen.push(m), warn() {}, error() {} },
    } as KernlHost;
    setHost(host);
    pub.log.info("from a community extension");
    expect(seen).toEqual(["from a community extension"]);
  });

  it("refuses a host of another major", () => {
    setHost({ ...getHost(), sdk: SDK_MAJOR + 1 } as KernlHost);
    expect(() => pub.log.info("x")).toThrow(pub.KernlHostVersionError);
  });

  it("throws an HttpError the kernel recognises", () => {
    expect(isHttpError(new pub.HttpError(404, "gone"))).toBe(true);
  });

  it("shares the migrations table: what one side applied the other skips", () => {
    const db = new Database(":memory:");
    const migrations = [{ version: 1, sql: "CREATE TABLE acme_t (id INTEGER)" }];
    pub.runMigrations(db, "acme-notes", migrations);
    expect(() => kernelRunMigrations(db, "acme-notes", migrations)).not.toThrow();
    const rows = db.prepare("SELECT module, version FROM _migrations").all();
    expect(rows).toEqual([{ module: "acme-notes", version: 1 }]);
    db.close();
  });

  it("validates tool arguments and turns throws into error results", async () => {
    const tool = pub.defineTool({
      name: "acme_echo",
      description: "echo",
      input: z.object({ n: z.number() }),
      run: ({ n }) => {
        if (n < 0) throw new Error("negative");
        return pub.json({ n });
      },
    });
    expect((await tool.handler({ n: 2 })).structuredContent).toEqual({ n: 2 });
    expect(await tool.handler({ n: "x" })).toMatchObject({ isError: true });
    expect((await tool.handler({ n: -1 })).content[0]!.text).toBe("negative");
  });
});

describe("lifekernl-ext pack against the kernel", () => {
  const publisher = "acme";
  let projectDir: string;
  let keyPath: string;
  let publicPem: string;

  beforeAll(async () => {
    projectDir = await init({ name: "notes", publisher, parent: work });
    // What `bun install` gives a real project: the SDK it builds against.
    await mkdir(join(projectDir, "node_modules", "@lifekernl"), { recursive: true });
    await symlink(join(KERNEL_ROOT, "packages", "sdk"), join(projectDir, "node_modules", "@lifekernl", "sdk"), "dir");

    const pair = generateKeyPairSync("ed25519");
    keyPath = join(work, "acme.key");
    await writeFile(keyPath, pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    publicPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  });

  it("computes the digest the kernel computes", async () => {
    const dir = join(work, "digest");
    await mkdir(join(dir, "backend", "deep"), { recursive: true });
    await writeFile(join(dir, "extension.json"), JSON.stringify({ b: 1, a: { d: [1, 2], c: null }, integrity: { sha256: "x" } }));
    await writeFile(join(dir, "backend", "entry.js"), "export default 1;\n");
    await writeFile(join(dir, "backend", "deep", "ä file.txt"), "ünïcode");
    expect(await cliSha256(dir)).toBe(await kernelSha256(dir));
  });

  it("names the scaffold by the community rules the kernel enforces", async () => {
    const m = JSON.parse(await readFile(join(projectDir, "extension.json"), "utf-8"));
    expect(communityNamingProblem(m, publisher)).toBeNull();
  });

  it("signs the payload the store verifies", async () => {
    const r = await pack({ dir: projectDir, outDir: join(work, "dist-signed"), keyPath });
    const sig = r.manifest.integrity!.publisher_signature!;
    // The store verifies with Web Crypto (issuer/src/market/signatures.ts).
    const der = Buffer.from(publicPem.replace(/-----[^-]+-----|\s/g, ""), "base64");
    const key = await webcrypto.subtle.importKey("spki", der, { name: "Ed25519" }, false, ["verify"]);
    const payload = canonicalPublisherPayload({ publisher, slug: r.manifest.slug, version: r.manifest.version, sha256: r.sha256 });
    expect(payload).toBe(`{"publisher":"acme","sha256":"${r.sha256}","slug":"acme-notes","v":1,"version":"0.1.0"}`);
    expect(await webcrypto.subtle.verify({ name: "Ed25519" }, key, Buffer.from(sig, "base64"), new TextEncoder().encode(payload))).toBe(true);
  });

  it("installs as unverified, loads, and its tools run against the kernel's database", async () => {
    const r = await pack({ dir: projectDir, outDir: join(work, "dist"), keyPath });
    const db = new Database(":memory:");
    runCoreMigrations(db, "extensions", extensionsMigrations);
    const service = newService(db, join(work, "installed"));

    const row = await service.installFromBundle(r.bundlePath, { type: "file", filename: r.bundlePath });
    expect(row.slug).toBe("acme-notes");
    expect(row.trust).toBe("unverified");

    const entry = join(row.install_path, "backend", "entry.js");
    const mod = (await import(entry)) as { default: () => KernelModule };
    const instance = mod.default();
    await instance.initialize({ sqlite: db } as unknown as ModuleContext);
    const [add, list] = instance.getTools();
    expect(add!.name).toBe("acme_notes_add");
    expect(await add!.handler({ text: "hello" })).toMatchObject({ content: [{ text: "Saved." }] });
    const listed = await list!.handler({});
    expect((listed.structuredContent as { items: Array<{ text: string }> }).items.map((n) => n.text)).toEqual(["hello"]);
    expect(await add!.handler({ text: "" })).toMatchObject({ isError: true });
    await instance.shutdown();
    db.close();
  });

  it("keeps the bundle to what ships: no sources, no node_modules", async () => {
    await writeFile(join(projectDir, ".env"), "SECRET=1\n");
    const r = await pack({ dir: projectDir, outDir: join(work, "dist-contents"), sign: false });
    const proc = Bun.spawnSync(["tar", "-t", "-z", "-f", r.bundlePath]);
    const members = proc.stdout.toString().split("\n").map((l) => l.replace(/^\.\//, "")).filter((l) => l && !l.endsWith("/"));
    expect(members.sort()).toEqual(["README.md", "backend/entry.js", "extension.json"]);
  });

  it("upgrades through the upload route `lifekernl-ext dev` uses", async () => {
    const db = new Database(":memory:");
    runCoreMigrations(db, "extensions", extensionsMigrations);
    const service = newService(db, join(work, "installed-route"));
    const upload = captureUploadRoute(service);

    const v1 = await pack({ dir: projectDir, outDir: join(work, "dist-route"), sign: false });
    const first = await upload({ filename: "a.kernl", base64: (await readFile(v1.bundlePath)).toString("base64") });
    expect(first).toMatchObject({ status: 200, body: { success: true } });

    const again = await upload({ filename: "a.kernl", base64: (await readFile(v1.bundlePath)).toString("base64") });
    expect(again.status).toBe(500); // installing twice is refused…
    const updated = await upload({ filename: "a.kernl", base64: (await readFile(v1.bundlePath)).toString("base64"), update: true, force: true });
    expect(updated).toMatchObject({ status: 200, body: { success: true, from: "0.1.0", to: "0.1.0" } }); // …updating is not
    db.close();
  });
});

function newService(db: Database, extensionsDir: string): ExtensionService {
  const deps: InstallerDeps = {
    db,
    skillRegistry: null,
    agentsFacade: null,
    notificationRegistry: null,
    themeSubsystem: null,
    sandboxDriverRegistry: null,
    llmProviderRegistry: null,
  };
  return new ExtensionService(db, { extensionsDir, installerDeps: deps });
}

/** POST /api/extensions/upload from registerExtensionsRoutes, callable with a body. */
function captureUploadRoute(service: ExtensionService) {
  let handler: ((req: unknown, res: unknown) => Promise<void>) | null = null;
  let pending: Record<string, unknown> = {};
  let answer: { status: number; body: any } = { status: 0, body: null };
  const server = {
    route() {},
    get() {},
    post(path: string, h: typeof handler) {
      if (path === "/api/extensions/upload") handler = h;
    },
    async parseBody() {
      return pending;
    },
    json(_res: unknown, status: number, body: unknown) {
      answer = { status, body };
    },
  };
  registerExtensionsRoutes(server as never, service);
  return async (body: Record<string, unknown>) => {
    pending = body;
    await handler!({}, {});
    return answer;
  };
}
