<!-- src/lib/components/panels/PanelTimeline.svelte -->
<script lang="ts">
  /**
   * A timeline: newest first, split by day. Given a view, each row is a card (see $lib/panels/flow.ts): filed and
   * coloured by its kind (`columns`), filterable by kind and by search, and a click opens it in place with everything
   * it says, its links, and the view's `detail` when it names one. Given bare `items` (the panel's own Activity), it
   * reads each line's text as before.
   */
  import { createEventDispatcher } from 'svelte';
  import { locale } from '$lib/i18n/index.js';
  import { CYCLE, RED, tone, hueOf, humanize, kindOf } from '$lib/panels/look.js';
  import { renderText, textOf } from '$lib/panels/template.js';
  import { flowItems, kindCounts, filterItems, dayOf, type FlowItem } from '$lib/panels/flow.js';
  import type { PanelView } from '$lib/panels/types.js';
  import Icon from '$lib/components/ui/Icon.svelte';

  export let items: Array<{ at: string; text: string }> = [];
  export let view: PanelView | null = null;
  export let rows: Array<Record<string, unknown>> = [];
  const dispatch = createEventDispatcher<{ open: string }>();

  const PAGE = 80;
  let kinds = new Set<string>();
  let query = '';
  let openId: string | null = null;
  let limit = PAGE;

  $: en = $locale.startsWith('en');
  $: nl = $locale.startsWith('nl');
  $: all = view
    ? flowItems(rows, view)
    : flowItems(items.map((it, i) => ({ key: String(i), at: it.at, text: it.text })), { time: 'at', text: '{{text}}' });
  $: counts = view?.columns ? kindCounts(all) : [];
  $: shown = filterItems(all, kinds, query);
  $: page = shown.slice(0, limit);
  $: if (query || kinds) limit = PAGE;
  $: now = new Date();
  $: days = page.map((it, i) => {
    const d = dayOf(it.at, now, en, nl);
    return i === 0 || dayOf(page[i - 1].at, now, en, nl) !== d ? d : '';
  });

  const fmt = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(); };
  function ago(iso: string, english: boolean): string {
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return iso;
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return english ? 'just now' : 'recién';
    const [n, u] = s < 3600 ? [Math.floor(s / 60), 'min'] : s < 86400 ? [Math.floor(s / 3600), 'h'] : [Math.floor(s / 86400), 'd'];
    return english ? `${n} ${u} ago` : `hace ${n} ${u}`;
  }
  const clock = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
  // A kind says what the row is: its colour is the kind's. Bare lines walk the palette; a failed audit line (✗) is red.
  const hue = (it: FlowItem, i: number) =>
    it.kind ? tone(it.kind) : it.title.startsWith('✗') ? RED : CYCLE[i % CYCLE.length];
  function toggleKind(k: string) {
    const next = new Set(kinds);
    if (next.has(k)) next.delete(k); else next.add(k);
    kinds = next;
  }
  const toggle = (id: string) => (openId = openId === id ? null : id);

  // What an opened row shows: the view's sections, else everything it says but what the card already shows.
  const HIDDEN = new Set(['key', 'text', 'updated_at', 'created_at']);
  function details(it: FlowItem) {
    const keys = view?.sections ?? Object.keys(it.row).filter((k) => !k.startsWith('_') && !HIDDEN.has(k));
    return keys
      .map((k) => ({ k, v: it.row[k] }))
      .filter(({ v }) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))
      .map(({ k, v }) => {
        const f = view?.fields?.find((x) => x.key === k);
        const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return { k, label: (f?.label && textOf(f.label, $locale)) || humanize(k), text, kind: kindOf(k, v) };
      });
  }
  const links = (it: FlowItem) =>
    (view?.card?.links ?? []).map((l) => ({ label: textOf(l.label, $locale), href: renderText(l.href, it.row) })).filter((l) => /^https?:\/\//i.test(l.href));
</script>

{#if view && (counts.length > 1 || all.length > 8)}
  <div class="ptl-bar">
    <label class="ptl-search">
      <Icon name="search" size={13} />
      <input type="search" bind:value={query} placeholder={nl ? 'Zoeken' : en ? 'Search' : 'Buscar'} aria-label={nl ? 'Zoeken' : en ? 'Search' : 'Buscar'} />
    </label>
    {#if counts.length > 1}
      <div class="ptl-kinds" role="group" aria-label={nl ? 'Filteren op type' : en ? 'Filter by kind' : 'Filtrar por tipo'}>
        {#each counts as c (c.kind)}
          <button class:on={kinds.has(c.kind)} style="--hue:{tone(c.kind)}" aria-pressed={kinds.has(c.kind)} on:click={() => toggleKind(c.kind)}>
            <i aria-hidden="true"></i>{c.kind}<b>{c.n}</b>
          </button>
        {/each}
        {#if kinds.size}<button class="ptl-clear" on:click={() => (kinds = new Set())}>{nl ? 'Alle' : en ? 'All' : 'Todos'}</button>{/if}
      </div>
    {/if}
    <span class="ptl-count">{shown.length}{shown.length !== all.length ? ` / ${all.length}` : ''}</span>
  </div>
{/if}

<ol class="ptl">
  {#each page as it, i (it.id)}
    {#if days[i]}<li class="ptl-day"><span>{days[i]}</span></li>{/if}
    <li style="--hue:{hue(it, i)}" class:open={openId === it.id}>
      <span class="ptl-dot" aria-hidden="true"></span>
      <div class="ptl-body">
        <button class="ptl-head" on:click={() => toggle(it.id)} aria-expanded={openId === it.id} title={typeof it.row.title === 'string' && it.row.title ? it.row.title : null}>
          <span class="ptl-main">
            <span class="ptl-line">
              {#if view?.card}<span class="ptl-key">{it.title}</span>{:else}<span class="ptl-text">{it.title}</span>{/if}
              {#if it.kind}<span class="ptl-kind">{it.kind}</span>{/if}
              {#each it.badges as b (b.key)}<span class="ptl-badge" style="--t:{/state|status|estado|^to$/i.test(b.key) ? tone(b.value) : hueOf(b.key)}">{b.value}</span>{/each}
            </span>
            {#if it.subtitle}<span class="ptl-sub" class:full={openId === it.id}>{it.subtitle}</span>{/if}
          </span>
          <time datetime={it.at} title={fmt(it.at)}><Icon name="clock" size={11} />{ago(it.at, en)}<small>{clock(it.at)}</small></time>
        </button>
        {#if openId === it.id}
          <div class="ptl-more">
            <dl>
              {#each details(it) as d (d.k)}
                <dt>{d.label}</dt>
                <dd>
                  {#if d.kind === 'url'}<a href={d.text} target="_blank" rel="noopener noreferrer">{d.text}</a>
                  {:else if d.kind === 'status'}<span class="ptl-badge" style="--t:{tone(d.text)}">{d.text}</span>
                  {:else}{d.text}{/if}
                </dd>
              {/each}
              <dt>{nl ? 'Wanneer' : en ? 'When' : 'Cuándo'}</dt><dd>{fmt(it.at)}</dd>
            </dl>
            {#if it.open || links(it).length}
              <div class="ptl-acts">
                {#if it.open}<button class="ptl-btn primary" on:click={() => dispatch('open', it.open)}><Icon name="eye" size={13} />{nl ? `${it.open} openen` : en ? `Open ${it.open}` : `Ver ${it.open}`}</button>{/if}
                {#each links(it) as l (l.href)}<a class="ptl-btn" href={l.href} target="_blank" rel="noopener noreferrer"><Icon name="globe" size={13} />{l.label}</a>{/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </li>
  {:else}
    <li class="ptl-empty"><Icon name="activity" size={22} /><span>{all.length ? (nl ? 'Geen resultaten.' : en ? 'Nothing matches.' : 'Nada coincide.') : (nl ? 'Er is nog niets gebeurd.' : en ? 'Nothing has happened yet.' : 'Todavía no pasó nada.')}</span></li>
  {/each}
  {#if shown.length > page.length}
    <li class="ptl-moreitems"><button on:click={() => (limit += PAGE)}>{nl ? `Nog ${Math.min(PAGE, shown.length - page.length)} tonen` : en ? `Show ${Math.min(PAGE, shown.length - page.length)} more` : `Ver ${Math.min(PAGE, shown.length - page.length)} más`}</button></li>
  {/if}
</ol>

<style>
  .ptl-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
  .ptl-search { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px; border-radius: 8px; color: var(--text-3);
    background: var(--surface-1); border: 1px solid var(--border); }
  .ptl-search:focus-within { border-color: color-mix(in srgb, #22D3EE 55%, var(--border)); }
  .ptl-search input { width: 170px; border: 0; outline: none; background: transparent; color: var(--text-1); font: 500 12px 'Manrope', sans-serif; }
  .ptl-kinds { display: flex; flex-wrap: wrap; gap: 4px; }
  .ptl-kinds button { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px; border-radius: 999px; cursor: pointer;
    font: 600 11px 'Manrope', sans-serif; color: var(--text-2); background: var(--surface-1); border: 1px solid var(--border); }
  .ptl-kinds button i { width: 7px; height: 7px; border-radius: 50%; background: var(--hue); }
  .ptl-kinds button b { font-weight: 800; color: var(--text-3); }
  .ptl-kinds button:hover { color: var(--text-1); border-color: color-mix(in srgb, var(--hue) 45%, var(--border)); }
  .ptl-kinds button.on { color: var(--text-1); background: color-mix(in srgb, var(--hue) 16%, var(--surface-1)); border-color: color-mix(in srgb, var(--hue) 60%, var(--border)); }
  .ptl-kinds button.on b { color: var(--hue); }
  .ptl-kinds .ptl-clear { color: var(--text-3); border-style: dashed; }
  .ptl-count { margin-left: auto; font: 700 11px 'Manrope', sans-serif; color: var(--text-3); }

  .ptl { list-style: none; margin: 0; padding: 4px 0 4px 6px; max-height: 62vh; overflow: auto; display: flex; flex-direction: column; gap: 6px; position: relative; }
  .ptl li:not(.ptl-empty):not(.ptl-day):not(.ptl-moreitems) { position: relative; display: grid; grid-template-columns: 14px 1fr; gap: 10px; align-items: start; }
  .ptl li:not(.ptl-empty):not(.ptl-day):not(.ptl-moreitems):not(:last-child)::after {
    content: ''; position: absolute; left: 6px; top: 16px; bottom: -10px; width: 2px; border-radius: 2px;
    background: linear-gradient(var(--hue), color-mix(in srgb, var(--hue) 10%, transparent));
  }
  .ptl-day { position: sticky; top: -4px; z-index: 1; padding: 4px 0 2px 24px; background: linear-gradient(var(--surface-0, var(--surface-1)) 70%, transparent); }
  .ptl-day span { font: 800 10.5px 'Manrope', sans-serif; letter-spacing: .08em; text-transform: uppercase; color: var(--text-3); }
  .ptl-day:first-child { padding-top: 0; }
  .ptl-dot { width: 12px; height: 12px; margin-top: 10px; border-radius: 50%; background: var(--hue); box-shadow: 0 0 10px var(--hue); border: 2px solid var(--surface-1); }
  .ptl-body {
    min-width: 0; border-radius: 10px;
    background: linear-gradient(160deg, color-mix(in srgb, var(--hue) 11%, var(--surface-1)), var(--surface-1) 70%);
    border: 1px solid color-mix(in srgb, var(--hue) 28%, var(--border));
    transition: transform .2s ease-out, border-color .2s, box-shadow .2s;
  }
  .ptl li:not(.open) .ptl-body:hover { transform: translateX(2px); border-color: color-mix(in srgb, var(--hue) 55%, var(--border)); box-shadow: 0 10px 22px -16px var(--hue); }
  .ptl li.open .ptl-body { border-color: color-mix(in srgb, var(--hue) 65%, var(--border)); box-shadow: 0 12px 28px -18px var(--hue); }
  .ptl-head { display: flex; align-items: flex-start; gap: 12px; width: 100%; padding: 8px 12px; border: 0; background: transparent; text-align: left; cursor: pointer; color: inherit; font: inherit; border-radius: 10px; }
  .ptl-head:focus-visible { outline: 2px solid var(--hue); outline-offset: -2px; }
  .ptl-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .ptl-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
  .ptl-text { min-width: 0; font: 600 12.5px/1.45 'Manrope', sans-serif; color: var(--text-1); overflow-wrap: anywhere; }
  .ptl-key { font: 700 12px 'JetBrains Mono', ui-monospace, monospace; color: var(--text-1); overflow-wrap: anywhere; }
  .ptl-kind { height: 18px; display: inline-flex; align-items: center; padding: 0 7px; border-radius: 5px; font: 800 9.5px 'Manrope', sans-serif; letter-spacing: .06em; text-transform: uppercase;
    color: var(--hue); background: color-mix(in srgb, var(--hue) 15%, transparent); }
  .ptl-badge { height: 18px; display: inline-flex; align-items: center; padding: 0 7px; border-radius: 999px; font: 700 10.5px 'Manrope', sans-serif;
    color: var(--t); background: color-mix(in srgb, var(--t) 14%, transparent); border: 1px solid color-mix(in srgb, var(--t) 40%, transparent); }
  .ptl-sub { font: 500 12px/1.45 'Manrope', sans-serif; color: var(--text-2); overflow-wrap: anywhere;
    display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .ptl-sub.full { display: block; -webkit-line-clamp: unset; line-clamp: unset; }
  .ptl time { flex: none; display: inline-flex; flex-direction: column; align-items: flex-end; gap: 1px; padding-top: 1px; font: 700 10.5px 'Manrope', sans-serif; color: var(--hue); white-space: nowrap; }
  .ptl time :global(svg) { display: none; }
  .ptl time small { font: 600 10px 'Manrope', sans-serif; color: var(--text-3); }
  .ptl-more { padding: 2px 12px 12px; border-top: 1px dashed color-mix(in srgb, var(--hue) 30%, var(--border)); margin: 0 12px; padding-left: 0; padding-right: 0; }
  .ptl-more dl { margin: 10px 0 0; display: grid; grid-template-columns: minmax(90px, max-content) 1fr; gap: 5px 14px; }
  .ptl-more dt { font: 700 10px/1.9 'Manrope', sans-serif; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
  .ptl-more dd { margin: 0; font: 500 12px/1.5 'Manrope', sans-serif; color: var(--text-1); overflow-wrap: anywhere; white-space: pre-wrap; }
  .ptl-more dd a { color: #60A5FA; }
  .ptl-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .ptl-btn { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 10px; border-radius: 8px; cursor: pointer; text-decoration: none;
    font: 600 11.5px 'Manrope', sans-serif; color: var(--text-2); background: var(--surface-1); border: 1px solid var(--border); }
  .ptl-btn:hover { color: var(--text-1); border-color: var(--text-3); }
  .ptl-btn.primary { color: var(--text-1); border-color: color-mix(in srgb, var(--hue) 55%, var(--border)); background: color-mix(in srgb, var(--hue) 16%, var(--surface-1)); }
  .ptl-moreitems { display: flex; justify-content: center; padding: 4px 0; }
  .ptl-moreitems button { height: 26px; padding: 0 12px; border-radius: 8px; cursor: pointer; font: 600 11.5px 'Manrope', sans-serif; color: var(--text-2); background: var(--surface-1); border: 1px dashed var(--border); }
  .ptl-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 28px 0; color: var(--text-3); font: 500 12.5px 'Manrope', sans-serif; }
  .ptl-empty :global(svg) { color: #A78BFA; }
  @media (prefers-reduced-motion: reduce) { .ptl-body { transition: none; } .ptl-body:hover { transform: none; } }
</style>
