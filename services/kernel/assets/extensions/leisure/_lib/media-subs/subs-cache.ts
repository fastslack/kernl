import { createHash } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Sidecar metadata for cached subtitle .vtt files. Written next to each
// VTT as <sha1>.json so /subs/list can enumerate cache hits
// for a video URL without trying every (engine, model, lang) combo.
export interface SubsSidecar {
  key: string;
  kind: 'transcribe' | 'translation';
  /**
   * Canonical identity of the source, when the owner has one (Torrents: the
   * infohash). It is what the cache key hashes and what /subs/list matches on.
   */
  identity?: string;
  /** Upstream video URL. Provenance, and the match key when `identity` is absent. */
  url: string;
  src_lang: string;
  tgt_lang: string;
  engine?: string;             // whisper for transcribe, LLM for translation
  model?: string;
  /** Provider that ran the translation (the picked one, or the chain's). */
  provider?: string;
  cue_count?: number;
  /** Content hash of the .vtt. */
  sha256?: string;
  size_bytes?: number;
  created_at: number;
}

/**
 * Generate candidate (sha1 + metadata) tuples that the cache MIGHT have
 * for a given upstream URL. Used by /subs/list as a fallback so legacy
 * .vtt files (cached before the sidecar feature existed) still appear in
 * the SELECT row. Only checks combinations the cinema UI actually
 * generates — exhaustive enumeration would be wasteful.
 */
export interface LegacyCandidate {
  key: string;
  kind: 'transcribe' | 'translation';
  src_lang: string;
  tgt_lang: string;
  engine: string;
  model: string;
}
export function enumerateLegacyKeyCandidates(target: string): LegacyCandidate[] {
  const out: LegacyCandidate[] = [];
  const wEngines = ["whispercpp", "transformers", "groq"] as const;
  const wModels  = ["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo"] as const;
  const tEngines = ["lmstudio", "ollama", "grok", "nllb"] as const;
  const langs    = ["en", "es", "fr", "pt", "de", "it", "ja", "zh", "ko"] as const;

  for (const w of wEngines) {
    for (const m of wModels) {
      for (const lang of langs) {
        const key = createHash("sha1")
          .update(`transcribe|${target}|${w}|${m}|${lang}`)
          .digest("hex");
        out.push({ key, kind: "transcribe", src_lang: lang, tgt_lang: lang, engine: w, model: m });
      }
    }
  }
  for (const src of langs) {
    for (const tgt of langs) {
      if (src === tgt) continue;
      for (const t of tEngines) {
        // /translate-srt cache key: sha1(target|src|tgt|engine).
        const key = createHash("sha1")
          .update(`${target}|${src}|${tgt}|${t}`)
          .digest("hex");
        out.push({ key, kind: "translation", src_lang: src, tgt_lang: tgt, engine: t, model: "" });
      }
    }
  }
  return out;
}

export async function writeSubsSidecar(cacheDir: string, side: SubsSidecar): Promise<void> {
  try {
    const p = path.join(cacheDir, `${side.key}.json`);
    await writeFile(p, JSON.stringify(side, null, 2), 'utf8');
  } catch { /* sidecar is best-effort */ }
}

/** Remove a cached sub's .vtt + .json sidecar. Best-effort; missing is fine. */
export async function rmCacheKey(cacheDir: string, key: string): Promise<void> {
  if (!/^[a-f0-9]{40}$/i.test(key)) return; // guard against path traversal
  await rm(path.join(cacheDir, `${key}.vtt`), { force: true }).catch(() => {});
  await rm(path.join(cacheDir, `${key}.json`), { force: true }).catch(() => {});
}
