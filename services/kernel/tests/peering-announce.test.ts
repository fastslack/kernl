/**
 * What LifeKernl says about itself on public relays: nothing until a friend is
 * trusted, never the machine's name or a local address in the clear, and
 * withdrawn when the last friend goes. No sockets — the pool is a stand-in.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import type { Event as NostrEvent } from "nostr-tools/core";
import { NostrIdentity } from "../src/core/nostr/nostr-identity.js";
import { PeeringService } from "../src/core/peering/service.js";
import { MAX_RETRACT_ATTEMPTS } from "../src/core/peering/announce.js";
import { DEFAULT_PRIORITY, PUBLIC_NAME, buildDescriptor, openSealed, publicDescriptor, verifyDescriptor } from "../src/core/peering/descriptor.js";
import { PeerResolver, buildReach } from "../src/core/peering/resolver.js";
import { FriendsStore } from "../src/core/peering/friends-store.js";
import { NostrRelayPool } from "../src/sdk/nostr-relay-pool.js";
import { isPrivateHost } from "../src/core/peering/lan.js";

const HOST = hostname().replace(/\.local$/, "");
const LAN = "http://192.168.77.5:3086";
const ident = () => NostrIdentity.fromEd25519Seed(new Uint8Array(randomBytes(32)));

function fakePool(down: string[] = []) {
  const sent: NostrEvent[] = [];
  let lookups = 0;
  return {
    sent,
    lookups: () => lookups,
    publish: async (e: NostrEvent) => {
      sent.push(e);
      return ["wss://a", "wss://b"].map((relay) => ({ relay, ok: !down.includes(relay) }));
    },
    querySync: async () => { lookups++; return []; },
  };
}

function kernel(pool: ReturnType<typeof fakePool>, db = new Database(":memory:")) {
  const s = PeeringService.create({
    sqlite: db as never, encryptionKey: "", version: "t", port: 3086, dataDir: "/nonexistent-kernl-test", pool: pool as never,
  })!;
  return { s, db };
}

/** A key made by an earlier run, as an upgraded install has. */
function oldInstall(): Database {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE kernel_nostr_seed (id TEXT PRIMARY KEY CHECK (id = 'default'), seed_hex TEXT NOT NULL, created_at TEXT NOT NULL)");
  db.prepare("INSERT INTO kernel_nostr_seed VALUES ('default', ?, '2026-01-01T00:00:00.000Z')").run(randomBytes(32).toString("hex"));
  return db;
}

