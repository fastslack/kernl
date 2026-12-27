/**
 * Everything the local voice engines fetch on first use: whisper.cpp models,
 * Piper itself, and Piper voices. All of it lands under the data directory,
 * beside what Cinema already downloads, so one models dir serves both.
 *
 * Downloads are atomic (a `.part` renamed into place only when complete) and
 * deduplicated: two utterances arriving while the model is still coming down
 * wait on the same transfer instead of starting a second one.
 */

import { closeSync, createWriteStream, existsSync, openSync, readSync } from "node:fs";
import { mkdir, rename, rm, readdir, chmod } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { log } from "../core/logger.js";

const execFileAsync = promisify(execFile);

/** Same directory Cinema uses, so a model downloaded for subtitles is reused. */
export function whisperModelsDir(): string {
  return process.env.WHISPERCPP_MODELS_DIR ?? path.join(process.cwd(), "data", "whisper-models");
}

export function piperDir(): string {
  return process.env.PIPER_DATA_DIR ?? path.join(process.cwd(), "data", "piper");
}

export function piperVoicesDir(): string {
  return process.env.PIPER_VOICES_DIR ?? path.join(process.cwd(), "data", "piper-voices");
}

const inflight = new Map<string, Promise<string>>();

/** Run `fetcher` once per `key` at a time; later callers share the promise. */
function once(key: string, fetcher: () => Promise<string>): Promise<string> {
  const hit = inflight.get(key);
  if (hit) return hit;
  const p = fetcher().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function downloadAtomic(url: string, target: string): Promise<void> {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`download ${r.status} for ${url}`);
  await mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.part`;
  await rm(part, { force: true });
  const expected = Number.parseInt(r.headers.get("content-length") ?? "", 10);
  let received = 0;
  const out = createWriteStream(part);
  const closed = new Promise<void>((resolve, reject) => {
    out.on("close", () => resolve());
    out.on("error", reject);
  });
  closed.catch(() => {});
  try {
    const reader = r.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (!out.write(value)) await new Promise<void>((res) => out.once("drain", () => res()));
    }
  } finally {
    out.end();
    await closed;
  }
  // `<`, not `!==`: a gzip-encoded body decodes to more than its header says.
  if (Number.isFinite(expected) && expected > 0 && received < expected) {
    await rm(part, { force: true });
    throw new Error(`download truncated at ${received} of ${expected} bytes`);
  }
  await rename(part, target);
}

// ── whisper.cpp models ──────────────────────────────────────────────────

export function whisperModelPath(model: string): string {
  return path.join(whisperModelsDir(), `ggml-${model}.bin`);
}

export function ensureWhisperModel(model: string): Promise<string> {
  const target = whisperModelPath(model);
  if (existsSync(target)) return Promise.resolve(target);
  return once(target, async () => {
    log.info(`Voice: downloading ggml-${model}.bin (one-time)…`);
    await downloadAtomic(`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${model}.bin`, target);
    log.info(`Voice: ggml-${model}.bin ready`);
    return target;
  });
}

// ── Piper binary ────────────────────────────────────────────────────────

const PIPER_RELEASE = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2";

/**
 * Our own Piper builds, for hosts upstream has none for. Built by
 * .github/workflows/piper-binaries.yml with packaging/piper/build-piper.sh and
 * published as release assets of this tag; `-1` is our first rebuild of
 * upstream 2023.11.14-2, not a new upstream version. The repository's earlier
 * name on purpose: GitHub redirects it, and the build predates the rename.
 */
const PIPER_BUILD_TAG = "piper-v2023.11.14-2-1";
const PIPER_BUILD_RELEASE = `https://github.com/fastslack/kernl/releases/download/${PIPER_BUILD_TAG}`;

/** The upstream archive for this host, or null when there is none. */
export function piperArchiveName(platform = process.platform, arch = process.arch): string | null {
  if (platform === "linux" && arch === "x64") return "piper_linux_x86_64.tar.gz";
  if (platform === "linux" && arch === "arm64") return "piper_linux_aarch64.tar.gz";
  if (platform === "darwin" && arch === "x64") return "piper_macos_x64.tar.gz";
  // Upstream's piper_macos_aarch64.tar.gz is an x86_64 build — every Mach-O
  // in it says so — and dies with EBADARCH on an Apple Silicon Mac without
  // Rosetta. Ours is a native arm64 build of the same release.
  if (platform === "darwin" && arch === "arm64") return "piper-darwin-arm64.tar.gz";
  if (platform === "win32" && arch === "x64") return "piper_windows_amd64.zip";
  return null;
}

/**
 * Where this host's archive downloads from. `PIPER_ARCHIVE_URL` replaces it —
 * a mirror, or a build of your own — as long as it unpacks into `piper/`.
 */
export function piperArchiveUrl(platform = process.platform, arch = process.arch): string | null {
  const override = process.env.PIPER_ARCHIVE_URL?.trim();
  if (override) return override;
  const archive = piperArchiveName(platform, arch);
  if (!archive) return null;
  return `${archive.startsWith("piper-") ? PIPER_BUILD_RELEASE : PIPER_RELEASE}/${archive}`;
}

/** Where the downloaded binary sits (the archive unpacks into `piper/`). */
export function downloadedPiperBin(): string {
  return path.join(piperDir(), "piper", process.platform === "win32" ? "piper.exe" : "piper");
}

/** A CPU as `process.arch` names it, or a label for one it does not. */
export type BinaryArch = "x64" | "arm64" | "ia32" | "arm" | string;

/** Mach-O cputype → process.arch (CPU_ARCH_ABI64 = 0x01000000). */
const MACHO_CPU: Record<number, BinaryArch> = { 0x7: "ia32", 0x01000007: "x64", 0xc: "arm", 0x0100000c: "arm64" };
/** ELF e_machine → process.arch. */
const ELF_MACHINE: Record<number, BinaryArch> = { 0x03: "ia32", 0x3e: "x64", 0x28: "arm", 0xb7: "arm64" };
/** PE Machine → process.arch. */
const PE_MACHINE: Record<number, BinaryArch> = { 0x14c: "ia32", 0x8664: "x64", 0x1c0: "arm", 0xaa64: "arm64" };

/**
 * The CPU architectures an executable is built for, read from its header:
 * Mach-O (thin or universal), ELF or PE. Null when the bytes are none of
 * those, which callers treat as "cannot tell" rather than "wrong".
 *
 * Read from the file itself rather than by running `file`, which Windows
 * lacks, or by spawning the binary, which on a Mac with Rosetta succeeds for
 * an x86_64 build and hides exactly the slow path this exists to catch.
 */
export function executableArchs(head: Buffer): BinaryArch[] | null {
  if (head.length < 8) return null;
  const be = head.readUInt32BE(0);
  const le = head.readUInt32LE(0);
  // Thin Mach-O, 64- or 32-bit, little-endian (every Mac CPU since PowerPC).
  if (le === 0xfeedfacf || le === 0xfeedface) {
    const cpu = head.readUInt32LE(4);
    return [MACHO_CPU[cpu] ?? `mach-o:0x${cpu.toString(16)}`];
  }
  // Universal (fat) Mach-O: a big-endian table of slices. 0xcafebabe is also
  // a Java class file, whose "count" would be its version — 45 and up — so a
  // count above a handful is not a fat binary.
  if (be === 0xcafebabe || be === 0xcafebabf) {
    const count = head.readUInt32BE(4);
    if (count === 0 || count > 8) return null;
    const entry = be === 0xcafebabf ? 32 : 20;
    const out: BinaryArch[] = [];
    for (let i = 0; i < count && 8 + i * entry + 4 <= head.length; i++) {
      const cpu = head.readUInt32BE(8 + i * entry);
      out.push(MACHO_CPU[cpu] ?? `mach-o:0x${cpu.toString(16)}`);
    }
    return out.length ? out : null;
  }
  // ELF: e_machine at 18, in the byte order EI_DATA (offset 5) declares.
  if (be === 0x7f454c46 && head.length >= 20) {
    const machine = head[5] === 2 ? head.readUInt16BE(18) : head.readUInt16LE(18);
    return [ELF_MACHINE[machine] ?? `elf:0x${machine.toString(16)}`];
  }
  // PE: "MZ", then e_lfanew → "PE\0\0" → Machine.
  if (head[0] === 0x4d && head[1] === 0x5a && head.length >= 0x40) {
    const pe = head.readUInt32LE(0x3c);
    if (pe + 6 > head.length || head.readUInt32BE(pe) !== 0x50450000) return null;
    const machine = head.readUInt16LE(pe + 4);
    return [PE_MACHINE[machine] ?? `pe:0x${machine.toString(16)}`];
  }
  return null;
}

/** The architectures of the executable at `file`, or null if unreadable or unknown. */
export function fileArchs(file: string): BinaryArch[] | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const head = Buffer.alloc(4096);
    const n = readSync(fd, head, 0, head.length, 0);
    return executableArchs(head.subarray(0, n));
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Why the binary at `file` cannot run natively here, or null when it can (or
 * when its header cannot be read — the spawn will say what is wrong then).
 */
export function wrongArchReason(file: string, arch = process.arch): string | null {
  const archs = fileArchs(file);
  if (!archs || archs.includes(arch)) return null;
  return `${file} is built for ${archs.join("+")}, but this machine is ${arch}`;
}

/**
 * Point PIPER_BIN at a previous download, so `mediaToolBin("piper")` — and
 * through it the doctor and status probes — find it without a search. A
 * download for the wrong CPU is not adopted: `ensurePiperBinary` replaces it.
 */
export function adoptDownloadedPiper(): void {
  if (process.env.PIPER_BIN?.trim()) return;
  const bin = downloadedPiperBin();
  if (existsSync(bin) && !wrongArchReason(bin)) process.env.PIPER_BIN = bin;
}

export function ensurePiperBinary(): Promise<string> {
  const bin = downloadedPiperBin();
  const stale = existsSync(bin) ? wrongArchReason(bin) : null;
  if (existsSync(bin) && !stale) return Promise.resolve(bin);
  const url = piperArchiveUrl();
  if (!url) {
    return Promise.reject(new Error(`No Piper build for ${process.platform}/${process.arch}; set PIPER_BIN to your own.`));
  }
  return once(bin, async () => {
    const dir = piperDir();
    const unpacked = path.join(dir, "piper");
    if (stale) {
      // Typically upstream's x86_64 "aarch64" build from before this check.
      log.warn(`Voice: replacing the downloaded Piper — ${stale}`);
      await rm(unpacked, { recursive: true, force: true });
    }
    const archive = path.basename(new URL(url).pathname) || "piper.tar.gz";
    log.info(`Voice: downloading Piper (${archive}, one-time)…`);
    const file = path.join(dir, archive);
    await downloadAtomic(url, file);
    // `tar` reads zip as well on Windows 10+ (bsdtar), so one command covers all.
    await execFileAsync("tar", ["-xf", archive], { cwd: dir, timeout: 120_000 });
    await rm(file, { force: true });
    if (!existsSync(bin)) {
      const found = await readdir(dir).catch(() => [] as string[]);
      throw new Error(`Piper archive unpacked without ${path.basename(bin)} (found: ${found.join(", ")})`);
    }
    // Refuse a build for another CPU here, by name, rather than letting the
    // spawn fail with a bare EBADARCH and the chain fall through to a paid
    // engine with nothing in the log that says why. Removed, so the next try
    // downloads again instead of adopting it.
    const wrong = wrongArchReason(bin);
    if (wrong) {
      await rm(unpacked, { recursive: true, force: true });
      throw new Error(`The Piper download from ${url} cannot run here: ${wrong}. Set PIPER_BIN to a native build, or PIPER_ARCHIVE_URL to an archive of one.`);
    }
    if (process.platform !== "win32") await chmod(bin, 0o755).catch(() => {});
    process.env.PIPER_BIN = bin;
    log.info(`Voice: Piper ready at ${bin}`);
    return bin;
  });
}

// ── Piper voices ────────────────────────────────────────────────────────

/** Voices worth offering by default, one per language LifeKernl speaks. */
export const DEFAULT_PIPER_VOICES: Record<string, string> = {
  es: "es_AR-daniela-high",
  en: "en_US-lessac-medium",
  pt: "pt_BR-faber-medium",
  fr: "fr_FR-siwis-medium",
  it: "it_IT-paola-medium",
  de: "de_DE-thorsten-medium",
};

/** One voice the Settings picker offers. */
export interface VoiceOption {
  id: string;
  engine: "piper" | "openai";
  /** Display name — the upstream speaker name, not a description. */
  name: string;
  gender: "female" | "male" | "neutral";
  /** ISO 3166 country of the accent; empty for OpenAI's accent-neutral voices. */
  country: string;
  /** ISO 639-1. */
  lang: string;
  quality: "high" | "medium" | "low";
}

/**
 * The voices offered in Settings. Gender is MEASURED, not guessed from the
 * name (es_MX-claude-high is a woman): each Piper voice was synthesized and
 * its median pitch taken with YIN — under ~150 Hz male, over ~170 Hz female.
 * es_ES-sharvard's second speaker is labelled "F" upstream but measures
 * 132 Hz, so only its first speaker is offered.
 */
export const VOICE_CATALOG: VoiceOption[] = [
  { id: "es_AR-daniela-high", engine: "piper", name: "Daniela", gender: "female", country: "AR", lang: "es", quality: "high" },
  { id: "es_MX-claude-high", engine: "piper", name: "Claude", gender: "female", country: "MX", lang: "es", quality: "high" },
  { id: "es_MX-ald-medium", engine: "piper", name: "Ald", gender: "male", country: "MX", lang: "es", quality: "medium" },
  { id: "es_ES-davefx-medium", engine: "piper", name: "Dave", gender: "male", country: "ES", lang: "es", quality: "medium" },
  { id: "es_ES-sharvard-medium", engine: "piper", name: "Sharvard", gender: "male", country: "ES", lang: "es", quality: "medium" },
  { id: "es_ES-carlfm-x_low", engine: "piper", name: "Carl", gender: "male", country: "ES", lang: "es", quality: "low" },
  { id: "es_ES-mls_10246-low", engine: "piper", name: "MLS 10246", gender: "female", country: "ES", lang: "es", quality: "low" },
  { id: "es_ES-mls_9972-low", engine: "piper", name: "MLS 9972", gender: "female", country: "ES", lang: "es", quality: "low" },
  { id: "en_US-lessac-medium", engine: "piper", name: "Lessac", gender: "female", country: "US", lang: "en", quality: "medium" },
  { id: "en_US-amy-medium", engine: "piper", name: "Amy", gender: "female", country: "US", lang: "en", quality: "medium" },
  { id: "en_US-ryan-high", engine: "piper", name: "Ryan", gender: "male", country: "US", lang: "en", quality: "high" },
  { id: "en_US-joe-medium", engine: "piper", name: "Joe", gender: "male", country: "US", lang: "en", quality: "medium" },
  { id: "en_GB-alba-medium", engine: "piper", name: "Alba", gender: "female", country: "GB", lang: "en", quality: "medium" },
  { id: "en_GB-alan-medium", engine: "piper", name: "Alan", gender: "male", country: "GB", lang: "en", quality: "medium" },
  // OpenAI's voices speak every language with the same timbre.
  { id: "nova", engine: "openai", name: "Nova", gender: "female", country: "", lang: "", quality: "high" },
  { id: "shimmer", engine: "openai", name: "Shimmer", gender: "female", country: "", lang: "", quality: "high" },
  { id: "coral", engine: "openai", name: "Coral", gender: "female", country: "", lang: "", quality: "high" },
  { id: "sage", engine: "openai", name: "Sage", gender: "female", country: "", lang: "", quality: "high" },
  { id: "alloy", engine: "openai", name: "Alloy", gender: "neutral", country: "", lang: "", quality: "high" },
  { id: "ash", engine: "openai", name: "Ash", gender: "male", country: "", lang: "", quality: "high" },
  { id: "echo", engine: "openai", name: "Echo", gender: "male", country: "", lang: "", quality: "high" },
  { id: "fable", engine: "openai", name: "Fable", gender: "male", country: "", lang: "", quality: "high" },
  { id: "onyx", engine: "openai", name: "Onyx", gender: "male", country: "", lang: "", quality: "high" },
];

const VOICE_ID = /^([a-z]{2,3})_([A-Z]{2})-([A-Za-z0-9_]+)-(x_low|low|medium|high)$/;

export function isPiperVoiceId(id: string): boolean {
  return VOICE_ID.test(id);
}

/** `es_AR-daniela-high` → its path inside rhasspy/piper-voices. */
export function piperVoiceUrl(id: string): string {
  const m = VOICE_ID.exec(id);
  if (!m) throw new Error(`Not a Piper voice id: "${id}" (expected e.g. es_AR-daniela-high)`);
  const [, lang, region, name, quality] = m;
  return `https://huggingface.co/rhasspy/piper-voices/resolve/main/${lang}/${lang}_${region}/${name}/${quality}/${id}.onnx`;
}

export function piperVoicePath(id: string): string {
  return path.join(piperVoicesDir(), `${id}.onnx`);
}

export function ensurePiperVoice(id: string): Promise<string> {
  const target = piperVoicePath(id);
  if (existsSync(target) && existsSync(`${target}.json`)) return Promise.resolve(target);
  return once(target, async () => {
    const url = piperVoiceUrl(id);
    log.info(`Voice: downloading Piper voice ${id} (one-time)…`);
    await downloadAtomic(`${url}.json`, `${target}.json`);
    await downloadAtomic(url, target);
    log.info(`Voice: ${id} ready`);
    return target;
  });
}
