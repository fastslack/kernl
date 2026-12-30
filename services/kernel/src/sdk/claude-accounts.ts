/**
 * Claude Code subscription accounts.
 *
 * LifeKernl can hold several Claude subscriptions and rotate between them when one
 * hits its usage limit. This module is the foundation the rest builds on: where
 * each account keeps its CLI session, which account is "primary", and who is
 * signed in. It deliberately imports nothing from claude-cli.ts (which depends
 * on it) nor from src/core, so the SDK stays a leaf.
 *
 * The account list lives in the kernel's store; the SDK only sees it through a
 * resolver registered at boot, on a globalThis symbol so every bundled copy of
 * this module (kernel and extensions) reads the same one.
 */

import { createHash } from "node:crypto";
import { brandConfigDir } from "./brand-env.js";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { log } from "./log.js";

export interface ClaudeAccount {
  id: string;
  label: string;
}

/** The pre-multi-account login: keeps its legacy directory so nobody re-logs in. */
export const DEFAULT_CLAUDE_ACCOUNT = "default";

export interface ClaudeAccountIdentity {
  email?: string;
  accountUuid?: string;
  organizationUuid?: string;
  organizationName?: string;
}

const RESOLVER_KEY = Symbol.for("kernl.claudeAccounts");
const PROBE_KEY = Symbol.for("kernl.claudePrimaryTokenProbe");

type Slot = Record<symbol, unknown>;

/** Register where the account list comes from; `null` goes back to the single default account. */
export function setClaudeAccountResolver(fn: (() => ClaudeAccount[]) | null): void {
  (globalThis as unknown as Slot)[RESOLVER_KEY] = fn;
}

/**
 * Register how to tell whether a pasted token (not a CLI session) is configured.
 * A pasted token is not tied to any directory, so it can only belong to the
 * first account. Without a probe the environment variable decides.
 */
export function setClaudePrimaryTokenProbe(fn: (() => boolean) | null): void {
  (globalThis as unknown as Slot)[PROBE_KEY] = fn;
}

/** Accounts in rotation order. */
export function listClaudeAccounts(): ClaudeAccount[] {
  const fn = (globalThis as unknown as Slot)[RESOLVER_KEY] as (() => ClaudeAccount[]) | null | undefined;
  let list: ClaudeAccount[] = [];
  try {
    list = fn ? fn() : [];
  } catch (err) {
    // Callers like claudeConfigDir were total before accounts existed; a broken
    // store must not make every provider listing and spawn throw.
    try {
      log.warn(`Claude accounts: resolver failed, using the default account: ${err instanceof Error ? err.message : String(err)}`);
    } catch {
      // No host installed yet (early boot, tests): nothing to log to.
    }
  }
  return list.length > 0 ? list : [{ id: DEFAULT_CLAUDE_ACCOUNT, label: "" }];
}

function tokenConfigured(): boolean {
  const probe = (globalThis as unknown as Slot)[PROBE_KEY] as (() => boolean) | null | undefined;
  if (probe) return probe();
  return (process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "").trim().length > 0;
}

/**
 * Same XDG rule as the license: XDG_CONFIG_HOME when set, else ~/.config.
 * "default" keeps the legacy `kernl/claude`; the rest live side by side.
 */
export function claudeAccountDir(id: string, env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && xdg.length > 0 ? xdg : resolve(homedir(), ".config");
  if (id === DEFAULT_CLAUDE_ACCOUNT) return resolve(brandConfigDir(base), "claude");
  return resolve(brandConfigDir(base), "claude-accounts", id);
}

interface OauthBlock { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown }

function oauthBlock(dir: string): OauthBlock | null {
  try {
    const parsed = JSON.parse(readFileSync(resolve(dir, ".credentials.json"), "utf-8")) as { claudeAiOauth?: unknown } | null;
    const o = parsed?.claudeAiOauth;
    return o && typeof o === "object" ? (o as OauthBlock) : null;
  } catch {
    return null;
  }
}

