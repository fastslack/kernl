/**
 * `LIFEKERNL_<name>`, else the `KERNL_<name>` this CLI read before the rename.
 * A copy of the kernel's sdk/brand-env.ts: this package is published on its own.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function brandEnv(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[`LIFEKERNL_${name}`] || env[`KERNL_${name}`];
}

/** Where publisher keys live: `~/.config/lifekernl`, or the `kernl` an earlier version made. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = brandEnv("CONFIG_DIR", env);
  if (explicit) return explicit;
  const base = env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  const current = join(base, "lifekernl");
  const legacy = join(base, "kernl");
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}
