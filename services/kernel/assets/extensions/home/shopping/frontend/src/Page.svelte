<script lang="ts">
  // /shopping — migrated from services/dashboard/src/routes/shopping/+page.svelte
  // (Fase 3). Formerly navigated by the shopping-nav suite (UI-only); the page
  // now ships with the shopping extension, which owns the data. The shell keeps
  // hydrating the "data" store (dashboard channel); $lib/api shopping helpers
  // are ported inline over ctx.rpc.
  import ViewHeader from '$shared/components/ViewHeader.svelte';
  import Panel from '$shared/components/Panel.svelte';
  import KpiCard from '$shared/components/KpiCard.svelte';
  import Badge from '$shared/components/Badge.svelte';
  import Empty from '$shared/components/Empty.svelte';
  import { onDestroy } from 'svelte';
  import type { ExtPageContext } from '$shared/types';
  import { createI18n, bcp47, type Translate } from '$shared/i18n';
  import { dicts } from './i18n/index.js';

  export let ctx: ExtPageContext;

  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  const uiLocale = i18n.locale;
  onDestroy(i18n.destroy);

  // Local ports of fmtTime / formatCents from $shared/utils (browser locale
  // there): same format options, in the active UI language.
  function fmtTime(iso: string | undefined | null, loc: string): string {
    if (!iso) return '?';
    try {
      return new Date(iso).toLocaleString(bcp47(loc), {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return iso;
    }
  }

  function formatCents(cents: number | undefined | null, loc: string, currency = 'EUR'): string {
    if (cents == null) return '—';
    return new Intl.NumberFormat(bcp47(loc), { style: 'currency', currency, minimumFractionDigits: 0 }).format(cents / 100);
  }

  // Display label for a list status code; an unknown code is shown as-is.
  function statusLabel(tr: Translate, code: string): string {
    const key = 'status.' + code;
    const label = tr(key);
    return label === key ? code : label;
  }

  const data = ctx.getStore('data');

  // Ports of checkShoppingItem / createShoppingList from $lib/api.js
  function checkShoppingItem(itemId: string, checked: boolean) {
    return ctx.rpc('shopping.items.check', { id: itemId, checked }, () =>
      ctx.fetchJson('/api/shopping/check-item', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: itemId, checked })
      })
    );
  }
  function createShoppingList(name: string) {
    return ctx.rpc('shopping.lists.create', { name }, () =>
      ctx.fetchJson('/api/shopping/create-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      })
    );
  }

  $: d = ($data as any);
  $: shopping = d?.shopping ?? {};
  // API shape: { activeLists:[], lowStock:[], recentPurchases:[], weeklySpending:[], productCount }
  $: activeLists = (shopping.activeLists ?? []) as any[];
  $: lowStock = (shopping.lowStock ?? []) as any[];
  $: recentPurchases = (shopping.recentPurchases ?? []) as any[];
  // weeklySpending is an array of {week, total} — sum totals
  $: weekSpend = ((shopping.weeklySpending ?? []) as any[]).reduce((acc: number, w: any) => acc + (w.total ?? 0), 0);

  let newListName = '';
  let creating = false;

  function checkedCount(list: any) {
    return (list.items ?? []).filter((i: any) => i.checked).length;
  }

  function onCheckChange(e: Event, itemId: string) {
    const checked = (e.target as HTMLInputElement).checked;
    doCheckItem(itemId, checked);
  }

  async function doCheckItem(itemId: string, checked: boolean) {
    await checkShoppingItem(itemId, checked);
  }

  async function doCreateList() {
    if (!newListName.trim()) return;
    creating = true;
    try {
      await createShoppingList(newListName.trim());
      newListName = '';
    } finally { creating = false; }
  }
</script>

<ViewHeader title={$t('header.title')} sub={$t('header.sub')} />

{#if !d}
  <div class="loading-view">{$t('loading')}</div>
{:else}
  <div class="kpi-row anim">
    <KpiCard label={$t('kpi.active')} value={activeLists.length} accent="--teal" color="var(--teal)" sub={$t('kpi.products', { n: shopping.productCount ?? 0 })} />
    <KpiCard label={$t('kpi.lowstock')} value={lowStock.length} accent="--orange" color={lowStock.length > 0 ? 'var(--orange)' : 'var(--text-1)'} />
    <KpiCard label={$t('kpi.weekspend')} value={formatCents(weekSpend, $uiLocale)} accent="--gold" color="var(--gold)" />
    <KpiCard label={$t('kpi.recent')} value={recentPurchases.length} accent="--blue" />
  </div>

  <!-- Low Stock -->
  {#if lowStock.length}
    <Panel title={$t('lowstock.title', { n: lowStock.length })} dotColor="var(--orange)" cls="anim d1">
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        {#each lowStock as p}
          <div class="badge badge-orange" style="display:inline-flex;align-items:center;gap:4px">
            {p.name}
            <span style="font-size:9px;opacity:.7">{p.current_stock}/{p.min_stock}</span>
          </div>
        {/each}
      </div>
    </Panel>
  {/if}

  <!-- Create list -->
  <Panel title={$t('create.title')} dotColor="var(--green)" cls="anim d2">
    <div class="search-input-row">
      <input class="search-input" bind:value={newListName} placeholder={$t('create.placeholder')} on:keypress={e => e.key === 'Enter' && doCreateList()} />
      <button class="search-btn" on:click={doCreateList} disabled={creating}>{creating ? $t('create.busy') : $t('create.submit')}</button>
    </div>
  </Panel>

  <!-- Active Lists -->
  {#each activeLists as list}
    <Panel title="{list.name}" dotColor="var(--teal)" cls="anim d3">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
        <Badge text={statusLabel($t, list.status)} variant={list.status === 'active' ? 'done' : 'low'} />
        <span style="font-size:11px;color:var(--text-3)">{$t('list.checked', { done: checkedCount(list), total: list.items?.length ?? 0 })}</span>
      </div>
      {#if !list.items?.length}
        <Empty message={$t('list.empty')} />
      {:else}
        {#each list.items as item}
          <div class="agenda-item">
             <input type="checkbox" checked={item.checked} on:change={e => onCheckChange(e, item.id)} style="margin-top:2px;cursor:pointer;accent-color:var(--teal)" />
            <div class="agenda-content" style={item.checked ? 'opacity:.5;text-decoration:line-through' : ''}>
              <div style="font-size:13px">{item.name}</div>
              {#if item.quantity && item.quantity !== 1}
                <div style="font-size:11px;color:var(--text-3)">{item.quantity} {item.unit || $t('unit.pcs')}</div>
              {/if}
            </div>
          </div>
        {/each}
      {/if}
    </Panel>
  {/each}

  {#if activeLists.length === 0}
    <Panel cls="anim d3">
      <Empty
        icon="🛒"
        title={$t('empty.title')}
        hint={$t('empty.hint')}
      />
    </Panel>
  {/if}

  <!-- Recent Purchases -->
  {#if recentPurchases.length}
    <Panel title={$t('recent.title')} dotColor="var(--gold)" cls="anim d4">
      {#each recentPurchases.slice(0, 10) as p}
        <div class="agenda-item">
          <span class="agenda-time">{fmtTime(p.purchased_at, $uiLocale)}</span>
          <div class="agenda-content">
            <div class="agenda-title">{p.product_name ?? p.product_id}</div>
            <div class="agenda-meta">
              <span style="font-size:11px;color:var(--gold)">{formatCents(p.total_price, $uiLocale, p.currency ?? 'EUR')}</span>
              {#if p.store_name}<span style="font-size:11px;color:var(--text-3)">{p.store_name}</span>{/if}
            </div>
          </div>
        </div>
      {/each}
    </Panel>
  {/if}
{/if}
