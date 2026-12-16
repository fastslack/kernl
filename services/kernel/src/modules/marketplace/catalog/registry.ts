/**
 * CatalogRegistry — fan-out across providers + status overlay.
 *
 * Marketplace browse goes through here. The registry:
 *   1. Asks every registered provider for items (in parallel).
 *   2. Cross-references against installed_extensions to set status.
 *   3. Returns the merged list. Installed-but-missing-from-catalog items
 *      surface as "orphan" entries with origin.provider="installed".
 *
 * Install/uninstall delegates to ExtensionService — this registry doesn't
 * touch the DB itself, so providers stay free of side effects.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { log } from "../../../core/logger.js";
import type { ExtensionService } from "../../extensions/service.js";
import type { ExtensionManifest } from "../../extensions/schema.js";
import type { InstalledExtension } from "../../extensions/types.js";
import { RemoteProvider } from "./remote-provider.js";
import { STORE_PROVIDER_NAME } from "./store-provider.js";
import { COMMUNITY_PROVIDER_NAME, CommunityProvider } from "./community-provider.js";
import { installCommunityItem } from "./community-install.js";
import {
  isInstalledStatus,
  type CatalogFilter,
  type CatalogItem,
  type CatalogItemStatus,
  type CatalogProvider,
} from "./types.js";

/**
 * Installs a purchased/entitled item from the licensed store. Injected by the
 * marketplace module so the registry stays ignorant of licenses and HTTP —
 * it only knows "store items install through this callback".
 */
export type StoreInstaller = (slug: string) => Promise<InstalledExtension>;

export interface CatalogInstallOptions {
  /**
   * Permissions the user agreed to. Community extensions need them: every
   * declared permission on a fresh install, the new ones on an update.
   */
  acceptedPermissions?: readonly string[];
}

export interface CatalogRegistryOptions {
  extensionService: ExtensionService;
}

export class CatalogRegistry {
  private providers: CatalogProvider[] = [];
  private storeInstaller: StoreInstaller | null = null;

  constructor(private readonly opts: CatalogRegistryOptions) {}

  /** Wire the licensed-store install path. See StoreInstaller. */
  setStoreInstaller(installer: StoreInstaller | null): void {
    this.storeInstaller = installer;
  }

  registerProvider(provider: CatalogProvider): void {
    if (this.providers.some((p) => p.name === provider.name)) {
      log.warn(`CatalogRegistry: provider ${provider.name} already registered, ignoring`);
      return;
    }
    this.providers.push(provider);
    log.info(`CatalogRegistry: provider registered: ${provider.name} (${provider.label})`);
  }

  /** Remove a provider by name. Returns true if it was found and removed. */
  unregisterProvider(name: string): boolean {
    const before = this.providers.length;
    this.providers = this.providers.filter((p) => p.name !== name);
    const removed = this.providers.length < before;
    if (removed) log.info(`CatalogRegistry: provider unregistered: ${name}`);
    return removed;
  }

  /** Look up a provider instance by name (typed as the base interface). */
  getProvider(name: string): CatalogProvider | null {
    return this.providers.find((p) => p.name === name) ?? null;
  }

  listProviders(): Array<{ name: string; label: string }> {
    return this.providers.map((p) => ({ name: p.name, label: p.label }));
  }

  /**
   * Drop every provider's cache so the next browse() re-fetches.
   *
   * Providers that cache (the store hits the network, so it does) would
   * otherwise keep serving a stale shelf for their whole TTL — including
   * across a page reload, which reads as "the dashboard is showing me old
   * prices". A failing provider must not sink the whole refresh.
   */
  async refreshProviders(): Promise<void> {
    await Promise.all(
      this.providers.map(async (p) => {
        try {
          await p.refresh?.();
        } catch (err) {
          log.warn(`CatalogRegistry: provider ${p.name} refresh() failed: ${err}`);
        }
      }),
    );
  }

  /**
   * Return the merged catalog: union of every provider's items + installed
   * extensions, with status overlaid. Items present in providers but also
   * installed get `status` from the DB row (not "available").
   */
  async browse(filter?: CatalogFilter): Promise<CatalogItem[]> {
    const installedIndex = this.indexInstalled();
    const seen = new Set<string>();
    const merged: CatalogItem[] = [];

    // 1. From providers
    const lists = await Promise.all(
      this.providers.map(async (p) => {
        try {
          return await p.list(filter);
        } catch (err) {
          log.warn(`CatalogRegistry: provider ${p.name} list() failed: ${err}`);
          return [] as CatalogItem[];
        }
      }),
    );
    for (const items of lists) {
      for (const item of items) {
        const key = item.id;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(applyInstalledOverlay(item, installedIndex));
      }
    }

    // 2. Installed-but-not-in-any-provider — orphans (e.g. user-uploaded bundles)
    for (const row of installedIndex.values()) {
      if (seen.has(row.id)) continue;
      const orphan = installedRowToCatalogItem(row);
      if (matchesFilter(orphan, filter)) merged.push(orphan);
    }

    return sortCatalog(merged);
  }

