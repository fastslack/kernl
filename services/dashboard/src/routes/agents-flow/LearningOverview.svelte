<script lang="ts">
  /**
   * Everything the agents learned, on one screen: how much they know week by
   * week and how good their work was those same weeks (two charts, one axis
   * each), the mix of kinds, the lessons that travel most, who teaches whom
   * and what each agent holds. A lesson opens its "did it help?" card beside.
   * Data: /api/agents/learnings/overview (graph + SQLite), shaped by
   * $lib/learning-overview.
   */
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import { apiFetch } from '$lib/api.js';
  import { t } from '$lib/i18n/index.js';
  import {
    LESSON_TYPES, TYPE_COLOR, typeOf, cleanLesson, lastWeeks, knowledgeByWeek, qualityOn, allLessons,
    overviewKpis, knowledgeByAgent, topLessons, type OverviewData, type LessonRow,
  } from '$lib/learning-overview.js';
  import StackBars from './learning/StackBars.svelte';
  import LineArea from './learning/LineArea.svelte';
  import LessonImpact from './LessonImpact.svelte';

  export let flows: Array<{ id: string; name: string }> = [];

  const dispatch = createEventDispatcher<{ close: void; lineage: { id: string } }>();

  let flow = '';
  let span = 16;
  let data: OverviewData | null = null;
  let loading = true;
  let error = '';
  let picked: LessonRow | null = null;
  let showQuery = false;
  // Measured size: below ~760px tall (a 1280×720 screen) the charts shrink and the helper text hides.
  let loH = 0;
  let loW = 0;
  $: compact = loH > 0 && loH < 760;
  $: narrow = loW > 0 && loW < 1060;

  /** True when the kernel predates the overview endpoint: lessons come from the library, without quality or teaching. */
  let partial = false;

  async function load(): Promise<void> {
    loading = true;
    error = '';
    try {
      const q = new URLSearchParams({ weeks: String(span) });
      if (flow) q.set('flow', flow);
      try {
        data = (await apiFetch(`/api/agents/learnings/overview?${q}`)) as OverviewData;
        partial = false;
      } catch (e) {
        // An older kernel answers 404: draw what its library endpoint already gives.
        if (!/not found|404/i.test(e instanceof Error ? e.message : String(e))) throw e;
        const lib = (await apiFetch(`/api/agents/learnings/library${flow ? `?flow=${encodeURIComponent(flow)}` : ''}`)) as {
          agents: OverviewData['agents']; timelines: OverviewData['timelines']; query_ms: number | null; cypher: string; graph: boolean;
        };
        data = {
          graph: lib.graph, agents: lib.agents ?? [], timelines: lib.timelines ?? {}, teaching: [], quality: [],
          since: '', query_ms: { library: lib.query_ms, teaching: null }, cypher: { library: lib.cypher ?? '', teaching: '' },
        };
        partial = true;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }
  onMount(load);

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (picked) picked = null; else dispatch('close');
  }
  onMount(() => window.addEventListener('keydown', onKey));
  onDestroy(() => window.removeEventListener('keydown', onKey));

  $: weeks = lastWeeks(Date.now(), span);
  $: lessons = data ? allLessons(data.agents) : [];
  $: knowledge = data ? knowledgeByWeek(data.agents, data.timelines, weeks) : [];
  $: quality = data ? qualityOn(data.quality, weeks) : [];
  $: kpi = overviewKpis(lessons, knowledge, quality);
  $: agentsK = data ? knowledgeByAgent(data.agents).filter((a) => a.active + a.retired > 0) : [];
  $: top = topLessons(lessons, 7);
  $: pairs = (data?.teaching ?? []).slice(0, 7);
  $: maxPair = Math.max(1, ...pairs.map((p) => p.runs));
  $: maxAgent = Math.max(1, ...agentsK.map((a) => a.active + a.retired));
  $: maxUses = Math.max(1, ...top.map((l) => l.uses));
  $: typeCount = LESSON_TYPES.map((k) => ({ k, n: lessons.filter((l) => l.active && typeOf(l.type) === k).length }));
  $: typeTotal = typeCount.reduce((s, x) => s + x.n, 0);

  $: learnedCols = knowledge.map((w) => ({
    label: w.week,
    parts: LESSON_TYPES.map((k) => ({ key: k, name: $t(`lt.${k}`), value: w.byType[k], color: TYPE_COLOR[k] })),
  }));
  const learnedNote = (i: number) => (knowledge[i]?.retired ? $t('lo.retiredThatWeek', { n: knowledge[i].retired }) : '');
  $: stock = knowledge.map((w) => ({ label: w.week, value: w.active, sub: $t('lo.stockSub', { l: w.learned, r: w.retired }) }));
  $: stockMax = Math.max(4, ...knowledge.map((w) => w.active));
  $: runCols = quality.map((w) => ({
    label: w.week,
    parts: [
      { key: 'ok', name: $t('li.week.ok'), value: w.ok, color: '#00a888' },
      { key: 'bad', name: $t('li.week.bad'), value: w.runs - w.ok, color: '#e76624' },
    ],
  }));
  $: scorePts = quality.map((w) => ({
    label: w.week, value: w.score,
    sub: w.runs ? $t('lo.qualitySub', { runs: w.runs, ok: Math.round((w.ok / w.runs) * 100), g: w.graded }) : $t('lo.noRuns'),
  }));

  // The reading, in one sentence: what came in, and what the grades did meanwhile.
  $: reading = (() => {
    if (!data) return '';
    const parts = [$t('lo.read.learned', { n: kpi.learned4w, a: kpi.active })];
    if (kpi.score4w != null && kpi.scorePrev4w != null) {
      const d = kpi.score4w - kpi.scorePrev4w;
      parts.push(Math.abs(d) < 0.05 ? $t('lo.read.scoreFlat', { s: kpi.score4w.toFixed(2) })
        : $t(d > 0 ? 'lo.read.scoreUp' : 'lo.read.scoreDown', { a: kpi.scorePrev4w.toFixed(2), b: kpi.score4w.toFixed(2) }));
    } else if (kpi.score4w != null) parts.push($t('lo.read.scoreNow', { s: kpi.score4w.toFixed(2) }));
    if (kpi.okRate4w != null && kpi.okRate4w >= 0.95) parts.push($t('lo.read.ceiling'));
    return parts.join(' ');
  })();

  // Donut: 4 arcs with a 2px gap.
  const DR = 38, DW = 12;
  function arc(start: number, end: number): string {
    const gap = typeTotal > 1 ? 0.025 : 0;
    const a0 = start * 2 * Math.PI + gap - Math.PI / 2, a1 = end * 2 * Math.PI - gap - Math.PI / 2;
    if (a1 <= a0) return '';
    const p = (a: number) => `${50 + DR * Math.cos(a)},${50 + DR * Math.sin(a)}`;
    return `M${p(a0)} A${DR},${DR} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}`;
  }
  $: arcs = (() => {
    let acc = 0;
    return typeCount.map((x) => {
      const s = acc / (typeTotal || 1);
      acc += x.n;
      return { ...x, d: x.n ? arc(s, acc / (typeTotal || 1)) : '' };
    });
  })();
  const fmtScore = (v: number) => v.toFixed(1);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
</script>

<div class="lo-scrim" on:click|self={() => dispatch('close')} role="presentation">
  <section class="lo" class:compact class:narrow bind:clientHeight={loH} bind:clientWidth={loW} role="dialog" aria-modal="true" aria-label={$t('lo.title')}>
    <header class="lo-head">
      <div class="lo-titles">
        <h2>{$t('lo.title')}</h2>
        <p>{$t('lo.subtitle')}</p>
      </div>
      <select bind:value={flow} on:change={() => { picked = null; void load(); }} aria-label={$t('lib.all')}>
        <option value="">{$t('lib.all')}</option>
        {#each flows as f (f.id)}<option value={f.id}>{f.name}</option>{/each}
      </select>
      <div class="lo-seg" role="group" aria-label={$t('lo.span')}>
        {#each [8, 16, 26] as n (n)}
          <button type="button" class:on={span === n} aria-pressed={span === n} on:click={() => { span = n; void load(); }}>{$t('lo.weeksN', { n })}</button>
        {/each}
      </div>
      <button type="button" class="lo-x" on:click={() => dispatch('close')} aria-label={$t('lo.close')}>✕</button>
    </header>

    {#if loading && !data}
      <div class="lo-skel" aria-busy="true">{#each Array(6) as _, i (i)}<span></span>{/each}</div>
    {:else if error}
      <p class="lo-msg err">{error} <button type="button" class="lo-q" on:click={load}>{$t('lo.retry')}</button></p>
    {:else if data}
      {#if partial}<p class="lo-partial" role="status">{$t('lo.partial')}</p>
      {:else if reading}<p class="lo-read" title={reading}><span aria-hidden="true">✦</span>{reading}</p>{/if}

      <div class="lo-kpis">
        <div class="lo-kpi" style="--c:#9887ef"><b>{kpi.active}</b><span>{$t('lo.k.active')}</span><small>{$t('lo.k.activeSub', { n: agentsK.length })}</small></div>
        <div class="lo-kpi" style="--c:#00a888"><b>+{kpi.learned4w}</b><span>{$t('lo.k.learned')}</span><small>{$t('lo.k.learnedSub')}</small></div>
        <div class="lo-kpi" style="--c:#338ced"><b>{pct(kpi.avgConfidence)}</b><span>{$t('lo.k.conf')}</span><small>{$t('lo.k.confSub')}</small></div>
        <div class="lo-kpi" style="--c:#d28e05"><b>{pct(kpi.sharedShare)}</b><span>{$t('lo.k.shared')}</span><small>{$t('lo.k.sharedSub', { n: kpi.uses.toLocaleString() })}</small></div>
        <div class="lo-kpi" style="--c:#e24d8b">
          <b>{kpi.score4w == null ? '—' : kpi.score4w.toFixed(2)}</b><span>{$t('lo.k.score')}</span>
          <small>{#if kpi.score4w != null && kpi.scorePrev4w != null}{@const d = kpi.score4w - kpi.scorePrev4w}<em class:up={d > 0.04} class:down={d < -0.04}>{d >= 0 ? '▲' : '▼'} {Math.abs(d).toFixed(2)}</em> {$t('lo.k.scoreSub')}{:else}{$t('lo.k.scoreNone')}{/if}</small>
        </div>
        <div class="lo-kpi" style="--c:#7d849e"><b>{kpi.retired}</b><span>{$t('lo.k.retired')}</span><small>{$t('lo.k.retiredSub')}</small></div>
      </div>

      <div class="lo-row lo-charts">
        <article class="lo-card">
          <h3>{$t('lo.know.title')}</h3>
          <LineArea points={stock} min={0} max={stockMax} ticks={compact ? [0, stockMax] : [0, Math.round(stockMax / 2), stockMax]} color="#9887ef" height={compact ? 50 : 78}
            fmt={(v) => String(Math.round(v))} ariaLabel={$t('lo.know.stock')} />
          <div class="lo-sub">{$t('lo.know.learned')}</div>
          <StackBars cols={learnedCols} height={compact ? 46 : 70} note={learnedNote} ariaLabel={$t('lo.know.learned')} />
          <div class="lo-legend">{#each LESSON_TYPES as k (k)}<span><i style="background:{TYPE_COLOR[k]}"></i>{$t(`lt.${k}`)}</span>{/each}</div>
        </article>
        <article class="lo-card">
          <h3>{$t('lo.quality.title')}</h3>
          {#if partial}
            <p class="lo-empty">{$t('lo.partialSection')}</p>
          {:else}
            <LineArea points={scorePts} min={1} max={5} ticks={compact ? [1, 5] : [1, 3, 5]} color="#e24d8b" height={compact ? 62 : 92} fmt={fmtScore} ariaLabel={$t('lo.quality.title')} />
            <div class="lo-sub">{$t('lo.quality.runs')}</div>
            <StackBars cols={runCols} height={compact ? 40 : 62} ariaLabel={$t('lo.quality.runs')} />
          {/if}
          <p class="lo-explain">{$t('lo.quality.explain')}</p>
        </article>
        <article class="lo-card lo-types">
          <h3>{$t('lo.types.title')}</h3>
          <div class="lo-donut">
            <svg viewBox="0 0 100 100" width={compact || narrow ? 88 : 118} height={compact || narrow ? 88 : 118} role="img" aria-label={$t('lo.types.title')}>
              <circle cx="50" cy="50" r={DR} fill="none" stroke="rgba(150,160,190,.12)" stroke-width={DW} />
              {#each arcs as a (a.k)}{#if a.d}<path d={a.d} fill="none" stroke={TYPE_COLOR[a.k]} stroke-width={DW} stroke-linecap="butt" />{/if}{/each}
              <text x="50" y="49" text-anchor="middle" class="lo-donut-n">{typeTotal}</text>
              <text x="50" y="61" text-anchor="middle" class="lo-donut-l">{$t('lo.types.active')}</text>
            </svg>
            <ul>
              {#each typeCount as x (x.k)}
                <li><i style="background:{TYPE_COLOR[x.k]}"></i><span>{$t(`lt.${x.k}`)}<small>{$t(`lt.${x.k}.hint`)}</small></span><b>{x.n}</b></li>
              {/each}
            </ul>
          </div>
        </article>
      </div>

      <div class="lo-row lo-lists">
        <article class="lo-card">
          <h3>{$t('lo.top.title')}</h3>
          <ol class="lo-top">
            {#each top as l (l.id)}
              {@const k = typeOf(l.type)}
              <li>
                <button type="button" class:on={picked?.id === l.id} on:click={() => (picked = picked?.id === l.id ? null : l)} style="--hue:{TYPE_COLOR[k]}">
                  <i class="lo-dot"></i>
                  <span class="lo-top-text">{cleanLesson(l.content)}</span>
                  <span class="lo-top-meta">
                    <span class="lo-usebar"><span style="width:{Math.max(4, (l.uses / maxUses) * 100)}%"></span></span>
                    <b>{l.uses}</b>
                    <small>{l.owner.name} · {pct(l.confidence)}</small>
                  </span>
                </button>
              </li>
            {:else}
              <li class="lo-empty">{$t('lib.empty')}</li>
            {/each}
          </ol>
        </article>
        <article class="lo-card">
          <h3>{$t('lo.teach.title')}</h3>
          <ol class="lo-pairs">
            {#each pairs as p (p.from.id + p.to.id)}
              <li title={$t('lo.teach.tip', { from: p.from.name, to: p.to.name, l: p.lessons, runs: p.runs, ok: p.runs ? Math.round((p.ok / p.runs) * 100) : 0 })}>
                <span class="lo-pair-names"><b>{p.from.name}</b><span aria-hidden="true">→</span>{p.to.name}</span>
                <span class="lo-pair-line">
                  <span class="lo-pair-bar"><span style="width:{Math.max(4, (p.runs / maxPair) * 100)}%"></span></span>
                  <span class="lo-pair-n">{p.runs}</span>
                  <small>{$t('lo.teach.lessons', { n: p.lessons })}</small>
                </span>
              </li>
            {:else}
              <li class="lo-empty">{partial ? $t('lo.partialSection') : $t('lo.teach.none')}</li>
            {/each}
          </ol>
        </article>
        <article class="lo-card">
          <h3>{$t('lo.agents.title')}</h3>
          <ol class="lo-agents">
            {#each agentsK.slice(0, 9) as a (a.id)}
              <li>
                <span class="lo-an" title={a.name}>{a.name}</span>
                <span class="lo-astack" title={LESSON_TYPES.map((k) => `${$t(`lt.${k}`)} ${a.byType[k]}`).join(' · ') + ` · ${$t('lo.k.retired')} ${a.retired}`}>
                  {#each LESSON_TYPES as k (k)}{#if a.byType[k]}<span style="width:{(a.byType[k] / maxAgent) * 100}%;background:{TYPE_COLOR[k]}"></span>{/if}{/each}
                  {#if a.retired}<span class="ret" style="width:{(a.retired / maxAgent) * 100}%"></span>{/if}
                </span>
                <span class="lo-av">{a.active}<small>{$t('lo.agents.taught', { n: a.taught })}</small></span>
              </li>
            {/each}
          </ol>
        </article>
      </div>

      <footer class="lo-foot">
        <span>{$t('lo.engine', { a: data.query_ms.library?.toFixed(0) ?? '—', b: data.query_ms.teaching?.toFixed(0) ?? '—' })}</span>
        <button type="button" class="lo-q" on:click={() => (showQuery = !showQuery)} aria-expanded={showQuery}>{$t('li.query')}</button>
      </footer>
      {#if showQuery}<pre class="lo-cypher">{data.cypher.library}{'\n\n'}{data.cypher.teaching}</pre>{/if}

      {#if picked}
        <aside class="lo-detail" aria-label={$t('li.title')}>
          <div class="lo-detail-head">
            <button type="button" class="lo-q" on:click={() => picked && dispatch('lineage', { id: picked.id })}>{$t('lo.lineage')}</button>
            <button type="button" class="lo-x" on:click={() => (picked = null)} aria-label={$t('lo.closeDetail')}>✕</button>
          </div>
          {#key picked.id}<LessonImpact id={picked.id} />{/key}
        </aside>
      {/if}
    {/if}
  </section>
</div>

<style>
  .lo-scrim{position:absolute;inset:0;z-index:44;background:rgba(5,6,12,.55);backdrop-filter:blur(3px);display:grid;place-items:center;padding:12px}
  .lo{position:relative;width:min(1400px,100%);height:100%;max-height:100%;overflow:hidden;
    display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:16px;overflow-y:auto;scrollbar-width:thin;
    background:linear-gradient(170deg,#17142a,#121319 40%);border:1px solid rgba(152,135,239,.32);box-shadow:0 24px 60px rgba(0,0,0,.55);color:#e6e8f2}
  .lo-head{display:flex;align-items:center;gap:10px}
  .lo-titles{flex:1;min-width:0}
  .lo-titles h2{margin:0;display:flex;align-items:center;gap:8px;font:700 15px 'Syne',sans-serif;letter-spacing:.4px;color:#fff}
  .lo-titles h2::before{content:'';width:3px;height:16px;border-radius:2px;background:linear-gradient(180deg,#22D3EE,#A78BFA)}
  .lo-titles p{margin:2px 0 0 11px;font:400 11.5px 'Manrope',sans-serif;color:#9aa1b8}
  select{background:rgba(255,255,255,.05);color:inherit;border:1px solid rgba(150,160,190,.25);border-radius:8px;padding:5px 8px;font:500 12px 'Manrope',sans-serif;min-height:32px}
  .lo-seg{display:flex;border:1px solid rgba(150,160,190,.25);border-radius:8px;overflow:hidden}
  .lo-seg button{min-height:32px;padding:0 10px;border:none;background:transparent;color:#a4aac0;font:600 11px 'Manrope',sans-serif;cursor:pointer}
  .lo-seg button.on{background:rgba(152,135,239,.22);color:#fff}
  .lo-x{min-width:32px;min-height:32px;border-radius:8px;border:1px solid rgba(150,160,190,.25);background:transparent;color:#cfd4e3;cursor:pointer;font-size:13px}
  .lo-x:hover,.lo-seg button:hover{background:rgba(150,160,190,.14)}
  button:focus-visible,select:focus-visible{outline:2px solid #A78BFA;outline-offset:2px}
  .lo-partial{margin:0;padding:7px 12px;border-radius:10px;background:rgba(210,142,5,.1);border:1px solid rgba(210,142,5,.4);font:500 12px/1.45 'Manrope',sans-serif;color:#f1d08a}
  .lo-read{margin:0;display:flex;gap:8px;align-items:baseline;padding:7px 12px;border-radius:10px;
    background:linear-gradient(90deg,rgba(34,211,238,.1),rgba(167,139,250,.08));border:1px solid rgba(167,139,250,.25);font:500 12.5px/1.45 'Manrope',sans-serif;color:#e6e8f2}
  .lo-read span{color:#A78BFA}
  .lo-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
  .lo-kpi{display:flex;flex-direction:column;gap:1px;padding:8px 12px;border-radius:12px;min-width:0;
    background:linear-gradient(160deg,color-mix(in srgb,var(--c) 16%,#17181B),#17181B 70%);border:1px solid color-mix(in srgb,var(--c) 34%,rgba(120,130,160,.2));
    transition:transform .15s ease-out,box-shadow .15s ease-out}
  /* Compact: a short screen (1280×720). Charts shrink in script; here the helper text goes. */
  .lo.compact{gap:7px;padding:10px 12px}
  .lo.compact .lo-titles p,.lo.compact .lo-kpi small,.lo.compact .lo-explain,.lo.compact .lo-donut li small{display:none}
  .lo.compact .lo-read{padding:5px 10px;font-size:11.5px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .lo.compact .lo-read span{margin-right:6px}
  .lo.compact .lo-kpi{padding:6px 10px}
  .lo.compact .lo-kpi b{font-size:18px}
  .lo.compact .lo-card{padding:8px 10px;gap:4px}
  .lo.narrow .lo-kpi b{font-size:17px}
  .lo.narrow .lo-kpi span{font-size:10px}
  .lo.narrow .lo-charts{grid-template-columns:1fr 1fr .8fr}
  .lo.narrow .lo-donut{flex-direction:column;align-items:stretch;gap:6px}
  .lo.narrow .lo-donut svg{align-self:center}
  .lo.narrow .lo-donut li{font-size:11px}
  .lo.narrow .lo-donut li small{display:none}
  .lo.narrow .lo-top button{grid-template-columns:auto 1fr 96px}
  .lo.narrow .lo-agents li{grid-template-columns:minmax(0,42%) 1fr 78px}
  .lo.narrow .lo-legend{font-size:9.5px}
  .lo-kpi:hover{transform:translateY(-1px);box-shadow:0 10px 22px -16px var(--c)}
  .lo-kpi b{font:700 22px 'JetBrains Mono',monospace;color:#fff;line-height:1.1;font-variant-numeric:tabular-nums}
  .lo-kpi span{font:700 11px 'Manrope',sans-serif;color:color-mix(in srgb,var(--c) 55%,white)}
  .lo-kpi small{font:400 10.5px 'Manrope',sans-serif;color:#9aa1b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .lo-kpi em{font-style:normal;font-weight:700;color:#a4aac0}
  .lo-kpi em.up{color:#2fd1a9}.lo-kpi em.down{color:#f08a52}
  .lo-row{display:grid;gap:10px;min-height:0}
  .lo-charts{flex:0 0 auto}
  .lo-lists{flex:1 1 0;min-height:170px}
  .lo-charts{grid-template-columns:1.25fr 1.25fr .9fr}
  .lo-lists{grid-template-columns:1.4fr 1fr 1fr}
  .lo-card{position:relative;display:flex;flex-direction:column;gap:6px;min-width:0;min-height:0;padding:10px 12px;border-radius:12px;background:rgba(23,24,27,.7);border:1px solid rgba(150,160,190,.16)}
  .lo-card:hover{z-index:2}
  .lo-card h3{margin:0;font:700 10.5px 'Manrope',sans-serif;letter-spacing:.7px;text-transform:uppercase;color:#cfd4e3}
  .lo-sub{font:600 10px 'Manrope',sans-serif;color:#9aa1b8;margin-top:2px}
  .lo-legend{display:flex;flex-wrap:wrap;gap:4px 10px;font:500 10.5px 'Manrope',sans-serif;color:#b3b9cd}
  .lo-legend i,.lo-donut li i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px}
  .lo-explain{margin:auto 0 0;font:400 11px/1.45 'Manrope',sans-serif;color:#9aa1b8}
  .lo-donut{display:flex;align-items:center;gap:12px;flex:1;min-height:0}
  .lo-donut svg{flex:none}
  .lo-donut-n{font:700 20px 'JetBrains Mono',monospace;fill:#fff}
  .lo-donut-l{font:600 7px 'Manrope',sans-serif;fill:#9aa1b8;text-transform:uppercase;letter-spacing:.5px}
  .lo-donut ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
  .lo-donut li{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:2px;font:600 12px 'Manrope',sans-serif;color:#e6e8f2}
  .lo-donut li small{display:block;font:400 10px 'Manrope',sans-serif;color:#8f96ad}
  .lo-donut li b{font:700 13px 'JetBrains Mono',monospace;color:#fff}
  .lo-top,.lo-pairs,.lo-agents{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;overflow-y:auto;min-height:0;scrollbar-width:thin}
  .lo-top button{width:100%;display:grid;grid-template-columns:auto 1fr 150px;align-items:center;gap:8px;padding:5px 8px;border-radius:8px;
    border:1px solid transparent;background:rgba(255,255,255,.02);color:inherit;text-align:left;cursor:pointer;min-height:38px}
  .lo-top button:hover{background:rgba(255,255,255,.05);border-color:rgba(150,160,190,.2)}
  .lo-top button.on{border-color:var(--hue);background:color-mix(in srgb,var(--hue) 12%,transparent)}
  .lo-dot{width:8px;height:8px;border-radius:50%;background:var(--hue);box-shadow:0 0 8px var(--hue)}
  .lo-top-text{font:500 11.5px/1.35 'Manrope',sans-serif;color:#e6e8f2;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden}
  .lo-top-meta{display:grid;grid-template-columns:1fr auto;align-items:center;gap:2px 6px}
  .lo-top-meta small{grid-column:1 / -1;font:400 10px 'Manrope',sans-serif;color:#8f96ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .lo-top-meta b{font:700 11px 'JetBrains Mono',monospace;color:#fff}
  .lo-usebar,.lo-pair-bar{height:7px;border-radius:4px;background:rgba(150,160,190,.12);overflow:hidden}
  .lo-usebar span{display:block;height:100%;border-radius:4px;background:var(--hue)}
  .lo-pairs li{display:flex;flex-direction:column;gap:3px;min-height:34px;padding:2px 0}
  .lo-pair-line{display:grid;grid-template-columns:1fr auto 74px;align-items:center;gap:8px}
  .lo-pair-line small{font:400 9.5px 'Manrope',sans-serif;color:#8f96ad;text-align:right}
  .lo-pair-names{font:500 11px 'Manrope',sans-serif;color:#cfd4e3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .lo-pair-names b{color:#fff;font-weight:700}
  .lo-pair-names span{margin:0 5px;color:#A78BFA}
  .lo-pair-bar span{display:block;height:100%;border-radius:4px;background:linear-gradient(90deg,#22D3EE,#A78BFA)}
  .lo-pair-n,.lo-av{font:700 11px 'JetBrains Mono',monospace;color:#fff;text-align:right;font-variant-numeric:tabular-nums}
  .lo-av small{display:block;font:400 9.5px 'Manrope',sans-serif;color:#8f96ad;white-space:nowrap}
  .lo-agents li{display:grid;grid-template-columns:minmax(0,46%) 1fr 92px;align-items:center;gap:8px;min-height:30px}
  .lo-an{font:500 11px 'Manrope',sans-serif;color:#dfe3ee;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .lo-astack{display:flex;gap:2px;height:9px}
  .lo-astack span{display:block;height:100%;border-radius:2px;min-width:2px}
  .lo-astack .ret{background:repeating-linear-gradient(135deg,rgba(150,160,190,.35) 0 2px,transparent 2px 4px)}
  .lo-empty{font:400 11.5px 'Manrope',sans-serif;color:#8f96ad;padding:6px 2px}
  .lo-foot{display:flex;justify-content:space-between;align-items:center;font:500 10px 'JetBrains Mono',monospace;color:#8f96ad}
  .lo-q{background:none;border:1px solid rgba(150,160,190,.35);color:#cfd4e3;border-radius:6px;padding:3px 9px;font:600 10.5px 'Manrope',sans-serif;cursor:pointer;min-height:26px}
  .lo-q:hover{background:rgba(150,160,190,.12)}
  .lo-cypher{position:absolute;left:16px;right:16px;bottom:40px;max-height:40%;overflow:auto;margin:0;padding:10px;border-radius:8px;background:rgba(5,6,12,.96);border:1px solid rgba(150,160,190,.25);font:400 10px/1.5 'JetBrains Mono',monospace;color:#cfd3e2;white-space:pre-wrap;z-index:3}
  .lo-detail{position:absolute;top:10px;right:10px;bottom:10px;width:min(460px,92%);z-index:4;display:flex;flex-direction:column;gap:8px;padding:10px;
    border-radius:14px;background:#0e0f16;border:1px solid rgba(152,135,239,.35);box-shadow:-20px 0 50px rgba(0,0,0,.5);overflow-y:auto;scrollbar-width:thin;
    animation:lo-in .22s ease-out}
  .lo-detail-head{display:flex;justify-content:space-between;align-items:center}
  @keyframes lo-in{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}
  .lo-skel{display:grid;grid-template-columns:repeat(6,1fr);gap:8px}
  .lo-skel span{border-radius:12px;background:linear-gradient(90deg,rgba(150,160,190,.06),rgba(150,160,190,.14),rgba(150,160,190,.06));background-size:200% 100%;animation:sk 1.2s linear infinite;min-height:70px}
  @keyframes sk{to{background-position:-200% 0}}
  .lo-msg{margin:0;color:#a4aac0}.lo-msg.err{color:#ff9a9a}
  @media (max-width:1100px){ .lo-kpis{grid-template-columns:repeat(3,minmax(0,1fr))} .lo-charts,.lo-lists{grid-template-columns:1fr 1fr} .lo{overflow-y:auto} .lo-row{flex:none} }
  @media (prefers-reduced-motion: reduce){ .lo-detail{animation:none} .lo-kpi{transition:none} .lo-skel span{animation:none} }
</style>
