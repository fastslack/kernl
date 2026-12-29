/**
 * Which models to offer for translating a batch of short texts (subtitles,
 * mostly), and what each would cost.
 *
 * The pool is what the user set up in Settings → AI: every connected
 * provider's own model, the models enabled on each connection
 * (`enabledModels`), the links of the default chain — plus, per connection,
 * its catalog "fast" model and its cheapest priced models, since a translator
 * rarely needs the flagship. Models the provider stopped listing, the
 * blocklist retired, or that keep failing (provider-health) never enter.
 *
 * Ranking is plain arithmetic on what LifeKernl knows: the LiteLLM price per
 * token, a size tier read from the model's name, whether it reasons first
 * (slow and wasteful for a direct translation), and how the call is billed
 * (metered, free tier, local, or a subscription). Five come back, at most two
 * per provider, with the reasons each was picked and an estimate of cost and
 * time for the workload; the first is the recommendation.
 *
 *   GET /api/llm/translate/models?cues=&chars=   → { options, workload }
 */

import type { KernelHttpServer } from "../http-server.js";
import type { SqliteDb } from "../db/sqlite.js";
import { log } from "../logger.js";
import { PROVIDER_CATALOG, canonicalSlug, getCatalogEntry, isManualOnly, type ProviderGroup } from "./provider-catalog.js";
import { getProviderConfig, getStoredConfig, isConnected } from "./credentials.js";
import { classifyModel, type ModelTraits } from "./model-traits.js";
import { isModelDead } from "./provider-health.js";
import { ModelBlocklist } from "./model-blocklist.js";
import { ModelCatalog } from "./model-catalog.js";
import { createPinnedLlmClient } from "./client.js";
import type { ModelPriceStore, ModelPrice } from "./model-prices.js";
import type { LlmProviderRegistry } from "./provider-registry.js";

// ── Workload and estimates ──────────────────────────────────────────────

/** Mirrors the cinema translator: 22 cues a call, 4 calls at once (1 when local). */
export const CUES_PER_BATCH = 22;
const CONCURRENCY = 4;
/** A feature film when the caller does not know: ~900 cues of ~38 characters. */
const DEFAULT_CUES = 900;
const CHARS_PER_CUE = 38;
const CHARS_PER_TOKEN = 3.6;
/** System prompt + rules, sent with every batch. */
const PROMPT_TOKENS_PER_BATCH = 260;

export interface TranslateWorkload { cues: number; chars: number }

export function normalizeWorkload(cues: unknown, chars: unknown): TranslateWorkload {
  const c = Math.floor(Number(cues));
  const n = Math.floor(Number(chars));
  const outCues = Number.isFinite(c) && c > 0 ? Math.min(c, 50_000) : DEFAULT_CUES;
  const outChars = Number.isFinite(n) && n > 0 ? Math.min(n, 5_000_000) : outCues * CHARS_PER_CUE;
  return { cues: outCues, chars: outChars };
}

export type Tier = "high" | "mid" | "small";
export type Billing = "metered" | "free" | "local" | "subscription" | "unpriced";

/** Size tier from the name. Conservative: unknown names are "mid". */
export function tierOf(model: string): Tier {
  const id = model.toLowerCase();
  if (/nano|tiny|lite\b|-lite|(^|[^\d.])[1-4](\.\d)?b\b|0\.\db\b/.test(id)) return "small";
  if (/opus|sonnet|-pro\b|\bpro\b|-max\b|\bmax\b|terra|large|ultra|(^|\D)(70|72|110|120|235|405|480)b\b|grok-4(?!.*(mini|fast))|deepseek-v\d|glm-5(?!.*flash)|kimi-k\d|minimax-m\d|mistral-medium/.test(id)) {
    return "high";
  }
  return "mid";
}

export interface TranslateEstimate {
  inputTokens: number;
  outputTokens: number;
  /** USD. null when the model is metered but LifeKernl has no price for it. */
  costUsd: number | null;
  seconds: number;
}

