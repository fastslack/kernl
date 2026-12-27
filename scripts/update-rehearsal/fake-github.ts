/**
 * A stand-in for GitHub's release endpoints, for rehearsing an in-app update.
 *
 * An installed LifeKernl asks one place whether a newer version exists:
 * `https://api.github.com/repos/<repo>/releases/latest`. Only the repo can be
 * changed (KERNEL_UPDATE_REPO); the host cannot. So a rehearsal that must not
 * publish anything real points that host, and github.com, at this server
 * through the hosts file, and trusts a throwaway CA for its certificate.
 *
 * What an installed copy asks for, and what this answers:
 *
 *   GET api.github.com/repos/<repo>/releases/latest       the candidate as the latest release
 *   GET api.github.com/repos/<repo>/releases/tags/v<ver>  the same, with its assets
 *   GET github.com/<repo>/releases/download/v<ver>/SHA256SUMS
 *   GET <download url of an asset>                        the file itself
 *
 * The asset download URL comes from the API answer, so files are served over
 * plain HTTP on loopback: only the two GitHub hosts need the certificate.
 *
 * Every request is logged, so a failed rehearsal shows what the updater asked
 * for and what it got.
 *
 * Environment:
 *   REHEARSAL_VERSION   candidate version, without the leading v (required)
 *   REHEARSAL_REPO      repo name the installed copy was pointed at (required)
 *   REHEARSAL_ASSETS    directory whose files make up the release (required)
 *   REHEARSAL_CERT / REHEARSAL_KEY  PEM files for the HTTPS listener (required)
 *   REHEARSAL_LOG       request log file (default: fake-github.log)
 *   REHEARSAL_HTTPS_PORT  default 443
 *   REHEARSAL_HTTP_PORT   default 8099 (downloads)
 */

import { appendFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`fake-github: ${name} is required`);
    process.exit(2);
  }
  return v;
}

const version = need("REHEARSAL_VERSION").replace(/^v/, "");
const repo = need("REHEARSAL_REPO");
const assetsDir = need("REHEARSAL_ASSETS");
const cert = need("REHEARSAL_CERT");
const key = need("REHEARSAL_KEY");
const logFile = process.env.REHEARSAL_LOG ?? "fake-github.log";
const httpsPort = Number(process.env.REHEARSAL_HTTPS_PORT ?? 443);
const httpPort = Number(process.env.REHEARSAL_HTTP_PORT ?? 8099);
const tag = `v${version}`;

function log(line: string): void {
  const out = `${new Date().toISOString()} ${line}`;
  console.log(out);
  appendFileSync(logFile, out + "\n");
}

// The release's files, and the checksum list a real release publishes beside them.
const files = readdirSync(assetsDir)
  .filter((f) => f !== "SHA256SUMS" && statSync(join(assetsDir, f)).isFile())
  .sort();
if (!files.length) {
  console.error(`fake-github: no files in ${assetsDir}`);
  process.exit(2);
}

async function sha256(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  const reader = Bun.file(path).stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hasher.update(value);
  }
  return hasher.digest("hex");
}

const sums: string[] = [];
for (const f of files) sums.push(`${await sha256(join(assetsDir, f))}  ${f}`);
const sha256sums = sums.join("\n") + "\n";
log(`release ${repo} ${tag}: ${files.join(", ")}`);

function release(): unknown {
  return {
    tag_name: tag,
    name: tag,
    draft: false,
    prerelease: false,
    html_url: `https://github.com/${repo}/releases/tag/${tag}`,
    published_at: new Date().toISOString(),
    assets: [...files, "SHA256SUMS"].map((name) => ({
      name,
      size: name === "SHA256SUMS" ? sha256sums.length : statSync(join(assetsDir, name)).size,
      browser_download_url:
        name === "SHA256SUMS"
          ? `https://github.com/${repo}/releases/download/${tag}/SHA256SUMS`
          : `http://127.0.0.1:${httpPort}/download/${encodeURIComponent(name)}`,
    })),
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function answer(req: Request): Response {
  const url = new URL(req.url);
  const path = decodeURIComponent(url.pathname);
  if (path === `/repos/${repo}/releases/latest` || path === `/repos/${repo}/releases/tags/${tag}`) {
    return json(200, release());
  }
  if (path === `/${repo}/releases/download/${tag}/SHA256SUMS`) {
    return new Response(sha256sums, { headers: { "content-type": "text/plain" } });
  }
  if (path.startsWith("/download/")) {
    const name = path.slice("/download/".length);
    if (files.includes(name)) {
      return new Response(Bun.file(join(assetsDir, name)), {
        headers: { "content-type": "application/octet-stream" },
      });
    }
  }
  return json(404, { message: "Not Found" });
}

function serve(req: Request): Response {
  const res = answer(req);
  log(`${req.method} ${req.headers.get("host") ?? "?"}${new URL(req.url).pathname} -> ${res.status} (${req.headers.get("user-agent") ?? "no user-agent"})`);
  return res;
}

Bun.serve({ hostname: "127.0.0.1", port: httpsPort, tls: { cert: Bun.file(cert), key: Bun.file(key) }, fetch: serve });
Bun.serve({ hostname: "127.0.0.1", port: httpPort, fetch: serve });
log(`listening: https://127.0.0.1:${httpsPort} (api.github.com, github.com), http://127.0.0.1:${httpPort} (downloads)`);
