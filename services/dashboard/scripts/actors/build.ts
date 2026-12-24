/** bun scripts/actors/build.ts [id…] → static/office3d/actors/<id>.bin and src/lib/actors/cast.json. `all.sh` does everyone. */
import { mkdirSync } from "node:fs";
import { sculpt } from "./sculpt.ts";
import { LOOKS } from "./looks.ts";
const out = `${import.meta.dir}/../../static/office3d/actors`; mkdirSync(out, { recursive: true });
const only = process.argv.slice(2);
for (const l of LOOKS) {
  if (only.length && !only.includes(l.id)) continue; const t = performance.now(), d = l.dress(), { near, far } = sculpt(d.parts, d.pieces);
  const parts: ArrayBufferView[] = []; const sizes: number[] = []; for (const b of [near, far]) for (const a of [b.position, b.normal, b.paint, b.bones, b.index]) { parts.push(a); sizes.push(a.length); }
  let n = 0; const at = parts.map((p) => { const o = n; n += (p.byteLength + 3) & ~3; return o; }), buf = new Uint8Array(40 + n); new Uint32Array(buf.buffer, 0, 10).set(sizes); parts.forEach((p, i) => buf.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), 40 + at[i]!));
  await Bun.write(`${out}/${l.id}.bin`, buf); console.log(l.id.padEnd(18), `${near.index.length / 3} / ${far.index.length / 3} triangles`, `${near.position.length / 3} points`, `${(buf.length / 1024) | 0} KB`, `${Math.round(performance.now() - t)} ms`);
}
await Bun.write(`${import.meta.dir}/../../src/lib/actors/cast.json`, `[\n${LOOKS.map(({ id, build, tints }) => `  ${JSON.stringify({ id, build, tints })}`).join(",\n")}\n]\n`);