/** Which access token a session dir holds (a digest, never the token) and whether it can still be used. */
export interface ClaudeSessionStamp {
  id: string;
  live: boolean;
}

export function claudeSessionStamp(dir: string, now: number = Date.now()): ClaudeSessionStamp | null {
  const o = oauthBlock(dir);
  if (!o || typeof o.accessToken !== "string" || !o.accessToken) return null;
  return {
    id: createHash("sha256").update(o.accessToken).digest("hex"),
    live: typeof o.expiresAt !== "number" || o.expiresAt > now,
  };
}

/**
 * Did the session move on to a new token since `used` was handed out? A refresh
 * revokes the previous access token, so a run holding a copy of it fails as
 * signed out while the account is fine. A session marked expired is one being
 * refreshed right now (ensureFreshClaudeSession): that is waited for.
 */
export async function claudeSessionRenewed(dir: string, used: ClaudeSessionStamp | null, waitMs = 15_000): Promise<boolean> {
  if (!used) return false;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const current = claudeSessionStamp(dir);
    if (!current) return false;
    if (current.live) return current.id !== used.id;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Is a CLI login in this directory? Presence only, never validity: a stat plus
 * at most one small JSON parse, cheap enough for every provider listing.
 */
export function claudeSessionPresent(dir: string): boolean {
  const oauth = oauthBlock(dir);
  // Refused by the OAuth server, the CLI blanks both tokens and leaves the file:
  // read as connected, a signed-out account kept taking (and losing) runs.
  if (oauth && oauth.accessToken === "" && !oauth.refreshToken) return false;
  if (oauth || existsSync(resolve(dir, ".credentials.json"))) return true;
  try {
    const parsed = JSON.parse(readFileSync(resolve(dir, ".claude.json"), "utf-8")) as Record<string, unknown>;
    return parsed.oauthAccount != null;
  } catch {
    // Missing, unreadable or malformed all mean the same thing here.
    return false;
  }
}

/**
 * Session in the account's dir, or (first account only) the pasted token.
 * `pastedToken` lets a caller that holds a token the probe cannot see (one that
 * lives only in provider config) vouch for the first account.
 */
export function isClaudeAccountConnected(id: string, env: NodeJS.ProcessEnv = process.env, pastedToken = false): boolean {
  // Through claudeAccountDir, not claudeConfigDir: that one delegates to the primary.
  if (claudeSessionPresent(claudeAccountDir(id, env))) return true;
  return listClaudeAccounts()[0]?.id === id && (pastedToken || tokenConfigured());
}

/** First connected account, else the first one. */
export function primaryClaudeAccountId(env: NodeJS.ProcessEnv = process.env, pastedToken = false): string {
  const accounts = listClaudeAccounts();
  for (const a of accounts) {
    if (isClaudeAccountConnected(a.id, env, pastedToken)) return a.id;
  }
  return accounts[0]!.id;
}

/** Who is signed in, from the CLI's own `.claude.json`. No network. */
export function readClaudeIdentity(dir: string): ClaudeAccountIdentity | null {
  try {
    const parsed = JSON.parse(readFileSync(resolve(dir, ".claude.json"), "utf-8")) as Record<string, unknown>;
    const oa = parsed.oauthAccount;
    if (!oa || typeof oa !== "object") return null;
    const o = oa as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const out: ClaudeAccountIdentity = {};
    const email = str(o.emailAddress);
    const accountUuid = str(o.accountUuid);
    const organizationUuid = str(o.organizationUuid);
    const organizationName = str(o.organizationName);
    if (email) out.email = email;
    if (accountUuid) out.accountUuid = accountUuid;
    if (organizationUuid) out.organizationUuid = organizationUuid;
    if (organizationName) out.organizationName = organizationName;
    return out;
  } catch {
    return null;
  }
}
