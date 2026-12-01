<script lang="ts">
  /**
   * The lessons other agents learned that this run's prompt carried — what
   * each one says, who learned it, and why it was picked: its affinity score
   * drawn as the four parts that make it (closeness to the goal, confidence,
   * tools shared with the run that taught it, same office). A lesson opens its
   * "did it help?" card. Older events only kept ids: their text and author are
   * looked up in the experience library.
   */
  import { onMount } from 'svelte';
  import { t } from '$lib/i18n/index.js';
  import { SHARE_WEIGHTS, type LessonPick } from '$lib/live-event-detail.js';
  import { lookupLessons, type LessonBrief } from '$lib/lesson-lookup.js';
  import { TYPE_COLOR, typeOf } from '$lib/learning-overview.js';
  import LessonImpact from './LessonImpact.svelte';

  export let items: LessonPick[] = [];
  export let mode = 'vector';

  // The four parts, in the validated categorical order (blue, orange, aqua, yellow).
  const PARTS = [
    { key: 'relevance', color: '#338ced', w: SHARE_WEIGHTS.relevance },
    { key: 'office', color: '#e76624', w: SHARE_WEIGHTS.office },
    { key: 'confidence', color: '#00a888', w: SHARE_WEIGHTS.confidence },
    { key: 'tools', color: '#d28e05', w: SHARE_WEIGHTS.tools },
  ] as const;

  let briefs = new Map<string, LessonBrief>();
  let open: string | null = null;

  onMount(async () => {
    const missing = items.filter((p) => !p.content || !p.agentName || !p.type).map((p) => p.id);
    if (missing.length) briefs = await lookupLessons(missing);
  });

  $: rows = items
    .map((p) => {
      const b = briefs.get(p.id);
      return { ...p, content: p.content || b?.content || '', agentName: p.agentName || b?.owner.name || '', type: p.type || b?.type || '' };
    })
    .sort((a, b) => b.score - a.score);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const partTip = (p: LessonPick) =>
    PARTS.map((x) => `${$t(`sl.part.${x.key}`)} ${Math.round(p.parts[x.key] * 100)} / ${Math.round(x.w * 100)}`).join(' · ');
</script>

