/**
 * The Piper binary download: which archive each host gets, and the
 * architecture check that keeps a build for the wrong CPU from failing at
 * spawn with a bare EBADARCH and quietly sending every utterance to a paid
 * engine. Upstream's macOS "aarch64" asset is exactly such a build (x86_64).
 *
 * The download tests serve fake archives from a local server through
 * PIPER_ARCHIVE_URL; the "binaries" in them are just headers, which is all the
 * check reads.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  adoptDownloadedPiper,
  downloadedPiperBin,
  ensurePiperBinary,
  executableArchs,
  piperArchiveName,
  piperArchiveUrl,
  wrongArchReason,
} from "../src/voice/downloads.js";

// ── Headers ───────────────────────────────────────────────────────────────

const MACHO_CPU = { x64: 0x01000007, arm64: 0x0100000c } as const;

function machO(cpu: number): Buffer {
  const b = Buffer.alloc(32);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(cpu, 4);
  return b;
}

function fatMachO(cpus: number[]): Buffer {
  const b = Buffer.alloc(8 + cpus.length * 20);
  b.writeUInt32BE(0xcafebabe, 0);
  b.writeUInt32BE(cpus.length, 4);
  cpus.forEach((cpu, i) => b.writeUInt32BE(cpu, 8 + i * 20));
  return b;
}

function elf(machine: number): Buffer {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x7f454c46, 0);
  b[4] = 2; // 64-bit
  b[5] = 1; // little-endian
  b.writeUInt16LE(machine, 18);
  return b;
}

function pe(machine: number): Buffer {
  const b = Buffer.alloc(0x100);
  b[0] = 0x4d;
  b[1] = 0x5a;
  b.writeUInt32LE(0x80, 0x3c);
  b.writeUInt32BE(0x50450000, 0x80);
  b.writeUInt16LE(machine, 0x84);
  return b;
}

/** A header for this machine's CPU, and one for a CPU it is not. */
const NATIVE = machO(process.arch === "arm64" ? MACHO_CPU.arm64 : MACHO_CPU.x64);
const FOREIGN = machO(process.arch === "arm64" ? MACHO_CPU.x64 : MACHO_CPU.arm64);
const FOREIGN_ARCH = process.arch === "arm64" ? "x64" : "arm64";

describe("executableArchs", () => {
  it("reads thin Mach-O — upstream's macOS 'aarch64' Piper says x64", () => {
    expect(executableArchs(machO(MACHO_CPU.x64))).toEqual(["x64"]);
    expect(executableArchs(machO(MACHO_CPU.arm64))).toEqual(["arm64"]);
  });

  it("reads every slice of a universal binary", () => {
    expect(executableArchs(fatMachO([MACHO_CPU.x64, MACHO_CPU.arm64]))).toEqual(["x64", "arm64"]);
  });

  it("does not take a Java class file for a universal binary", () => {
    const cls = Buffer.alloc(16);
    cls.writeUInt32BE(0xcafebabe, 0);
    cls.writeUInt32BE(52, 4); // class file version, read as a slice count
    expect(executableArchs(cls)).toBeNull();
  });

  it("reads ELF and PE", () => {
    expect(executableArchs(elf(0x3e))).toEqual(["x64"]);
    expect(executableArchs(elf(0xb7))).toEqual(["arm64"]);
    expect(executableArchs(pe(0x8664))).toEqual(["x64"]);
    expect(executableArchs(pe(0xaa64))).toEqual(["arm64"]);
  });

  it("cannot tell from a script or garbage, and says so with null", () => {
    expect(executableArchs(Buffer.from("#!/bin/sh\nexec piper \"$@\"\n"))).toBeNull();
    expect(executableArchs(Buffer.alloc(3))).toBeNull();
  });

  it("labels a CPU it has no name for instead of guessing", () => {
    expect(executableArchs(machO(0x12))).toEqual(["mach-o:0x12"]);
  });
});

describe("wrongArchReason", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "kernl-arch-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("names both CPUs when they differ", () => {
    const f = path.join(dir, "piper");
    writeFileSync(f, machO(MACHO_CPU.x64));
    expect(wrongArchReason(f, "arm64")).toBe(`${f} is built for x64, but this machine is arm64`);
    expect(wrongArchReason(f, "x64")).toBeNull();
  });

  it("accepts a universal binary with a slice for this CPU", () => {
    const f = path.join(dir, "piper");
    writeFileSync(f, fatMachO([MACHO_CPU.x64, MACHO_CPU.arm64]));
    expect(wrongArchReason(f, "arm64")).toBeNull();
  });

  it("leaves an unreadable or unknown file to the spawn", () => {
    expect(wrongArchReason(path.join(dir, "missing"), "arm64")).toBeNull();
    const script = path.join(dir, "piper.sh");
    writeFileSync(script, "#!/bin/sh\n");
    expect(wrongArchReason(script, "arm64")).toBeNull();
  });
});