export function estimate(
  w: TranslateWorkload,
  m: { tier: Tier; reasoning: boolean; billing: Billing; price: ModelPrice | null; group: ProviderGroup | string },
): TranslateEstimate {
  const batches = Math.max(1, Math.ceil(w.cues / CUES_PER_BATCH));
  const textTokens = w.chars / CHARS_PER_TOKEN;
  const inputTokens = Math.ceil(textTokens + batches * PROMPT_TOKENS_PER_BATCH);
  // Translations run a little longer than English, plus the numbering.
  let outputTokens = Math.ceil(textTokens * 1.25 + w.cues * 3);
  if (m.reasoning) outputTokens = Math.ceil(outputTokens * 2.2);

  let costUsd: number | null = 0;
  if (m.billing === "metered" && m.price) {
    costUsd = (inputTokens * m.price.inputPerMTok + outputTokens * m.price.outputPerMTok) / 1e6;
    costUsd = Math.round(costUsd * 10_000) / 10_000;
  } else if (m.billing === "unpriced") {
    costUsd = null;
  }

  let perBatch = m.tier === "small" ? 4 : m.tier === "mid" ? 7 : 12;
  if (m.reasoning) perBatch += 10;
  if (m.group === "subscription") perBatch += 5;          // CLI round trip
  const local = m.group === "local";
  if (local) perBatch *= 2.5;                             // a laptop, not a GPU farm
  const waves = Math.ceil(batches / (local ? 1 : CONCURRENCY));
  return { inputTokens, outputTokens, costUsd, seconds: Math.round(waves * perBatch) };
}

// ── Candidates and ranking ──────────────────────────────────────────────

export type Origin = "default" | "enabled" | "chain" | "fast" | "cheap";

export interface TranslateCandidate {
  provider: string;
  providerName: string;
  group: ProviderGroup | string;
  model: string;
  origins: Origin[];
  /** Position in the default chain, 0 = primary. */
  chainIndex: number | null;
  price: ModelPrice | null;
  traits: ModelTraits;
}

/**
 * Why a model is on the list. Codes, not copy: the dashboard and the
 * extensions translate them.
 */
export type ReasonCode =
  | "best_value" | "cheapest" | "fastest" | "best_quality" | "primary" | "in_chain"
  | "configured" | "free_tier" | "runs_locally" | "in_your_plan";

export type WarningCode = "reasoning_slow" | "unpriced" | "rate_limited" | "small_model";

export interface TranslateModelOption {
  provider: string;
  providerName: string;
  model: string;
  group: string;
  tier: Tier;
  billing: Billing;
  reasons: ReasonCode[];
  warnings: WarningCode[];
  estimate: TranslateEstimate;
  recommended: boolean;
  score: number;
}

function billingOf(c: TranslateCandidate): Billing {
  if (c.group === "local") return "local";
  if (c.group === "subscription") return "subscription";
  if (c.price) return "metered";
  if (c.group === "free") return "free";
  return "unpriced";
}

// Subtitles are short, plain lines: a mid-size model translates them about as
// well as a flagship, so the gap is small and price decides between them.
const TIER_QUALITY: Record<Tier, number> = { high: 3, mid: 2.75, small: 1.6 };

/** Higher is better. Exported for tests. */
export function scoreOf(c: TranslateCandidate, billing: Billing, tier: Tier, est: TranslateEstimate): number {
  let s = TIER_QUALITY[tier] * 10;
  if (c.traits.reasoning) s -= 4;
  // Cost: a cent barely matters, a dollar a film does.
  if (est.costUsd !== null) s -= Math.min(15, est.costUsd * 30);
  else s -= 4;                                       // metered with no known price
  if (billing === "free") s -= 1.5;                  // free tiers throttle hard
  if (billing === "subscription") s -= 3;            // spends the plan's quota, shared with agents
  s -= Math.min(8, (est.seconds / 60) * 0.8);
  if (c.chainIndex === 0) s += 2;
  else if (c.chainIndex !== null) s += 0.8;
  if (c.origins.includes("enabled") || c.origins.includes("default")) s += 0.6;
  if (c.traits.fast) s += 0.6;
  return Math.round(s * 100) / 100;
}

/**
 * The five to offer, best first. At most two per provider so the list shows
 * real alternatives, and the cheapest and the fastest always make it in when
 * they are not already there.
 */