  async getItem(idOrSlug: string): Promise<CatalogItem | null> {
    const installedIndex = this.indexInstalled();
    for (const p of this.providers) {
      const item = await p.get(idOrSlug);
      if (item) return applyInstalledOverlay(item, installedIndex);
    }
    // Fallback: maybe it's installed but not in a provider.
    const installed = this.opts.extensionService.get(idOrSlug)
      ?? this.opts.extensionService.getBySlug(idOrSlug);
    if (installed) return installedRowToCatalogItem(installed);
    return null;
  }

  /**
   * Install a catalog item by id/slug. Resolves the provider, then routes
   * through ExtensionService — directory-backed items use installFromDirectory,
   * everything else throws (until remote providers are wired up).
   */
  async install(idOrSlug: string, opts?: CatalogInstallOptions): Promise<InstalledExtension> {
    const item = await this.getItem(idOrSlug);
    if (!item) throw new Error(`Catalog item not found: ${idOrSlug}`);

    // Community: consent to permissions, then a download carrying its review
    // signature — for a fresh install and for an update alike.
    if (item.origin.provider === COMMUNITY_PROVIDER_NAME && (!isInstalledStatus(item.status) || item.update_available)) {
      const provider = this.providers.find(
        (p): p is CommunityProvider => p.name === COMMUNITY_PROVIDER_NAME && p instanceof CommunityProvider,
      );
      if (!provider) throw new Error("Community marketplace is not available");
      const installed = isInstalledStatus(item.status)
        ? (item.installed_id ? this.opts.extensionService.get(item.installed_id) : null)
          ?? this.opts.extensionService.getBySlug(item.slug)
        : null;
      return installCommunityItem({
        provider,
        extensionService: this.opts.extensionService,
        item,
        installed,
        acceptedPermissions: opts?.acceptedPermissions,
      });
    }

    if (isInstalledStatus(item.status)) {
      // A newer version in the catalog: this is an update, not a re-enable. The dashboard's "Update to vX" button
      // lands here, and returning the installed row left it on the old version while the card offered the same
      // update again.
      if (item.update_available) {
        if (item.origin.provider === STORE_PROVIDER_NAME) {
          if (!this.storeInstaller) throw new Error("Store install path not wired — no license service attached");
          return this.storeInstaller(item.slug); // installFromStore updates an existing install in place
        }
        const remote = this.providers.find(
          (p): p is RemoteProvider => p.name === item.origin.provider && p instanceof RemoteProvider,
        );
        if (remote) {
          const dl = await remote.downloadBundle(item.slug);
          try {
            return (await this.opts.extensionService.update(dl.bundlePath, item.origin.source, { remoteWatermark: dl.watermark })).extension;
          } finally {
            await RemoteProvider.cleanupBundle(dl.bundlePath);
          }
        }
      }
      // Already installed — just flip to active.
      const row = item.installed_id
        ? this.opts.extensionService.get(item.installed_id)
        : this.opts.extensionService.get(item.id) ?? this.opts.extensionService.getBySlug(item.slug);
      if (!row) throw new Error(`Item ${idOrSlug} is marked installed but missing from registry`);
      if (row.status !== "active") await this.opts.extensionService.enable(row.id);
      return this.opts.extensionService.get(row.id)!;
    }

    // Paid item the license doesn't cover. Installing is not the next step —
    // buying is. The dashboard turns this into a Buy button; MCP callers get a
    // message that tells them where to go.
    if (item.status === "for_sale") {
      throw new Error(
        `${item.manifest.name} is a paid extension and your license doesn't include ` +
          `${item.feature ?? `pro:${item.slug}`}. Buy it from Extensions in the dashboard, ` +
          `or at https://lifekernl.com/pricing.`,
      );
    }

    // Entitled paid item → license-authenticated download from the store.
    if (item.status === "owned" || item.origin.provider === STORE_PROVIDER_NAME) {
      if (!this.storeInstaller) {
        throw new Error("Store install path not wired — no license service attached");
      }
      return this.storeInstaller(item.slug);
    }

    // Remote providers: download the watermarked bundle, install it, fold the
    // watermark into the install receipt, then clean up the temp .kernl.
    const remoteProvider = this.providers.find(
      (p): p is RemoteProvider => p.name === item.origin.provider && p instanceof RemoteProvider,
    );
    if (remoteProvider) {
      const dl = await remoteProvider.downloadBundle(item.slug);
      try {
        return await this.opts.extensionService.installFromBundle(
          dl.bundlePath,
          item.origin.source,
          { remoteWatermark: dl.watermark },
        );
      } finally {
        await RemoteProvider.cleanupBundle(dl.bundlePath);
      }
    }

    if (item.origin.directory) {
      // Canonical bundle layout (has extension.json) → install in place.
      // Normalized layouts (skills/plugins) lack extension.json — for those we
      // fall through to installFromManifest, which writes a fresh manifest
      // into the kernel's extensions data dir. The original asset directory
      // stays untouched (skills are still loaded by SkillRegistry from
      // assets/skills/<id>/, so the install_path mismatch is harmless).
      if (existsSync(join(item.origin.directory, "extension.json"))) {
        return this.opts.extensionService.installFromDirectory(
          item.origin.directory,
          item.origin.source,
        );
      }
    }

    // Manifest-only install (no on-disk source, OR normalized source like a
    // skill/plugin). Lets remote providers ship just a manifest until they
    // bring the bundle on demand. When the provider DID give us a source
    // directory (e.g. git clone with SKILL.md and no extension.json), we
    // pass it as `copyFromDir` so the SKILL body lands in install_path —
    // SkillBodyResolver and friends read from there, not from the (possibly
    // ephemeral) origin directory.
    return this.opts.extensionService.installFromManifest(item.manifest, item.origin.source, {
      copyFromDir: item.origin.directory ?? null,
    });
  }

