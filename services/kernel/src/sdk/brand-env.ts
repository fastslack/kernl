/**
 * Environment variables and config directories across the Kernl → LifeKernl
 * rename.
 *
 * `LIFEKERNL_<NAME>` is the name to write. `KERNL_<NAME>` is what every
 * install made before the rename has in its .env, and it keeps working: the
 * new name wins when both are set, and an empty value counts as unset, because
 * compose passes `${VAR:-}` through as "".
 *
 * `KERNEL_*` variables are not part of this. They are named after the kernel
 * process, not after the product, and did not change.
 */
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { resolve } from "node:path";

type Env = Record<string, string | undefined>;

const PREFIX = "LIFEKERNL_";
const LEGACY_PREFIX = "KERNL_";

/** Read `LIFEKERNL_<name>`, else `KERNL_<name>`. */
export function brandEnv(name: string, env: Env = process.env): string | undefined {
  const value = env[PREFIX + name];
  return value !== undefined && value !== "" ? value : env[LEGACY_PREFIX + name];
}

/**
 * Copy every `LIFEKERNL_*` onto its `KERNL_*` name, once at startup. An
 * installed extension carries its own copy of the SDK it was built with, and
 * one built before the rename reads only the old name.
 */
export function mirrorBrandEnv(env: Env = process.env): void {
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith(PREFIX) && value) env[LEGACY_PREFIX + key.slice(PREFIX.length)] = value;
  }
}

/**
 * The product's directory under a config base (`~/.config`): `lifekernl`,
 * unless only the `kernl` of an earlier install is there. Nothing is moved —
 * the license, the publisher keys and the Claude Code logins stay where the
 * install that wrote them put them.
 */
export function brandConfigDir(base: string): string {
  const current = resolve(base, "lifekernl");
  const legacy = resolve(base, "kernl");
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

/**
 * On an install with neither directory, create `lifekernl` and leave `kernl`
 * as a link to it, so an extension built before the rename, or an older
 * version put back, finds the same files. Best effort: a system that refuses
 * the link only loses that.
 */
export function ensureBrandConfigDir(base: string): void {
  const current = resolve(base, "lifekernl");
  const legacy = resolve(base, "kernl");
  if (existsSync(current) || existsSync(legacy)) return;
  try {
    mkdirSync(current, { recursive: true, mode: 0o700 });
    symlinkSync(process.platform === "win32" ? current : "lifekernl", legacy, "junction");
  } catch {
    // Read-only home, or no permission to link.
  }
}
