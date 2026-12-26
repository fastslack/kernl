/**
 * Community marketplace in the kernel (phase F4): the community shelf in the
 * catalog, installing with permission consent and a review signature,
 * automatic updates that never widen permissions, and revocation.
 *
 * The store is a fake `fetch` serving real signed bundles, so every install
 * goes through ExtensionService's actual review check.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runMigrations } from "../src/core/db/migrations.js";
import { extensionsMigrations } from "../src/modules/extensions/migrations.js";
import { ExtensionService } from "../src/modules/extensions/service.js";
import { makeTempDir, packBundle } from "../src/modules/extensions/bundle.js";
import {
  encodeReviewSignature,
  signReviewPayload,
  verifyReviewSignature,
} from "../src/modules/extensions/review-signature.js";
import type { InstallerDeps } from "../src/modules/extensions/installer.js";
import { CatalogRegistry } from "../src/modules/marketplace/catalog/registry.js";
import { CommunityProvider, communityItemId } from "../src/modules/marketplace/catalog/community-provider.js";
import { PermissionConsentRequired } from "../src/modules/marketplace/catalog/community-install.js";
import { runCommunityUpdates } from "../src/modules/marketplace/community-update.js";
import { checkRevocations, loadCachedRevocations } from "../src/modules/store/revocation.js";
import type { RevokedEntry } from "../src/modules/store/community.js";

const STORE = "https://store.example";
const SLUG = "acme-pomodoro";
const ID = "community.acme.pomodoro";

function keypair() {
  return generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

interface Published {
  version: string;
  permissions: string[];
  bytes: ArrayBuffer;
  header: string;
}

/** A fake issuer: catalog, download and revoked list, over published versions. */
class FakeStore {
  versions: Published[] = [];
  revoked: RevokedEntry[] = [];
  offline = false;
  /** Permissions the catalog claims, when a test wants it to lie. */
  catalogPermissions: string[] | null = null;
  requests: string[] = [];

  latest(): Published | undefined {
    return this.versions[this.versions.length - 1];
  }

  fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    this.requests.push(url.pathname + url.search);
    if (this.offline) throw new Error("network down");
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

    if (url.pathname === "/store/community/catalog") {
      const v = this.latest();
      return json({
        items: v
          ? [
              {
                slug: SLUG,
                name: "Pomodoro",
                description: "Focus timer",
                icon: "🍅",
                category: "productivity",
                ext_type: "module",
                publisher: { handle: "acme", display_name: "Acme Labs", url: "https://acme.example" },
                version: v.version,
                sha256: "x",
                permissions: this.catalogPermissions ?? v.permissions,
                reviewed_at: 1,
                trust: "reviewed",
              },
            ]
          : [],
      });
    }
    if (url.pathname === "/store/community/download") {
      const version = url.searchParams.get("version");
      const v = version ? this.versions.find((x) => x.version === version) : this.latest();
      if (!v) return json({ error: "not available" }, 404);
      return new Response(v.bytes, { headers: { "X-Kernl-Review-Signature": v.header } });
    }
    if (url.pathname === "/store/community/revoked") return json({ items: this.revoked });
    return json({ error: "not found" }, 404);
  }) as unknown as typeof fetch;
}