export function rankTranslateModels(
  candidates: TranslateCandidate[],
  workload: TranslateWorkload,
  limit = 5,
): TranslateModelOption[] {
  const scored: TranslateModelOption[] = candidates
    .filter((c) => c.traits.chat)
    .map((c) => {
      const tier = tierOf(c.model);
      const billing = billingOf(c);
      const est = estimate(workload, { tier, reasoning: !!c.traits.reasoning, billing, price: c.price, group: c.group });
      const warnings: WarningCode[] = [];
      if (c.traits.reasoning) warnings.push("reasoning_slow");
      if (billing === "unpriced") warnings.push("unpriced");
      if (billing === "free") warnings.push("rate_limited");
      if (tier === "small") warnings.push("small_model");
      return {
        provider: c.provider, providerName: c.providerName, model: c.model, group: String(c.group),
        tier, billing, reasons: [], warnings, estimate: est, recommended: false,
        score: scoreOf(c, billing, tier, est),
        _c: c,
      } as TranslateModelOption & { _c: TranslateCandidate };
    })
    .sort((a, b) => b.score - a.score || a.estimate.seconds - b.estimate.seconds || a.model.localeCompare(b.model));

  const picked: Array<TranslateModelOption & { _c?: TranslateCandidate }> = [];
  const perProvider = new Map<string, number>();
  const take = (o: TranslateModelOption | undefined, force = false): void => {
    if (!o || picked.length >= limit || picked.includes(o)) return;
    const n = perProvider.get(o.provider) ?? 0;
    if (n >= 2 && !force) return;
    picked.push(o);
    perProvider.set(o.provider, n + 1);
  };

  const costKey = (o: TranslateModelOption) => o.estimate.costUsd ?? Number.POSITIVE_INFINITY;
  const cheapest = [...scored].filter((o) => o.billing === "metered")
    .sort((a, b) => costKey(a) - costKey(b) || b.score - a.score)[0];
  const fastest = [...scored].sort((a, b) => a.estimate.seconds - b.estimate.seconds || b.score - a.score)[0];
  const local = scored.find((o) => o.billing === "local");

  take(scored[0]);
  take(cheapest);
  take(fastest);
  take(local);
  for (const o of scored) take(o);
  // Fewer than `limit` distinct providers: let a third model of one in.
  for (const o of scored) take(o, true);

  picked.sort((a, b) => b.score - a.score);
  const metered = picked.filter((p) => p.billing === "metered");
  const minCost = Math.min(...metered.map(costKey));
  const minSecs = Math.min(...picked.map((o) => o.estimate.seconds));
  const bestTier = picked.some((o) => o.tier === "high");
  picked.forEach((o, i) => {
    const c = (o as { _c: TranslateCandidate })._c;
    const r: ReasonCode[] = [];
    if (i === 0) r.push("best_value");
    if (o.billing === "metered" && costKey(o) === minCost && metered.length > 1) r.push("cheapest");
    if (o.estimate.seconds === minSecs) r.push("fastest");
    if (bestTier && o.tier === "high") r.push("best_quality");
    if (c.chainIndex === 0) r.push("primary");
    else if (c.chainIndex !== null) r.push("in_chain");
    else if (c.origins.includes("enabled") || c.origins.includes("default")) r.push("configured");
    if (o.billing === "free") r.push("free_tier");
    if (o.billing === "local") r.push("runs_locally");
    if (o.billing === "subscription") r.push("in_your_plan");
    o.reasons = r;
    o.recommended = i === 0;
    delete (o as { _c?: TranslateCandidate })._c;
  });
  return picked;
}

// ── Gathering the pool from the live kernel ─────────────────────────────

export interface ChainLinkLike { provider: string; model: string }

export interface GatherDeps {
  registry: Pick<LlmProviderRegistry, "getProvider" | "getRunningSlugs">;
  store: Pick<ModelPriceStore, "list">;
  getChain: () => ChainLinkLike[];
  blocklist?: Pick<ModelBlocklist, "isBlocked">;
  catalog?: Pick<ModelCatalog, "isGone">;
  /** Can a call address this provider + model right now? */
  usable?: (provider: string, model: string) => boolean;
  /** How long to wait on a provider's live model list. */
  listTimeoutMs?: number;
}

/** Cheapest priced models taken per connection beyond the configured ones. */
const CHEAP_PER_PROVIDER = 3;

async function liveModels(deps: GatherDeps, slug: string): Promise<string[] | null> {
  const p = deps.registry.getProvider(slug);
  if (!p?.listModels) return null;
  try {
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), deps.listTimeoutMs ?? 4000));
    const list = await Promise.race([p.listModels(), timeout]);
    return Array.isArray(list) && list.length > 0 ? list : null;
  } catch {
    return null;
  }
}

