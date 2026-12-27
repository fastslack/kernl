import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleCache } from "../scripts/lib/extension-cache.js";

test("cache follows compiler inputs and rejects stale outputs or a new entry point", () => {
  const root = mkdtempSync(join(tmpdir(), "extension-cache-"));
  const dir = join(root, "sample");
  const shared = join(root, "shared.ts");
  const output = join(dir, "frontend/entry.js");
  try {
    mkdirSync(join(dir, "frontend/src"), { recursive: true });
    mkdirSync(join(root, "scripts"));
    for (const f of [shared, output, join(root, "scripts/build-extensions.ts"), join(root, "scripts/build-ext-frontend.mjs")]) {
      writeFileSync(f, "original");
    }
    const cache = bundleCache(root, dir, "frontend");
    expect(cache.fresh()).toBe(false);
    writeFileSync(cache.meta, JSON.stringify({ inputs: { [shared]: true } }));
    cache.save();
    writeFileSync(join(root, "unrelated.ts"), "changed");
    expect(cache.fresh()).toBe(process.env.LIFEKERNL_REBUILD_ALL !== "1");
    writeFileSync(shared, "changed");
    expect(cache.fresh()).toBe(false);
    writeFileSync(shared, "original");
    writeFileSync(output, "changed");
    expect(cache.fresh()).toBe(false);
    writeFileSync(output, "original");
    writeFileSync(join(dir, "frontend/src/world.ts"), "new");
    expect(cache.fresh()).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
