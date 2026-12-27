import { log } from "@lifekernl/extension-sdk";
import type { CinemaDirectoriesService } from "./directories-service.js";
import type { NostrDirectoriesProvider } from "./discovery/nostr-directories-provider.js";

/** Sync independently so a failed subscription cannot block the rest. */
export async function syncDirectories(
  dirs: Pick<CinemaDirectoriesService, "listSubscriptions" | "applyFederated" | "markSynced">,
  provider: Pick<NostrDirectoriesProvider, "discover">,
  delayMs = 0,
) {
  const subs = dirs.listSubscriptions();
  let pulled = 0, created = 0, updated = 0, rejected = 0, stale = 0, errors = 0;

  for (const sub of subs) {
    try {
      const events = await provider.discover({
        ownerPubkey: sub.owner_pubkey,
        directoryId: sub.directory_id,
        limit: 1,
      });
      pulled += events.length;
      for (const ev of events) {
        const r = dirs.applyFederated({
          directoryId: ev.directoryId,
          signerPubkey: ev.signerPubkey,
          eventId: ev.eventId,
          eventCreatedAtSec: ev.createdAtSec,
          payload: ev.payload,
        });
        if (r === "created") created++;
        else if (r === "updated") updated++;
        else if (r === "stale") stale++;
        else if (r.startsWith("rejected")) rejected++;
      }
      dirs.markSynced(sub.directory_id, sub.owner_pubkey);
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    } catch (err) {
      errors++;
      log.warn(`cinema directory-sync: ${sub.directory_id} — ${err instanceof Error ? err.message : err}`);
    }
  }
  return { subscriptions: subs.length, pulled, created, updated, rejected, stale, errors };
}
