<script lang="ts">
  /**
   * The catalog modal: browse the curated servers, pick one.
   *
   * Picking never connects anything by itself — it hands the entry back and
   * the page fills its add form, where the operator sees the URL or command
   * and confirms.
   */
  import { createEventDispatcher, tick } from 'svelte';
  import type { Translate } from '$shared/i18n';
  import { CATALOG, CATEGORIES, runnerOf, searchCatalog, type CatalogCategory, type CatalogEntry } from './catalog';

  export let open = false;
  /** The page's translator: the catalog has no dictionary of its own. */
  export let t: Translate;
  /** Names and URLs already connected, lower-cased: those entries show as added. */
  export let taken: Set<string> = new Set();

  const dispatch = createEventDispatcher<{ pick: CatalogEntry; close: void }>();

  let query = '';
  let category: CatalogCategory | 'all' = 'all';
  let searchEl: HTMLInputElement;
  let dialogEl: HTMLDivElement;
  let returnFocus: HTMLElement | null = null;

  const colorOf = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.color]));
  const countOf = (id: CatalogCategory) => CATALOG.filter((e) => e.category === id).length;
  const initials = (n: string) => n.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase();
  const isTaken = (e: CatalogEntry, t: Set<string>) => t.has(e.id) || (!!e.url && t.has(e.url.toLowerCase().replace(/\/$/, '')));

  $: results = searchCatalog(query, category);

  // Opening moves focus into the dialog; closing gives it back.
  $: if (open) onOpen(); else onClosed();
  async function onOpen() {
    if (typeof document === 'undefined') return;
    returnFocus = document.activeElement as HTMLElement | null;
    await tick();
    searchEl?.focus();
  }
  function onClosed() {
    returnFocus?.focus?.();
    returnFocus = null;
  }

  // Each visit starts from the whole list, not from the last search. Reset on
  // the way out: an assignment made while the open/close block above runs is lost.
  function reset() { query = ''; category = 'all'; }
  function close() { reset(); dispatch('close'); }
  function pick(e: CatalogEntry) { reset(); dispatch('pick', e); }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab' || !dialogEl) return;
    // Keep Tab inside the dialog.
    const items = [...dialogEl.querySelectorAll<HTMLElement>('button:not([disabled]), input, a[href]')];
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
  <div class="ct-back" on:click|self={close}>
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <div class="ct-dialog" role="dialog" aria-modal="true" aria-labelledby="ct-title" tabindex="-1" bind:this={dialogEl} on:keydown={onKeydown}>
      <header class="ol-mhead ct-head">
        <div class="ol-ttl">
          <p class="ol-eyebrow">{t('catalog.btn')}</p>
          <h2 class="ol-title" id="ct-title">{t('cat.title')}</h2>
        </div>
        <button type="button" class="ol-btn ghost" on:click={close} aria-label={t('cat.close.aria')}>{t('cat.close')}</button>
      </header>

      <div class="ol-tools ct-tools">
        <label class="ol-search">
          <span aria-hidden="true">⌕</span>
          <input bind:this={searchEl} bind:value={query} placeholder={t('cat.search.placeholder')} aria-label={t('cat.search.aria')} autocomplete="off" spellcheck="false" />
        </label>
        <span class="ol-count">{t('cat.count', { n: results.length, total: CATALOG.length })}</span>
      </div>
      <div class="ol-seg ct-cats" role="tablist" aria-label={t('cat.category')}>
        <button type="button" role="tab" class:on={category === 'all'} aria-selected={category === 'all'} on:click={() => (category = 'all')}>{t('cat.all')} <em>{CATALOG.length}</em></button>
        {#each CATEGORIES as c}
          <button type="button" role="tab" class:on={category === c.id} aria-selected={category === c.id} style="--c: {c.color}"
            on:click={() => (category = c.id)}>{t(`cat.${c.id}`)} <em>{countOf(c.id)}</em></button>
        {/each}
      </div>

      <div class="ct-list">
        {#if results.length === 0}
          <p class="ol-empty">{t('cat.none')}</p>
        {:else}
          <ul class="ct-grid">
            {#each results as e (e.id)}
              {@const added = isTaken(e, taken)}
              <li>
                <button type="button" class="ol-tile ct-tile" class:off={added} style="--oc: {colorOf[e.category]}" disabled={added} on:click={() => pick(e)}>
                  <span class="ol-row1">
                    <span class="ol-mark">{initials(e.name)}</span>
                    <span class="ct-nm"><b class="ol-name">{e.name}</b><small>{e.by}</small></span>
                  </span>
                  <span class="ct-about">{t(`entry.${e.id}.about`)}</span>
                  {#if e.caution}<span class="ct-caution">{t(`entry.${e.id}.caution`)}</span>{/if}
                  <span class="ct-tags">
                    {#if added}
                      <span class="ol-chip soft" style="--c: #34D399">{t('cat.added')}</span>
                    {:else if e.url}
                      <span class="ol-chip soft" style="--c: #60A5FA">{t('cat.remote')}</span>
                    {:else}
                      <span class="ol-chip soft" style="--c: #A78BFA">{t('cat.local', { runner: runnerOf(e) })}</span>
                      {#if e.env?.length}<span class="ol-chip soft" style="--c: #FBBF24">{e.env.length === 1 ? t('cat.asks.one') : t('cat.asks.other', { n: e.env.length })}</span>{/if}
                    {/if}
                  </span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      <p class="ct-foot">{t('cat.foot')}</p>
    </div>
  </div>
{/if}

<style>
  .ct-back {
    position: fixed; inset: 0; z-index: 400; display: grid; place-items: center; padding: 24px;
    background: color-mix(in srgb, #05070c 72%, transparent); backdrop-filter: blur(6px); animation: ctFade .16s ease both;
  }
  .ct-dialog {
    box-sizing: border-box; width: min(1040px, 100%); max-height: min(86vh, 860px); display: flex; flex-direction: column; gap: 12px;
    padding: 18px 20px 14px; border-radius: 18px; color: var(--text-1); outline: none;
    background: radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--gold) 7%, transparent), transparent 55%), var(--surface-1);
    border: 1px solid color-mix(in srgb, var(--gold) 22%, var(--border)); box-shadow: 0 30px 80px -30px #000;
    animation: ctRise .2s ease both;
  }
  @keyframes ctFade { from { opacity: 0; } }
  @keyframes ctRise { from { opacity: 0; transform: translateY(8px); } }

  .ct-head { flex: none; }
  .ct-tools { flex: none; }
  .ct-tools :global(.ol-search) { width: min(460px, 100%); }
  .ct-tools :global(.ol-search input) { font-size: 14px; }
  .ct-cats { flex: none; align-self: flex-start; flex-wrap: wrap; max-width: 100%; }

  .ct-list { flex: 1; min-height: 120px; overflow: auto; scrollbar-width: thin; margin: 0 -4px; padding: 2px 4px; }
  .ct-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; }
  .ct-grid li { display: flex; min-width: 0; }
  .ct-tile { width: 100%; padding: 13px 14px; gap: 8px; }
  .ct-tile:disabled { cursor: default; transform: none; box-shadow: none; }
  .ct-tile :global(.ol-mark) { width: 36px; height: 36px; border-radius: 10px; font-size: 12.5px; }
  .ct-nm { display: flex; flex-direction: column; min-width: 0; }
  .ct-nm :global(.ol-name) { font-size: 15.5px; }
  .ct-nm small { font-size: 12px; color: var(--text-3); }
  /* The description is what a person reads to decide: system font, reading size. */
  .ct-about { font: 400 14.5px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif; color: var(--text-2); }
  .ct-caution { font-size: 13px; line-height: 1.4; color: color-mix(in srgb, var(--gold) 72%, white); }
  .ct-tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: auto; padding-top: 2px; }

  .ct-foot { flex: none; margin: 0; font-size: 13px; line-height: 1.45; color: var(--text-3); }

  @media (max-width: 700px) {
    .ct-back { padding: 0; place-items: stretch; }
    .ct-dialog { max-height: none; height: 100%; border-radius: 0; border: 0; padding: 14px 16px; }
    .ct-grid { grid-template-columns: minmax(0, 1fr); }
  }
  @media (prefers-reduced-motion: reduce) { .ct-back, .ct-dialog { animation: none; } }
</style>