<section class="sl" aria-label={$t('sl.title')}>
  <header class="sl-head">
    <span class="sl-title">{$t('sl.title')}</span>
    <span class="sl-count">{rows.length}</span>
    <span class="sl-mode">{$t(mode === 'fulltext' ? 'sl.mode.words' : 'sl.mode.meaning')}</span>
  </header>
  <div class="sl-legend" aria-hidden="true">
    <span class="sl-legend-h">{$t('sl.why')}</span>
    {#each PARTS as x (x.key)}<span><i style="background:{x.color}"></i>{$t(`sl.part.${x.key}`)} <em>{Math.round(x.w * 100)}%</em></span>{/each}
  </div>

  <ol class="sl-list">
    {#each rows as p (p.id)}
      {@const kind = typeOf(p.type)}
      <li class:open={open === p.id} style="--hue:{TYPE_COLOR[kind]}">
        <button type="button" class="sl-row" aria-expanded={open === p.id} on:click={() => (open = open === p.id ? null : p.id)}>
          <span class="sl-kind"><i></i>{$t(`lt.${kind}`)}</span>
          <span class="sl-text">{p.content || $t('sl.noText')}</span>
          <span class="sl-meta">
            {#if p.agentName}<span>{$t('sl.from', { who: p.agentName })}</span>{/if}
            {#if p.sameOffice}<span class="sl-tag">{$t('sl.sameOffice')}</span>{/if}
            {#if p.toolOverlap}<span class="sl-tag">{p.toolOverlap === 1 ? $t('sl.tool1') : $t('sl.tools', { n: p.toolOverlap })}</span>{/if}
          </span>
          <span class="sl-score" title={partTip(p)}>
            <b>{pct(p.score)}</b>
            <span class="sl-bar" role="img" aria-label={`${$t('sl.affinity')} ${pct(p.score)}: ${partTip(p)}`}>
              {#each PARTS as x (x.key)}{#if p.parts[x.key] > 0.002}<span style="width:{p.parts[x.key] * 100}%;background:{x.color}"></span>{/if}{/each}
            </span>
            <small>{$t('sl.affinity')}</small>
          </span>
          <span class="sl-chev" aria-hidden="true">{open === p.id ? '▾' : '▸'}</span>
        </button>
        {#if open === p.id}
          <div class="sl-open">
            <dl class="sl-parts">
              {#each PARTS as x (x.key)}
                <div><dt><i style="background:{x.color}"></i>{$t(`sl.part.${x.key}`)}</dt>
                  <dd>{x.key === 'relevance' ? pct(p.relevance) : x.key === 'confidence' ? pct(p.confidence) : x.key === 'tools' ? p.toolOverlap : p.sameOffice ? $t('sl.yes') : $t('sl.no')}
                    <small>+{Math.round(p.parts[x.key] * 100)} {$t('sl.points')}</small></dd></div>
              {/each}
            </dl>
            <LessonImpact id={p.id} />
          </div>
        {/if}
      </li>
    {/each}
  </ol>
  <p class="sl-note">{$t('sl.note')}</p>
</section>

<style>
  .sl{display:flex;flex-direction:column;gap:8px;min-width:0}
  .sl-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .sl-title{font:700 10px 'Syne',sans-serif;letter-spacing:1.1px;text-transform:uppercase;color:#cfd4e3}
  .sl-count{font:600 10px 'JetBrains Mono',monospace;padding:0 6px;border-radius:4px;background:rgba(150,160,190,.16);color:#cfd4e3}
  .sl-mode{margin-left:auto;font:600 10px 'Manrope',sans-serif;padding:2px 8px;border-radius:999px;color:#a8c8ff;background:rgba(51,140,237,.14);border:1px solid rgba(51,140,237,.35)}
  .sl-legend{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font:500 10.5px 'Manrope',sans-serif;color:#b3b9cd}
  .sl-legend-h{color:#8f96ad}
  .sl-legend i,.sl-parts i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px;vertical-align:0}
  .sl-legend em{font-style:normal;color:#8f96ad;font-family:'JetBrains Mono',monospace;font-size:10px}
  .sl-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
  .sl-list li{border-radius:10px;border:1px solid rgba(150,160,190,.16);background:rgba(255,255,255,.02);border-left:3px solid var(--hue)}
  .sl-list li.open{background:color-mix(in srgb,var(--hue) 6%,transparent)}
  .sl-row{width:100%;display:grid;grid-template-columns:1fr 118px 14px;grid-template-areas:"kind score chev" "text score chev" "meta score chev";
    gap:3px 12px;align-items:center;padding:9px 11px;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer;border-radius:10px}
  .sl-row:hover{background:rgba(255,255,255,.03)}
  .sl-row:focus-visible{outline:2px solid #9887ef;outline-offset:1px}
  .sl-kind{grid-area:kind;display:inline-flex;align-items:center;gap:5px;font:700 9.5px 'Manrope',sans-serif;letter-spacing:.4px;text-transform:uppercase;color:color-mix(in srgb,var(--hue) 60%,white)}
  .sl-kind i{width:7px;height:7px;border-radius:50%;background:var(--hue);box-shadow:0 0 8px var(--hue)}
  .sl-text{grid-area:text;font:500 12.5px/1.45 'Manrope',sans-serif;color:#e6e9f2;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;line-clamp:3;overflow:hidden;word-break:break-word}
  .open .sl-text{-webkit-line-clamp:unset;line-clamp:none;display:block}
  .sl-meta{grid-area:meta;display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;font:500 11px 'Manrope',sans-serif;color:#a4aac0}
  .sl-tag{padding:1px 7px;border-radius:999px;background:rgba(150,160,190,.12);border:1px solid rgba(150,160,190,.2);font-size:10px;color:#cfd4e3}
  .sl-score{grid-area:score;display:flex;flex-direction:column;gap:4px;align-items:stretch}
  .sl-score b{font:700 18px 'JetBrains Mono',monospace;color:#fff;font-variant-numeric:tabular-nums;line-height:1}
  .sl-score small{font:500 9.5px 'Manrope',sans-serif;color:#8f96ad;text-transform:uppercase;letter-spacing:.5px}
  .sl-bar{display:flex;gap:2px;height:8px;border-radius:4px;background:rgba(150,160,190,.12);overflow:hidden}
  .sl-bar span{display:block;height:100%}
  .sl-chev{grid-area:chev;color:#7d849e;font-size:11px}
  .sl-open{display:flex;flex-direction:column;gap:10px;padding:0 11px 11px}
  .sl-parts{margin:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
  .sl-parts div{padding:7px 9px;border-radius:8px;background:rgba(0,0,0,.22);border:1px solid rgba(150,160,190,.14);min-width:0}
  .sl-parts dt{font:600 10px 'Manrope',sans-serif;color:#a4aac0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sl-parts dd{margin:3px 0 0;font:700 14px 'JetBrains Mono',monospace;color:#fff}
  .sl-parts dd small{display:block;font:500 10px 'Manrope',sans-serif;color:#8f96ad}
  .sl-note{margin:0;font:400 11px/1.5 'Manrope',sans-serif;color:#8f96ad}
  @media (max-width:520px){ .sl-row{grid-template-columns:1fr 14px;grid-template-areas:"kind chev" "text chev" "meta chev" "score chev"} .sl-parts{grid-template-columns:1fr 1fr} }
</style>
