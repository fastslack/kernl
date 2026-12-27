<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { t, locale } from '$lib/i18n';
  import { fetchUsage, fmtInt, totalTokens, type UsageRow } from '$lib/llm-usage.js';
  import { fmtTokens } from '$lib/llm-chain.js';
  import { PERIODS, cellCost, tokenShare, usageTable, type Period, type UsageTable } from '$lib/provider-usage.js';

  /** What a pay-per-use provider has spent through LifeKernl, by model: today, 7 and 30 days. */
  export let slug: string;
  export let color = '#22D3EE';
  /** Called by a link out of the popover, to close it. */
  export let onLeave: () => void = () => {};

  const SHOWN = 5;
  const EVERY = 60_000;
  let table: UsageTable | null = null;
  let readAt = 0;
  let err = '';
  let all = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  export async function load() {
    try {
      const [today, week, month] = await Promise.all(PERIODS.map((p) => fetchUsage('model', p, { slug })));
      table = usageTable({ today, '7d': week, '30d': month });
      readAt = Date.now();
      err = '';
    } catch (e) { err = e instanceof Error ? e.message : String(e); }
  }
  onMount(() => { void load(); timer = setInterval(load, EVERY); });
  onDestroy(() => clearInterval(timer));

  $: rows = table ? (all ? table.rows : table.rows.slice(0, SHOWN)) : [];
  $: hidden = table ? table.rows.length - rows.length : 0;
  const colKey: Record<Period, string> = { today: 'live.use.today', '7d': 'live.use.week', '30d': 'live.use.month' };
  const tip = (c: UsageRow, tr: (k: string, v?: Record<string, string>) => string, loc: string) =>
    tr('live.use.tip', { calls: fmtInt(c.calls, loc), fails: fmtInt(c.fails, loc), in: fmtInt(c.inputTokens + c.cacheReadTokens + c.cacheWriteTokens, loc), out: fmtInt(c.outputTokens, loc) })
    + (c.costKind === 'none' && totalTokens(c) > 0 ? ` · ${tr('live.use.noPrice')}` : '');
</script>

{#if table && table.rows.length}
  <section class="use" aria-label={$t('live.use.title')} style="--c:{color}">
    <details>
      <summary>
        <strong>{slug} · {$t('llm.live.all')}</strong>
        {#each PERIODS as p (p)}
          <span>{$t(colKey[p])} <b>{cellCost(table.totals[p], $locale)}</b></span>
        {/each}
      </summary>
    <div class="grid cap">
      <span>{$t('live.use.title')}</span>
      {#each PERIODS as p (p)}<span class="r">{$t(colKey[p])}</span>{/each}
    </div>
    <ul>
      {#each rows as r (r.model)}
        <li class="grid">
          <span class="model" title={r.model}>{r.model}</span>
          {#each PERIODS as p (p)}
            {@const c = r.cells[p]}
            {#if c}
              <div class="cell" title={tip(c, $t, $locale)}>
                <div class="top"><b>{cellCost(c, $locale)}</b><span>{fmtTokens(totalTokens(c))}</span></div>
                <span class="track"><i style="width:{Math.max(tokenShare(c, table.totals[p]), 1.5)}%"></i></span>
              </div>
            {:else}<div class="cell none">—</div>{/if}
          {/each}
        </li>
      {/each}
    </ul>
    <div class="grid total">
      <span>{$t('live.use.total')}</span>
      {#each PERIODS as p (p)}
        {@const c = table.totals[p]}
        <div class="top" title={tip(c, $t, $locale)}><b>{cellCost(c, $locale)}</b><span>{fmtTokens(totalTokens(c))}</span></div>
      {/each}
    </div>
    <div class="foot">
      {#if err}<span class="bad" title={err}>{$t('live.use.error', { err })}</span>
      {:else}<span title={$t('live.use.note')}>{$t('live.use.note')} · {$t('live.acc.read', { t: new Date(readAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) })}</span>{/if}
      {#if hidden > 0 || all}<button type="button" on:click={() => (all = !all)}>{all ? $t('live.use.less') : $t('live.use.more', { n: String(hidden) })}</button>{/if}
      <a href="/settings?section=ai&card=usage" on:click={onLeave}>{$t('live.use.manage')} →</a>
    </div>
    </details>
  </section>
{:else if err}
  <div class="use wait bad" title={err}>{$t('live.use.error', { err })}</div>
{:else if !table}
  <div class="use wait">{$t('live.use.loading')}</div>
{/if}

<style>
  summary { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; cursor: pointer; padding: 7px 9px; font-size: 11px; color: var(--text-2); font-variant-numeric: tabular-nums; }
  summary strong { margin-right: auto; color: var(--text-1); }
  summary strong::before { content: '▸ '; color: var(--c); }
  details[open] strong::before { content: '▾ '; }
  summary b { color: var(--text-1); }
  @media (max-width: 520px) {
    summary strong { width: 100%; }
    .use .grid { grid-template-columns: minmax(0, 1fr) repeat(3, 54px); column-gap: 5px; }
    .grid .top { flex-direction: column; gap: 0; }
  }
  .use { margin: 6px 0 0; border-radius: 8px; border: 1px solid var(--border); background: color-mix(in srgb, var(--surface-2) 55%, transparent); overflow: hidden; }
  .wait { padding: 8px 10px; font-size: 11px; color: var(--text-3); }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr) repeat(3, 86px); column-gap: 10px; align-items: center; padding: 6px 10px; }
  .cap { padding-bottom: 5px; border-bottom: 1px solid var(--border); font-size: 9.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent); }
  li:first-child { border-top: 0; }
  li:hover { background: color-mix(in srgb, var(--surface-2) 70%, transparent); }
  .model { min-width: 0; font-size: 12px; font-weight: 700; color: var(--text-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cell { min-width: 0; }
  .none { font-size: 11px; color: var(--text-3); opacity: .5; }
  .top { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .top b { font-size: 11.5px; font-weight: 700; color: var(--text-1); }
  .top span { font-size: 9.5px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; }
  .track { display: block; height: 3px; margin-top: 3px; border-radius: 2px; background: color-mix(in srgb, var(--text-3) 22%, transparent); overflow: hidden; }
  .track i { display: block; height: 100%; border-radius: 2px; background: var(--c); transition: width .4s ease; }
  .total { border-top: 1px solid var(--border); font-size: 11px; font-weight: 700; color: var(--text-2); }
  .total .top b { color: var(--c); }
  .foot { display: flex; align-items: center; gap: 10px; padding: 5px 10px 6px; border-top: 1px solid var(--border); font-size: 10px; color: var(--text-3); }
  .foot > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .foot a, .foot button { flex: none; padding: 0; border: 0; background: none; font: inherit; font-weight: 600; color: #22D3EE; text-decoration: none; cursor: pointer; }
  .foot a:hover, .foot button:hover { text-decoration: underline; }
  .foot a:focus-visible, .foot button:focus-visible { outline: 2px solid #22D3EE; outline-offset: 2px; }
  .bad { color: #FB7185; }
  @media (prefers-reduced-motion: reduce) { .track i { transition: none; } }
</style>
