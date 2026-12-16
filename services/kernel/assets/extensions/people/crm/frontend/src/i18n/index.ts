/**
 * CRM's dictionaries, bundled into the page, plus the display helpers its
 * pages share (/crm overview, /crm/leads, /people).
 */
import type { Dict, Translate } from "$shared/i18n";
import en from "./en.js";
import es from "./es.js";
import nl from "./nl.js";

export const dicts: Record<string, Dict> = { en, es, nl };

/**
 * Display label for a code the backend sends (relationship, lead status,
 * urgency, interaction type). A code the dictionaries do not know is shown as
 * it came.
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

/** Relative time ("5m ago") in the active UI language. */
export function timeAgo(iso: string | undefined | null, t: Translate): string {
  if (!iso) return "?";
  try {
    const diff = Date.now() - new Date(iso).getTime();
    const secs = Math.floor(diff / 1000);
    if (secs < 60) return t("time.now");
    const mins = Math.floor(secs / 60);
    if (mins < 60) return t("time.m", { n: mins });
    const hours = Math.floor(mins / 60);
    if (hours < 24) return t("time.h", { n: hours });
    const days = Math.floor(hours / 24);
    return t("time.d", { n: days });
  } catch {
    return "?";
  }
}