  /**
   * Uninstall an installed extension by id or slug. Provider-agnostic — the
   * row in installed_extensions is the source of truth.
   */
  async uninstall(idOrSlug: string, opts?: { force?: boolean }): Promise<void> {
    const row = this.opts.extensionService.get(idOrSlug)
      ?? this.opts.extensionService.getBySlug(idOrSlug);
    if (!row) throw new Error(`Not installed: ${idOrSlug}`);
    await this.opts.extensionService.uninstall(row.id, opts);
  }

  // ── Internals ───────────────────────────────────────────────────────

  private indexInstalled(): Map<string, InstalledExtension> {
    const out = new Map<string, InstalledExtension>();
    for (const row of this.opts.extensionService.list()) {
      out.set(row.id, row);
      out.set(row.slug, row);
    }
    return out;
  }
}

// ── Helpers ────────────────────────────────────────────────────────────

function applyInstalledOverlay(
  item: CatalogItem,
  index: Map<string, InstalledExtension>,
): CatalogItem {
  const installed = index.get(item.id) ?? index.get(item.slug);
  if (!installed) return item;
  return {
    ...item,
    status: rowStatusToCatalog(installed.status),
    installed_id: installed.id,
    installed_version: installed.version,
    update_available: isNewer(item.manifest.version, installed.version),
  };
}

/**
 * Loose semver comparison — "is `candidate` newer than `current`?".
 *
 * Numeric segments only, extra segments treated as 0, prerelease suffixes
 * ignored. Deliberately conservative: anything unparseable returns false, so a
 * weird version string never fabricates an update prompt.
 */
export function isNewer(candidate: string, current: string): boolean {
  const parse = (v: string): number[] | null => {
    const core = v.trim().replace(/^v/, "").split(/[-+]/)[0] ?? "";
    const parts = core.split(".");
    if (parts.length === 0) return null;
    const nums = parts.map((p) => Number(p));
    return nums.some((n) => !Number.isFinite(n)) ? null : nums;
  };
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

function installedRowToCatalogItem(row: InstalledExtension): CatalogItem {
  let manifest: ExtensionManifest;
  try {
    manifest = JSON.parse(row.manifest_json) as ExtensionManifest;
  } catch {
    // Synthesize a minimal manifest from row columns so the UI doesn't crash.
    manifest = {
      $schema: "kernl://extension/v1",
      id: row.id,
      slug: row.slug,
      name: row.name,
      version: row.version,
      type: row.type,
      description: "(corrupted manifest)",
      author: "unknown",
      license: "Unknown",
      category: "utility",
    };
  }
  return {
    id: row.id,
    slug: row.slug,
    origin: { provider: "installed", source: { type: "bundled" } },
    manifest,
    status: rowStatusToCatalog(row.status),
    installed_id: row.id,
    installed_version: row.version,
    price_cents: 0,
    currency: "EUR",
    install_count: 0,
    avg_rating: 0,
    review_count: 0,
    featured: false,
    verified: true,
  };
}

function rowStatusToCatalog(s: InstalledExtension["status"]): CatalogItemStatus {
  switch (s) {
    case "active": return "active";
    case "installed": return "installed";
    case "disabled": return "disabled";
    case "error": return "error";
    default: return "installed";
  }
}

function matchesFilter(item: CatalogItem, filter?: CatalogFilter): boolean {
  if (!filter) return true;
  if (filter.type && item.manifest.type !== filter.type) return false;
  if (filter.category && item.manifest.category !== filter.category) return false;
  if (filter.query) {
    const q = filter.query.toLowerCase();
    const hay = [
      item.slug,
      item.manifest.name,
      item.manifest.description,
      ...(item.manifest.tags ?? []),
    ].join(" ").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function sortCatalog(items: CatalogItem[]): CatalogItem[] {
  return [...items].sort((a, b) => {
    // featured first, then verified, then name
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    return a.manifest.name.localeCompare(b.manifest.name);
  });
}
