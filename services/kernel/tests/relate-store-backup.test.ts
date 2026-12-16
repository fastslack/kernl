/**
 * The copy a file store gets before a Relate client that never opened it
 * does. Relate 1.6.0 rewrites a 1.4.0 store one way, and nothing in the store
 * says which client wrote it, so the driver keeps that beside it and copies
 * the store when it changes.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  RelateGraphDriver,
  backupBeforeClientChange,
  markRelateVersion,
  relateBackupPath,
  relateClientVersion,
  relateVersionMarker,
  type RelateModule,
  type RelateResult,
} from "../src/core/db-drivers/builtins/relate-graph-driver.js";

let dir: string;
let store: string;

/** A directory store with a manifest, a part file and a lock file. */
function makeStore(): void {
  mkdirSync(path.join(store, "nodes"), { recursive: true });
  writeFileSync(path.join(store, "manifest.json"), '{"format_version":9}');
  writeFileSync(path.join(store, "nodes", "0.parquet"), "nodes");
  writeFileSync(path.join(store, ".relate.lock"), "pid 123");
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "kernl-relate-backup-"));
  store = path.join(dir, "graph");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("backupBeforeClientChange", () => {
  it("copies a store that predates the marker, without its lock", () => {
    makeStore();
    const backup = backupBeforeClientChange(store, "1.6.0");
    expect(backup).toBe(relateBackupPath(store, "1.6.0"));
    expect(readFileSync(path.join(backup!, "manifest.json"), "utf8")).toBe('{"format_version":9}');
    expect(readFileSync(path.join(backup!, "nodes", "0.parquet"), "utf8")).toBe("nodes");
    expect(existsSync(path.join(backup!, ".relate.lock"))).toBe(false);
  });

  it("does nothing when the same client opened it last", () => {
    makeStore();
    markRelateVersion(store, "1.6.0");
    expect(backupBeforeClientChange(store, "1.6.0")).toBeNull();
    expect(existsSync(relateBackupPath(store, "1.6.0"))).toBe(false);
  });

  it("copies on the next upgrade and keeps only that copy", () => {
    makeStore();
    backupBeforeClientChange(store, "1.6.0");
    markRelateVersion(store, "1.6.0");
    const next = backupBeforeClientChange(store, "1.7.0");
    expect(next).toBe(relateBackupPath(store, "1.7.0"));
    expect(readdirSync(dir).filter((n) => n.includes(".before-relate-"))).toEqual(["graph.before-relate-1.7.0"]);
  });

  it("never overwrites a copy already taken for that version", () => {
    makeStore();
    backupBeforeClientChange(store, "1.6.0");
    // The open failed before the marker was written; the kernel starts again.
    writeFileSync(path.join(store, "manifest.json"), '{"format_version":10}');
    expect(backupBeforeClientChange(store, "1.6.0")).toBeNull();
    expect(readFileSync(path.join(relateBackupPath(store, "1.6.0"), "manifest.json"), "utf8")).toBe('{"format_version":9}');
  });

  it("leaves a fresh store, memory and an unknown client alone", () => {
    expect(backupBeforeClientChange(store, "1.6.0")).toBeNull();
    expect(backupBeforeClientChange(":memory:", "1.6.0")).toBeNull();
    makeStore();
    expect(backupBeforeClientChange(store, null)).toBeNull();
    expect(readdirSync(dir)).toEqual(["graph"]);
  });

  it("copies a single-file store too", () => {
    const file = path.join(dir, "graph.rl");
    writeFileSync(file, "rl");
    expect(backupBeforeClientChange(file, "1.6.0")).toBe(relateBackupPath(file, "1.6.0"));
    expect(readFileSync(relateBackupPath(file, "1.6.0"), "utf8")).toBe("rl");
  });
});

describe("relateClientVersion", () => {
  const saved = process.env.RELATE_CLIENT_MODULE;
  afterEach(() => {
    if (saved === undefined) delete process.env.RELATE_CLIENT_MODULE;
    else process.env.RELATE_CLIENT_MODULE = saved;
  });

  it("reads the version of an explicit client from its package.json", () => {
    const client = path.join(dir, "client");
    mkdirSync(client);
    writeFileSync(path.join(client, "package.json"), JSON.stringify({ name: "@relate/relate", version: "9.9.9" }));
    writeFileSync(path.join(client, "index.js"), "");
    process.env.RELATE_CLIENT_MODULE = path.join(client, "index.js");
    expect(relateClientVersion()).toBe("9.9.9");
  });

  it("does not take another package's version for the client's", () => {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "something-else", version: "1.0.0" }));
    process.env.RELATE_CLIENT_MODULE = path.join(dir, "index.js");
    expect(relateClientVersion()).toBeNull();
  });
});

describe("RelateGraphDriver.start on a file store", () => {
  const saved = { db: process.env.RELATE_DATABASE, client: process.env.RELATE_CLIENT_MODULE };
  afterEach(() => {
    for (const [k, v] of [["RELATE_DATABASE", saved.db], ["RELATE_CLIENT_MODULE", saved.client]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("copies the store before the open and records the client after it", async () => {
    makeStore();
    const client = path.join(dir, "client");
    mkdirSync(client);
    writeFileSync(path.join(client, "package.json"), JSON.stringify({ name: "@relate/relate", version: "1.6.0" }));
    writeFileSync(path.join(client, "index.js"), "");
    process.env.RELATE_CLIENT_MODULE = path.join(client, "index.js");

    const seenAtOpen: boolean[] = [];
    const ok: RelateResult = { columns: ["ok"], rows: [{ ok: 1 }] };
    const mod: RelateModule = {
      Database: {
        open() {
          seenAtOpen.push(existsSync(relateBackupPath(store, "1.6.0")));
          return {
            connect: () => ({ queryAsync: async () => ok, query: () => ok }),
            checkpoint: () => {},
          };
        },
      },
    };
    const driver = new RelateGraphDriver(async () => mod);
    driver.configure({ path: store });
    await driver.start();

    expect(seenAtOpen).toEqual([true]);
    expect(readFileSync(relateVersionMarker(store), "utf8").trim()).toBe("1.6.0");
  });
});
