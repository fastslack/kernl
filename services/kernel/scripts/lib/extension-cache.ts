import { brandEnv } from "../../src/sdk/brand-env.js";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = resolve(dir, e.name);
    return e.isDirectory() ? files(path) : [path];
  });
}

// Read the compiler's dependency graph, including transitive shared imports.
// Rehash outputs as well so a stale cache never hides a partial build.
export function bundleCache(root: string, dir: string, kind: "frontend" | "backend", tools = root) {
  const front = kind === "frontend";
  const cache = resolve(root, ".extension-cache", createHash("sha256").update(dir + kind).digest("hex"));
  mkdirSync(dirname(cache), { recursive: true });
  const meta = cache + "." + process.pid + ".json";
  const output = resolve(dir, kind, "entry.js");
  const world = resolve(dir, "frontend/src/world.ts");
  function fingerprint(inputs: string[]) {
    const paths = [
      ...inputs, output, import.meta.path, resolve(root, "scripts/build-extensions.ts"),
      ...files(resolve(dir, front ? "frontend/src" : "_module")),
      ...[root, tools].flatMap(base => ["bun.lock", "package-lock.json", "package.json", "tsconfig.json", "bunfig.toml"]
        .map(name => resolve(base, name)).filter(existsSync)),
    ];
    if (front) {
      paths.push(resolve(tools, "scripts/build-ext-frontend.mjs"));
      if (existsSync(world)) paths.push(resolve(dir, "frontend/world.js"));
    } else paths.push(...files(resolve(dir, "backend/seed")));
    const hash = createHash("sha256").update(JSON.stringify([Bun.version, process.arch, process.platform, process.env.NODE_ENV, process.cwd()]));
    for (const path of [...new Set(paths)].sort()) {
      const data = readFileSync(path);
      hash.update(JSON.stringify([path, data.length])).update(data);
    }
    return hash.digest("hex");
  }
  return {
    meta,
    fresh() {
      if (brandEnv("REBUILD_ALL") === "1") return false;
      try {
        const { inputs, digest } = JSON.parse(readFileSync(cache, "utf8"));
        return digest === fingerprint(inputs);
      } catch { return false; }
    },
    save() {
      const graph = JSON.parse(readFileSync(meta, "utf8"));
      const inputs = Object.keys(graph.inputs).map(p => resolve(p)).filter(p => statSync(p).isFile());
      writeFileSync(cache, JSON.stringify({ inputs, digest: fingerprint(inputs) }));
    },
  };
}
