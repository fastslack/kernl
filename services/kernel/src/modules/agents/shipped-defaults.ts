/**
 * What an extension shipped for its agents, offices and chains, kept so that
 * an update can tell the user's edits from values nobody touched.
 *
 * An update has three versions of every field: `base` (what the extension
 * shipped last time), `current` (what is in the database) and `incoming` (what
 * it ships now). A field still at its base takes the incoming value; one the
 * user, or the kernel on their behalf, moved away from it stays as it is.
 */
import type { SqliteDb } from "../../core/db/sqlite.js";

export type ShippedKind = "agent" | "flow" | "chain";
export type Fields = Record<string, unknown>;

/** An edit that stood in the way of something new the extension ships. */
export interface KeptEdit {
  extension_id: string;
  kind: ShippedKind;
  name: string;
  fields: string[];
}

export interface MergeRules {
  /** Fields that only make sense together: an edit to one keeps them all. */
  groups?: string[][];
  /** JSON arrays merged item by item. */
  lists?: string[];
  /** The same, where an empty list means "everything" and so is never a merge's result. */
  whitelists?: string[];
  /** JSON objects merged key by key. */
  maps?: string[];
}

const parse = (v: unknown): unknown => {
  if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return v ?? "";
  try { return JSON.parse(v); } catch { return v; }
};

/** Key order and spacing of a JSON column are not edits; neither is "[]" for "". */
function canonical(v: unknown): string {
  const sort = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sort)
      : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, y]) => [k, sort(y)]))
        : x;
  const p = sort(parse(v));
  if (p && typeof p === "object" && Object.keys(p).length === 0) return "";
  return typeof p === "object" ? JSON.stringify(p) : String(p);
}

export const sameValue = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** The user's list, plus what the extension adds, minus what it drops. Null when the two cannot be combined. */
function mergeList(current: unknown, base: unknown, incoming: unknown, emptyMeansAll: boolean): string | null {
  const [c, b, n] = [current, base, incoming].map((v) => (sameValue(v, "") ? [] : parse(v)));
  if (!Array.isArray(c) || !Array.isArray(b) || !Array.isArray(n)) return null;
  if (emptyMeansAll && !(c.length && b.length && n.length)) return null;
  const out = c.filter((x) => n.includes(x) || !b.includes(x));
  for (const x of n) if (!b.includes(x) && !out.includes(x)) out.push(x);
  return emptyMeansAll && !out.length ? null : JSON.stringify(out);
}

function mergeMap(current: unknown, base: unknown, incoming: unknown): { value: string; clash: boolean } | null {
  const [c, b, n] = [current, base, incoming].map((v) => (sameValue(v, "") ? {} : parse(v))) as Fields[];
  if ([c, b, n].some((m) => !m || typeof m !== "object" || Array.isArray(m))) return null;
  const out: Fields = { ...c };
  let clash = false;
  for (const k of new Set([...Object.keys(b), ...Object.keys(n)])) {
    if (sameValue(b[k], n[k]) && k in b === k in n) continue;
    const untouched = k in c === k in b && sameValue(c[k], b[k]);
    if (!untouched) { if (!sameValue(c[k], n[k])) clash = true; }
    else if (k in n) out[k] = n[k];
    else delete out[k];
  }
  return { value: JSON.stringify(out), clash };
}

/**
 * The values to write, and the fields where the extension ships something new
 * that an edit kept out. With no `base` there is no telling what was edited,
 * so everything stays.
 */
export function mergeShipped(current: Fields, base: Fields | null, incoming: Fields, rules: MergeRules = {}): { values: Fields; kept: string[] } {
  const values: Fields = {};
  const kept: string[] = [];
  if (!base) {
    for (const f of Object.keys(incoming)) values[f] = current[f];
    return { values, kept };
  }
  const groupOf = (f: string) => rules.groups?.find((g) => g.includes(f)) ?? [f];
  for (const f of Object.keys(incoming)) {
    const group = groupOf(f);
    // A field this kernel did not record yet counts as untouched only if it already matches.
    const edited = group.some((g) => !sameValue(current[g], g in base ? base[g] : incoming[g]));
    if (!edited) { values[f] = incoming[f]; continue; }
    values[f] = current[f];
    if (sameValue(incoming[f], base[f]) || sameValue(incoming[f], current[f])) continue;
    if (rules.lists?.includes(f) || rules.whitelists?.includes(f)) {
      const merged = mergeList(current[f], base[f], incoming[f], !!rules.whitelists?.includes(f));
      if (merged !== null) { values[f] = merged; continue; }
    } else if (rules.maps?.includes(f)) {
      const merged = mergeMap(current[f], base[f], incoming[f]);
      if (merged) { values[f] = merged.value; if (merged.clash) kept.push(f); continue; }
    }
    kept.push(f);
  }
  return { values, kept };
}

export class ShippedDefaults {
  constructor(private db: SqliteDb) {}

  get(kind: ShippedKind, key: string): Fields | null {
    const r = this.db.prepare("SELECT shipped FROM extension_shipped_defaults WHERE kind = ? AND item_key = ?").get(kind, key) as { shipped: string } | undefined;
    if (!r) return null;
    try { return JSON.parse(r.shipped) as Fields; } catch { return null; }
  }

  put(kind: ShippedKind, key: string, extensionId: string, shipped: Fields): void {
    this.db.prepare(
      `INSERT INTO extension_shipped_defaults (kind, item_key, extension_id, shipped, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(kind, item_key) DO UPDATE SET extension_id = excluded.extension_id, shipped = excluded.shipped, updated_at = excluded.updated_at`,
    ).run(kind, key, extensionId, JSON.stringify(shipped), new Date().toISOString());
  }

  forget(extensionId: string): void {
    this.db.prepare("DELETE FROM extension_shipped_defaults WHERE extension_id = ?").run(extensionId);
  }
}
