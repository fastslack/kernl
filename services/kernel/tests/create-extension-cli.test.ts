import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manifestProblems, handleProblem } from "../packages/create-extension/src/manifest.js";
import { parseArgs, main } from "../packages/create-extension/src/cli.js";
import { initProblem, scaffoldFiles } from "../packages/create-extension/src/init.js";
import { generatePublisherKey, signPublisherPayload, verifyPublisherSignature } from "../packages/create-extension/src/signing.js";
import { installIntoKernel, submitVersion, uploadVersion } from "../packages/create-extension/src/remote.js";

const good = {
  $schema: "kernl://extension/v1",
  id: "community.acme.notes",
  slug: "acme-notes",
  name: "Notes",
  version: "0.1.0",
  type: "module",
  description: "d",
  author: "Acme",
  license: "MIT",
  category: "productivity",
  publisher: "acme",
  sdk: 1,
  backend: { entry: "backend/entry.js" },
};

describe("manifestProblems", () => {
  it("accepts the scaffold's manifest", () => {
    const m = JSON.parse(scaffoldFiles({ name: "notes", publisher: "acme" })["extension.json"]!);
    expect(manifestProblems(m)).toEqual([]);
    expect(manifestProblems(good)).toEqual([]);
  });

  it("holds the store's naming rules", () => {
    expect(manifestProblems({ ...good, slug: "notes" })).toContain(`slug "notes" must start with "acme-"`);
    expect(manifestProblems({ ...good, id: "com.acme.notes" })).toContain(`id "com.acme.notes" must be "community.acme.notes"`);
    expect(manifestProblems({ ...good, publisher: undefined })[0]).toMatch(/publisher is required/);
  });

  it("refuses what the store would refuse", () => {
    expect(manifestProblems({ ...good, pricing: { model: "one_time" } })[0]).toMatch(/only free extensions/);
    expect(manifestProblems({ ...good, permissions: ["network", "root"] })).toEqual([`unknown permission "root"`]);
    expect(manifestProblems({ ...good, sdk: 2 })).toEqual(["sdk must be 1 for an extension with a backend"]);
    expect(manifestProblems({ ...good, integrity: { sha256: "a", signature: "x" } })[0]).toMatch(/vendor's signature/);
    expect(manifestProblems({ ...good, version: "1.0" })).toEqual([`version "1.0" is not semver`]);
    expect(manifestProblems({ ...good, frontend: { pages: [] } })[0]).toMatch(/frontend pages are not accepted/);
  });

  it("knows reserved handles", () => {
    expect(handleProblem("kernlfan")).toMatch(/reserved/);
    expect(handleProblem("store")).toMatch(/reserved/);
    expect(handleProblem("ab")).toMatch(/not a valid handle/);
    expect(handleProblem("acme")).toBeNull();
  });
});

describe("init", () => {
  it("refuses a bad name or handle before writing anything", () => {
    expect(initProblem({ name: "Notes", publisher: "acme" })).toMatch(/lowercase/);
    expect(initProblem({ name: "notes", publisher: "admin" })).toMatch(/reserved/);
    expect(initProblem({ name: "notes", publisher: "acme" })).toBeNull();
  });
});

describe("parseArgs", () => {
  it("reads flags, values, --no-x and positionals", () => {
    expect(parseArgs(["dir", "--out", "o", "--no-submit", "--force", "--key=k"])).toEqual({
      positional: ["dir"],
      flags: { out: "o", submit: false, force: true, key: "k" },
    });
  });
});

describe("keys and signatures", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kernl-ext-keys-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes a private key only its owner can read, and will not overwrite it", async () => {
    const k = await generatePublisherKey("acme", { dir });
    if (process.platform !== "win32") expect((await stat(k.privateKey)).mode & 0o777).toBe(0o600);
    expect(k.publicPem).toContain("BEGIN PUBLIC KEY");
    await expect(generatePublisherKey("acme", { dir })).rejects.toThrow(/already exists/);
    await generatePublisherKey("acme", { dir, force: true });
  });

  it("signs a payload that verifies, and only that payload", async () => {
    const k = await generatePublisherKey("acme", { dir });
    const payload = { publisher: "acme", slug: "acme-notes", version: "0.1.0", sha256: "a".repeat(64) };
    const sig = await signPublisherPayload(payload, k.privateKey);
    expect(verifyPublisherSignature(payload, sig, k.publicPem)).toBe(true);
    expect(verifyPublisherSignature({ ...payload, version: "0.1.1" }, sig, k.publicPem)).toBe(false);
  });
});

