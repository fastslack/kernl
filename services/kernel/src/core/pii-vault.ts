/**
 * Reversible markers for personal data.
 *
 * The one-way filter (pii-filter.ts) swaps personal data for "[REDACTED]",
 * which is fine for context the model only reads but useless for an agent
 * that has to act on the data: it cannot email "[REDACTED]". A vault swaps
 * each distinct value for a numbered marker instead — `[EMAIL_1]`,
 * `[PHONE_2]` — and remembers the pair, so:
 *
 *   - text going to the model (system prompt, goal, tool results) carries
 *     markers only;
 *   - the model reasons and calls tools with the markers;
 *   - the tool loop puts the real values back into the tool's arguments
 *     before it runs, and into the run's answer before it is stored.
 *
 * One vault per agent run, so the same value is the same marker for the
 * whole run. It is saved with the run's checkpoint: a resumed run reads the
 * markers already in its history.
 */

import { PiiFilter } from "./pii-filter.js";

const MARKER_NAME: Record<string, string> = {
  email: "EMAIL",
  phone: "PHONE",
  credit_card: "CARD",
  iban: "IBAN",
  ssn: "SSN",
  ip_address: "IP",
  name: "NAME",
  custom: "PII",
};

const MARKER_RE = /\[(EMAIL|PHONE|CARD|IBAN|SSN|IP|NAME|PII)_(\d+)\]/g;

/**
 * An IBAN as people write it, in groups of four ("ES91 2100 0418 …"). The
 * filter's pattern only knows the unspaced form; this one runs first and
 * every match still has to pass the mod-97 check.
 */
const SPACED_IBAN = /\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){1,7}(?: [A-Z0-9]{1,3})?\b/g;

/**
 * Said to the model once, in the system prompt: what the markers are and
 * that it should use them as they are.
 */
export const MARKER_NOTE =
  "[PRIVACY] Personal data in this conversation (emails, phone numbers, card and account numbers…) " +
  "appears as markers such as [EMAIL_1] or [PHONE_2]. Each marker stands for one real value. Use the " +
  "markers exactly as written, in tool arguments and in your answer: the system puts the real values " +
  "back before a tool runs and before the user reads your answer. Never ask for the real values.";

