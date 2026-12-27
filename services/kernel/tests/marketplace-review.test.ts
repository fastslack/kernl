/**
 * Marketplace review signatures: the Ed25519 crypto, the bundle ↔ review match,
 * the community naming rules, the trust decision in checkBundleAuthenticity,
 * and the trust the ExtensionService stores on install and update.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { runMigrations } from "../src/core/db/migrations.js";
import { extensionsMigrations } from "../src/modules/extensions/migrations.js";
import { ExtensionService } from "../src/modules/extensions/service.js";
import { packBundle, makeTempDir } from "../src/modules/extensions/bundle.js";
import { checkBundleAuthenticity } from "../src/modules/extensions/entitlement.js";
import {
  canonicalReviewPayload,
  communityNamingProblem,
  decodeReviewSignature,
  encodeReviewSignature,
  reviewProblem,
  signReviewPayload,
  verifyReviewSignature,
  type ReviewPayload,
  type ReviewSignature,
} from "../src/modules/extensions/review-signature.js";
import type { InstallerDeps } from "../src/modules/extensions/installer.js";

function keypair() {
  return generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

const SHA = "a".repeat(64);
const manifest = {
  id: "community.acme.pomodoro",
  slug: "acme-pomodoro",
  version: "1.2.0",
  publisher: "acme",
  permissions: ["network", "notifications"],
};
const payload: ReviewPayload = {
  v: 1,
  publisher: "acme",
  slug: "acme-pomodoro",
  version: "1.2.0",
  sha256: SHA,
  permissions: ["notifications", "network"],
  reviewed_at: 1_765_411_200,
};

describe("review signature crypto (Ed25519)", () => {
  it("verifies with the matching key_id", async () => {
    const { publicKey, privateKey } = keypair();
    const sig = await signReviewPayload(payload, privateKey, "r1");
    expect(sig.key_id).toBe("r1");
    expect(await verifyReviewSignature(sig, { r1: publicKey })).toBe(true);
  });

  it("fails for an unknown key_id, another key, or a payload edited after signing", async () => {
    const { publicKey, privateKey } = keypair();
    const { publicKey: other } = keypair();
    const sig = await signReviewPayload(payload, privateKey, "r1");
    expect(await verifyReviewSignature(sig, { r2: publicKey })).toBe(false);
    expect(await verifyReviewSignature(sig, { r1: other })).toBe(false);
    const widened = { ...sig, payload: { ...sig.payload, permissions: [...sig.payload.permissions, "filesystem"] } };
    expect(await verifyReviewSignature(widened, { r1: publicKey })).toBe(false);
  });

  it("fails against the embedded keys when signed by a key LifeKernl does not hold", async () => {
    const { privateKey } = keypair();
    expect(await verifyReviewSignature(await signReviewPayload(payload, privateKey, "r1"))).toBe(false);
    // Reusing a real key_id does not help: the signature must come from its private half.
    expect(await verifyReviewSignature(await signReviewPayload(payload, privateKey, "review-2026"))).toBe(false);
  });

  it("never throws on a malformed signature or key", async () => {
    const { publicKey } = keypair();
    expect(await verifyReviewSignature({ key_id: "r1", payload, sig: "!!!" }, { r1: publicKey })).toBe(false);
    expect(await verifyReviewSignature({ key_id: "r1", payload, sig: "AAAA" }, { r1: "not a pem" })).toBe(false);
  });

  it("does not resolve key ids through the prototype", async () => {
    const { privateKey } = keypair();
    const sig = await signReviewPayload(payload, privateKey, "toString");
    expect(await verifyReviewSignature(sig, {})).toBe(false);
  });

  it("canonical form ignores permission order and duplicates", () => {
    const a = canonicalReviewPayload(payload);
    const b = canonicalReviewPayload({ ...payload, permissions: ["network", "notifications", "network"] });
    expect(a).toBe(b);
  });
});

describe("review signature header", () => {
  it("round-trips through encode/decode", async () => {
    const { privateKey } = keypair();
    const sig = await signReviewPayload(payload, privateKey, "r1");
    expect(decodeReviewSignature(encodeReviewSignature(sig))).toEqual(sig);
  });

  it("returns null for a missing, non-JSON or wrongly shaped header", () => {
    expect(decodeReviewSignature(null)).toBeNull();
    expect(decodeReviewSignature("")).toBeNull();
    expect(decodeReviewSignature("%%%")).toBeNull();
    const bad = Buffer.from(JSON.stringify({ key_id: "r1", sig: "x", payload: { ...payload, v: 2 } })).toString("base64");
    expect(decodeReviewSignature(bad)).toBeNull();
  });
});

describe("community naming rules", () => {
  it("accepts <publisher>-<name> with id community.<publisher>.<name>", () => {
    expect(communityNamingProblem(manifest, "acme")).toBeNull();
  });

  it("rejects a slug without the publisher prefix (could take a first-party slug)", () => {
    expect(communityNamingProblem({ ...manifest, slug: "pomodoro" }, "acme")).toMatch(/must start with "acme-"/);
    expect(communityNamingProblem({ ...manifest, slug: "acme-" }, "acme")).toMatch(/must start/);
  });

  it("rejects an id that is not community.<publisher>.<name> (could pass for com.kernl.*)", () => {
    expect(communityNamingProblem({ ...manifest, id: "com.kernl.pomodoro" }, "acme")).toMatch(/must be "community\.acme\.pomodoro"/);
  });

  it("rejects an invalid handle", () => {
    expect(communityNamingProblem(manifest, "AC")).toMatch(/not a valid handle/);
  });
});

describe("reviewProblem — the review must describe exactly this bundle", () => {
  const sig: ReviewSignature = { key_id: "r1", payload, sig: "x" };
  const yes = async () => true;

  it("passes for a matching bundle", async () => {
    expect(await reviewProblem(manifest, SHA, sig, yes)).toBeNull();
  });

  it("fails when the signature does not verify", async () => {
    expect(await reviewProblem(manifest, SHA, sig, async () => false)).toMatch(/does not verify/);
  });

  it("fails on different contents, slug or version", async () => {
    expect(await reviewProblem(manifest, "b".repeat(64), sig, yes)).toMatch(/different bundle contents/);
    expect(await reviewProblem({ ...manifest, slug: "acme-other", id: "community.acme.other" }, SHA, sig, yes)).toMatch(/is for "acme-pomodoro"/);
    expect(await reviewProblem({ ...manifest, version: "1.3.0" }, SHA, sig, yes)).toMatch(/version 1\.2\.0/);
  });

  it("fails when the bundle declares more (or fewer) permissions than were reviewed", async () => {
    expect(await reviewProblem({ ...manifest, permissions: ["network", "notifications", "filesystem"] }, SHA, sig, yes))
      .toMatch(/different permissions/);
    expect(await reviewProblem({ ...manifest, permissions: ["network"] }, SHA, sig, yes)).toMatch(/different permissions/);
  });

  it("fails when the manifest names another publisher", async () => {
    expect(await reviewProblem({ ...manifest, publisher: "evil" }, SHA, sig, yes)).toMatch(/does not match the reviewed publisher/);
  });
});

describe("checkBundleAuthenticity — trust", () => {
  const free = { ...manifest, pricing: { model: "free" } };
  const vendorYes = async () => true;
  const vendorNo = async () => false;
  const review = { signature: { key_id: "r1", payload, sig: "x" } as ReviewSignature, verify: async () => true };

  it("unverified with no signature at all", async () => {
    expect(await checkBundleAuthenticity(free, SHA, vendorNo)).toEqual({ ok: true, trust: "unverified" });
  });

  it("reviewed with a matching review signature", async () => {
    expect(await checkBundleAuthenticity(free, SHA, vendorNo, review)).toEqual({ ok: true, trust: "reviewed" });
  });

  it("refuses a review that does not match, rather than downgrading", async () => {
    const r = await checkBundleAuthenticity({ ...free, version: "9.9.9" }, SHA, vendorNo, review);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/does not match its marketplace review/);
  });

  it("official with a valid vendor signature", async () => {
    const signed = { ...free, integrity: { sha256: SHA, signature: "s" } };
    expect(await checkBundleAuthenticity(signed, SHA, vendorYes)).toEqual({ ok: true, trust: "official" });
  });

  it("a review signature does not make an unsigned PAID bundle installable", async () => {
    const paid = { ...manifest, pricing: { model: "one-time" } };
    const r = await checkBundleAuthenticity(paid, SHA, vendorNo, review);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/missing its vendor signature/);
  });
});

// ── ExtensionService ─────────────────────────────────────────────────────

const communityManifest = {
  $schema: "kernl://extension/v1",
  id: "community.acme.pomodoro",
  slug: "acme-pomodoro",
  publisher: "acme",
  name: "Pomodoro",
  version: "1.0.0",
  type: "module",
  description: "A third-party test extension.",
  author: "Acme",
  license: "MIT",
  category: "utility",
  sdk: 1,
  permissions: ["notifications"],
  backend: { entry: "backend/index.js" },
};

async function writeExtensionDir(dir: string, m: Record<string, unknown>): Promise<void> {
  await mkdir(join(dir, "backend"), { recursive: true });
  await writeFile(join(dir, "extension.json"), JSON.stringify(m, null, 2));
  await writeFile(join(dir, "backend/index.js"), "export function createModule() { return { name: 'pomodoro' }; }\n");
}

describe("ExtensionService stores the trust of what it installed", () => {
  let workRoot: string;
  let db: Database;
  let service: ExtensionService;
  let extensionsDir: string;
  const keys = keypair();

  beforeEach(async () => {
    workRoot = await makeTempDir("marketplace-review-test");
    extensionsDir = join(workRoot, "data", "extensions");
    db = new Database(":memory:");
    runMigrations(db, "extensions", extensionsMigrations);
    const deps: InstallerDeps = {
      db,
      skillRegistry: null,
      agentsFacade: null,
      notificationRegistry: null,
      themeSubsystem: null,
      sandboxDriverRegistry: null,
      llmProviderRegistry: null,
    };
    service = new ExtensionService(db, {
      extensionsDir,
      installerDeps: deps,
      verifyReviewSig: (s) => verifyReviewSignature(s, { r1: keys.publicKey }),
    });
  });

  afterEach(async () => {
    db.close();
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  });

  async function pack(m: Record<string, unknown>, name: string): Promise<{ bundle: string; sha256: string }> {
    const staging = join(workRoot, `src-${name}`);
    await writeExtensionDir(staging, m);
    const bundle = join(workRoot, `${name}.kernl`);
    const { sha256 } = await packBundle(staging, bundle);
    return { bundle, sha256 };
  }

  function review(sha256: string, version: string, permissions: string[]): Promise<ReviewSignature> {
    return signReviewPayload(
      { v: 1, publisher: "acme", slug: "acme-pomodoro", version, sha256, permissions, reviewed_at: 1_765_411_200 },
      keys.privateKey,
      "r1",
    );
  }

  it("installs a reviewed bundle as reviewed", async () => {
    const { bundle, sha256 } = await pack(communityManifest, "v1");
    const reviewSignature = await review(sha256, "1.0.0", ["notifications"]);
    const row = await service.installFromBundle(bundle, { type: "file", filename: bundle }, { reviewSignature });
    expect(row.trust).toBe("reviewed");
    expect(service.get(row.id)!.trust).toBe("reviewed");
  });

  it("refuses a bundle whose permissions grew after review, and leaves nothing behind", async () => {
    const { bundle, sha256 } = await pack({ ...communityManifest, permissions: ["notifications", "filesystem"] }, "v1");
    const reviewSignature = await review(sha256, "1.0.0", ["notifications"]);
    await expect(
      service.installFromBundle(bundle, { type: "file", filename: bundle }, { reviewSignature }),
    ).rejects.toThrow(/different permissions/);
    expect(service.get(communityManifest.id)).toBeNull();
    expect(existsSync(join(extensionsDir, "acme-pomodoro"))).toBe(false);
  });

  it("the same bundle without a review signature installs as unverified", async () => {
    const { bundle } = await pack(communityManifest, "v1");
    const row = await service.installFromBundle(bundle, { type: "file", filename: bundle });
    expect(row.trust).toBe("unverified");
  });

  it("an update follows the new copy: reviewed → unverified without a review, → reviewed with one", async () => {
    const v1 = await pack(communityManifest, "v1");
    await service.installFromBundle(v1.bundle, { type: "file", filename: v1.bundle }, {
      reviewSignature: await review(v1.sha256, "1.0.0", ["notifications"]),
    });

    const v2 = await pack({ ...communityManifest, version: "1.1.0" }, "v2");
    const up2 = await service.update(v2.bundle, { type: "file", filename: v2.bundle });
    expect(up2.extension.trust).toBe("unverified");
    expect(service.get(communityManifest.id)!.trust).toBe("unverified");

    const v3 = await pack({ ...communityManifest, version: "1.2.0" }, "v3");
    const up3 = await service.update(v3.bundle, { type: "file", filename: v3.bundle }, {
      reviewSignature: await review(v3.sha256, "1.2.0", ["notifications"]),
    });
    expect(up3.extension.trust).toBe("reviewed");
    expect(service.get(communityManifest.id)!.trust).toBe("reviewed");
  });

  it("a directory install from the kernel's own tree is official", async () => {
    const dir = join(workRoot, "bundled", "acme-pomodoro");
    await writeExtensionDir(dir, communityManifest);
    expect((await service.installFromDirectory(dir, { type: "bundled" })).trust).toBe("official");
  });
});

describe("migration v5 backfills trust for rows that already exist", () => {
  it("bundled and vendor-signed bundle installs become official; the rest stay unverified", () => {
    const db = new Database(":memory:");
    runMigrations(db, "extensions", extensionsMigrations.filter((m) => m.version < 5));
    const insert = db.prepare(
      `INSERT INTO installed_extensions (id, slug, name, version, type, status, manifest_json, source_json,
         install_path, installed_at, updated_at)
       VALUES (?, ?, 'x', '1.0.0', 'module', 'active', ?, ?, '', 't', 't')`,
    );
    const signed = JSON.stringify({ integrity: { sha256: SHA, signature: "s" } });
    const unsigned = JSON.stringify({ integrity: { sha256: SHA } });
    insert.run("a", "a", unsigned, JSON.stringify({ type: "bundled" }));
    insert.run("b", "b", signed, JSON.stringify({ type: "url", url: "https://store" }));
    insert.run("c", "c", unsigned, JSON.stringify({ type: "url", url: "https://store" }));
    insert.run("d", "d", signed, JSON.stringify({ type: "local", path: "/tmp/d" }));
    insert.run("e", "e", unsigned, JSON.stringify({ type: "git", url: "https://git" }));

    runMigrations(db, "extensions", extensionsMigrations);
    const trust = Object.fromEntries(
      (db.prepare("SELECT id, trust FROM installed_extensions ORDER BY id").all() as Array<{ id: string; trust: string }>)
        .map((r) => [r.id, r.trust]),
    );
    expect(trust).toEqual({ a: "official", b: "official", c: "unverified", d: "unverified", e: "unverified" });
    db.close();
  });
});
