<script lang="ts">
  /**
   * "At this moment": the time machine's hologram read as a list. Every fact
   * (or, for an agent, every subject it touched and every lesson it held) at the
   * chosen moment, with its state; counts per state that double as filters; a
   * search; and first, what changed since the previous moment. Nothing is cut:
   * the list scrolls inside the panel.
   */
  import { t } from '$lib/i18n/index.js';
  import { factChanges, type MomentFact, type FactState } from '$lib/time-track.js';

  export let facts: MomentFact[] = [];
  /** The facts of the moment shown before this one (null on the first). */
  export let prev: MomentFact[] | null = null;

  const ORDER: FactState[] = ['stale', 'unknown', 'lesson', 'known'];
  const COLOR: Record<FactState, string> = { known: '#3dd68c', stale: '#ff4d4d', unknown: '#ffb020', lesson: '#b38cff' };

  let only: FactState | null = null;
  let q = '';

  $: counts = ORDER.map((s) => ({ s, n: facts.filter((f) => f.state === s).length })).filter((c) => c.n);
  $: diff = factChanges(prev, facts);
  $: words = q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const hit = (f: MomentFact, w: string[]) => {
    if (!w.length) return true;
    const hay = `${f.predicate} ${f.object} ${f.writer ?? ''} ${(f.detail ?? []).join(' ')}`.toLocaleLowerCase();
    return w.every((x) => hay.includes(x));
  };
  $: shown = facts
    .filter((f) => (!only || f.state === only) && hit(f, words))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.predicate.localeCompare(b.predicate));
  const pretty = (p: string) => p.replace(/_/g, ' ');
</script>

<aside class="mp" aria-label={$t('tm.panel.title')}>
  <header class="mp-head">
    <span class="mp-title">{$t('tm.panel.title')}</span>
    <span class="mp-n">{facts.length}</span>
    <input class="mp-q" bind:value={q} placeholder={$t('tm.panel.search')} aria-label={$t('tm.panel.search')} />
  </header>
  <div class="mp-chips" role="group" aria-label={$t('tm.panel.filter')}>
    {#each counts as c (c.s)}
      <button type="button" class:on={only === c.s} aria-pressed={only === c.s} style="--c:{COLOR[c.s]}" on:click={() => (only = only === c.s ? null : c.s)}>
        <i></i>{$t(`tm.legend.${c.s}`)} <b>{c.n}</b>
      </button>
    {/each}
  </div>

  {#if prev && (diff.changed.length || diff.gone.length)}
    <section class="mp-diff">
      <h4>{$t('tm.panel.changed')} <span>{diff.changed.length + diff.gone.length}</span></h4>
      <ul>
        {#each diff.changed as c (c.fact.id)}
          <li style="--c:{COLOR[c.fact.state]}">
            <span class="mp-badge">{c.was ? `${$t(`tm.legend.${c.was}`)} → ${$t(`tm.legend.${c.fact.state}`)}` : `+ ${$t(`tm.legend.${c.fact.state}`)}`}</span>
            <span class="mp-p">{pretty(c.fact.predicate)}</span> {c.fact.object}
          </li>
        {/each}
        {#each diff.gone as f (f.id)}
          <li class="gone"><span class="mp-badge">− {$t('tm.panel.gone')}</span><span class="mp-p">{pretty(f.predicate)}</span> {f.object}</li>
        {/each}
      </ul>
    </section>
  {/if}

  <ol class="mp-list">
    {#each shown as f (f.id)}
      <li style="--c:{COLOR[f.state]}">
        <i class="mp-dot" title={$t(`tm.legend.${f.state}`)}></i>
        <div class="mp-body">
          <span class="mp-p">{pretty(f.predicate)}</span>
          <span class="mp-o">{f.object}</span>
          {#if f.writer || f.detail?.length}
            <span class="mp-meta">{#if f.writer}{$t('tm.panel.by', { who: f.writer })}{/if}{#if f.detail?.length}{f.writer ? ' · ' : ''}{f.detail.join(' · ')}{/if}</span>
          {/if}
        </div>
      </li>
    {:else}
      <li class="mp-empty">{$t('tm.panel.empty')}</li>
    {/each}
  </ol>
</aside>

<style>
  .mp{display:flex;flex-direction:column;gap:8px;min-height:0;max-height:100%;padding:10px 12px;border-radius:12px;
    background:rgba(8,14,24,.9);backdrop-filter:blur(10px);border:1px solid rgba(124,200,255,.28);box-shadow:0 10px 30px rgba(0,0,0,.4);color:#e6eef7}
  .mp-head{display:flex;align-items:center;gap:8px}
  .mp-title{font:700 11px 'Manrope',sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#7cc8ff;white-space:nowrap}
  .mp-n{font:600 10px 'JetBrains Mono',monospace;padding:0 6px;border-radius:4px;background:rgba(255,255,255,.1)}
  .mp-q{margin-left:auto;min-width:0;width:140px;padding:4px 8px;border-radius:7px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:inherit;font:500 12px 'Manrope',sans-serif}
  .mp-chips{display:flex;flex-wrap:wrap;gap:5px}
  .mp-chips button{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;cursor:pointer;
    font:600 11px 'Manrope',sans-serif;color:color-mix(in srgb,var(--c) 70%,white);background:color-mix(in srgb,var(--c) 12%,transparent);border:1px solid color-mix(in srgb,var(--c) 40%,transparent)}
  .mp-chips button.on{background:color-mix(in srgb,var(--c) 30%,transparent);border-color:var(--c)}
  .mp-chips i{width:7px;height:7px;border-radius:50%;background:var(--c)}
  .mp-chips b{font-family:'JetBrains Mono',monospace;color:#fff}
  .mp-diff{padding:7px 9px;border-radius:9px;background:rgba(124,200,255,.07);border:1px solid rgba(124,200,255,.2)}
  .mp-diff h4{margin:0 0 4px;font:700 10px 'Manrope',sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#a8d8ff}
  .mp-diff h4 span{font-family:'JetBrains Mono',monospace;color:#fff}
  .mp-diff ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px;max-height:120px;overflow-y:auto;scrollbar-width:thin}
  .mp-diff li{font:500 11.5px/1.4 'Manrope',sans-serif;color:#dfe8f2}
  .mp-diff li.gone{color:#8d9bb6;text-decoration:line-through}
  .mp-badge{display:inline-block;margin-right:6px;padding:0 6px;border-radius:4px;font:700 9.5px 'JetBrains Mono',monospace;color:#0b1220;background:var(--c, #8d9bb6)}
  .mp-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px;overflow-y:auto;min-height:0;flex:1;scrollbar-width:thin}
  .mp-list li{display:flex;gap:8px;align-items:flex-start;padding:5px 6px;border-radius:7px}
  .mp-list li:hover{background:rgba(255,255,255,.04)}
  .mp-dot{flex:none;width:8px;height:8px;margin-top:5px;border-radius:50%;background:var(--c);box-shadow:0 0 6px var(--c)}
  .mp-body{display:flex;flex-direction:column;min-width:0}
  .mp-p{font:700 9.5px 'Manrope',sans-serif;letter-spacing:.05em;text-transform:uppercase;color:color-mix(in srgb,var(--c, #9fb4c8) 65%,white)}
  .mp-o{font:500 12px/1.4 'Manrope',sans-serif;color:#e6eef7;word-break:break-word}
  .mp-meta{font:400 10.5px 'Manrope',sans-serif;color:#8d9bb6}
  .mp-empty{color:#8d9bb6;font-size:12px}
</style>
