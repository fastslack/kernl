/**
 * Usage of a pay-per-use provider, one row per model and one column per
 * period. Such a provider has no quota to fill, so unlike a subscription's
 * windows there is no percentage of a plan here: each cell is what was spent
 * and how many tokens went through, and the bar is the model's part of the
 * tokens of that period.
 */
import { sumRows, totalTokens, type UsageRange, type UsageRow } from './llm-usage.js';

export const PERIODS = ['today', '7d', '30d'] as const satisfies readonly UsageRange[];
export type Period = (typeof PERIODS)[number];

export interface ModelUsageRow {
  model: string;
  cells: Record<Period, UsageRow | null>;
}

export interface UsageTable {
  rows: ModelUsageRow[];
  totals: Record<Period, UsageRow>;
}

/** Days are UTC in the kernel's rollup, so a month holds the week and the week holds today. */
export function usageTable(byPeriod: Record<Period, UsageRow[]>): UsageTable {
  // A model whose every call failed used nothing: it has no row.
  const models = [...new Set(PERIODS.flatMap((p) => byPeriod[p].filter((r) => totalTokens(r) > 0).map((r) => r.key)))];
  const find = (p: Period, m: string) => byPeriod[p].find((r) => r.key === m) ?? null;
  const rows = models.map((model) => ({
    model,
    cells: { today: find('today', model), '7d': find('7d', model), '30d': find('30d', model) },
  }));
  // What is running now comes first, then the biggest of the week and of the month.
  const tokens = (r: ModelUsageRow, p: Period) => (r.cells[p] ? totalTokens(r.cells[p]!) : 0);
  rows.sort((a, b) => {
    for (const p of PERIODS) { const d = tokens(b, p) - tokens(a, p); if (d) return d; }
    return a.model.localeCompare(b.model);
  });
  return { rows, totals: { today: sumRows(byPeriod.today), '7d': sumRows(byPeriod['7d']), '30d': sumRows(byPeriod['30d']) } };
}

/** The row's part of the period's tokens, 0–100. */
export function tokenShare(cell: UsageRow | null, total: UsageRow): number {
  const all = totalTokens(total);
  return cell && all > 0 ? (totalTokens(cell) / all) * 100 : 0;
}

/** "$2,47", "<$0,01", "—" with no price. Short on purpose: the table's footer says the spend is an estimate. */
export function cellCost(c: UsageRow, locale: string): string {
  if (c.costKind === 'none' && c.costUsd === 0) return '—';
  const n = (v: number) => new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  return c.costUsd > 0 && c.costUsd < 0.01 ? `<$${n(0.01)}` : `$${n(c.costUsd)}`;
}

/** Providers paid by tokens, so their meter is spend and tokens by model and not a quota. */
const METERED = ['openai', 'minimax'];

/** Where the chain shows a usage table: the first link of each metered provider, by its position. */
export function meteredAt(slugs: string[]): Record<number, string> {
  return Object.fromEntries(METERED.map((s) => [slugs.indexOf(s), s]).filter(([i]) => i !== -1));
}
