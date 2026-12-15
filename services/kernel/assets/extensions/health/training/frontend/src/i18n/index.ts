/**
 * Training's dictionaries, bundled into the page, plus the two small display
 * helpers its components share.
 */
import type { Dict, Translate } from "$shared/i18n";
import en from "./en.js";
import es from "./es.js";
import nl from "./nl.js";

export const dicts: Record<string, Dict> = { en, es, nl };

/**
 * Display label for a code coming from the API (sport, goal, status…):
 * `t(prefix + code)` when the dictionary knows it, otherwise the fallback
 * (the raw code by default), so free-text values still render.
 */
export function codeLabel(
  t: Translate,
  prefix: string,
  code: unknown,
  fallback?: string,
): string {
  const raw = code == null ? "" : String(code);
  if (!raw) return fallback ?? "";
  const key = prefix + raw;
  const label = t(key);
  return label === key ? fallback ?? raw : label;
}

/**
 * Format the `YYYY-MM-DD` head of an API date in the given BCP 47 locale.
 * Parsed as a local calendar day (no timezone shift). Returns null when the
 * value does not start with a date, so the caller keeps its own fallback.
 */
export function fmtDay(
  value: unknown,
  locale: string,
  opts: Intl.DateTimeFormatOptions,
): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value == null ? "" : String(value));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime())) return null;
  try {
    return d.toLocaleDateString(locale, opts);
  } catch {
    return null;
  }
}

export const DAY_SHORT: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
export const DAY_FULL: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" };
