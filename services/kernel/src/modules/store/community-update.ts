/**
 * Automatic updates for community extensions.
 *
 * An installed community extension moves to a newer reviewed version on its
 * own only when that version asks for no permission the installed one did not
 * already have. One that asks for more waits: the dashboard offers the update
 * with the permissions dialog, and nothing changes until the user agrees.
 *
 * Only copies that came from the community store are touched — a local
 * build of a community extension (its author testing it, say) is left alone.
 */

import { isNewer } from "../../core/semver.js";
import type { ExtensionService } from "../extensions/service.js";
import type { InstalledExtension } from "../extensions/types.js";
import type { CommunityProvider } from "../marketplace/catalog/community-provider.js";
import {
  installCommunityItem,
  installedPermissions,
  newPermissions,
} from "../marketplace/catalog/community-install.js";

export interface CommunityUpdateReport {
  updated: Array<{ slug: string; from: string; to: string; ok: boolean; error?: string }>;
  /** Newer versions that ask for new permissions — they wait for the user. */
  needsConsent: Array<{ slug: string; version: string; permissions: string[] }>;
  catalogError?: string;
}

/** Whether a row was installed from the community store. */
export function fromCommunityStore(row: InstalledExtension): boolean {
  try {
    const src = JSON.parse(row.source_json) as { type?: string; url?: string };
    return src.type === "url" && typeof src.url === "string" && src.url.includes("/store/community/download");
  } catch {
    return false;
  }
}

export async function runCommunityUpdates(deps: {
  provider: CommunityProvider;
  extensionService: ExtensionService;
}): Promise<CommunityUpdateReport> {
  const report: CommunityUpdateReport = { updated: [], needsConsent: [] };
  const installed = deps.extensionService.list().filter(fromCommunityStore);
  if (installed.length === 0) return report;

  await deps.provider.refresh().catch(() => {});
  const catalogError = deps.provider.getLastError();
  if (catalogError) return { ...report, catalogError };
  const items = await deps.provider.list();

  for (const row of installed) {
    const item = items.find((i) => i.slug === row.slug);
    if (!item || !isNewer(item.manifest.version, row.version)) continue;

    const added = newPermissions((item.manifest.permissions ?? []).map(String), installedPermissions(row));
    if (added.length > 0) {
      report.needsConsent.push({ slug: row.slug, version: item.manifest.version, permissions: added });
      continue;
    }

    try {
      const after = await installCommunityItem({
        provider: deps.provider,
        extensionService: deps.extensionService,
        item,
        installed: row,
      });
      report.updated.push({ slug: row.slug, from: row.version, to: after.version, ok: true });
    } catch (err) {
      report.updated.push({
        slug: row.slug,
        from: row.version,
        to: item.manifest.version,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return report;
}
