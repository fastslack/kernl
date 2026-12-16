import { expect, test } from "bun:test";
import { syncDirectories } from "../assets/extensions/leisure/cinema/_module/directory-sync.js";

test("directory sync isolates relay failures and counts each subscription outcome", async () => {
  const ids = ["created", "unreachable", "stale", "rejected:signature", "updated", "empty"];
  const synced: string[] = [];
  const calls: string[] = [];
  const result = await syncDirectories({
    listSubscriptions: () => ids.map(directory_id => ({
      directory_id, owner_pubkey: "owner", subscribed_at: "", last_synced_at: null,
    })),
    applyFederated: ({ directoryId }) => {
      if (directoryId === "created" || directoryId === "updated" || directoryId === "stale") return directoryId;
      return "rejected:signature";
    },
    markSynced: id => { synced.push(id); },
  }, {
    async discover({ directoryId: id, ownerPubkey, limit }) {
      calls.push(`${ownerPubkey}/${id}/${limit}`);
      if (id === "unreachable") throw new Error("relay unavailable");
      if (!id || id === "empty") return [];
      return [{
        eventId: id, signerPubkey: "owner", createdAtSec: 1, directoryId: id,
        payload: {
          id, schema: 1, owner_pubkey: "owner", title: id, description: "", category: "",
          cover_identifier: "", visibility: "public", items: [], collaborators: [],
          version: 1, created_at: "", updated_at: "",
        },
      }];
    },
  });
  expect(calls).toEqual(ids.map(id => `owner/${id}/1`));
  expect(synced).toEqual(ids.filter(id => id !== "unreachable"));
  expect(result).toEqual({ subscriptions: 6, pulled: 4, created: 1, updated: 1, stale: 1, rejected: 1, errors: 1 });
});