describe("Piper archive per host", () => {
  const saved = process.env.PIPER_ARCHIVE_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.PIPER_ARCHIVE_URL;
    else process.env.PIPER_ARCHIVE_URL = saved;
  });

  it("knows which hosts have a build", () => {
    expect(piperArchiveName("linux", "x64")).toBe("piper_linux_x86_64.tar.gz");
    expect(piperArchiveName("darwin", "x64")).toBe("piper_macos_x64.tar.gz");
    expect(piperArchiveName("win32", "x64")).toBe("piper_windows_amd64.zip");
    expect(piperArchiveName("win32", "arm64")).toBeNull();
  });

  it("sends Apple Silicon to our native build, never upstream's x86_64 'aarch64' one", () => {
    delete process.env.PIPER_ARCHIVE_URL;
    expect(piperArchiveName("darwin", "arm64")).toBe("piper-darwin-arm64.tar.gz");
    const url = piperArchiveUrl("darwin", "arm64");
    expect(url).toMatch(/^https:\/\/github\.com\/fastslack\/kernl\/releases\/download\/piper-v[^/]+\/piper-darwin-arm64\.tar\.gz$/);
    expect(url).not.toContain("piper_macos_aarch64");
  });

  it("keeps upstream's release for the hosts it builds natively", () => {
    delete process.env.PIPER_ARCHIVE_URL;
    expect(piperArchiveUrl("linux", "arm64")).toBe(
      "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_aarch64.tar.gz",
    );
    expect(piperArchiveUrl("win32", "arm64")).toBeNull();
  });

  it("PIPER_ARCHIVE_URL replaces the source, even on a host with none", () => {
    process.env.PIPER_ARCHIVE_URL = "https://mirror.example/piper.tar.gz";
    expect(piperArchiveUrl("win32", "arm64")).toBe("https://mirror.example/piper.tar.gz");
  });
});

// ── The download itself ─────────────────────────────────────────────────

describe.skipIf(process.platform === "win32")("ensurePiperBinary", () => {
  let root: string;
  let server: ReturnType<typeof Bun.serve>;
  const archives = new Map<string, Buffer>();
  const env = { PIPER_DATA_DIR: process.env.PIPER_DATA_DIR, PIPER_ARCHIVE_URL: process.env.PIPER_ARCHIVE_URL, PIPER_BIN: process.env.PIPER_BIN };

  /** A tar.gz holding `piper/piper` with `header` as its contents. */
  function archive(name: string, header: Buffer): string {
    const src = path.join(root, `src-${name}`);
    mkdirSync(path.join(src, "piper"), { recursive: true });
    writeFileSync(path.join(src, "piper", "piper"), header);
    const out = path.join(root, `${name}.tar.gz`);
    execFileSync("tar", ["-czf", out, "piper"], { cwd: src });
    archives.set(`/${name}.tar.gz`, readFileSync(out));
    return `http://127.0.0.1:${server.port}/${name}.tar.gz`;
  }

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "kernl-piper-dl-"));
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const body = archives.get(new URL(req.url).pathname);
        return body ? new Response(new Uint8Array(body)) : new Response("no", { status: 404 });
      },
    });
  });

  afterAll(() => {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    process.env.PIPER_DATA_DIR = mkdtempSync(path.join(root, "data-"));
    delete process.env.PIPER_BIN;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("downloads and unpacks a native build", async () => {
    process.env.PIPER_ARCHIVE_URL = archive("native", NATIVE);
    const bin = await ensurePiperBinary();
    expect(bin).toBe(downloadedPiperBin());
    expect(Buffer.compare(readFileSync(bin), NATIVE)).toBe(0);
    expect(process.env.PIPER_BIN).toBe(bin);
  });

  it("refuses a build for another CPU by name, and leaves nothing to adopt", async () => {
    process.env.PIPER_ARCHIVE_URL = archive("foreign", FOREIGN);
    const err = await ensurePiperBinary().then(() => null, (e: Error) => e);
    expect(err?.message).toContain(`is built for ${FOREIGN_ARCH}, but this machine is ${process.arch}`);
    expect(err?.message).toContain("PIPER_BIN");
    expect(existsSync(downloadedPiperBin())).toBe(false);
    expect(process.env.PIPER_BIN).toBeUndefined();
  });

  it("replaces an earlier download for the wrong CPU instead of reusing it", async () => {
    const stale = downloadedPiperBin();
    mkdirSync(path.dirname(stale), { recursive: true });
    writeFileSync(stale, FOREIGN);
    // The boot-time adoption skips it, so nothing points PIPER_BIN at it…
    adoptDownloadedPiper();
    expect(process.env.PIPER_BIN).toBeUndefined();
    // …and the first utterance fetches a native one over it.
    process.env.PIPER_ARCHIVE_URL = archive("native2", NATIVE);
    const bin = await ensurePiperBinary();
    expect(bin).toBe(stale);
    expect(wrongArchReason(bin)).toBeNull();
  });

  it("reuses an earlier native download without touching the network", async () => {
    const bin = downloadedPiperBin();
    mkdirSync(path.dirname(bin), { recursive: true });
    writeFileSync(bin, NATIVE);
    process.env.PIPER_ARCHIVE_URL = `http://127.0.0.1:${server.port}/nothing-here.tar.gz`;
    expect(await ensurePiperBinary()).toBe(bin);
    adoptDownloadedPiper();
    expect(process.env.PIPER_BIN).toBe(bin);
  });
});