/** Luhn check: a 13-digit millisecond timestamp is not a card number. */
export function luhnValid(digits: string): boolean {
  const d = digits.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/** ISO 13616 mod-97 check: a hex chunk of an id is not an IBAN. */
export function ibanValid(value: string): boolean {
  const v = value.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v)) return false;
  const rearranged = v.slice(4) + v.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const code = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of code) rem = (rem * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

/** Countries that issue IBANs (ISO 13616 registry). */
const IBAN_COUNTRIES = new Set(
  ("AD AE AL AT AZ BA BE BG BH BI BR BY CH CR CY CZ DE DJ DK DO EE EG ES FI FK FO FR GB GE GI GL GR GT " +
    "HR HU IE IL IQ IS IT JO KW KZ LB LC LI LT LU LV LY MC MD ME MK MN MR MT MU NI NL NO OM PK PL PS PT " +
    "QA RO RS RU SA SC SD SE SI SK SM SO ST SV TL TN TR UA VA VG XK YE").split(" "),
);

/**
 * The opening of an IBAN cut short ("ES91 2100 0418"): text trimmed to a
 * length, by a tool's preview or a log. It fails mod-97, yet it is the
 * country, the bank and part of the account — masked all the same when it
 * starts with a real IBAN country and goes past its first group of four.
 */
export function ibanFragment(value: string): boolean {
  return IBAN_COUNTRIES.has(value.slice(0, 2).toUpperCase()) && /^[A-Z]{2}\d{2} [A-Z0-9]{4} [A-Z0-9]{2}/i.test(value);
}

/** Same value, same marker: emails ignore case, numbers ignore separators. */
function canonical(type: string, value: string): string {
  if (type === "email") return `${type}:${value.toLowerCase()}`;
  if (type === "phone" || type === "credit_card" || type === "ssn") return `${type}:${value.replace(/[^\d+]/g, "")}`;
  if (type === "iban") return `${type}:${value.replace(/\s/g, "").toUpperCase()}`;
  return `${type}:${value}`;
}

export interface PiiVaultStats {
  /** Distinct values behind a marker. */
  markers: number;
  /** Times a value was swapped for its marker on the way to the model. */
  substitutions: number;
  /** Times a marker was turned back into its value on the way to a tool or the answer. */
  restorations: number;
  byType: Record<string, number>;
}

export class PiiVault {
  private readonly filter: PiiFilter;
  /** marker → real value (as first seen). */
  private readonly values = new Map<string, string>();
  /** canonical value → marker. */
  private readonly markers = new Map<string, string>();
  private readonly counters = new Map<string, number>();
  private substitutions = 0;
  private restorations = 0;

  constructor(filter?: PiiFilter, snapshot?: Array<[string, string]>) {
    // The vault decides on its own whether to run; the filter supplies the
    // patterns and the per-type switches.
    this.filter = filter ?? new PiiFilter({ enabled: true });
    for (const [marker, value] of snapshot ?? []) this.adopt(marker, value);
  }

  private adopt(marker: string, value: string): void {
    const m = /^\[([A-Z]+)_(\d+)\]$/.exec(marker);
    if (!m) return;
    const type = Object.keys(MARKER_NAME).find((k) => MARKER_NAME[k] === m[1]) ?? "custom";
    this.values.set(marker, value);
    this.markers.set(canonical(type, value), marker);
    this.counters.set(m[1], Math.max(this.counters.get(m[1]) ?? 0, Number(m[2])));
  }

  private markerFor(value: string, type: string, checked = false): string {
    if (type === "credit_card" && !luhnValid(value)) return value;
    if (type === "iban" && !checked && !ibanValid(value)) return value;
    const key = canonical(type, value);
    let marker = this.markers.get(key);
    if (!marker) {
      const name = MARKER_NAME[type] ?? "PII";
      const n = (this.counters.get(name) ?? 0) + 1;
      this.counters.set(name, n);
      marker = `[${name}_${n}]`;
      this.markers.set(key, marker);
      this.values.set(marker, value);
    }
    this.substitutions++;
    return marker;
  }

  /** Text on its way to the model: every personal value becomes its marker. */
  pseudonymize(text: string): string {
    if (!text) return text;
    const spaced = this.filter.getConfig().redactIbans
      ? text.replace(SPACED_IBAN, (m) => (ibanValid(m) || ibanFragment(m) ? this.markerFor(m, "iban", true) : m))
      : text;
    return this.filter.redact(spaced, (m, type) => this.markerFor(m, type)).redactedText;
  }

  /** Text on its way out (to a tool, to the stored answer): markers become values. */
  restore(text: string): string {
    if (!text || this.values.size === 0 || !text.includes("[")) return text;
    return text.replace(MARKER_RE, (marker) => {
      const value = this.values.get(marker);
      if (value === undefined) return marker;
      this.restorations++;
      return value;
    });
  }

  /** `restore` through every string of a tool's arguments. */
  restoreDeep<T>(value: T): T {
    if (this.values.size === 0) return value;
    if (typeof value === "string") return this.restore(value) as T;
    if (Array.isArray(value)) return value.map((v) => this.restoreDeep(v)) as T;
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = this.restoreDeep(v);
      return out as T;
    }
    return value;
  }

  /** marker → value pairs, for the run's checkpoint. */
  snapshot(): Array<[string, string]> {
    return [...this.values.entries()];
  }

  stats(): PiiVaultStats {
    const byType: Record<string, number> = {};
    for (const marker of this.values.keys()) {
      const name = marker.slice(1, marker.lastIndexOf("_"));
      byType[name] = (byType[name] ?? 0) + 1;
    }
    return { markers: this.values.size, substitutions: this.substitutions, restorations: this.restorations, byType };
  }
}
