/**
 * The manifest checks a community extension has to pass, so `pack` fails on
 * the author's machine instead of at upload. They mirror the kernel's
 * manifest schema and naming rules and the store's upload checks; the kernel
 * still validates everything else at install.
 */

export const SDK_MAJOR = 1;

export const HANDLE_RE = /^[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const ID_RE = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const RESERVED_HANDLES = ["kernl", "lifekernl", "matware", "official", "store", "admin", "community"];

export const PERMISSIONS = [
  "read:contacts", "write:contacts",
  "read:tasks", "write:tasks",
  "read:reminders", "write:reminders",
  "read:events", "write:events",
  "read:finance", "write:finance",
  "read:health", "write:health",
  "network", "filesystem", "notifications", "voice",
] as const;
const MODULE_PERMISSION_RE = /^module:[a-z][a-z0-9-]*$/;

export interface Manifest {
  $schema?: string;
  id: string;
  slug: string;
  name: string;
  version: string;
  type: string;
  description: string;
  author: string;
  license: string;
  category: string;
  publisher?: string;
  sdk?: number;
  permissions?: string[];
  pricing?: { model?: string };
  backend?: { entry: string };
  integrity?: { sha256?: string; publisher_signature?: string; [k: string]: unknown };
  [k: string]: unknown;
}

/** Why `handle` cannot be a publisher handle, or null. */
export function handleProblem(handle: string): string | null {
  if (!HANDLE_RE.test(handle)) return `"${handle}" is not a valid handle: 4–32 lowercase letters, digits or dashes, not starting or ending with a dash`;
  if (RESERVED_HANDLES.includes(handle) || handle.includes("kernl")) return `"${handle}" is reserved`;
  return null;
}

/** Every reason the manifest would be refused, empty when it is fine. */
export function manifestProblems(raw: unknown): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["extension.json must be a JSON object"];
  const m = raw as Partial<Manifest>;
  const out: string[] = [];
  const str = (k: keyof Manifest) => typeof m[k] === "string" && (m[k] as string).length > 0;

  if (m.$schema !== "kernl://extension/v1") out.push(`$schema must be "kernl://extension/v1"`);
  for (const k of ["id", "slug", "name", "version", "type", "description", "author", "license", "category"] as const) {
    if (!str(k)) out.push(`${k} is required`);
  }
  if (str("slug") && !SLUG_RE.test(m.slug!)) out.push(`slug "${m.slug}" must be lowercase letters, digits and dashes (3–64)`);
  if (str("id") && !ID_RE.test(m.id!)) out.push(`id "${m.id}" must be reverse-DNS, e.g. community.acme.notes`);
  if (str("version") && !SEMVER_RE.test(m.version!)) out.push(`version "${m.version}" is not semver`);

  if (!str("publisher")) {
    out.push(`publisher is required: your handle in the developer portal`);
  } else {
    const hp = handleProblem(m.publisher!);
    if (hp) out.push(`publisher ${hp}`);
    else if (str("slug") && str("id")) {
      const prefix = `${m.publisher}-`;
      if (!m.slug!.startsWith(prefix) || m.slug!.length === prefix.length) {
        out.push(`slug "${m.slug}" must start with "${prefix}"`);
      } else {
        const expected = `community.${m.publisher}.${m.slug!.slice(prefix.length)}`;
        if (m.id !== expected) out.push(`id "${m.id}" must be "${expected}"`);
      }
    }
  }

  if (m.backend !== undefined && m.sdk !== SDK_MAJOR) out.push(`sdk must be ${SDK_MAJOR} for an extension with a backend`);
  if (m.pricing !== undefined && m.pricing?.model !== "free") out.push(`only free extensions can be published for now: remove pricing or set {"model":"free"}`);
  if (m.permissions !== undefined) {
    if (!Array.isArray(m.permissions)) out.push("permissions must be a list");
    else {
      for (const p of m.permissions) {
        if (!(PERMISSIONS as readonly string[]).includes(p) && !MODULE_PERMISSION_RE.test(p)) out.push(`unknown permission "${p}"`);
      }
    }
  }
  if (m.frontend !== undefined) {
    // A page's script runs in the dashboard's own origin, next to the user's
    // session. Until third-party pages get an isolated origin, the store
    // takes backends, skills and agents only.
    out.push("frontend pages are not accepted from community extensions yet: remove the frontend block");
  }
  if (m.integrity && typeof m.integrity === "object" && "signature" in m.integrity) {
    out.push("integrity.signature is the vendor's signature; a community extension must not set it");
  }
  return out;
}