export async function gatherTranslateCandidates(deps: GatherDeps): Promise<TranslateCandidate[]> {
  const chain = deps.getChain().map((l) => ({ provider: canonicalSlug(l.provider), model: l.model }));
  // Connected in Settings → AI, or named by the chain. A provider that merely
  // runs (an Anthropic link riding a CLI login) is not something the user set up.
  const slugs = PROVIDER_CATALOG
    .map((e) => e.slug)
    .filter((s) => (isConnected(s) && !isManualOnly(s)) || chain.some((l) => l.provider === s));
  const usable = deps.usable ?? ((p: string, m: string) => createPinnedLlmClient(p, m, {} as never) !== null);

  const byKey = new Map<string, TranslateCandidate>();
  await Promise.all(slugs.map(async (slug) => {
    const entry = getCatalogEntry(slug);
    if (!entry) return;
    const cfg = getProviderConfig(slug);
    const stored = getStoredConfig(slug);
    const prices = deps.store.list(slug);
    const priceOf = (m: string) => prices.find((p) => p.model === m) ?? null;
    const listed = await liveModels(deps, slug);

    const add = (model: string | undefined, origin: Origin) => {
      const id = (model ?? "").trim();
      if (!id) return;
      const key = `${slug}\n${id}`;
      const have = byKey.get(key);
      if (have) { if (!have.origins.includes(origin)) have.origins.push(origin); return; }
      byKey.set(key, {
        provider: slug, providerName: entry.name, group: entry.group, model: id,
        origins: [origin], chainIndex: null, price: priceOf(id), traits: classifyModel(slug, id),
      });
    };

    const defaultModel = cfg.model || entry.models.recommended || "";
    add(defaultModel, "default");
    if (Array.isArray(stored.enabledModels)) for (const m of stored.enabledModels) if (typeof m === "string") add(m, "enabled");
    chain.forEach((l) => { if (l.provider === slug) add(l.model || defaultModel, "chain"); });
    add(entry.models.fast, "fast");
    const cheap = prices
      .filter((p) => classifyModel(slug, p.model).chat)
      .sort((a, b) => (a.inputPerMTok + a.outputPerMTok) - (b.inputPerMTok + b.outputPerMTok))
      .slice(0, CHEAP_PER_PROVIDER);
    for (const p of cheap) add(p.model, "cheap");

    // Drop what cannot run: models the provider no longer lists, retired or
    // failing ones, and links the driver could not materialize.
    for (const [key, c] of byKey) {
      if (c.provider !== slug) continue;
      const gone = (listed && !listed.includes(c.model) && entry.group !== "subscription")
        || deps.catalog?.isGone(slug, c.model)
        || deps.blocklist?.isBlocked(slug, c.model)
        || isModelDead(slug, c.model)
        || !usable(slug, c.model);
      if (gone) byKey.delete(key);
    }
  }));

  // Position among the links that can still run: when the chain's first model
  // is gone (a retired gpt-5-nano), the next one is what actually leads.
  let alive = 0;
  for (const l of chain) {
    const entry = getCatalogEntry(l.provider);
    const model = l.model || getProviderConfig(l.provider).model || entry?.models.recommended || "";
    const c = byKey.get(`${l.provider}\n${model}`);
    if (!c) continue;
    if (c.chainIndex === null) c.chainIndex = alive;
    alive++;
  }
  return [...byKey.values()];
}

export function registerTranslateModelRoutes(
  server: KernelHttpServer,
  deps: { db: SqliteDb; registry: LlmProviderRegistry; store: ModelPriceStore; getChain?: () => ChainLinkLike[] },
): void {
  const blocklist = new ModelBlocklist(deps.db);
  const catalog = new ModelCatalog(deps.db);
  server.route("GET", "/api/llm/translate/models", async ({ query }) => {
    const workload = normalizeWorkload(query.get("cues"), query.get("chars"));
    try {
      const candidates = await gatherTranslateCandidates({
        registry: deps.registry, store: deps.store, getChain: deps.getChain ?? (() => []), blocklist, catalog,
      });
      return { options: rankTranslateModels(candidates, workload), workload };
    } catch (e) {
      log.warn(`translate models: ${String(e).slice(0, 200)}`);
      return { options: [], workload, error: String(e).slice(0, 200) };
    }
  });
}
