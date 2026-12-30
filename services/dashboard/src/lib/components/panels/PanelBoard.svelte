<!-- src/lib/components/panels/PanelBoard.svelte -->
<script lang="ts">
  /**
   * A board read as a pipeline: every column fits the panel's width in its order, an empty one a thin marker; the
   * columns where work waits on someone (blocked, a question, split into parts) are set apart at the end, and what
   * finished after them. A card is its key, a short title, who works it right now (only while a run is open: the
   * row's `agent`) or the checks that run for it, and the view's badges. The same board can be seen as a 3D track.
   */
  import { createEventDispatcher, onMount } from 'svelte';
  import { locale } from '$lib/i18n/index.js';
  import { renderText, textOf } from '$lib/panels/template.js';
  import { groupBy } from '$lib/panels/rows.js';
  import type { PanelView, Text } from '$lib/panels/types.js';
  import { tone, humanize, RED } from '$lib/panels/look.js';
  import { pipelineOf, pastDone, splitTitle, agentOf, checksOf, type Lane } from '$lib/panels/pipeline.js';
  import { flowEdges, reworkInto } from '$lib/panels/flowgraph.js';
  import { boardMode, pickBoardMode, type BoardMode } from '$lib/panels/board-mode.js';
  /** Opens as the track whatever the operator's pick is, without changing it. */
  export let startInTrack = false;
  /** A small space (Today): the counters and where the work is, no cards and no 3D. */
  export let summary = false;
  export let view: PanelView;
  export let rows: Array<Record<string, unknown>> = [];
  /** Real total per column when the source sends only some cards; absent → the cards are all there is. */
  export let counts: Record<string, number> | null = null;
  /** One line from the source on why the board looks as it does (no new tickets until tomorrow, say). */
  export let notice: { tone: 'info' | 'warn'; text: Text } | null = null;
  const totalOf = (column: string, shown: number) => {
    const n = counts?.[column];
    return typeof n === 'number' && n > shown ? n : shown;
  };
  const dispatch = createEventDispatcher<{ open: string }>();
  $: en = $locale.startsWith('en');
  $: nl = $locale.startsWith('nl');
  // A finished card stands in the stage it got to since, when its source says so (in test, accepted, an environment).
  $: past = pastDone(rows, view.columns ?? 'state');
  $: columns = groupBy(past.rows, view.columns ?? 'state', [...(view.order ?? []), ...past.after]);
  $: pipe = pipelineOf(columns, totalOf, past.after);
  // Rework a stage receives: cards that came back to it from a later one (rows that carry their `path`).
  $: rework = reworkInto(flowEdges(past.rows, [...pipe.flow, ...pipe.done, ...pipe.after].map((l) => l.column), pipe.stuck.map((l) => l.column), view.columns ?? 'state').edges);
  type Item = { kind: 'lane'; lane: Lane } | { kind: 'sep'; id: 'stuck' | 'done' | 'after' };
  $: items = [
    ...pipe.flow.map((lane) => ({ kind: 'lane', lane }) as Item),
    ...(pipe.stuck.length ? [{ kind: 'sep', id: 'stuck' } as Item, ...pipe.stuck.map((lane) => ({ kind: 'lane', lane }) as Item)] : []),
    ...(pipe.done.length ? [{ kind: 'sep', id: 'done' } as Item, ...pipe.done.map((lane) => ({ kind: 'lane', lane }) as Item)] : []),
    ...(pipe.after.length ? [{ kind: 'sep', id: 'after' } as Item, ...pipe.after.map((lane) => ({ kind: 'lane', lane }) as Item)] : []),
  ];
  // What finished stays a marker with its count until opened: the room goes to what is still moving.
  let doneOpen = false;
  const finished = (l: Lane) => l.phase === 'done' || l.phase === 'after';
  const folded = (l: Lane) => l.total === 0 || (finished(l) && !doneOpen);
  $: track = items.map((i) => (i.kind === 'sep' ? '16px' : folded(i.lane) ? '30px' : 'minmax(0, 1fr)')).join(' ');

  /** Where work waits on someone, by what it waits for: a block red, a question orange, parts violet. */
  const laneTone = (l: Lane) =>
    l.phase !== 'stuck' ? tone(l.column) : /block|fail|error|rechaz|bloque/i.test(l.column) ? RED : /needs|input|question/i.test(l.column) ? '#FB923C' : '#A78BFA';
  const label = (c: string) => humanize(c);

  // Board or track: one choice for every board, the 3D track until the operator picks (board-mode.ts).
  let mode: BoardMode = startInTrack ? 'track' : boardMode();
  let Track: any = null;
  onMount(() => { if (mode === 'track') void show('track'); });
  async function show(m: BoardMode) {
    if (m === 'track' && !Track) {
      try { Track = (await import('./PanelBoard3D.svelte')).default; } catch { mode = 'board'; return; /* offline, or a stale bundle */ }
    }
    mode = m;
  }
  /** The operator's pick (the toggle, or a shortcut to the 3D flow): shown now and kept. */
  export async function setMode(m: BoardMode) {
    pickBoardMode(m);
    await show(m);
  }

  const safeHref = (h: string) => (/^https?:\/\//i.test(h) ? h : null);
  /** A badge says what it counts or when, never a raw ISO stamp; a date already past reads late. */
  function badge(key: string, v: unknown, cardKey = ''): { text: string; late: boolean; prio: boolean } | null {
    if (v === null || v === undefined || v === '') return null;
    const s = String(v);
    // The key already names it ("api#12" and a repo badge "api"): said once.
    if (cardKey && cardKey.toLowerCase().startsWith(`${s.toLowerCase()}#`)) return null;
    if (/^(prio|priority|prioridad)$/i.test(key) && /^\d+$/.test(s)) return { text: `P${s}`, late: false, prio: true };
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const d = new Date(s);
      if (!Number.isNaN(d.getTime())) return { text: d.toLocaleDateString(nl ? 'nl' : en ? 'en' : 'es', { day: '2-digit', month: '2-digit' }), late: d.getTime() < Date.now(), prio: false };
    }
    if (/^\d+$/.test(s)) return { text: `${s} ${humanize(key).toLowerCase()}`, late: false, prio: false };
    return { text: s, late: false, prio: false };
  }
  function cardOf(r: Record<string, unknown>) {
    const full = renderText(view.card?.title ?? '{{key}}', r);
    const t = splitTitle(full, String(r.key ?? ''));
    const agent = agentOf(r);
    const checks = agent ? '' : checksOf(r);
    const sub = view.card?.subtitle ? renderText(view.card.subtitle, r).trim() : '';
    return { full, key: t.key, text: t.text, agent, checks, sub: sub && sub !== agent ? sub : '' };
  }
  const open = (r: Record<string, unknown>) => view.detail && dispatch('open', String(r.key ?? ''));
  const openKey = (e: CustomEvent<string>) => view.detail && dispatch('open', e.detail);
