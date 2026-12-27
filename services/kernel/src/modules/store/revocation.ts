/**
 * Revocation of community extensions.
 *
 * LifeKernl can take back a version it reviewed (`GET /store/community/revoked`).
 * An installed copy of a revoked version is disabled with
 * `disabled_reason = "revoked"` and the user is told why. Nothing is deleted.
 *
 * Only rows whose trust is "reviewed" are affected: those are the ones LifeKernl
 * vouched for. A user who turns a revoked version back on gets it as
 * "unverified" (ExtensionService.enable), so the same revocation does not
 * disable it again.
 *
 * The list is fetched when there is at least one reviewed install — a kernel
 * with none makes no request — and the last copy is kept in
 * `community_revocations`, so a start without network still applies it.
 */

import type { SqliteDb } from "../../core/db/sqlite.js";
import { log } from "../../core/logger.js";
import type { ExtensionService } from "../extensions/service.js";
import type { InstalledExtension } from "../extensions/types.js";
import { fetchRevokedList, type RevokedEntry } from "./community.js";

export interface RevokedInstall {
  row: InstalledExtension;
  entry: RevokedEntry;
}

/** Installed rows that the list revokes and that are not marked revoked yet. */
export function revokedInstalls(rows: readonly InstalledExtension[], list: readonly RevokedEntry[]): RevokedInstall[] {
  const out: RevokedInstall[] = [];
  for (const row of rows) {
    if (row.trust !== "reviewed" || row.disabled_reason === "revoked") continue;
    const entry = list.find((e) => e.slug === row.slug && e.versions.includes(row.version));
    if (entry) out.push({ row, entry });
  }
  return out;
}

export function loadCachedRevocations(db: SqliteDb): RevokedEntry[] {
  try {
    const row = db.prepare("SELECT items_json FROM community_revocations WHERE id = 1").get() as
      | { items_json: string }
      | undefined;
    const parsed = row ? (JSON.parse(row.items_json) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as RevokedEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedRevocations(db: SqliteDb, items: readonly RevokedEntry[], now = new Date().toISOString()): void {
  db.prepare(
    `INSERT INTO community_revocations (id, items_json, fetched_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET items_json = excluded.items_json, fetched_at = excluded.fetched_at`,
  ).run(JSON.stringify(items), now);
}

export interface RevocationCheckDeps {
  storeUrl: string;
  db: SqliteDb;
  extensionService: ExtensionService;
  /** Told once per revoked install. Failures are swallowed. */
  notify?: (title: string, body: string) => unknown;
  fetchImpl?: typeof fetch;
  /** The boot path passes a short one so an offline start is not held up. */
  timeoutMs?: number;
}

export interface RevocationCheckReport {
  /** Whether the list came from the store (false: the cached copy, or none needed). */
  fetched: boolean;
  /** Set when the store could not be reached. */
  error?: string;
  revoked: Array<{ slug: string; version: string; reason: string }>;
}

/**
 * Fetch the list (falling back to the cached copy), and disable every
 * reviewed install it revokes. Never throws.
 */
export async function checkRevocations(deps: RevocationCheckDeps): Promise<RevocationCheckReport> {
  const reviewed = deps.extensionService.list().filter((r) => r.trust === "reviewed");
  if (reviewed.length === 0) return { fetched: false, revoked: [] };

  let list: RevokedEntry[];
  let fetched = false;
  let error: string | undefined;
  try {
    list = await fetchRevokedList(deps.storeUrl, deps.fetchImpl ?? fetch, deps.timeoutMs);
    saveCachedRevocations(deps.db, list);
    fetched = true;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    list = loadCachedRevocations(deps.db);
    log.warn(`Revocation list unavailable (${error}); using the last copy (${list.length} entries)`);
  }

  const report: RevocationCheckReport = { fetched, error, revoked: [] };
  for (const { row, entry } of revokedInstalls(reviewed, list)) {
    try {
      deps.extensionService.revoke(row.id, entry.reason);
      report.revoked.push({ slug: row.slug, version: row.version, reason: entry.reason });
    } catch (err) {
      log.warn(`Could not disable revoked ${row.slug} ${row.version}: ${err instanceof Error ? err.message : err}`);
      continue;
    }
    try {
      await deps.notify?.(
        `${row.name} was disabled`,
        `LifeKernl revoked version ${row.version} of ${row.name}` +
          (entry.reason ? `: ${entry.reason}` : ".") +
          `\nIts data was kept. You can turn it back on in Extensions, where it will run as unverified, ` +
          `or update it once a new version is reviewed.`,
      );
    } catch {
      /* non-fatal */
    }
  }
  return report;
}
