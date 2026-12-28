/**
 * Client side of "Connect your AI": the kernel's provider catalog, the
 * test/connect/detect calls, and the pure helpers the wizard and Settings share.
 * Error codes come from the kernel; the sentence and the way out are chosen
 * here so both screens say the same thing.
 */

import { modelIds } from "./llm-models.js";
import type { ClaudeAccount, ConnectionLine } from "./claude-accounts.js";

export type ErrorCode = "auth" | "quota" | "model" | "timeout" | "no_tools" | "unreachable" | "no_session" | "network" | "busy" | "too_long" | "kernel" | "unknown";
export type Group = "free" | "local" | "paid" | "subscription";
export interface Localized { es: string; en: string; nl?: string }

export interface CatalogProvider {
  slug: string;
  name: string;
  group: Group;
  recommended: boolean;
  kind: string;
  needsKey: boolean;
  /** No key needed, but the server may ask for one: the form offers the field. */
  optionalKey?: boolean;
  keyUrl: string;
  keyHint: string;
  logo: string;
  blurb: Localized;
  tag: Localized;
  pricing: Localized;
  notice?: Localized;
  noticeUrl?: string;
  steps: { es: string[]; en: string[]; nl?: string[] };
  models: { recommended?: string; fast?: string; candidates?: string[] };
  baseUrlEditable: boolean;
  regions: Array<{ id: string; label: Localized; baseUrl: string }>;
  docsUrl: string;
  connected: boolean;
  model: string;
  keyMasked: string;
  baseUrl: string;
  region: string;
  lastTest: { at: string; ok: boolean; latencyMs: number; code?: ErrorCode } | null;
}

export interface ChainLink { provider: string; model: string }

export interface CatalogResponse {
  retirements?: Array<ChainLink & import('./llm-chain.js').Retirement>;
  providers: CatalogProvider[];
  chain: ChainLink[];
  claudeCodeTransition: "cli" | "legacy-token" | "none";
  claudeCodeLoginCommand: string;
  /** The kernel can sign Claude Code in by opening the approval page itself. */
  claudeCodeBrowserLogin?: boolean;
  /** Docker: the dashboard opens the approval page and takes the redirect back by paste. */
  claudeCodePasteLogin?: boolean;
}

export interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  toolCall: boolean;
  error?: { code: ErrorCode; detail: string };
  switchedModel?: string;
  chain?: ChainLink[];
}

export interface DetectResult { found: boolean; baseUrl: string; models: string[]; session?: boolean; chain?: ChainLink[] }
export interface ConnectInput { apiKey?: string; baseUrl?: string; model?: string; region?: string }

export type ErrorAction = "open_key" | "retry" | "fast_model" | "pick_model" | "copy_command" | "redetect" | "add_backup";
export interface ErrorView { messageKey: string; actionKey?: string; action?: ErrorAction }

export const GROUP_ORDER: Group[] = ["free", "local", "paid", "subscription"];

export function groupProviders(list: CatalogProvider[]): Array<{ group: Group; providers: CatalogProvider[] }> {
  return GROUP_ORDER
    .map((group) => ({ group, providers: list.filter((p) => p.group === group) }))
    .filter((g) => g.providers.length > 0);
}

export function pick(l: Localized, locale: string): string {
  if (locale === "es") return l.es;
  if (locale === "nl") return l.nl ?? l.en;
  return l.en;
}