describe("community marketplace in the kernel", () => {
  let workRoot: string;
  let db: Database;
  let service: ExtensionService;
  let store: FakeStore;
  let provider: CommunityProvider;
  let registry: CatalogRegistry;
  const keys = keypair();

  beforeEach(async () => {
    workRoot = await makeTempDir("community-marketplace-test");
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
      extensionsDir: join(workRoot, "data", "extensions"),
      installerDeps: deps,
      verifyReviewSig: (s) => verifyReviewSignature(s, { r1: keys.publicKey }),
    });
    store = new FakeStore();
    provider = new CommunityProvider({ storeUrl: STORE, fetchImpl: store.fetch, cacheTtlMs: 0 });
    registry = new CatalogRegistry({ extensionService: service });
    registry.registerProvider(provider);
  });

  afterEach(async () => {
    db.close();
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  });

  /** Build, pack and sign a version, and publish it on the fake store. */
  async function publish(version: string, permissions: string[], signedPermissions = permissions): Promise<void> {
    const dir = join(workRoot, `src-${version}`);
    await mkdir(join(dir, "backend"), { recursive: true });
    await writeFile(
      join(dir, "extension.json"),
      JSON.stringify({
        $schema: "kernl://extension/v1",
        id: ID,
        slug: SLUG,
        name: "Pomodoro",
        version,
        type: "module",
        description: "Focus timer",
        author: "Acme Labs",
        license: "MIT",
        category: "productivity",
        sdk: 1,
        permissions,
        backend: { entry: "backend/index.js" },
      }),
    );
    await writeFile(join(dir, "backend/index.js"), "export function createModule() { return { name: 'pomodoro' }; }\n");
    const bundlePath = join(workRoot, `${version}.kernl`);
    const { sha256 } = await packBundle(dir, bundlePath);
    const sig = await signReviewPayload(
      { v: 1, publisher: "acme", slug: SLUG, version, sha256, permissions: signedPermissions, reviewed_at: 1 },
      keys.privateKey,
      "r1",
    );
    store.versions.push({
      version,
      permissions,
      bytes: Uint8Array.from(await readFile(bundlePath)).buffer,
      header: encodeReviewSignature(sig),
    });
  }

  describe("the community shelf", () => {
    it("lists reviewed items with their publisher and permissions, free and available", async () => {
      await publish("1.0.0", ["notifications", "network"]);
      const [item] = await provider.list();
      expect(item!.id).toBe(ID);
      expect(item!.status).toBe("available");
      expect(item!.price_cents).toBe(0);
      expect(item!.trust).toBe("reviewed");
      expect(item!.publisher).toEqual({ handle: "acme", display_name: "Acme Labs", url: "https://acme.example" });
      expect(item!.manifest.permissions).toEqual(["notifications", "network"]);
      expect(item!.origin.provider).toBe("community");
    });

    it("derives the manifest id the install-time naming rule requires", () => {
      expect(communityItemId({ slug: "acme-pomodoro", publisher: { handle: "acme" } })).toBe(ID);
    });

    it("an unreachable store leaves the shelf empty instead of failing the catalog", async () => {
      store.offline = true;
      expect(await provider.list()).toEqual([]);
      expect(provider.getLastError()).toContain("network down");
    });

    it("search finds items by publisher name", async () => {
      await publish("1.0.0", ["notifications"]);
      expect(await provider.list({ query: "acme labs" })).toHaveLength(1);
      expect(await provider.list({ query: "nothing like it" })).toHaveLength(0);
    });
  });

  describe("installing needs consent and a review signature", () => {
    it("refuses without consent, saying which permissions to ask for, and downloads nothing", async () => {
      await publish("1.0.0", ["notifications", "network"]);
      const err = await registry.install(SLUG).catch((e) => e);
      expect(err).toBeInstanceOf(PermissionConsentRequired);
      expect((err as PermissionConsentRequired).missing).toEqual(["network", "notifications"]);
      expect(store.requests.some((r) => r.startsWith("/store/community/download"))).toBe(false);
      expect(service.getBySlug(SLUG)).toBeNull();
    });

    it("refuses partial consent", async () => {
      await publish("1.0.0", ["notifications", "network"]);
      await expect(registry.install(SLUG, { acceptedPermissions: ["notifications"] })).rejects.toThrow(/network/);
    });

    it("installs as reviewed once every permission is accepted, pinned to the version shown", async () => {
      await publish("1.0.0", ["notifications", "network"]);
      const row = await registry.install(SLUG, { acceptedPermissions: ["network", "notifications"] });
      expect(row.trust).toBe("reviewed");
      expect(row.version).toBe("1.0.0");
      expect(store.requests).toContain("/store/community/download?slug=acme-pomodoro&version=1.0.0");
    });

    it("refuses when the review covers more than the catalog showed and the user accepted", async () => {
      await publish("1.0.0", ["notifications", "filesystem"], ["notifications", "filesystem"]);
      store.catalogPermissions = ["notifications"];
      await expect(registry.install(SLUG, { acceptedPermissions: ["notifications"] })).rejects.toThrow(
        /did not agree to \(filesystem\)/,
      );
      expect(service.getBySlug(SLUG)).toBeNull();
    });

    it("refuses a download that comes without a review signature", async () => {
      await publish("1.0.0", ["notifications"]);
      store.latest()!.header = "";
      await expect(registry.install(SLUG, { acceptedPermissions: ["notifications"] })).rejects.toThrow(
        /without a review signature/,
      );
      expect(service.getBySlug(SLUG)).toBeNull();
    });

    it("an update that asks for a new permission needs consent to that one only", async () => {
      await publish("1.0.0", ["notifications"]);
      await registry.install(SLUG, { acceptedPermissions: ["notifications"] });
      await publish("1.1.0", ["notifications", "network"]);

      const err = await registry.install(SLUG).catch((e) => e);
      expect((err as PermissionConsentRequired).missing).toEqual(["network"]);

      const row = await registry.install(SLUG, { acceptedPermissions: ["network"] });
      expect(row.version).toBe("1.1.0");
      expect(row.trust).toBe("reviewed");
    });
  });

  describe("automatic updates", () => {
    it("apply a newer version that asks for nothing new", async () => {
      await publish("1.0.0", ["notifications"]);
      await registry.install(SLUG, { acceptedPermissions: ["notifications"] });
      await publish("1.1.0", ["notifications"]);

      const report = await runCommunityUpdates({ provider, extensionService: service });
      expect(report.updated).toEqual([{ slug: SLUG, from: "1.0.0", to: "1.1.0", ok: true }]);
      expect(service.getBySlug(SLUG)!.version).toBe("1.1.0");
      expect(service.getBySlug(SLUG)!.trust).toBe("reviewed");
    });

    it("wait for the user when the new version asks for more", async () => {
      await publish("1.0.0", ["notifications"]);
      await registry.install(SLUG, { acceptedPermissions: ["notifications"] });
      await publish("1.1.0", ["notifications", "filesystem"]);

      const report = await runCommunityUpdates({ provider, extensionService: service });
      expect(report.updated).toEqual([]);
      expect(report.needsConsent).toEqual([{ slug: SLUG, version: "1.1.0", permissions: ["filesystem"] }]);
      expect(service.getBySlug(SLUG)!.version).toBe("1.0.0");
    });

    it("make no request when nothing from the community store is installed", async () => {
      await publish("1.0.0", ["notifications"]);
      await runCommunityUpdates({ provider, extensionService: service });
      expect(store.requests).toEqual([]);
    });
  });

  describe("revocation", () => {
    const revoke = (version: string): RevokedEntry => ({
      slug: SLUG,
      versions: [version],
      reason: "sends data to an undeclared host",
      revoked_at: 2,
    });

    async function installed(): Promise<string> {
      await publish("1.0.0", ["notifications"]);
      return (await registry.install(SLUG, { acceptedPermissions: ["notifications"] })).id;
    }

    it("disables a revoked reviewed version, keeps it installed, and says why", async () => {
      const id = await installed();
      store.revoked = [revoke("1.0.0")];
      const told: string[] = [];
      const report = await checkRevocations({
        storeUrl: STORE,
        db,
        extensionService: service,
        fetchImpl: store.fetch,
        notify: (title, body) => void told.push(`${title}: ${body}`),
      });
      expect(report.revoked).toEqual([{ slug: SLUG, version: "1.0.0", reason: "sends data to an undeclared host" }]);
      const row = service.get(id)!;
      expect(row.status).toBe("disabled");
      expect(row.disabled_reason).toBe("revoked");
      expect(row.disabled_detail).toBe("sends data to an undeclared host");
      expect(told).toHaveLength(1);
      expect(told[0]).toContain("sends data to an undeclared host");
    });

    it("leaves other versions alone", async () => {
      const id = await installed();
      store.revoked = [revoke("0.9.0")];
      await checkRevocations({ storeUrl: STORE, db, extensionService: service, fetchImpl: store.fetch });
      expect(service.get(id)!.status).not.toBe("disabled");
    });

    it("applies the last list it saw when the store is unreachable", async () => {
      const id = await installed();
      store.revoked = [];
      await checkRevocations({ storeUrl: STORE, db, extensionService: service, fetchImpl: store.fetch });
      // Cache a revocation as if a previous run had fetched it.
      db.prepare("UPDATE community_revocations SET items_json = ? WHERE id = 1").run(JSON.stringify([revoke("1.0.0")]));
      store.offline = true;
      const report = await checkRevocations({ storeUrl: STORE, db, extensionService: service, fetchImpl: store.fetch });
      expect(report.fetched).toBe(false);
      expect(service.get(id)!.disabled_reason).toBe("revoked");
      expect(loadCachedRevocations(db)).toHaveLength(1);
    });

    it("a user who turns it back on gets it as unverified, and it is not disabled again", async () => {
      const id = await installed();
      store.revoked = [revoke("1.0.0")];
      await checkRevocations({ storeUrl: STORE, db, extensionService: service, fetchImpl: store.fetch });
      await service.enable(id);
      let row = service.get(id)!;
      expect(row.status).toBe("active");
      expect(row.trust).toBe("unverified");
      expect(row.disabled_reason).toBe("");

      await checkRevocations({ storeUrl: STORE, db, extensionService: service, fetchImpl: store.fetch });
      row = service.get(id)!;
      expect(row.status).toBe("active");
    });

    it("a reviewed update replaces a revoked version and turns it back on", async () => {
      const id = await installed();
      store.revoked = [revoke("1.0.0")];
      await checkRevocations({ storeUrl: STORE, db, extensionService: service, fetchImpl: store.fetch });
      await publish("1.0.1", ["notifications"]);

      await runCommunityUpdates({ provider, extensionService: service });
      const row = service.get(id)!;
      expect(row.version).toBe("1.0.1");
      expect(row.status).toBe("active");
      expect(row.trust).toBe("reviewed");
      expect(row.disabled_reason).toBe("");
    });

    it("makes no request when no reviewed extension is installed", async () => {
      const report = await checkRevocations({ storeUrl: STORE, db, extensionService: service, fetchImpl: store.fetch });
      expect(report).toEqual({ fetched: false, revoked: [] });
      expect(store.requests).toEqual([]);
    });
  });
});
