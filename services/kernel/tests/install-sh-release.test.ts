/**
 * install.sh — which release it installs.
 *
 * It used to ask GitHub for /releases/latest. That is whatever release GitHub
 * last marked "latest", and this repo also publishes build inputs
 * (whisper-v*, ffmpeg-v*, piper-v*). On 2026-11-29 piper-v2023.11.14-2-1 took
 * the mark, and the one-liner found no LifeKernl build to install until v0.6.0
 * came out three days later.
 *
 * The script now reads the release list and takes the newest v* release that
 * is neither draft nor prerelease and carries LifeKernl files. These tests run
 * the real script against a fake `curl` (and a fake `dpkg`), so what is
 * checked is the file it would actually download.
 */

import { describe, it, expect, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../../../install.sh");

type Rel = { tag: string; draft?: boolean; prerelease?: boolean; files: string[] };

/** The release list as the API sends it, newest first. */
function releases(list: Rel[]): unknown[] {
  return list.map((r, i) => ({
    url: `https://api.github.com/repos/fastslack/lifekernl/releases/${100 - i}`,
    html_url: `https://github.com/fastslack/lifekernl/releases/tag/${r.tag}`,
    id: 100 - i,
    author: { login: "github-actions[bot]", id: 1, type: "Bot" },
    tag_name: r.tag,
    target_commitish: "stable",
    name: r.tag,
    draft: r.draft ?? false,
    prerelease: r.prerelease ?? false,
    published_at: "2026-12-02T03:13:00Z",
    assets: r.files.map((name, j) => ({
      id: j,
      name,
      uploader: { login: "github-actions[bot]" },
      size: 1,
      browser_download_url: `https://github.com/fastslack/lifekernl/releases/download/${r.tag}/${name}`,
    })),
    // Release notes carry quotes, commas and the field names themselves.
    body: 'Fixes "tag_name": "v9.9.9", "draft": false, and kernl_9.9.9-1_amd64.deb',
  }));
}

const LIFEKERNL_060 = [
  "Kernl-0.6.0-arm64.dmg",
  "Kernl-0.6.0-arm64-macos.tar.gz",
  "kernl_0.6.0-1_amd64.deb",
  "kernl-0.6.0-1.x86_64.rpm",
  "SHA256SUMS",
];

const scratch: string[] = [];
afterEach(() => {
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Run install.sh on a fake Linux x86_64 box with dpkg; return what it downloaded. */
function install(json: string, opts: { env?: Record<string, string>; unknownRepo?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kernl-install-sh-"));
  scratch.push(dir);
  const bin = join(dir, "bin");
  const log = join(dir, "downloads.log");
  writeFileSync(join(dir, "releases.json"), json);
  const tool = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  spawnSync("mkdir", ["-p", bin]);
  // `curl -fsSL URL` prints the release list; `curl -fsSL -o FILE URL`
  // records URL and writes a stand-in package.
  tool(
    "curl",
    `out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac
done
case "$url" in
  ${opts.unknownRepo ? `https://api.github.com/repos/${opts.unknownRepo}/*) printf '%s\\n' "$url" >> "${log}.api"; exit 22 ;;` : ""}
  https://api.github.com/*) printf '%s\\n' "$url" >> "${log}.api"; cat "${join(dir, "releases.json")}" ;;
  *) printf '%s\\n' "$url" >> "${log}"; printf pkg > "$out" ;;
esac`,
  );
  tool("uname", `case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac`);
  tool("dpkg", "exit 0");
  tool("sudo", '"$@"');
  const res = spawnSync("sh", [SCRIPT], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ...opts.env },
    encoding: "utf-8",
  });
  const read = (f: string) => {
    try {
      return readFileSync(f, "utf-8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { status: res.status, out: res.stdout + res.stderr, downloads: read(log), api: read(`${log}.api`) };
}

describe("install.sh release resolution", () => {
  const incident = releases([
    // Newer than every LifeKernl release, and what /releases/latest returned.
    { tag: "piper-v2023.11.14-2-1", files: ["piper-darwin-arm64.tar.gz"] },
    { tag: "v0.7.0-rc.1", prerelease: true, files: ["kernl_0.7.0~rc.1-1_amd64.deb"] },
    { tag: "v0.6.0", files: LIFEKERNL_060 },
    { tag: "whisper-v1.9.2-2", files: ["whisper-linux-x64.tar.gz"] },
    { tag: "v0.5.2", files: ["kernl_0.5.2-1_amd64.deb"] },
  ]);

  it("reads the release list, not /releases/latest", () => {
    const r = install(JSON.stringify(incident, null, 2));
    expect(r.api).toEqual(["https://api.github.com/repos/fastslack/lifekernl/releases?per_page=30"]);
  });

  it("skips dependency releases and prereleases and installs the newest LifeKernl release", () => {
    const r = install(JSON.stringify(incident, null, 2));
    expect(r.status).toBe(0);
    expect(r.out).toContain("Latest is v0.6.0");
    // Only v0.6.0's own deb, even though the rc's deb comes first in the list.
    expect(r.downloads).toEqual([
      "https://lifekernl.com/download/v0.6.0/kernl_0.6.0-1_amd64.deb?ref=install-github",
    ]);
  });

  it("reads minified JSON the same way", () => {
    const r = install(JSON.stringify(incident));
    expect(r.status).toBe(0);
    expect(r.out).toContain("Latest is v0.6.0");
  });

  it("skips a v* release that has no LifeKernl files and a draft", () => {
    const r = install(
      JSON.stringify(
        releases([
          { tag: "v0.6.1", draft: true, files: ["kernl_0.6.1-1_amd64.deb"] },
          { tag: "v0.6.1-empty", files: ["SHA256SUMS"] },
          { tag: "v0.6.0", files: LIFEKERNL_060 },
        ]),
        null,
        2,
      ),
    );
    expect(r.out).toContain("Latest is v0.6.0");
  });

  it("says so when there is no LifeKernl release at all", () => {
    const r = install(
      JSON.stringify(releases([{ tag: "piper-v2023.11.14-2-1", files: ["piper-darwin-arm64.tar.gz"] }])),
    );
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("no published release found");
    expect(r.downloads).toEqual([]);
  });

  const api = (repo: string) => `https://api.github.com/repos/${repo}/releases?per_page=30`;

  it("falls back to the repository's name from before the rename", () => {
    const r = install(JSON.stringify(incident), { unknownRepo: "fastslack/lifekernl" });
    expect(r.status).toBe(0);
    expect(r.api).toEqual([api("fastslack/lifekernl"), api("fastslack/kernl")]);
    // Still through the site, which counts the download.
    expect(r.downloads[0]).toStartWith("https://lifekernl.com/download/v0.6.0/");
  });

  it("LIFEKERNL_REPO wins over KERNL_REPO, and both skip the site", () => {
    const old = install(JSON.stringify(incident), { env: { KERNL_REPO: "me/old" } });
    expect(old.api).toEqual([api("me/old")]);
    expect(old.downloads[0]).toStartWith("https://github.com/");
    expect(install(JSON.stringify(incident), { env: { KERNL_REPO: "me/old", LIFEKERNL_REPO: "me/new" } }).api).toEqual([api("me/new")]);
  });

  it("takes packages named lifekernl", () => {
    const r = install(JSON.stringify(releases([{ tag: "v2.0.0", files: ["lifekernl_2.0.0-1_amd64.deb"] }])));
    expect(r.downloads).toEqual(["https://lifekernl.com/download/v2.0.0/lifekernl_2.0.0-1_amd64.deb?ref=install-github"]);
  });
});