type Call = { url: string; init?: RequestInit };
function fakeFetch(answers: Array<[number, unknown]>) {
  const calls: Call[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const [status, body] = answers.shift() ?? [500, { error: "unexpected call" }];
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return { f, calls };
}

describe("talking to the store and the kernel", () => {
  let dir: string;
  let bundle: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kernl-ext-remote-"));
    bundle = join(dir, "acme-notes-0.1.0.kernl");
    await writeFile(bundle, "bundle-bytes");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("uploads the raw bundle with the personal token and reads the checks", async () => {
    const { f, calls } = fakeFetch([[201, { version: { id: "v1", status: "uploaded" }, checks: { failures: [], scan: [{ kind: "network", file: "backend/entry.js" }] } }]]);
    const r = await uploadVersion({ storeUrl: "https://store.test/", token: "kpt_x", bundlePath: bundle, fetchImpl: f });
    expect(calls[0]!.url).toBe("https://store.test/dev/api/versions");
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer kpt_x");
    expect(new TextDecoder().decode(calls[0]!.init!.body as ArrayBuffer)).toBe("bundle-bytes");
    expect(r).toMatchObject({ ok: true, versionId: "v1", scan: [{ kind: "network" }] });
  });

  it("reports the checks that failed", async () => {
    const { f } = fakeFetch([[422, { error: "the bundle did not pass the checks", checks: { failures: [{ check: "naming", message: "bad" }] } }]]);
    const r = await uploadVersion({ storeUrl: "https://store.test", token: "t", bundlePath: bundle, fetchImpl: f });
    expect(r).toMatchObject({ ok: false, status: 422, failures: [{ check: "naming" }] });
  });

  it("submits to review", async () => {
    const { f, calls } = fakeFetch([[200, { id: "v1", status: "in_review" }]]);
    expect(await submitVersion({ storeUrl: "https://store.test", token: "t", versionId: "v1", fetchImpl: f })).toEqual({ ok: true, status: "in_review" });
    expect(calls[0]!.url).toBe("https://store.test/dev/api/versions/v1/submit");
  });

  it("installs into a kernel that does not have it", async () => {
    const { f, calls } = fakeFetch([[404, { error: "Extension not found" }], [200, { success: true, item: {} }]]);
    const r = await installIntoKernel({ kernelUrl: "http://k.test", bundlePath: bundle, slug: "acme-notes", fetchImpl: f });
    expect(r.action).toBe("installed");
    const sent = JSON.parse(calls[1]!.init!.body as string);
    expect(sent.update).toBeUndefined();
    expect(Buffer.from(sent.base64, "base64").toString()).toBe("bundle-bytes");
  });

  it("updates in place when the kernel already has it, sending its token", async () => {
    const { f, calls } = fakeFetch([[200, { item: {} }], [200, { success: true, from: "0.1.0", to: "0.1.0" }]]);
    const r = await installIntoKernel({ kernelUrl: "http://k.test", token: "tok", bundlePath: bundle, slug: "acme-notes", fetchImpl: f });
    expect(r).toEqual({ action: "updated", from: "0.1.0", to: "0.1.0" });
    expect(JSON.parse(calls[1]!.init!.body as string)).toMatchObject({ update: true, force: true });
    expect((calls[1]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("says what to set when the kernel wants a token", async () => {
    const { f } = fakeFetch([[401, { error: "unauthorized" }]]);
    await expect(installIntoKernel({ kernelUrl: "http://k.test", bundlePath: bundle, slug: "acme-notes", fetchImpl: f })).rejects.toThrow(/LIFEKERNL_TOKEN/);
  });
});

describe("main", () => {
  it("prints usage and fails without a command", async () => {
    const lines: string[] = [];
    const out = { log: (s: string) => lines.push(s), error: (s: string) => lines.push(s) } as unknown as Console;
    expect(await main([], out)).toBe(1);
    expect(lines.join("\n")).toContain("lifekernl-ext");
  });

  it("refuses publish without a token before packing anything", async () => {
    const lines: string[] = [];
    const out = { log: (s: string) => lines.push(s), error: (s: string) => lines.push(s) } as unknown as Console;
    const saved = process.env.LIFEKERNL_PUBLISHER_TOKEN;
    delete process.env.LIFEKERNL_PUBLISHER_TOKEN;
    try {
      expect(await main(["publish", "/nonexistent"], out)).toBe(1);
      expect(lines.join("\n")).toMatch(/personal token/);
    } finally {
      if (saved !== undefined) process.env.LIFEKERNL_PUBLISHER_TOKEN = saved;
    }
  });

  it("scaffolds a project from the command line", async () => {
    const parent = await mkdtemp(join(tmpdir(), "kernl-ext-init-"));
    const cwd = process.cwd();
    process.chdir(parent);
    try {
      const out = { log() {}, error() {} } as unknown as Console;
      expect(await main(["init", "notes", "--publisher", "acme"], out)).toBe(0);
      const m = JSON.parse(await readFile(join(parent, "acme-notes", "extension.json"), "utf-8"));
      expect(m.id).toBe("community.acme.notes");
      expect(await main(["init", "notes", "--publisher", "acme"], out).catch((e: Error) => e.message)).toMatch(/already exists/);
    } finally {
      process.chdir(cwd);
      await rm(parent, { recursive: true, force: true });
    }
  });
});