/** A soft warning only: several providers' key formats are not documented. */
export function keyLooksWrong(p: CatalogProvider, key: string): boolean {
  const k = key.trim();
  if (!p.keyHint || !k) return false;
  try {
    return !new RegExp(p.keyHint).test(k);
  } catch {
    return false;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

const ERROR_VIEWS: Record<ErrorCode, ErrorView> = {
  auth: { messageKey: "llm.err.auth", actionKey: "llm.err.auth_action", action: "open_key" },
  quota: { messageKey: "llm.err.quota", actionKey: "llm.err.quota_action", action: "add_backup" },
  model: { messageKey: "llm.err.model", actionKey: "llm.err.no_tools_action", action: "pick_model" },
  timeout: { messageKey: "llm.err.timeout", actionKey: "llm.err.timeout_action", action: "fast_model" },
  no_tools: { messageKey: "llm.err.no_tools", actionKey: "llm.err.no_tools_action", action: "pick_model" },
  unreachable: { messageKey: "llm.err.unreachable", actionKey: "llm.redetect", action: "redetect" },
  no_session: { messageKey: "llm.err.no_session", actionKey: "llm.copy_command", action: "copy_command" },
  network: { messageKey: "llm.err.network", actionKey: "llm.retry", action: "retry" },
  busy: { messageKey: "llm.err.busy", actionKey: "llm.retry", action: "retry" },
  // The page could not reach LifeKernl itself; says nothing about the provider.
  kernel: { messageKey: "llm.err.kernel", actionKey: "llm.retry", action: "retry" },
  too_long: { messageKey: "llm.err.too_long", actionKey: "llm.err.no_tools_action", action: "pick_model" },
  unknown: { messageKey: "llm.err.unknown", actionKey: "llm.retry", action: "retry" },
};

export function errorView(code: ErrorCode | undefined): ErrorView {
  return ERROR_VIEWS[code ?? "unknown"] ?? ERROR_VIEWS.unknown;
}

export function modelOptions(
  p: CatalogProvider,
  live: string[] = [],
): Array<{ value: string; kind: "recommended" | "fast" | "candidate" | "current" | "other" }> {
  const out: Array<{ value: string; kind: "recommended" | "fast" | "candidate" | "current" | "other" }> = [];
  const add = (value: string | undefined, kind: (typeof out)[number]["kind"]) => {
    if (value && !out.some((o) => o.value === value)) out.push({ value, kind });
  };
  add(p.models.recommended, "recommended");
  add(p.models.fast, "fast");
  for (const c of p.models.candidates ?? []) add(c, "candidate");
  add(p.model, "current");
  for (const m of live) add(m, "other");
  return out;
}

export function chainSummary(chain: ChainLink[], providers: CatalogProvider[]) {
  const view = (l: ChainLink) => {
    const p = providers.find((x) => x.slug === l.provider);
    return { slug: l.provider, name: p?.name ?? l.provider, model: l.model || p?.model || "" };
  };
  const [first, ...rest] = chain;
  return { primary: first ? view(first) : null, fallbacks: rest.map(view) };
}

/**
 * The model the top agent's channel opens on when nobody picked one: Claude
 * Code while it has a session (only it can edit agents), otherwise the first
 * connected provider of the chain. Null when neither can answer.
 */
export function channelDefault(
  rows: Array<{ slug: string; ready: boolean }>, chain: ChainLink[],
): ChainLink | null {
  const same = (a: string, b: string) => a.replace(/_/g, "-") === b.replace(/_/g, "-");
  const ready = (slug: string) => rows.some((r) => r.ready && same(r.slug, slug));
  if (ready("claude-code")) return { provider: "claude_code", model: "" };
  return chain.find((l) => ready(l.provider)) ?? null;
}

export function timeAgo(iso: string, now = Date.now()): { key: string; n: number } {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return { key: "llm.ago_now", n: 0 };
  if (s < 3600) return { key: "llm.ago_min", n: Math.round(s / 60) };
  if (s < 86400) return { key: "llm.ago_hour", n: Math.round(s / 3600) };
  return { key: "llm.ago_day", n: Math.round(s / 86400) };
}

// ── HTTP ────────────────────────────────────────────────────────────────
// Raw fetch: the root layout adds the auth header to every /api call.

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
  return body as T;
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const providerUrl = (slug: string, tail: string) => `/api/llm-providers/${encodeURIComponent(slug)}/${tail}`;

export const fetchCatalog = () => call<CatalogResponse>("/api/llm/catalog");
export const testProvider = (slug: string, input: ConnectInput = {}) => call<ProbeResult>(providerUrl(slug, "test"), send("POST", input));
export const connectProvider = (slug: string, input: ConnectInput = {}, connectionOnly = false) => call<ProbeResult>(providerUrl(slug, "connect"), send("POST", connectionOnly ? { ...input, connectionOnly } : input));
// Account sign-ins outside setup must also respect a custom model order.
export const detectProvider = (slug: string, connectionOnly = true) => call<DetectResult>(providerUrl(slug, "detect"), send("POST", connectionOnly ? { connectionOnly } : {}));
export const disconnectProvider = (slug: string) => call<{ chain: ChainLink[] }>(providerUrl(slug, "connection"), { method: "DELETE" });
export interface ClaudeLoginStatus {
  state: "idle" | "waiting" | "done" | "failed";
  /** Docker mode: the approval page to open. */
  authorizeUrl?: string;
  error?: string;
  detail?: string;
  /** Answer to a pasted address. */
  delivered?: boolean;
  deliverError?: "not_waiting" | "bad_paste" | "wrong_login" | "unreachable";
  /** The account this sign-in is for. */
  accountId?: string;
  /** Set when the session just obtained belongs to a subscription another account already has. */
  duplicateOf?: { id: string; label: string; email: string };
}
/** accountId absent = the primary account. */
export const startClaudeLogin = (accountId?: string) => call<ClaudeLoginStatus>("/api/llm/claude-code/login", send("POST", accountId ? { accountId } : {}));
export const claudeLoginStatus = () => call<ClaudeLoginStatus>("/api/llm/claude-code/login");
export const deliverClaudeLogin = (url: string) => call<ClaudeLoginStatus>("/api/llm/claude-code/login/callback", send("POST", { url }));
export const cancelClaudeLogin = () => call<ClaudeLoginStatus>("/api/llm/claude-code/login", { method: "DELETE" });
/**
 * Whether LifeKernl itself has a Claude Code session: the one source every
 * claude_code agent runs on. null when the kernel could not be asked.
 */
export async function claudeCodeReady(): Promise<boolean | null> {
  // The same answer AI connections shows: whether LifeKernl has the session.
  // `ready` in /api/llm-providers is a different thing (the adapter is up in
  // the registry) and stays false until the chain reloads, which made the
  // agent banner say "not connected" right under "signed in again".
  try {
    const cc = (await fetchCatalog()).providers.find((p) => p.slug === "claude-code");
    return cc ? cc.connected : null;
  } catch {
    return null;
  }
}

// Every account mutation answers with the fresh list.
const accountUrl = (id: string) => `/api/llm/claude-code/accounts/${encodeURIComponent(id)}`;
/**
 * The accounts list. A kernel that predates the routes answers 404: that is
 * "multi-account not available" (supported: false), not an error to show.
 */
export async function fetchClaudeAccounts(): Promise<{ accounts: ClaudeAccount[]; supported: boolean }> {
  const r = await fetch("/api/llm/claude-code/accounts");
  if (r.status === 404) return { accounts: [], supported: false };
  const body = (await r.json().catch(() => ({}))) as { error?: string; accounts?: ClaudeAccount[] };
  if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
  return { accounts: body.accounts ?? [], supported: true };
}
export const addClaudeAccount = (label = "") => call<{ accounts: ClaudeAccount[] }>("/api/llm/claude-code/accounts", send("POST", label ? { label } : {}));
export const updateClaudeAccount = (id: string, patch: { label?: string; move?: "up" | "down" }) =>
  call<{ accounts: ClaudeAccount[] }>(accountUrl(id), send("PUT", patch));
export const removeClaudeAccount = (id: string) => call<{ accounts: ClaudeAccount[] }>(accountUrl(id), { method: "DELETE" });
export const saveChain = (links: ChainLink[]) => call<{ chain: ChainLink[] }>("/api/llm/chain", send("PUT", { links }));

/**
 * Models of a provider that is already connected and running. The model
 * chosen here serves the chat and the agents — both tool loops — so models
 * known not to call tools are left out (Claude Code's SDK runs its own).
 */
export async function fetchLiveModels(slug: string): Promise<string[]> {
  const body = await call<{ models?: unknown[]; error?: string; retirements?: Array<{ id: string }> }>(providerUrl(slug, "models"));
  if (body.error) throw new Error(body.error);
  const retiring = new Set(body.retirements?.map(n => n.id));
  const raw = (body.models ?? []).filter(
    (m) => slug === "claude-code" || (m as { traits?: { tools?: unknown } })?.traits?.tools !== false,
  );
  return modelIds(raw as never).filter(id => !retiring.has(id));
}

/** Builds the request body from the connect form: only the fields the
 *  provider actually accepts, trimmed, and never a baseUrl that matches
 *  the provider's own default. */
export function connectInputFor(
  p: CatalogProvider,
  form: { apiKey: string; model: string; region: string; baseUrl: string },
): ConnectInput {
  const out: ConnectInput = {};
  const apiKey = form.apiKey.trim();
  if ((p.needsKey || p.optionalKey) && apiKey) out.apiKey = apiKey;
  if (form.model.trim()) out.model = form.model.trim();
  if (p.regions.length > 0 && form.region) out.region = form.region;
  if ((p.group === "local" || p.baseUrlEditable) && !p.needsKey && form.baseUrl.trim()) out.baseUrl = form.baseUrl.trim();
  else if (p.baseUrlEditable && p.needsKey && form.baseUrl.trim() && form.baseUrl.trim() !== p.baseUrl) out.baseUrl = form.baseUrl.trim();
  return out;
}

/** Whether the Connect button can do anything useful right now. */
export function canConnect(p: CatalogProvider, form: { apiKey: string; baseUrl: string }, busy: boolean): boolean {
  if (busy) return false;
  if (p.needsKey) return form.apiKey.trim() !== "" || p.keyMasked !== "";
  if (p.group === "local") return form.baseUrl.trim() !== "";
  return true;
}

/** Swaps a chain link with its neighbour; out of range returns an unchanged copy. */
export function moveLink(chain: ChainLink[], index: number, dir: -1 | 1): ChainLink[] {
  const out = chain.map((l) => ({ ...l }));
  const to = index + dir;
  if (index < 0 || index >= out.length || to < 0 || to >= out.length) return out;
  [out[index], out[to]] = [out[to], out[index]];
  return out;
}

/** Connected providers for the Settings list: chain order first, then the rest in catalog order. */
export function connectionRows(providers: CatalogProvider[], chain: ChainLink[]): CatalogProvider[] {
  const connected = providers.filter((p) => p.connected);
  const rank = (slug: string) => {
    const i = chain.findIndex((l) => l.provider === slug);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return connected
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p.slug) - rank(b.p.slug) || a.i - b.i)
    .map((x) => x.p);
}

/**
 * Backup models within one provider (NVIDIA's model A, then its model B):
 * every chain link of `slug` after its first, with its place in the chain.
 * The first link is the provider's own row, whose model is `provider.model`.
 */
export function extraModelLinks(chain: ChainLink[], slug: string): Array<{ model: string; index: number }> {
  const out: Array<{ model: string; index: number }> = [];
  let first = true;
  chain.forEach((l, index) => {
    if (l.provider !== slug) return;
    if (first) { first = false; return; }
    out.push({ model: l.model, index });
  });
  return out;
}

/**
 * Adds `model` of `slug` as a backup, right after that provider's last link,
 * so a provider's models stay together and the order of the others is kept.
 * Unchanged when the model is empty or already in the chain for that provider
 * (`current` is the model of the provider's first link when it names none).
 */
export function addModelLink(chain: ChainLink[], slug: string, model: string, current = ""): ChainLink[] {
  const out = chain.map((l) => ({ ...l }));
  const m = model.trim();
  if (!m) return out;
  const mine = out.filter((l) => l.provider === slug);
  if (mine.some((l, i) => (l.model || (i === 0 ? current : "")) === m)) return out;
  let at = -1;
  out.forEach((l, i) => { if (l.provider === slug) at = i; });
  const link = { provider: slug, model: m };
  if (at === -1) out.push(link);
  else out.splice(at + 1, 0, link);
  return out;
}

/** Drops the link at `index`; out of range returns an unchanged copy. */
export function removeLinkAt(chain: ChainLink[], index: number): ChainLink[] {
  return chain.filter((_, i) => i !== index).map((l) => ({ ...l }));
}

/**
 * The connection lines with each provider's backup models right below its
 * last row (after any extra Claude Code accounts). `n` numbers them from 1.
 */
export function withBackupModels(lines: ConnectionLine[], chain: ChainLink[]): ConnectionLine[] {
  const out: ConnectionLine[] = [];
  lines.forEach((line, i) => {
    out.push(line);
    const next = lines[i + 1];
    if (next && next.provider.slug === line.provider.slug) return;
    extraModelLinks(chain, line.provider.slug).forEach((b, k) => {
      out.push({
        key: `${line.provider.slug}:model:${b.index}`, provider: line.provider, account: null,
        index: -1, extra: true, multi: false, backup: { ...b, n: k + 1 },
      });
    });
  });
  return out;
}
