/**
 * The languages the kernel writes in: agent prompts, notifications, the
 * settings catalogue and everything else that follows `KernelConfig.language`.
 *
 * Lives in the SDK because extensions branch on the language too, and they may
 * only reach the kernel through `@lifekernl/extension-sdk`.
 *
 * Adding a language: append its code here. Every `Record<KernelLanguage, …>`
 * then fails to compile until it carries the new entry; `byLang()` call sites
 * keep working and fall back to English until they are given a text.
 */
export const KERNEL_LANGUAGES = ["es", "en", "nl"] as const;

export type KernelLanguage = (typeof KERNEL_LANGUAGES)[number];

export function isKernelLanguage(value: unknown): value is KernelLanguage {
  return typeof value === "string" && (KERNEL_LANGUAGES as readonly string[]).includes(value);
}

/** `value` when it is a supported language code, otherwise `fallback`. */
export function toKernelLanguage(value: unknown, fallback: KernelLanguage = "en"): KernelLanguage {
  const v = typeof value === "string" ? value.trim().toLowerCase() : value;
  return isKernelLanguage(v) ? v : fallback;
}

/** One BCP-47 tag per language, for `Intl` and `toLocale*String`. */
const BCP47: Record<KernelLanguage, string> = { es: "es-AR", en: "en-US", nl: "nl-NL" };

export function bcp47For(lang: KernelLanguage | undefined): string {
  return BCP47[lang ?? "en"] ?? BCP47.en;
}

/** The language's own name in English, for instructions given to a model ("Answer in Dutch"). */
const ENGLISH_NAME: Record<KernelLanguage, string> = { es: "Spanish", en: "English", nl: "Dutch" };

export function languageName(lang: KernelLanguage | undefined): string {
  return ENGLISH_NAME[lang ?? "en"] ?? ENGLISH_NAME.en;
}

/**
 * Pick the text for `lang`. English is required and is the fallback, so a
 * language without its own entry reads in English rather than in whichever
 * language happened to be the `else` branch.
 *
 *   byLang(lang, { es: "Hola", en: "Hello", nl: "Hallo" })
 */
export function byLang<T>(
  lang: KernelLanguage | undefined,
  texts: { en: T } & Partial<Record<KernelLanguage, T>>,
): T {
  const picked = lang ? texts[lang] : undefined;
  return picked === undefined ? texts.en : picked;
}
