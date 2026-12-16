/**
 * RSS Reader's dictionaries, bundled into the page. A locale the shell offers
 * but this extension has not translated falls back to English ($shared/i18n).
 */
import type { Dict } from "$shared/i18n";
import en from "./en.js";
import es from "./es.js";
import nl from "./nl.js";

export const dicts: Record<string, Dict> = { en, es, nl };
