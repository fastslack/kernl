// Run after vite build. Static JS per page, deduplicated against the layout.
import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolve } from "node:path";

const root = ".svelte-kit/output/client";
const manifest = JSON.parse(readFileSync(resolve(root, ".vite/manifest.json"), "utf8"));
const nodes = new Map();
for (const id of Object.keys(manifest)) {
  const match = id.match(/\/nodes\/(\d+)[.]js$/);
  if (!match) continue;
  const source = readFileSync(`.svelte-kit/generated/client/nodes/${match[1]}.js`, "utf8");
  const route = source.match(/\/routes\/(.*?)\+page[.]svelte/);
  if (route) nodes.set(route[1].replace(/\/$/, ""), id);
  if (source.includes("/routes/+layout.svelte")) nodes.set("layout", id);
}
function size(ids, exclude = new Set()) {
  const seen = new Set(exclude);
  let total = 0;
  function visit(id) {
    if (seen.has(id)) return;
    seen.add(id);
    const chunk = manifest[id];
    if (!chunk) throw new Error("Missing build entry " + id);
    if (chunk.file.endsWith(".js")) total += gzipSync(readFileSync(resolve(root, chunk.file))).length;
    for (const dep of chunk.imports ?? []) visit(dep);
  }
  ids.forEach(visit);
  return { seen, kib: Math.ceil(total / 1024) };
}
function report(label, kib, limit) {
  console.log(label, kib, "KiB gzip /", limit);
  if (kib > limit) process.exitCode = 1;
}
const entries = Object.keys(manifest).filter(id => manifest[id].isEntry && !id.includes("/nodes/"));
const base = size([...entries, nodes.get("layout")]);
report("layout", base.kib, 215);
for (const language of ["es", "nl"]) {
  const extra = size([`src/lib/i18n/bundle-${language}.ts`], base.seen);
  report("layout + " + language, base.kib + extra.kib, 270);
}
for (const [route, limit] of Object.entries({ today: 20, "agents-flow": 600, mail: 55, settings: 180, extensions: 115 })) {
  report("+" + route, size([nodes.get(route)], base.seen).kib, limit);
}
const sources = readdirSync("src", { recursive: true }).filter(p => /[.](svelte|ts|css)$/.test(p) && !p.endsWith(".test.ts"));
const lines = sources.map(p => [p, readFileSync(resolve("src", p), "utf8").trimEnd().split("\n").length]);
console.log("Dashboard source lines", lines.reduce((n, [, count]) => n + count, 0));
console.table(lines.sort((a, b) => b[1] - a[1]).slice(0, 5));
