// src/lib/panels/flow.ts
/**
 * A timeline's rows as cards: what each says in its title, quieter line and badges (the view's `card`), the kind
 * it is filed under (`columns`, which also colours it and lets the operator filter by it), the key its `detail`
 * opens (`detailKey`), and the day it fell on. A timeline with no card reads its `text` template as before.
 */
import { renderText } from './template.js';
import type { PanelView } from './types.js';

export type Row = Record<string, unknown>;
export interface FlowItem {
  id: string;
  at: string;
  title: string;
  subtitle: string;
  badges: Array<{ key: string; value: string }>;
  kind: string;
  open: string;
  row: Row;
  /** Everything the row says, lowercased, for the search box. */
  haystack: string;
}

const str = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function flowItems(rows: Row[], view: Pick<PanelView, 'time' | 'text' | 'card' | 'columns' | 'detail' | 'detailKey'>): FlowItem[] {
  const out = rows.map((row, i): FlowItem => {
    const title = view.card ? renderText(view.card.title, row) : view.text ? renderText(view.text, row) : str(row.key);
    const badges = (view.card?.badges ?? []).map((key) => ({ key, value: str(row[key]) })).filter((b) => b.value);
    const subtitle = view.card?.subtitle ? renderText(view.card.subtitle, row) : '';
    return {
      id: str(row.key) || String(i),
      at: str(row[view.time ?? 'updated_at']),
      title,
      // A quieter line that only repeats a badge («→ coding» next to «coding») says nothing more.
      subtitle: badges.some((b) => b.value === subtitle.replace(/^[\s→>-]+/, '').trim()) ? '' : subtitle,
      badges,
      kind: view.columns ? str(row[view.columns]) : '',
      open: view.detail ? (view.detailKey ? renderText(view.detailKey, row) : str(row.key)) : '',
      row,
      haystack: Object.values(row).map(str).join(' ').toLowerCase(),
    };
  });
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** How many rows each kind has, most first: the filter chips. */
export function kindCounts(items: FlowItem[]): Array<{ kind: string; n: number }> {
  const m = new Map<string, number>();
  for (const i of items) if (i.kind) m.set(i.kind, (m.get(i.kind) ?? 0) + 1);
  return [...m.entries()].map(([kind, n]) => ({ kind, n })).sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind));
}

/** The rows of the chosen kinds (none chosen: all) that have every word searched. */
export function filterItems(items: FlowItem[], kinds: Set<string>, query: string): FlowItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((i) => (!kinds.size || kinds.has(i.kind)) && words.every((w) => i.haystack.includes(w)));
}

/** The day a row falls on, as the operator says it: today, yesterday, or the date. */
export function dayOf(iso: string, now: Date, en: boolean, nl = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return nl ? 'Vandaag' : en ? 'Today' : 'Hoy';
  if (diff === 1) return nl ? 'Gisteren' : en ? 'Yesterday' : 'Ayer';
  return d.toLocaleDateString(nl ? 'nl' : en ? 'en' : 'es', { weekday: 'long', day: 'numeric', month: 'long' });
}