// Other suites leave these set; ours must see exactly one address.
const saved = { KERNEL_LAN_URL: process.env.KERNEL_LAN_URL, KERNEL_PUBLIC_URL: process.env.KERNEL_PUBLIC_URL };
beforeAll(() => {
  process.env.KERNEL_LAN_URL = LAN;
  delete process.env.KERNEL_PUBLIC_URL;
});
const running: PeeringService[] = [];
afterEach(() => {
  for (const s of running.splice(0)) s.stop();
  PeeringService.current = null;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
async function started(pool: ReturnType<typeof fakePool>, db?: Database) {
  const k = kernel(pool, db);
  running.push(k.s);
  await k.s.start();
  await k.s.announcer!.sync();
  return k;
}

describe("announcing presence", () => {
  it("a new install without friends says nothing, even when tor changes", async () => {
    const pool = fakePool();
    const { s } = await started(pool);
    s.refresh("http://abcdefghij.onion");
    s.friends.add({ npub: ident().npub() }); // pending is not trusted
    await s.announcer!.sync();
    expect(pool.sent).toEqual([]);
    expect(pool.lookups()).toBe(0);
  });

  it("announces on the first trusted friend, without the name or local address in the clear", async () => {
    const pool = fakePool();
    const { s } = await started(pool);
    const friend = ident();
    s.friends.add({ npub: friend.npub(), trust: "trusted" });
    await s.announcer!.sync();
    const text = JSON.stringify(pool.sent);
    expect(pool.sent.length).toBeGreaterThan(0);
    expect(text).not.toContain("192.168.");
    if (HOST.length > 3) expect(text).not.toContain(HOST);

    const seen = verifyDescriptor(pool.sent.at(-1)!, { expectNpub: s.selfNpub() })!;
    expect(seen.name).toBe(PUBLIC_NAME);
    expect(openSealed(seen, friend.secretKey).reach.map((r) => r.url)).toEqual([LAN]);
    expect(openSealed(seen, ident().secretKey).reach).toEqual([]);
    // The page everyone on the network can open says no more than the relays do.
    expect(JSON.stringify(s.currentDescriptor())).not.toContain("192.168.");
    expect(s.ownDescriptor().reach.map((r) => r.url)).toEqual([LAN]);
  });

  it("a revoked friend cannot read the next announcement", async () => {
    const pool = fakePool();
    const { s } = await started(pool);
    const [a, b] = [ident(), ident()];
    s.friends.add({ npub: a.npub(), trust: "trusted" });
    s.friends.add({ npub: b.npub(), trust: "trusted" });
    s.friends.update(a.npub(), { trust: "revoked" });
    await s.announcer!.sync();
    const last = verifyDescriptor(pool.sent.at(-1)!)!;
    expect(openSealed(last, a.secretKey).reach).toEqual([]);
    expect(openSealed(last, b.secretKey).reach).toHaveLength(1);
  });

  it("withdraws when the last friend is removed, and comes back later", async () => {
    const pool = fakePool();
    const { s } = await started(pool);
    const friend = ident();
    s.friends.add({ npub: friend.npub(), trust: "trusted" });
    await s.announcer!.sync();
    s.friends.remove(friend.npub());
    await s.announcer!.sync();
    const [blank, del] = pool.sent.slice(-2);
    expect([blank.kind, blank.content, del.kind]).toEqual([30078, "", 5]);
    const n = pool.sent.length;
    await s.announcer!.sync();
    expect(pool.sent).toHaveLength(n); // once is enough

    s.friends.add({ npub: friend.npub(), trust: "trusted" });
    await s.announcer!.sync();
    expect(pool.sent.at(-1)!.created_at).toBeGreaterThan(del.created_at);
  });

  it("an upgraded install without friends withdraws what the old version published, once", async () => {
    const pool = fakePool();
    const db = oldInstall();
    await started(pool, db);
    expect(pool.sent.map((e) => e.kind)).toEqual([30078, 5]);
    const again = fakePool();
    await started(again, db);
    expect(again.sent).toEqual([]);
  });

  it("stops asking a relay that never answers", async () => {
    const pool = fakePool(["wss://b"]);
    const { s } = await started(pool, oldInstall());
    for (let i = 0; i < 10; i++) await s.announcer!.sync();
    expect(pool.sent).toHaveLength(MAX_RETRACT_ATTEMPTS * 2);
  });
});

describe("relay pool", () => {
  it("does not count a relay it could not connect to", async () => {
    const pool = new NostrRelayPool(["ws://127.0.0.1:9"]);
    const e = ident().signEvent({ kind: 1, created_at: 1, tags: [], content: "" });
    expect((await pool.publish(e)).map((o) => o.ok)).toEqual([false]);
    pool.close();
  });
});

describe("a friend reading it", () => {
  it("remembers the local address found on the page, not the public form", async () => {
    const { s } = await started(fakePool());
    const me = ident();
    s.friends.add({ npub: me.npub(), trust: "trusted" });
    const friends = new FriendsStore(new Database(":memory:") as never);
    friends.add({ npub: s.selfNpub(), trust: "trusted" });
    friends.setManualUrl(s.selfNpub(), LAN);
    const resolver = new PeerResolver({
      friends,
      fetchImpl: async () => new Response(JSON.stringify(s.currentDescriptor())),
      open: (d) => openSealed(d, me.secretKey),
    });
    expect((await resolver.resolve(s.selfNpub()))?.descriptor.reach.map((r) => r.url)).toEqual([LAN]);
    const cached = JSON.parse(friends.presence(s.selfNpub())!.descriptor);
    expect(cached.reach[0].url).toBe(LAN);
    expect(cached.sealed).toBeUndefined();
  });
});

describe("the public form", () => {
  it("keeps an onion and a public URL, and drops a private one", () => {
    const id = ident();
    const reach = (directUrl: string) => publicDescriptor(buildDescriptor(id, {
      name: "x", version: "1", reach: buildReach({ lanUrl: LAN, directUrl, onionUrl: "http://abcdefghij.onion", priorities: DEFAULT_PRIORITY }),
    }), id.secretKey, []).reach.map((r) => r.kind);
    expect(reach("https://kernl.example.com")).toEqual(["direct", "onion"]);
    expect(reach("http://10.0.0.4:3086")).toEqual(["onion"]);
  });

  it("knows a private host", () => {
    for (const h of ["localhost", "nas", "mac.local", "192.168.1.2", "100.100.1.1", "127.0.0.1", "[::1]", "[fd00::1]", "pc.tail1.ts.net"]) expect(isPrivateHost(h)).toBe(true);
    for (const h of ["example.com", "8.8.8.8", "abcdefghij.onion", "[2a00::1]"]) expect(isPrivateHost(h)).toBe(false);
  });
});
