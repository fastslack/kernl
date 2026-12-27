/**
 * CommunityProvider — third-party extensions that LifeKernl reviewed.
 *
 * Fetches the store's community catalog (`/store/community/catalog`) and
 * emits one free, "available" item per listed extension, carrying the
 * publisher, `trust: "reviewed"` and the permissions that were reviewed.
 *
 * Installing goes through CatalogRegistry, which downloads the bundle with
 * `downloadBundle()` and hands its review signature to ExtensionService —
 * that is where the signature is checked against the bundle. Nothing here is
 * trusted on its own: the catalog only decides what the dashboard shows.
 *
 * Like StoreProvider, the catalog is cached for a few minutes and an
 * unreachable store backs off for one cache window instead of stalling every
 * browse() on a connect timeout.
 */

import { log } from "../../../core/logger.js";
import {
  downloadCommunityBundle,
  fetchCommunityCatalog,
  type CommunityCatalogItem,
  type DownloadedCommunityBundle,
} from "../../store/community.js";
import type { ExtensionManifest } from "../../extensions/schema.js";
import type { CatalogFilter, CatalogItem, CatalogProvider } from "./types.js";

/** Provider name — also `origin.provider` on every item it emits. */
export const COMMUNITY_PROVIDER_NAME = "community";

const CACHE_TTL_MS = 5 * 60 * 1000;

export interface CommunityProviderOptions {
  /** Store base URL, e.g. https://issuer.lifekernl.com */
  storeUrl: string;
  fetchImpl?: typeof fetch;
  /** Override the cache window (tests pass 0 to disable). */
  cacheTtlMs?: number;
}

/**
 * The manifest id a community extension must carry: `community.<publisher>.<name>`
 * where the slug is `<publisher>-<name>`. Same rule ExtensionService enforces
 * at install (communityNamingProblem), so the catalog id matches the installed
 * row and the card shows the right status.
 */
export function communityItemId(it: { slug: string; publisher: { handle: string } }): string {
  const prefix = `${it.publisher.handle}-`;
  const rest = it.slug.startsWith(prefix) ? it.slug.slice(prefix.length) : it.slug;
  return `community.${it.publisher.handle}.${rest}`;
}

export class CommunityProvider implements CatalogProvider {
  readonly name = COMMUNITY_PROVIDER_NAME;
  readonly label = "Community";

  private cache: { at: number; items: CommunityCatalogItem[] } | null = null;
  private lastError: { at: number; message: string } | null = null;

  constructor(private readonly opts: CommunityProviderOptions) {}

  async list(filter?: CatalogFilter): Promise<CatalogItem[]> {
    const items = await this.load();
    return applyFilter(items.map((it) => this.toCatalogItem(it)), filter);
  }

  async get(id: string): Promise<CatalogItem | null> {
    const items = await this.load();
    const hit = items.find((i) => i.slug === id || communityItemId(i) === id);
    return hit ? this.toCatalogItem(hit) : null;
  }

  async refresh(): Promise<void> {
    this.cache = null;
    this.lastError = null;
    await this.load();
  }

  getLastError(): string | null {
    return this.lastError?.message ?? null;
  }

  /** Download a version (default: the latest approved) with its review signature. */
  downloadBundle(slug: string, version?: string): Promise<DownloadedCommunityBundle> {
    return downloadCommunityBundle({
      storeUrl: this.opts.storeUrl,
      slug,
      version,
      fetchImpl: this.opts.fetchImpl,
    });
  }

  private async load(): Promise<CommunityCatalogItem[]> {
    const ttl = this.opts.cacheTtlMs ?? CACHE_TTL_MS;
    const now = Date.now();
    if (this.cache && now - this.cache.at < ttl) return this.cache.items;
    if (this.lastError && now - this.lastError.at < ttl) return this.cache?.items ?? [];

    try {
      const items = await fetchCommunityCatalog(this.opts.storeUrl, this.opts.fetchImpl ?? fetch);
      this.cache = { at: now, items };
      this.lastError = null;
      return items;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = { at: now, message };
      log.warn(`CommunityProvider: catalog fetch failed: ${message}`);
      return this.cache?.items ?? [];
    }
  }

  private toCatalogItem(it: CommunityCatalogItem): CatalogItem {
    const id = communityItemId(it);
    const author = it.publisher.display_name || it.publisher.handle;
    const manifest: ExtensionManifest = {
      $schema: "kernl://extension/v1",
      id,
      slug: it.slug,
      name: it.name,
      version: it.version,
      type: (it.ext_type ?? "module") as ExtensionManifest["type"],
      description: it.description ?? "",
      author,
      // The bundle's own manifest is what installs; this one only fills the card.
      license: it.license ?? "",
      ...(it.publisher.url ? { author_url: it.publisher.url } : {}),
      icon: it.icon ?? "🧩",
      category: it.category ?? "utility",
      tags: ["community"],
      permissions: it.permissions as ExtensionManifest["permissions"],
    };

    return {
      id,
      slug: it.slug,
      origin: {
        provider: this.name,
        source: {
          type: "url",
          url: `${this.opts.storeUrl.replace(/\/+$/, "")}/store/community/download?slug=${encodeURIComponent(it.slug)}`,
        },
      },
      manifest,
      status: "available",
      price_cents: 0,
      currency: "USD",
      install_count: 0,
      avg_rating: 0,
      review_count: 0,
      featured: false,
      verified: false,
      trust: "reviewed",
      publisher: {
        handle: it.publisher.handle,
        display_name: author,
        url: it.publisher.url ?? null,
      },
    };
  }
}

function applyFilter(items: CatalogItem[], filter?: CatalogFilter): CatalogItem[] {
  let out = items;
  if (filter?.type) out = out.filter((i) => i.manifest.type === filter.type);
  if (filter?.category) out = out.filter((i) => i.manifest.category === filter.category);
  if (filter?.query) {
    const q = filter.query.toLowerCase();
    out = out.filter((i) =>
      [i.slug, i.manifest.name, i.manifest.description, i.publisher?.display_name, ...(i.manifest.tags ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }
  if (filter?.limit) out = out.slice(0, filter.limit);
  return out;
}