</script>

<div class="pb" class:pb--sum={summary}>
  {#if notice && textOf(notice.text, $locale)}
    <p class="pb-notice" class:pb-notice--warn={notice.tone === 'warn'} role="status"><i aria-hidden="true"></i>{textOf(notice.text, $locale)}</p>
  {/if}
  <div class="pb-bar">
    <span class="pb-sum"><b>{pipe.summary.open}</b> {nl ? 'open' : en ? 'open' : 'en curso'}</span>
    <span class="pb-sum pb-sum--live" class:off={!pipe.summary.live}><i aria-hidden="true"></i><b>{pipe.summary.live}</b> {nl ? 'nu in behandeling' : en ? 'being worked now' : 'trabajando ahora'}</span>
    {#if pipe.summary.checks}<span class="pb-sum pb-sum--chk"><i aria-hidden="true"></i><b>{pipe.summary.checks}</b> {nl ? 'in checks' : en ? 'in checks' : 'en chequeos'}</span>{/if}
    <span class="pb-sum pb-sum--stuck" class:off={!pipe.summary.stuck}><i aria-hidden="true"></i><b>{pipe.summary.stuck}</b> {nl ? 'wachten op iemand' : en ? 'waiting on someone' : 'detenidos'}</span>
    {#if pipe.done.length}<span class="pb-sum pb-sum--done"><b>{pipe.summary.done}</b> {nl ? 'afgerond' : en ? 'finished' : 'terminados'}</span>{/if}
    {#if pipe.after.length}<span class="pb-sum pb-sum--done" title={pipe.after.map((l) => `${label(l.column)}: ${l.total}`).join(' · ')}><b>{pipe.summary.after}</b> {nl ? 'na oplevering' : en ? 'past done' : 'después de Done'}</span>{/if}
    <span class="pb-gap"></span>
    {#if !summary}
    <div class="pb-mode" role="tablist" aria-label={nl ? 'Bordweergave' : en ? 'Board view' : 'Vista del tablero'}>
      <button role="tab" aria-selected={mode === 'board'} class:on={mode === 'board'} on:click={() => setMode('board')}>{nl ? 'Bord' : en ? 'Board' : 'Tablero'}</button>
      <button role="tab" aria-selected={mode === 'track'} class:on={mode === 'track'} on:click={() => setMode('track')}>{nl ? '3D-baan' : en ? '3D track' : 'Pista 3D'}</button>
    </div>
    {/if}
  </div>

  {#if summary}
    <!-- Where the work is: what waits on someone first, then the stages with work in them. -->
    <ul class="pb-stages">
      {#each [...pipe.stuck, ...pipe.flow].filter((l) => l.total > 0) as lane (lane.column)}
        <li>
          <div class="pb-stage" class:pb-stage--stuck={lane.phase === 'stuck'} style="--tone:{laneTone(lane)}" title={label(lane.column)}>
            <span class="pb-dot" class:pb-dot--live={lane.live > 0} aria-hidden="true"></span>
            <span class="pb-stage-n">{label(lane.column)}</span>
            {#if lane.live}<span class="pb-stage-live">{lane.live} ▸</span>{/if}
            <b>{lane.total}</b>
          </div>
        </li>
      {/each}
    </ul>
  {:else if mode === 'track' && Track}
    <svelte:component this={Track} {pipe} {en} {nl} toneOf={laneTone} titleOf={cardOf} on:open={openKey} on:fail={() => (mode = 'board')} />
  {:else if mode === 'track'}
    <!-- The track's code is still arriving: no flash of the flat board before it. -->
    <div class="pb-loading" role="status">{nl ? '3D-baan laden…' : en ? 'Loading the 3D track…' : 'Cargando la pista 3D…'}</div>
  {:else}
    <div class="pb-lanes" style="grid-template-columns:{track}">
      {#each items as it (it.kind === 'sep' ? `sep:${it.id}` : it.lane.column)}
        {#if it.kind === 'sep'}
          <div class="pb-sep" class:pb-sep--done={it.id !== 'stuck'} aria-hidden="true">
            <span>{it.id === 'stuck' ? (nl ? 'Wachtend' : en ? 'Waiting' : 'Detenidos') : it.id === 'after' ? (nl ? 'Daarna' : en ? 'Afterwards' : 'Después') : (nl ? 'Afgerond' : en ? 'Finished' : 'Terminados')}</span>
          </div>
        {:else if it.lane.total === 0}
          <div class="pb-mark" class:pb-mark--stuck={it.lane.phase === 'stuck'} style="--tone:{laneTone(it.lane)}" title="{label(it.lane.column)}: 0">
            <i aria-hidden="true"></i><span>{label(it.lane.column)}</span><b>0</b>
          </div>
        {:else if folded(it.lane)}
          <button class="pb-mark pb-mark--full" style="--tone:{laneTone(it.lane)}" on:click={() => (doneOpen = true)}
                  title="{label(it.lane.column)}: {it.lane.rows.map((r) => r.key).join(', ')}">
            <i aria-hidden="true"></i><span>{label(it.lane.column)}</span><b>{it.lane.total}</b>
          </button>
        {:else}
          {@const lane = it.lane}
          {@const dense = lane.rows.length > 8}
          <section class="pb-col" class:pb-col--stuck={lane.phase === 'stuck'} class:pb-col--done={finished(lane)} aria-label={label(lane.column)} style="--tone:{laneTone(lane)}">
            <header>
              <span class="pb-dot" class:pb-dot--live={lane.live > 0} aria-hidden="true"></span>
              <span class="pb-name" title={label(lane.column)}>{label(lane.column)}</span>
              {#if rework.get(lane.column)}<span class="pb-rework" title={nl ? `${rework.get(lane.column)} kwamen hier terug vanuit een latere fase` : en ? `${rework.get(lane.column)} came back here from a later stage` : `${rework.get(lane.column)} volvieron acá desde una etapa posterior`}>↩{rework.get(lane.column)}</span>{/if}
              {#if finished(lane)}<button class="pb-fold" on:click={() => (doneOpen = false)} title={nl ? 'Inklappen' : en ? 'Fold' : 'Plegar'} aria-label={nl ? 'Inklappen' : en ? 'Fold' : 'Plegar'}>‹</button>{/if}
              <span class="pb-count" class:pb-count--live={lane.live > 0} title={lane.live ? `${lane.live} ${nl ? 'nu in behandeling' : en ? 'being worked now' : 'trabajando ahora'}` : ''}>{lane.total}</span>
            </header>
            <div class="pb-list">
              {#each lane.rows as r, i (String(r.key ?? i))}
                {@const c = cardOf(r)}
                <div class="pb-card" class:pb-card--live={!!c.agent} class:pb-card--chk={!!c.checks} role="button" tabindex="0" title={c.full}
                     on:click={() => open(r)} on:keydown={(e) => e.key === 'Enter' && open(r)}>
                  <div class="pb-k">
                    {#if c.key}<span class="pb-key">{c.key}</span>{/if}
                    {#if view.card?.badges?.length}
                      {#each view.card.badges as b, bi (bi)}{@const bd = badge(b, r[b], c.key)}{#if bd}<span class="pb-tag" class:pb-prio={bd.prio} class:pb-late={bd.late} title="{humanize(b)}: {r[b]}">{bd.text}</span>{/if}{/each}
                    {/if}
                    {#if view.card?.links?.length}
                      <span class="pb-l">{#each view.card.links as l, li (li)}{@const href = safeHref(renderText(l.href, r))}{#if href}<a {href} target="_blank" rel="noopener noreferrer" on:click|stopPropagation>{textOf(l.label, $locale)}</a>{/if}{/each}</span>
                    {/if}
                  </div>
                  <div class="pb-t" class:pb-t--one={dense}>{c.text}</div>
                  {#if c.agent}
                    <div class="pb-who pb-who--live" title={nl ? 'Werkt er nu aan' : en ? 'Working on it now' : 'Lo está trabajando ahora'}><i aria-hidden="true"></i>{c.agent}</div>
                  {:else if c.checks}
                    <div class="pb-who pb-who--chk" title={nl ? 'Checks draaien op de host' : en ? 'Checks running on the host' : 'Chequeos corriendo en el host'}><i aria-hidden="true"></i>{c.checks}</div>
                  {:else if c.sub && !dense}
                    <div class="pb-s">{c.sub}</div>
                  {/if}
                </div>
              {/each}
              {#if lane.total > lane.rows.length}
                <div class="pb-more">+{lane.total - lane.rows.length} {nl ? 'meer' : en ? 'more' : 'más'}</div>
              {/if}
            </div>
          </section>
        {/if}
      {/each}
    </div>
  {/if}
</div>

<style>
  .pb { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  /* What the whole pipeline holds, in one line. */
  .pb-stages { list-style: none; margin: 8px 0 0; padding: 0; flex: 1; min-height: 0; overflow: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px; align-content: start; }
  .pb-stage { width: 100%; display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 10px; border-radius: 8px;
    background: color-mix(in srgb, var(--tone) 9%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--tone) 35%, var(--border));
    color: var(--text-1); font: 600 12px 'Manrope', sans-serif; }
  .pb--sum { height: 100%; min-height: 0; }
  .pb-stage--stuck { background: color-mix(in srgb, var(--tone) 16%, var(--surface-1)); }
  .pb-stage-n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: capitalize; }
  .pb-stage-live { color: #34D399; font-size: 11px; }
  .pb-stage b { font: 700 14px 'JetBrains Mono', monospace; color: var(--tone); }
  .pb-notice { display: flex; align-items: center; gap: 10px; margin: 0; padding: 9px 14px; border-radius: 12px; font: 600 13.5px/1.45 'Manrope', sans-serif;
    color: var(--text-1); background: linear-gradient(160deg, color-mix(in srgb, #60A5FA 12%, var(--surface-1)), var(--surface-1) 70%); border: 1px solid color-mix(in srgb, #60A5FA 35%, var(--border)); }
  .pb-notice i { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #60A5FA; box-shadow: 0 0 10px #60A5FA; }
  .pb-notice--warn { background: linear-gradient(160deg, color-mix(in srgb, #FBBF24 14%, var(--surface-1)), var(--surface-1) 70%); border-color: color-mix(in srgb, #FBBF24 45%, var(--border)); }
  .pb-notice--warn i { background: #FBBF24; box-shadow: 0 0 10px #FBBF24; }
  .pb-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font: 600 11.5px 'Manrope', sans-serif; color: var(--text-2); }
  .pb-sum { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 10px; border-radius: 999px; background: var(--surface-1); border: 1px solid var(--border); white-space: nowrap; }
  .pb-sum b { font-weight: 800; color: var(--text-1); }
  .pb-sum i { width: 7px; height: 7px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); }
  .pb-sum--live { --c: #34D399; border-color: color-mix(in srgb, #34D399 40%, var(--border)); }
  .pb-sum--live i { animation: pb-pulse 1.4s ease-in-out infinite; }
  .pb-sum--chk { --c: #A78BFA; }
  .pb-sum--stuck { --c: #F43F5E; border-color: color-mix(in srgb, #F43F5E 40%, var(--border)); }
  .pb-sum--done { color: var(--text-3); }
  .pb-sum.off { opacity: .55; border-color: var(--border); }
  .pb-sum.off i { animation: none; box-shadow: none; }
  .pb-gap { flex: 1; }
  .pb-mode { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: color-mix(in srgb, var(--surface-1) 70%, #000); border: 1px solid var(--border); }
  .pb-mode button { height: 22px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent; cursor: pointer; font: 700 11px 'Manrope', sans-serif; color: var(--text-3, var(--text-2)); }
  .pb-mode button.on { color: #1a1406; background: linear-gradient(180deg, #FCD34D, #F59E0B); box-shadow: 0 0 10px -2px rgba(251, 191, 36, .6); }
  .pb-mode button:focus-visible { outline: 2px solid #FBBF24; outline-offset: 1px; }

  /* Every lane fits the width: no horizontal scroll, each lane scrolls its own cards. */
  .pb-loading { display: grid; place-items: center; height: clamp(340px, 68vh, 940px); border-radius: 14px; color: var(--text-3); font-size: 12.5px; background: var(--surface-1, transparent); }
  .pb-lanes { display: grid; gap: 6px; height: clamp(300px, 64vh, 900px); min-width: 0; padding: 1px; }
  .pb-col {
    position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; border-radius: 11px; container-type: inline-size;
    background: linear-gradient(170deg, color-mix(in srgb, var(--tone) 15%, var(--surface-1)), var(--surface-1) 55%);
    border: 1px solid color-mix(in srgb, var(--tone) 34%, var(--border));
  }
  .pb-col--stuck { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--tone) 9%, var(--surface-1)) 0 10px, var(--surface-1) 10px 20px); border-color: color-mix(in srgb, var(--tone) 55%, var(--border)); }
  .pb-col--done { opacity: .78; }
  .pb-col header { display: flex; align-items: flex-start; gap: 5px; padding: 8px 7px 6px; font: 800 10px/1.15 'Manrope', sans-serif; text-transform: uppercase; letter-spacing: .05em; color: var(--tone); }
  .pb-col header .pb-dot { margin-top: 3px; }
  .pb-fold { flex: none; border: 0; background: transparent; color: var(--text-3); cursor: pointer; font: 800 13px/1 'Manrope', sans-serif; padding: 0 2px; }
  /* The flow runs left to right: a chevron in the gap after each lane of it. */
  .pb-col:not(.pb-col--stuck):not(.pb-col--done) header::after { content: '›'; position: absolute; right: -6px; top: 5px; font: 800 13px 'Manrope', sans-serif; color: color-mix(in srgb, var(--tone) 70%, transparent); z-index: 1; }
  .pb-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
  .pb-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--tone); box-shadow: 0 0 8px var(--tone); }
  .pb-dot--live { animation: pb-pulse 1.4s ease-in-out infinite; }
  .pb-count {
    flex: none; font: 800 10px 'Manrope', sans-serif; padding: 0 7px; border-radius: 999px; line-height: 16px;
    color: color-mix(in srgb, var(--tone) 70%, white); background: color-mix(in srgb, var(--tone) 18%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 45%, transparent);
  }
  .pb-rework { flex: none; font: 800 9.5px 'Manrope', sans-serif; line-height: 16px; padding: 0 5px; border-radius: 999px; color: #fed7aa;
    background: color-mix(in srgb, #FB923C 18%, transparent); border: 1px solid color-mix(in srgb, #FB923C 50%, transparent); }
  .pb-count--live { color: #d1fae5; background: color-mix(in srgb, #34D399 22%, transparent); border-color: color-mix(in srgb, #34D399 60%, transparent); box-shadow: 0 0 8px -2px #34D399; }
  .pb-dot--live { background: #34D399; --tone: #34D399; }
  .pb-list { display: flex; flex-direction: column; gap: 5px; padding: 0 6px 6px; overflow-y: auto; min-height: 0; scrollbar-width: thin; }
  .pb-more { padding: 4px; font-size: 10.5px; color: var(--text-3); text-align: center; }

  /* An empty stage: a thin marker in its place, so the order reads without a column of nothing. */
  .pb-mark {
    display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 9px 0; min-height: 0; border-radius: 10px;
    border: 1px dashed color-mix(in srgb, var(--tone) 30%, transparent); background: color-mix(in srgb, var(--tone) 4%, transparent);
    font: 800 9.5px 'Manrope', sans-serif; letter-spacing: .07em; text-transform: uppercase; color: color-mix(in srgb, var(--tone) 60%, var(--text-3));
  }
  .pb-mark i { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--tone); opacity: .45; }
  .pb-mark span { writing-mode: vertical-rl; transform: rotate(180deg); white-space: nowrap; overflow: hidden; min-height: 0; flex: 1; }
  .pb-mark b { font-weight: 800; opacity: .7; }
  .pb-mark--stuck { border-style: solid; opacity: .7; }
  .pb-mark--full { cursor: pointer; border-style: solid; background: color-mix(in srgb, var(--tone) 10%, transparent); }
  .pb-mark--full i { opacity: 1; box-shadow: 0 0 6px var(--tone); }
  .pb-mark--full b { opacity: 1; color: color-mix(in srgb, var(--tone) 75%, white); }
  .pb-mark--full:hover { background: color-mix(in srgb, var(--tone) 18%, transparent); }
  .pb-mark--full:focus-visible { outline: 2px solid var(--tone); outline-offset: 1px; }
  /* Where the pipeline ends and work that waits on someone begins. */
  .pb-sep { display: flex; justify-content: center; position: relative; }
  .pb-sep::before { content: ''; position: absolute; top: 4px; bottom: 4px; left: 1px; width: 1px; background: linear-gradient(180deg, transparent, color-mix(in srgb, #F43F5E 55%, transparent), transparent); }
  .pb-sep--done::before { background: linear-gradient(180deg, transparent, var(--border), transparent); }
  .pb-sep span { position: relative; writing-mode: vertical-rl; transform: rotate(180deg); padding: 6px 0 6px 3px; font: 800 9px 'Manrope', sans-serif; letter-spacing: .1em; text-transform: uppercase; color: #fb7185; align-self: center; }
  .pb-sep--done span { color: var(--text-3); }

  .pb-card {
    display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border-radius: 8px; cursor: pointer; min-width: 0;
    background: linear-gradient(160deg, color-mix(in srgb, var(--tone) 10%, var(--surface-2)), var(--surface-1) 80%);
    border: 1px solid color-mix(in srgb, var(--tone) 24%, var(--border));
    transition: border-color .15s, box-shadow .15s, transform .15s ease-out;
  }
  .pb-card:hover, .pb-card:focus-visible { outline: none; transform: translateY(-1px); border-color: color-mix(in srgb, var(--tone) 65%, var(--border)); box-shadow: 0 10px 20px -14px var(--tone); }
  .pb-card--live { border-color: color-mix(in srgb, #34D399 60%, var(--border)); box-shadow: 0 0 0 1px color-mix(in srgb, #34D399 25%, transparent), 0 0 16px -6px #34D399; }
  .pb-card--chk { border-color: color-mix(in srgb, #A78BFA 50%, var(--border)); }
  .pb-k { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; }
  .pb-key { flex: 0 0 auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis; font: 800 10.5px 'JetBrains Mono', ui-monospace, monospace; color: color-mix(in srgb, var(--tone) 65%, white); margin-right: 2px; white-space: nowrap; }
  .pb-tag {
    flex: none; font: 800 8.5px 'Manrope', sans-serif; text-transform: uppercase; letter-spacing: .04em; padding: 0 5px; line-height: 14px; border-radius: 999px; white-space: nowrap;
    color: color-mix(in srgb, var(--tone) 70%, white); background: color-mix(in srgb, var(--tone) 14%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 35%, transparent);
  }
  .pb-tag.pb-prio { color: #fde68a; background: color-mix(in srgb, #FBBF24 14%, transparent); border-color: color-mix(in srgb, #FBBF24 40%, transparent); }
  .pb-tag.pb-late { color: #fecdd3; background: color-mix(in srgb, #F43F5E 22%, transparent); border-color: color-mix(in srgb, #F43F5E 55%, transparent); }
  .pb-l { display: inline-flex; gap: 3px; margin-left: auto; }
  .pb-l a { font: 700 9.5px 'Manrope', sans-serif; color: #22D3EE; text-decoration: none; padding: 0 5px; line-height: 14px; border-radius: 999px; border: 1px solid color-mix(in srgb, #22D3EE 35%, transparent); }
  .pb-l a:hover { background: color-mix(in srgb, #22D3EE 18%, transparent); }
  .pb-t { font: 600 11px/1.35 'Manrope', sans-serif; color: var(--text-1); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .pb-t--one { -webkit-line-clamp: 1; line-clamp: 1; }
  .pb-s { font: 600 10px 'Manrope', sans-serif; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pb-who { display: inline-flex; align-self: flex-start; align-items: center; gap: 5px; max-width: 100%; padding: 0 7px; line-height: 16px; border-radius: 999px; font: 700 10px 'Manrope', sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pb-who i { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .pb-who--live { color: #d1fae5; background: color-mix(in srgb, #34D399 16%, transparent); border: 1px solid color-mix(in srgb, #34D399 45%, transparent); }
  .pb-who--live i { background: #34D399; box-shadow: 0 0 8px #34D399; animation: pb-pulse 1.4s ease-in-out infinite; }
  .pb-who--chk { color: #ede9fe; background: color-mix(in srgb, #A78BFA 14%, transparent); border: 1px dashed color-mix(in srgb, #A78BFA 50%, transparent); }
  .pb-who--chk i { border: 1.5px solid #A78BFA; border-top-color: transparent; animation: pb-spin 1.1s linear infinite; }
  /* A narrow lane (many stages with cards): the key, the title and who works it; badges and links wait for the detail. */
  @container (max-width: 150px) {
    .pb-col header { padding: 7px 6px 5px; gap: 4px; letter-spacing: .02em; font-size: 9.5px; }
    .pb-col header .pb-dot:not(.pb-dot--live) { display: none; }
    .pb-list { padding: 0 4px 4px; }
    .pb-card { padding: 5px 6px; }
    .pb-l, .pb-s, .pb-tag:not(.pb-prio) { display: none; }
  }
  @keyframes pb-pulse {
    0%, 100% { box-shadow: 0 0 6px var(--tone, #34D399); transform: scale(1); }
    50% { box-shadow: 0 0 12px var(--tone, #34D399), 0 0 0 3px color-mix(in srgb, var(--tone, #34D399) 22%, transparent); transform: scale(1.15); }
  }
  @keyframes pb-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .pb-dot--live, .pb-sum--live i, .pb-who--live i, .pb-who--chk i { animation: none; }
    .pb-card { transition: none; }
    .pb-card:hover, .pb-card:focus-visible { transform: none; }
  }
</style>
