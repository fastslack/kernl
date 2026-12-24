/**
 * Publishing where this instance can be reached, and finding out where a
 * friend went.
 *
 * This is the piece that makes the whole thing NAT-independent. An instance
 * behind a phone's tether has no stable address, but it can always *push* a
 * few hundred bytes to a public relay saying "this is me, here is my onion".
 * A friend who can reach none of the old URLs asks the relays and recovers on
 * its own — no re-pairing, no central directory, and no infrastructure we run.
 *
 * Nothing goes out until the owner trusts a friend, and it is withdrawn when the
 * last one goes. The payload is the same signed event served at /.well-known/kernl, so a
 * relay is a dumb carrier: it cannot alter what it stores.
 */
import type { Event as NostrEvent } from "nostr-tools/core";
import { log } from "../logger.js";
import type { SqliteDb } from "../db/sqlite.js";
import type { NostrRelayPool } from "../nostr/nostr-relay-pool.js";
import { PRESENCE_KIND, PRESENCE_D_TAG, hexOf, verifyDescriptor } from "./descriptor.js";

/** Re-publish this often: relays drop old replaceable events over time. */
export const REPUBLISH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h
export const LOOKUP_TIMEOUT_MS = 6_000;

/** How often withdrawing is tried before giving up on relays that never answer. */
export const MAX_RETRACT_ATTEMPTS = 5;

export interface AnnouncerDeps {
  pool: Pick<NostrRelayPool, "publish" | "querySync">;
  /** The current signed descriptor. A getter: reachability changes at runtime. */
  currentDescriptor: () => NostrEvent | null;
  /** Is there anyone to announce to? Nothing is published while false. */
  wanted: () => boolean;
  /** Events that take our presence off the relays, signed now. */
  retraction: () => NostrEvent[];
  state: PresenceState;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearTimer?: (t: ReturnType<typeof setInterval>) => void;
}

/** Remembers, across boots, whether relays may hold a presence of ours. */
export class PresenceState {
  /** `mayHavePublished`: what to assume the first time (an install from before this was tracked). */
  constructor(private db: SqliteDb, mayHavePublished: boolean) {
    db.exec("CREATE TABLE IF NOT EXISTS kernl_presence_state (id INTEGER PRIMARY KEY CHECK (id = 1), announced INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)");
    db.prepare("INSERT OR IGNORE INTO kernl_presence_state (id, announced) VALUES (1, ?)").run(mayHavePublished ? 1 : 0);
  }
  get(): { announced: number; attempts: number } {
    return this.db.prepare("SELECT announced, attempts FROM kernl_presence_state WHERE id = 1").get() as { announced: number; attempts: number };
  }
  set(announced: boolean, attempts = 0): void {
    this.db.prepare("UPDATE kernl_presence_state SET announced = ?, attempts = ? WHERE id = 1").run(announced ? 1 : 0, attempts);
  }
}

export class PresenceAnnouncer {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** One at a time, so a withdrawal cannot overtake the announcement before it. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private deps: AnnouncerDeps) {}

  /** Bring the relays up to date now and keep doing so. Safe to call twice. */
  start(): void {
    void this.sync();
    if (this.timer) return;
    const set = this.deps.setTimer ?? ((fn, ms) => setInterval(fn, ms));
    this.timer = set(() => void this.sync(), REPUBLISH_INTERVAL_MS);
  }

  stop(): void {
    if (!this.timer) return;
    const clear = this.deps.clearTimer ?? ((t) => clearInterval(t));
    clear(this.timer);
    this.timer = null;
  }

  /**
   * With a trusted friend, announce. Without one, withdraw what may be out
   * there, and otherwise open no connection at all. Never throws.
   */
  sync(): Promise<void> {
    this.queue = this.queue.then(async () => {
      try {
        if (this.deps.wanted()) await this.publishOnce();
        else if (this.deps.state.get().announced) await this.retractOnce();
      } catch (err) {
        log.warn(`peering: presence sync failed: ${String(err)}`);
      }
    });
    return this.queue;
  }

  /** Being unable to announce is a degraded state, not a failure of the kernel. */
  private async publishOnce(): Promise<void> {
    const event = this.deps.currentDescriptor();
    if (!event) return;
    // Before, not after: a crash in between must still leave it to withdraw.
    this.deps.state.set(true);
    const outcomes = await this.deps.pool.publish(event);
    const ok = outcomes.filter((o) => o.ok).length;
    if (ok === 0) log.warn("peering: no relay accepted our presence announcement");
    else log.info(`peering: presence announced to ${ok}/${outcomes.length} relays`);
  }

  /** Done when every relay took it; a relay that never answers is retried a few times. */
  private async retractOnce(): Promise<void> {
    const attempts = this.deps.state.get().attempts + 1;
    const accepted = new Map<string, boolean>();
    for (const event of this.deps.retraction()) {
      for (const o of await this.deps.pool.publish(event)) accepted.set(o.relay, (accepted.get(o.relay) ?? false) || o.ok);
    }
    const all = accepted.size > 0 && [...accepted.values()].every(Boolean);
    this.deps.state.set(!(all || attempts >= MAX_RETRACT_ATTEMPTS), attempts);
    log.info(`peering: no trusted friends, presence withdrawn from ${[...accepted.values()].filter(Boolean).length}/${accepted.size} relays`);
  }

  /**
   * Where is this npub now? Returns the newest *verified* presence event, or
   * null. This is the resolver's `lookupPresence`.
   */
  async lookup(npub: string): Promise<NostrEvent | null> {
    const pubkey = hexOf(npub);
    if (!pubkey) return null;
    try {
      const events = await this.deps.pool.querySync(
        [
          {
            kinds: [PRESENCE_KIND],
            authors: [pubkey],
            "#d": [PRESENCE_D_TAG],
            limit: 4,
          },
        ],
        LOOKUP_TIMEOUT_MS,
      );
      // A relay can hand us anything; keep only what verifies as this peer,
      // then take the newest. Ordering by created_at is safe *because* every
      // candidate is signed by the key we asked for.
      const valid = events
        .filter((e) => verifyDescriptor(e, { expectNpub: npub }) !== null)
        .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));
      return valid[0] ?? null;
    } catch (err) {
      log.debug(`peering: presence lookup for ${npub} failed: ${String(err)}`);
      return null;
    }
  }
}
