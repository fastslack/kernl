/**
 * Comms' dictionaries, bundled into the page, plus the two display helpers
 * every comms sub-page shares.
 */
import { bcp47, type Dict, type Translate } from "$shared/i18n";
import en from "./en.js";
import es from "./es.js";
import nl from "./nl.js";

export const dicts: Record<string, Dict> = { en, es, nl };

/**
 * Display label for a code the backend sends (status, direction, channel).
 * A code the dictionaries do not know is shown as it came.
 */
export function codeLabel(
  t: Translate,
  prefix: string,
  code: string | undefined | null,
): string {
  if (!code) return "";
  const key = prefix + code;
  const text = t(key);
  return text === key ? code : text;
}

/** Short date + time in the active UI language. */
export function fmtTime(
  iso: string | undefined | null,
  locale: string,
): string {
  if (!iso) return "?";
  try {
    return new Date(iso).toLocaleString(bcp47(locale), {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}
