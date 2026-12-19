<script lang="ts">
  import { onMount } from 'svelte';
  import { PageShell, StatTile, Card, Chip, PALETTE } from '$shared/components/page/index';
  import Empty from '$shared/components/Empty.svelte';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import ErrorState from '$shared/components/ErrorState.svelte';
  import { HttpFailure } from '$shared/feedback';
  import { timeAgo } from '$shared/utils';
  import {
    apiFetchRaw,
    type DistilledFact,
    type DistilledSummary,
  } from '$lib/api.js';

  // ── State ────────────────────────────────────────
  let summary: DistilledSummary = { categories: [], total: 0 };
  let facts: DistilledFact[] = [];
  let activeCategory: string | null = null;
  let searchQuery = '';
  let loading = true;
  // Kept set while a retry is in flight (cleared only on success) so ErrorState
  // stays mounted and its 60 s auto-retry cap is not reset on every cycle.
  let error: unknown = null;

  // Throws HttpFailure on non-2xx so ErrorState can tell a kernel restart apart.
  async function getJson<T>(url: string): Promise<T> {
    const r = await apiFetchRaw(url);
    if (!r.ok) throw new HttpFailure(r.status, r.headers.get('content-type') ?? '', await r.text());
    return (await r.json()) as T;
  }

  // ── Load ─────────────────────────────────────────
  async function load() {
    loading = true;
    try {
      const params = new URLSearchParams({ limit: '200' });
      if (activeCategory) params.set('category', activeCategory);
      const [s, f] = await Promise.all([
        getJson<DistilledSummary>('/api/chat/distilled-facts/summary'),
        getJson<{ facts?: DistilledFact[] }>('/api/chat/distilled-facts?' + params.toString()),
      ]);
      summary = { categories: s?.categories ?? [], total: s?.total ?? 0 };
      facts = f?.facts ?? [];
      error = null;
    } catch (err) {
      error = err;
    } finally {
      loading = false;
    }
  }

  onMount(load);

  // ── Filtering ────────────────────────────────────
  $: filtered = searchQuery
    ? facts.filter(f =>
        f.fact.toLowerCase().includes(searchQuery.toLowerCase()) ||
        f.category.toLowerCase().includes(searchQuery.toLowerCase()),
      )
    : facts;

  $: groupedByCategory = (() => {
    const map = new Map<string, DistilledFact[]>();
    for (const f of filtered) {
      const list = map.get(f.category) ?? [];
      list.push(f);
      map.set(f.category, list);
    }
    return [...map.entries()]
      .map(([category, items]) => ({
        category,
        items: items.sort((a, b) => b.confidence - a.confidence),
      }))
      .sort((a, b) => b.items.length - a.items.length);
  })();

  function selectCategory(cat: string | null) {
    activeCategory = cat;
    void load();
  }

  // Confidence → color hint
  function confidenceColor(c: number): string {
    if (c >= 0.8) return PALETTE.emerald;
    if (c >= 0.5) return PALETTE.gold;
    return PALETTE.slate;
  }

  // Category → emoji hint (purely cosmetic — fallback to dot if unknown)
  const CATEGORY_ICON: Record<string, string> = {
    fact: '\u{1F4CC}',         // 📌
    preference: '✨',       // ✨
    plan: '\u{1F5D3}',          // 🗓
    decision: '✅',         // ✅
    contact: '\u{1F464}',       // 👤
  };
  function iconFor(cat: string): string {
    return CATEGORY_ICON[cat] ?? '•';
  }
  const TILE_COLORS = [PALETTE.cyan, PALETTE.violet, PALETTE.pink];
</script>

<PageShell
  title="Memory"
  sub={`${summary.total} fact${summary.total === 1 ? '' : 's'} distilled across ${summary.categories.length} categor${summary.categories.length === 1 ? 'y' : 'ies'}`}
  flow
>
  <svelte:fragment slot="tiles">
    {#if !error && summary.total > 0}
      <StatTile color={PALETTE.sky} value={summary.total} label="Total facts" />
      {#each summary.categories.slice(0, 3) as c, i}
        <StatTile color={TILE_COLORS[i]} value={c.count} label={c.category} />
      {/each}
    {/if}
  </svelte:fragment>

  <div class="mem-body">
  {#if error}
    <ErrorState {error} title="Failed to load memory" on:retry={load} />
  {:else if loading && facts.length === 0}
    <Skeleton variant="rows" rows={6} />
  {:else if summary.total === 0}
    <Card scroll={false}><Empty message="No durable memory yet — archive a chat session and the distiller will extract facts automatically." /></Card>
  {:else}
    <div class="ol-tools">
      <label class="ol-search"><span aria-hidden="true">⌕</span>
        <input type="search" placeholder="Filter facts..." bind:value={searchQuery} />
      </label>
      {#if searchQuery}
        <span class="ol-count">{filtered.length} match{filtered.length === 1 ? '' : 'es'}</span>
      {/if}
      <div class="mem-chips">
        <Chip label="All" color={PALETTE.sky} on={activeCategory === null} on:click={() => selectCategory(null)} />
        {#each summary.categories as c}
          <Chip label="{iconFor(c.category)} {c.category}" count={c.count} color={PALETTE.sky}
            on={activeCategory === c.category} on:click={() => selectCategory(c.category)} />
        {/each}
      </div>
    </div>

    {#if filtered.length === 0}
      <Card scroll={false}><Empty message={searchQuery ? `No facts match "${searchQuery}"` : 'No facts in this category'} /></Card>
    {:else}
      {#each groupedByCategory as group}
        <Card title={`${iconFor(group.category)} ${group.category}`} count={group.items.length} color={PALETTE.sky} scroll={false}>
          <ul class="ol-list">
            {#each group.items as fact}
              <li class="ol-row fact" style="--oc: {confidenceColor(fact.confidence)}">
                <span class="ol-st" style="--sc: {confidenceColor(fact.confidence)}"><i></i></span>
                <span class="fact-body">
                  <span class="fact-text">{fact.fact}</span>
                  <span class="fact-meta">
                    <span class="ol-chip" style="--c: {confidenceColor(fact.confidence)}">{Math.round(fact.confidence * 100)}%</span>
                    <span class="fact-time">{timeAgo(fact.created_at)}</span>
                    <code title={fact.episode_id}>ep:{fact.episode_id.slice(0, 8)}</code>
                  </span>
                </span>
              </li>
            {/each}
          </ul>
        </Card>
      {/each}
    {/if}
  {/if}
  </div>
</PageShell>

<style>
  .mem-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .mem-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .fact { align-items: flex-start; }
  .fact .ol-st { margin-top: 7px; }
  .fact-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  /* Facts are read, not scanned: the large system-font body text of reading surfaces. */
  .fact-text { font: 400 15.5px/1.5 system-ui, -apple-system, sans-serif; color: var(--text-1); }
  .fact-meta { display: flex; align-items: center; gap: 10px; font-size: 11px; color: var(--text-3); }
  .fact-time { font-variant-numeric: tabular-nums; }
  .fact-meta code { font-size: 10.5px; padding: 1px 6px; border-radius: 4px; background: var(--surface-1); }
</style>
