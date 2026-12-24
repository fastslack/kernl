/**
 * Friends — the instances this kernel shares with.
 *
 * The model is deliberately `authorized_keys`, not a social network: adding is
 * explicit on both sides, there is no request-over-the-wire a stranger could
 * send, and nothing is trusted until the user says so.
 */
import type { SqliteDb } from "../db/sqlite.js";
import { isoNow } from "../helpers.js";
import { hexOf, npubOf } from "./descriptor.js";

export type Trust = "pending" | "trusted" | "revoked";

export interface Friend {
  npub: string;
  pubkey_hex: string;
  petname: string;
  trust: Trust;
  added_by: "local" | "remote";
  note: string;
  last_seen_at: string | null;
  last_reach: string;
  last_error: string;
  /** Address the owner set by hand, tried before anything advertised. */
  manual_url: string;
  /** 1 when files from this friend are accepted without asking. */
  auto_accept: number;
  /**
   * The friend's Social persona (npub), learned from a link-proof they handed
   * us over peering. Empty when unknown. Never published.
   */
  persona_npub: string;
  created_at: string;
  updated_at: string;
}

export interface CachedPresence {
  npub: string;
  descriptor: string;
  fetched_at: string;
  source: "wellknown" | "nostr" | "manual";
}

const MIGRATION = `
CREATE TABLE IF NOT EXISTS kernl_friends (
  npub          TEXT PRIMARY KEY,
  pubkey_hex    TEXT NOT NULL,
  petname       TEXT NOT NULL DEFAULT '',
  trust         TEXT NOT NULL DEFAULT 'pending'
                CHECK (trust IN ('pending','trusted','revoked')),
  added_by      TEXT NOT NULL DEFAULT 'local'
                CHECK (added_by IN ('local','remote')),
  note          TEXT NOT NULL DEFAULT '',
  last_seen_at  TEXT,
  last_reach    TEXT NOT NULL DEFAULT '',
  last_error    TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kernl_friends_trust ON kernl_friends(trust);

CREATE TABLE IF NOT EXISTS kernl_presence (
  npub          TEXT PRIMARY KEY,
  descriptor    TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  source        TEXT NOT NULL
);
`;

export class FriendsStore {
  /** Listeners for a friend becoming trusted (added trusted, or pending/revoked → trusted). */
  private trustedListeners: Array<(npub: string) => void> = [];

  /** Listeners for the set of trusted friends changing, either way. */
  private trustChangeListeners: Array<() => void> = [];

