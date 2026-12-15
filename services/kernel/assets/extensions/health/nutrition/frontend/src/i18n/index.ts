/**
 * Nutrition's dictionaries, bundled into the page, plus its date helper.
 */
import type { Dict } from "$shared/i18n";
import en from "./en.js";
import es from "./es.js";
import nl from "./nl.js";

export const dicts: Record<string, Dict> = { en, es, nl };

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

/** Compact day label for chart axes. */
export const DAY_NUMERIC: Intl.DateTimeFormatOptions = { month: "numeric", day: "numeric" };
export const DAY_FULL: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" };
