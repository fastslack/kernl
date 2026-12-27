#!/usr/bin/env bun
/**
 * lifekernl-ext — make, pack, try and publish LifeKernl extensions.
 *
 *   lifekernl-ext init <name> --publisher <handle>
 *   lifekernl-ext keygen <handle> [--force]
 *   lifekernl-ext pack [dir] [--out <dir>] [--key <path>]
 *   lifekernl-ext publish [dir] [--token <t>] [--store <url>] [--no-submit]
 *   lifekernl-ext dev [dir] [--kernel <url>] [--token <t>]
 */

import { brandEnv } from "./env.js";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { init } from "./init.js";
import { pack, PackError, type PackResult } from "./pack.js";
import { DEFAULT_KERNEL_URL, DEFAULT_STORE_URL, installIntoKernel, submitVersion, uploadVersion } from "./remote.js";
import { generatePublisherKey, keyPaths } from "./signing.js";
import { handleProblem } from "./manifest.js";

const USAGE = `lifekernl-ext — make, pack, try and publish LifeKernl extensions

  init <name> --publisher <handle>   New extension in ./<handle>-<name>
  keygen <handle> [--force]          Signing key pair in ~/.config/lifekernl/publisher/
  pack [dir] [--out <dir>]           Build, sign and write dist/<slug>-<version>.kernl
  publish [dir] [--no-submit]        Pack, upload to the store and send to review
  dev [dir]                          Pack unsigned and install into the local LifeKernl

Environment:
  LIFEKERNL_PUBLISHER        default --publisher for init
  LIFEKERNL_PUBLISHER_TOKEN  personal token from the developer portal (publish)
  LIFEKERNL_STORE_URL        store (default ${DEFAULT_STORE_URL})
  LIFEKERNL_URL              local kernel for dev (default ${DEFAULT_KERNEL_URL})
  LIFEKERNL_TOKEN            that kernel's KERNEL_AUTH_TOKEN, if it has one
`;

interface Parsed {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2) as [string, string | undefined];
      if (inline !== undefined) flags[k] = inline;
      else if (k.startsWith("no-")) flags[k.slice(3)] = false;
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) flags[k] = argv[++i]!;
      else flags[k] = true;
    } else if (a === "-h") {
      flags.help = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const str = (v: string | boolean | undefined): string | undefined => (typeof v === "string" ? v : undefined);
const shown = (p: string) => (relative(process.cwd(), p).startsWith("..") ? p : relative(process.cwd(), p) || ".");

function describePack(r: PackResult): string {
  const kb = (r.sizeBytes / 1024).toFixed(1);
  return `${shown(r.bundlePath)} (${kb} KB, sha256 ${r.sha256.slice(0, 12)}…, ${r.signed ? "signed" : "unsigned"})`;
}

export async function main(argv: string[], out = console): Promise<number> {
  const [command, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  if (!command || command === "help" || command === "--help" || command === "-h" || flags.help) {
    out.log(USAGE);
    return command ? 0 : 1;
  }

  switch (command) {
    case "init": {
      const name = positional[0];
      const publisher = str(flags.publisher) ?? brandEnv("PUBLISHER");
      if (!name || !publisher) {
        out.error("usage: lifekernl-ext init <name> --publisher <handle>");
        return 1;
      }
      const dir = await init({ name, publisher, description: str(flags.description), author: str(flags.author) });
      out.log(`Created ${shown(dir)}\n\n  cd ${shown(dir)}\n  bun install\n  bun run dev`);
      if (!existsSync(keyPaths(publisher).privateKey)) {
        out.log(`\nBefore publishing: lifekernl-ext keygen ${publisher}`);
      }
      return 0;
    }

    case "keygen": {
      const handle = positional[0];
      if (!handle) {
        out.error("usage: lifekernl-ext keygen <handle> [--force]");
        return 1;
      }
      const hp = handleProblem(handle);
      if (hp) {
        out.error(hp);
        return 1;
      }
      const k = await generatePublisherKey(handle, { force: flags.force === true });
      out.log(`Private key: ${k.privateKey} (keep it; never share it)\nPublic key:  ${k.publicKey}\n\nPaste this in the developer portal, under Keys:\n\n${k.publicPem}`);
      return 0;
    }

    case "pack": {
      const r = await pack({ dir: positional[0] ?? ".", outDir: str(flags.out), keyPath: str(flags.key), sign: flags.sign !== false });
      out.log(`Packed ${r.manifest.slug} ${r.manifest.version} → ${describePack(r)}`);
      return 0;
    }

    case "publish": {
      const token = str(flags.token) ?? brandEnv("PUBLISHER_TOKEN");
      if (!token) {
        out.error("publish needs your personal token: --token or LIFEKERNL_PUBLISHER_TOKEN (create one in the developer portal)");
        return 1;
      }
      const storeUrl = str(flags.store) ?? brandEnv("STORE_URL") ?? DEFAULT_STORE_URL;
      const r = await pack({ dir: positional[0] ?? ".", outDir: str(flags.out), keyPath: str(flags.key) });
      out.log(`Packed ${describePack(r)}`);
      const up = await uploadVersion({ storeUrl, token, bundlePath: r.bundlePath });
      if (!up.ok) {
        out.error(`The store refused ${r.manifest.slug} ${r.manifest.version}: ${up.error}`);
        for (const f of up.failures) out.error(`  - ${f.check}: ${f.message}`);
        return 1;
      }
      out.log(`Uploaded ${r.manifest.slug} ${r.manifest.version}: checks passed.`);
      if (up.scan.length) {
        out.log(`The reviewer will compare these with your permissions:`);
        for (const s of up.scan) out.log(`  - ${String(s.kind ?? "finding")} in ${String(s.file ?? "?")}${s.line ? `:${String(s.line)}` : ""}`);
      }
      if (flags.submit === false) {
        out.log(`Not sent to review (--no-submit). Send it from the developer portal when ready.`);
        return 0;
      }
      const sub = await submitVersion({ storeUrl, token, versionId: up.versionId! });
      if (!sub.ok) {
        out.error(`Uploaded, but it could not go to review: ${sub.error}`);
        return 1;
      }
      out.log(`In the review queue. You will see the result in the developer portal.`);
      return 0;
    }

    case "dev": {
      const kernelUrl = str(flags.kernel) ?? brandEnv("URL") ?? DEFAULT_KERNEL_URL;
      const token = str(flags.token) ?? brandEnv("TOKEN");
      const r = await pack({ dir: positional[0] ?? ".", outDir: str(flags.out), sign: false });
      out.log(`Packed ${describePack(r)}`);
      const done = await installIntoKernel({ kernelUrl, token, bundlePath: r.bundlePath, slug: r.manifest.slug });
      out.log(
        done.action === "installed"
          ? `Installed ${r.manifest.slug} into ${kernelUrl} as unverified.`
          : `Updated ${r.manifest.slug} in ${kernelUrl}. Restart LifeKernl to load the new code.`,
      );
      return 0;
    }

    default:
      out.error(`unknown command "${command}"\n\n${USAGE}`);
      return 1;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof PackError || err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