  constructor(private db: SqliteDb) {
    this.db.exec(MIGRATION);
    const cols = this.db.prepare(`PRAGMA table_info(kernl_friends)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "manual_url")) {
      this.db.exec(`ALTER TABLE kernl_friends ADD COLUMN manual_url TEXT NOT NULL DEFAULT ''`);
    }
    if (!cols.some((c) => c.name === "auto_accept")) {
      this.db.exec(`ALTER TABLE kernl_friends ADD COLUMN auto_accept INTEGER NOT NULL DEFAULT 0`);
    }
    if (!cols.some((c) => c.name === "persona_npub")) {
      this.db.exec(`ALTER TABLE kernl_friends ADD COLUMN persona_npub TEXT NOT NULL DEFAULT ''`);
    }
  }

  /**
   * Run `cb` whenever a friend becomes trusted, whichever flow did it. The
   * listener runs after the row is written; its errors never reach the writer.
   */
  onTrusted(cb: (npub: string) => void): void {
    this.trustedListeners.push(cb);
  }

  /** Run `cb` whenever a friend starts or stops being trusted. */
  onTrustChange(cb: () => void): void {
    this.trustChangeListeners.push(cb);
  }

  private emitTrustChange(): void {
    for (const cb of this.trustChangeListeners) {
      try {
        cb();
      } catch {
        // a listener must never break the write that triggered it
      }
    }
  }

  private emitTrusted(npub: string): void {
    this.emitTrustChange();
    for (const cb of this.trustedListeners) {
      try {
        cb(npub);
      } catch {
        // a listener must never break the write that triggered it
      }
    }
  }

  // ── Friends ─────────────────────────────────────────────────

  list(): Friend[] {
    return this.db
      .prepare(`SELECT * FROM kernl_friends ORDER BY petname, npub`)
      .all() as Friend[];
  }

  /** Friends we actually share with. */
  trusted(): Friend[] {
    return this.db
      .prepare(`SELECT * FROM kernl_friends WHERE trust = 'trusted' ORDER BY petname, npub`)
      .all() as Friend[];
  }

  get(npub: string): Friend | undefined {
    return (
      (this.db.prepare(`SELECT * FROM kernl_friends WHERE npub = ?`).get(npub) as Friend | null) ??
      undefined
    );
  }

  /** Look up by the signing key, which is what arrives on the wire. */
  getByPubkey(pubkeyHex: string): Friend | undefined {
    return (
      (this.db
        .prepare(`SELECT * FROM kernl_friends WHERE pubkey_hex = ?`)
        .get(pubkeyHex.toLowerCase()) as Friend | null) ?? undefined
    );
  }

  /** True only for a friend explicitly marked trusted. The gate for everything. */
  isTrusted(pubkeyHex: string): boolean {
    return this.getByPubkey(pubkeyHex)?.trust === "trusted";
  }

  /**
   * Add a friend. Returns undefined when the npub is malformed. A revoked
   * friend is never silently resurrected — the user has to un-revoke it.
   */
  add(opts: {
    npub: string;
    petname?: string;
    note?: string;
    trust?: Trust;
    added_by?: "local" | "remote";
  }): Friend | undefined {
    const pubkeyHex = hexOf(opts.npub);
    if (!pubkeyHex) return undefined;
    const npub = npubOf(pubkeyHex); // normalise whatever casing came in
    const existing = this.get(npub);
    if (existing) return existing;

    const now = isoNow();
    this.db
      .prepare(
        `INSERT INTO kernl_friends
           (npub, pubkey_hex, petname, trust, added_by, note, last_reach, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '', ?, ?)`,
      )
      .run(
        npub,
        pubkeyHex,
        opts.petname ?? "",
        opts.trust ?? "pending",
        opts.added_by ?? "local",
        opts.note ?? "",
        now,
        now,
      );
    if ((opts.trust ?? "pending") === "trusted") this.emitTrusted(npub);
    return this.get(npub);
  }

  update(npub: string, patch: { petname?: string; note?: string; trust?: Trust }): Friend | undefined {
    const existing = this.get(npub);
    if (!existing) return undefined;
    this.db
      .prepare(`UPDATE kernl_friends SET petname=?, note=?, trust=?, updated_at=? WHERE npub=?`)
      .run(
        patch.petname ?? existing.petname,
        patch.note ?? existing.note,
        patch.trust ?? existing.trust,
        isoNow(),
        npub,
      );
    if (patch.trust === "trusted" && existing.trust !== "trusted") this.emitTrusted(npub);
    else if (patch.trust && patch.trust !== "trusted" && existing.trust === "trusted") this.emitTrustChange();
    return this.get(npub);
  }

  /** Set or clear (empty string) the hand-typed address. */
  setManualUrl(npub: string, url: string): Friend | undefined {
    if (!this.get(npub)) return undefined;
    this.db
      .prepare(`UPDATE kernl_friends SET manual_url=?, updated_at=? WHERE npub=?`)
      .run(url, isoNow(), npub);
    return this.get(npub);
  }

  setAutoAccept(npub: string, on: boolean): Friend | undefined {
    if (!this.get(npub)) return undefined;
    this.db.prepare(`UPDATE kernl_friends SET auto_accept=?, updated_at=? WHERE npub=?`).run(on ? 1 : 0, isoNow(), npub);
    return this.get(npub);
  }

  /** Set or clear (empty string) the persona proven by the friend's link-proof. */
  setPersona(npub: string, personaNpub: string): Friend | undefined {
    if (!this.get(npub)) return undefined;
    this.db.prepare(`UPDATE kernl_friends SET persona_npub=?, updated_at=? WHERE npub=?`).run(personaNpub, isoNow(), npub);
    return this.get(npub);
  }

  /** Persona pubkeys (hex) of trusted friends only. */
  trustedPersonas(): string[] {
    const rows = this.db
      .prepare(`SELECT persona_npub FROM kernl_friends WHERE trust = 'trusted' AND persona_npub <> ''`)
      .all() as Array<{ persona_npub: string }>;
    const out: string[] = [];
    for (const r of rows) {
      const hex = hexOf(r.persona_npub);
      if (hex && !out.includes(hex)) out.push(hex);
    }
    return out;
  }

  remove(npub: string): void {
    const wasTrusted = this.get(npub)?.trust === "trusted";
    this.db.prepare(`DELETE FROM kernl_friends WHERE npub = ?`).run(npub);
    this.db.prepare(`DELETE FROM kernl_presence WHERE npub = ?`).run(npub);
    if (wasTrusted) this.emitTrustChange();
  }

  /** Record a successful contact and the transport that worked. */
  markSeen(npub: string, reachUrl: string): void {
    this.db
      .prepare(`UPDATE kernl_friends SET last_seen_at=?, last_reach=?, last_error='', updated_at=? WHERE npub=?`)
      .run(isoNow(), reachUrl, isoNow(), npub);
  }

  /** Record why we could not reach them. Never throws into the caller's path. */
  markError(npub: string, message: string): void {
    this.db
      .prepare(`UPDATE kernl_friends SET last_error=?, updated_at=? WHERE npub=?`)
      .run(message.slice(0, 300), isoNow(), npub);
  }

  // ── Presence cache ──────────────────────────────────────────

  cachePresence(npub: string, descriptorJson: string, source: CachedPresence["source"]): void {
    this.db
      .prepare(
        `INSERT INTO kernl_presence (npub, descriptor, fetched_at, source)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(npub) DO UPDATE SET descriptor=excluded.descriptor,
                                         fetched_at=excluded.fetched_at,
                                         source=excluded.source`,
      )
      .run(npub, descriptorJson, isoNow(), source);
  }

  presence(npub: string): CachedPresence | undefined {
    return (
      (this.db.prepare(`SELECT * FROM kernl_presence WHERE npub = ?`).get(npub) as
        | CachedPresence
        | null) ?? undefined
    );
  }
}
