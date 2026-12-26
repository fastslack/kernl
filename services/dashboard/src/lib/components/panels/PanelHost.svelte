<!-- src/lib/components/panels/PanelHost.svelte -->
<script lang="ts">
  /**
   * An office's declared panels: one tab per view, plus Activity. Data comes
   * only from the panel gateway; nothing here talks to agents directly.
   */
  import { onDestroy, tick } from 'svelte';
  import { locale } from '$lib/i18n/index.js';
  import { fetchPanel, pollSource, fetchAudit } from '$lib/panels/client.js';
  import { textOf } from '$lib/panels/template.js';
  import { toRows, joinRows } from '$lib/panels/rows.js';
  import { tabViews, firstView, isEmptySource, pipelineView, workAreas, areaOf } from '$lib/panels/views.js';
  import { pickBoardMode } from '$lib/panels/board-mode.js';
  import type { PanelSpec, PanelView, Text } from '$lib/panels/types.js';
  import PanelTable from './PanelTable.svelte';
  import PanelBoard from './PanelBoard.svelte';
  import PanelDetail from './PanelDetail.svelte';
  import PanelForm from './PanelForm.svelte';
  import PanelTimeline from './PanelTimeline.svelte';
  import PanelKpis from './PanelKpis.svelte';
  import PanelGraph from './PanelGraph.svelte';
  import { CYCLE } from '$lib/panels/look.js';

  export let flowId: string;
  export let startInTrack = false;
  export let initialView: string | null = null;
  /** Where it is mounted: 'work' shows the office's work areas; 'today' shows the one view `only` names. */
  export let place: 'work' | 'today' | 'settings' = 'work';
  /** Show just this view, with no tabs (Today's slots). */
  export let only: string | null = null;
  /** A small preview: a board opens on its 3D track, nothing else changes. */
  export let compact = false;
  /** The panel's own actions log as a last tab (the office modal shows it in Settings instead). */
  export let showLog = true;

  let spec: PanelSpec | null = null;
  let active = '';
  let rows: Array<Record<string, unknown>> = [];
  /** What the source sent, as is: a graph reads nodes and edges, not rows. */
  let raw: unknown = null;
  /** A board's real total per column, when its source caps the cards it sends. */
  let counts: Record<string, number> | null = null;
  let notice: { tone: 'info' | 'warn'; text: Text } | null = null;
  let error = '';
  let stop: (() => void) | null = null;
  let stops: Array<() => void> = [];
  let detailKey: string | null = null;
  let audit: Awaited<ReturnType<typeof fetchAudit>> = [];

  $: tabs = spec ? tabViews(spec) : [];
  $: areas = spec ? workAreas(spec) : [];
  $: activeArea = spec && active ? areaOf(spec, active) : null;
  /** An area opens on the view of it last shown. */
  let lastInArea: Record<string, string> = {};
  $: if (activeArea && active) lastInArea[activeArea] = active;
  function selectArea(id: string) {
    const area = areas.find((a) => a.id === id);
    if (!area) return;
    select(lastInArea[id] && area.views.some((v) => v.id === lastInArea[id]) ? lastInArea[id] : area.views[0].id);
  }
  $: view = (spec?.views ?? []).find((v) => v.id === active) ?? null;
  $: detailView = view?.detail ? spec?.views.find((v) => v.id === view?.detail) ?? null : null;

  async function load(id: string) {
    // Another office: nothing of the previous one may keep polling or show.
    stopAll();
    spec = null;
    active = '';
    rows = [];
    error = '';
    const loaded = (await fetchPanel(id))?.spec ?? null;
    if (id !== flowId) return; // the operator moved on while this loaded
    spec = loaded;
    const first = spec ? (only && spec.views.some((v) => v.id === only) ? only : (wantFlow && pipelineView(spec)) || firstView(spec, initialView)) : null;
    wantFlow = false;
    if (first) select(first);
  }

  /** Asked to show the flow before the spec arrived: the load opens it. */
  let wantFlow = false;
  let board: PanelBoard | undefined;
  /**
   * A shortcut to the office's flow drawn as the 3D track: its board, out of any card it had open, as the track
   * (kept as the operator's pick, like the toggle).
   */
  export async function showFlow() {
    pickBoardMode('track');
    if (!spec) { wantFlow = true; return; }
    const id = pipelineView(spec);
    if (!id) return;
    if (active !== id) select(id);
    detailKey = null;
    await tick();
    await board?.setMode('track');
  }
  $: if (flowId) void load(flowId);

  /** Open one of the office's views (Today's "open in Work"). */
  export async function openView(id: string) {
    if (!spec) { initialView = id; return; }
    if (!spec.views.some((v) => v.id === id)) return;
    if (active !== id) select(id);
    detailKey = null;
  }

  function select(id: string) {
    active = id;
    detailKey = null;
    error = '';
    rows = [];
    raw = null;
    counts = null;
    notice = null;
    stopAll();
    const v = spec?.views.find((x) => x.id === id);
    if (id === '__activity') { void fetchAudit(flowId).then((a) => (audit = a)); return; }
    if (!v?.data) return;
    const [source, select] = splitRef(v.data);
    let base: Array<Record<string, unknown>> = [];
    const extra: Record<string, Array<Record<string, unknown>>> = {};
    const recompute = () => {
      let out = base;
      for (const [src, field] of Object.entries(v.join ?? {})) out = joinRows(out, extra[src] ?? [], field);
      rows = out;
    };
    stops.push(pollSource(flowId, source, { select }, (d) => { raw = d; base = toRows(d); error = ''; recompute(); }, (m) => (error = m)));
    for (const src of Object.keys(v.join ?? {})) {
      stops.push(pollSource(flowId, src, { select: '$' }, (d) => { extra[src] = toRows(d); recompute(); }, () => {}));
    }
    if (v.notice) {
      const [nSource, nSelect] = splitRef(v.notice);
      stops.push(pollSource(flowId, nSource, { select: nSelect }, (d) => {
        const n = d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : null;
        notice = n && n.text ? { tone: n.tone === 'warn' ? 'warn' : 'info', text: n.text as Text } : null;
      }, () => {}));
    }
    if (v.counts) {
      const [cSource, cSelect] = splitRef(v.counts);
      stops.push(pollSource(flowId, cSource, { select: cSelect }, (d) => {
        counts = d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, number>) : null;
      }, () => {}));
    }
  }

  function splitRef(ref: string): [string, string] {
    const i = ref.indexOf(':');
    return [ref.slice(0, i), ref.slice(i + 1)];
  }
  function stopAll() { for (const s of stops) s(); stops = []; stop?.(); stop = null; }
  onDestroy(stopAll);
</script>

{#if spec}
  <div class="ph" class:only class:compact data-place={place}>
    {#if !only}
    <div class="ph-tabs" role="tablist">
      {#each areas as a, i (a.id)}
        {#if activeArea === a.id && a.views.length > 1}
          <!-- The open area shows its ways of seeing the same work right here, one row instead of a second bar;
               its own name would only repeat its first view's, so it is the group's label, not a tab. -->
          <span class="ph-group" role="group" aria-label={textOf(a.title, $locale)} style="--hue:{CYCLE[i % CYCLE.length]}">
            {#each a.views as v, j (v.id)}
              <button role="tab" type="button" aria-selected={active === v.id} class:on={active === v.id} style="--hue:{CYCLE[(i + j) % CYCLE.length]}" on:click={() => select(v.id)}>
                {#if j === 0}<i aria-hidden="true"></i>{/if}{textOf(v.title, $locale)}
              </button>
            {/each}
          </span>
        {:else}
          <button role="tab" aria-selected={activeArea === a.id} class:on={activeArea === a.id} style="--hue:{CYCLE[i % CYCLE.length]}" title={a.views.length > 1 ? a.views.map((v) => textOf(v.title, $locale)).join(' · ') : undefined} on:click={() => selectArea(a.id)}>
            <i aria-hidden="true"></i>{textOf(a.title, $locale)}{#if a.views.length > 1}<em class="ph-n">{a.views.length}</em>{/if}
          </button>
        {/if}
      {/each}
      {#if showLog}
      <button role="tab" class="ph-log" aria-selected={active === '__activity'} class:on={active === '__activity'} style="--hue:#94A3B8" on:click={() => select('__activity')}>
        <!-- The log of the panel's own actions; "Activity" is a name offices give their own views. -->
        <i aria-hidden="true"></i>{$locale.startsWith('nl') ? 'Actielog' : $locale.startsWith('en') ? 'Action log' : 'Registro de acciones'}
      </button>
      {/if}
    </div>
    {/if}
    {#if error}<p class="ph-err" role="alert">{error}</p>{/if}
    <div class="ph-view">
    {#if active === '__activity'}
      <PanelTimeline items={audit.map((a) => ({ at: a.at, text: `${a.ok ? '✓' : '✗'} ${a.action} — ${a.result}` }))} />
    {:else if view}
      {#if detailKey && detailView}
        {#key detailView.id}<PanelDetail {flowId} view={detailView} spec={spec} rowKey={detailKey} siblings={view.component === 'table' || view.component === 'board' ? rows.map((r) => String(r.key ?? '')) : []}
          on:back={() => (detailKey = null)} on:open={(e) => (detailKey = e.detail)} />{/key}
      {:else if view.empty && isEmptySource(view, raw)}
        <div class="ph-empty">
          <p>{textOf(view.empty.text, $locale)}</p>
          {#if view.empty.link}<a href={view.empty.link.href}>{textOf(view.empty.link.label, $locale)} →</a>{/if}
        </div>
      {:else if view.component === 'kpis'}
        <PanelKpis {rows} />
      {:else if view.component === 'table'}
        <PanelTable {view} {rows} {flowId} actions={spec?.actions ?? {}} on:open={(e) => (detailKey = e.detail)} />
      {:else if view.component === 'board'}
        <PanelBoard bind:this={board} {startInTrack} summary={compact} {view} {rows} {counts} {notice} on:open={(e) => (detailKey = e.detail)} />
      {:else if view.component === 'timeline'}
        {#key view.id}<PanelTimeline {view} {rows} on:open={(e) => (detailKey = e.detail)} />{/key}
      {:else if view.component === 'graph'}
        {#key view.id}<PanelGraph {view} data={raw} on:open={(e) => (detailKey = e.detail)} />{/key}
      {:else if view.component === 'detail'}
        <PanelDetail {flowId} {view} {spec} rowKey={null} />
      {:else if view.component === 'form' && view.action && spec.actions?.[view.action]}
        {#key `${flowId}:${view.action}`}<PanelForm {flowId} actionId={view.action} action={spec.actions[view.action]} />{/key}
        {#each view.actions ?? [] as a (a)}
          {#if spec.actions?.[a]}
            <div class="ph-extra">{#key `${flowId}:${a}`}<PanelForm {flowId} actionId={a} action={spec.actions[a]} />{/key}</div>
          {/if}
        {/each}
      {/if}
    {/if}
    </div>
  </div>
{/if}

<style>
  .ph { display: flex; flex-direction: column; gap: 10px; min-height: 0; height: 100%; }
  /* The view fills what is left and scrolls on its own: the office modal never scrolls as a page. */
  .ph-view { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; }
  .ph-view > :global(*) { flex: none; }
  .ph-view > :global(.pb), .ph-view > :global(.pg), .ph-view > :global([data-fill]) { flex: 1; min-height: 0; }
  .ph.only { gap: 0; }
  /* The open area: its views as one raised group inside the track, framed in the area's hue. */
  .ph-group {
    flex: none; display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 8px;
    background: color-mix(in srgb, var(--hue) 9%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--hue) 38%, transparent);
  }
  .ph-tabs .ph-group button { height: 24px; padding: 0 9px; }
  .ph-n { font-style: normal; font-size: 10px; padding: 0 5px; border-radius: 6px; background: color-mix(in srgb, var(--hue) 22%, transparent); color: var(--text-1); }
  /* The views read as tabs, not tags: one segmented track, the active segment raised and underlined in its hue. */
  .ph-tabs {
    display: flex; align-self: flex-start; max-width: 100%; gap: 2px; padding: 3px; overflow-x: auto; scrollbar-width: none;
    border-radius: 10px; background: color-mix(in srgb, var(--surface-1) 70%, #000); border: 1px solid var(--border);
    box-shadow: inset 0 1px 2px rgba(0, 0, 0, .35);
  }
  .ph-tabs::-webkit-scrollbar { display: none; }
  .ph-tabs button {
    position: relative; flex: none; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px;
    border: 0; border-radius: 7px; cursor: pointer; white-space: nowrap; background: transparent;
    font: 600 12px 'Manrope', sans-serif; color: var(--text-3, var(--text-2));
    transition: color .15s, background .15s, box-shadow .15s;
  }
  .ph-tabs button i { width: 6px; height: 6px; border-radius: 50%; background: var(--hue); opacity: .45; transition: opacity .15s, box-shadow .15s; }
  .ph-tabs button:hover { color: var(--text-1); background: color-mix(in srgb, var(--hue) 8%, transparent); }
  .ph-tabs button:hover i { opacity: .8; }
  .ph-tabs button.on {
    color: var(--text-1);
    background: linear-gradient(180deg, color-mix(in srgb, var(--hue) 22%, var(--surface-2)), color-mix(in srgb, var(--hue) 10%, var(--surface-2)));
    box-shadow: 0 1px 0 rgba(255, 255, 255, .06) inset, 0 2px 8px -3px rgba(0, 0, 0, .6), inset 0 -2px 0 var(--hue);
  }
  .ph-tabs button.on i { opacity: 1; box-shadow: 0 0 6px var(--hue); }
  .ph-tabs button:focus-visible { outline: 2px solid var(--hue); outline-offset: -2px; }
  /* Activity is the panel's log, not one of its views: set apart by a rule. */
  .ph-tabs button.ph-log { margin-left: 5px; }
  .ph-tabs button.ph-log::before { content: ''; position: absolute; left: -4px; top: 6px; bottom: 6px; width: 1px; background: var(--border); }
  @media (prefers-reduced-motion: reduce) { .ph-tabs button { transition: none; } }
  .ph-extra { padding-top: 2px; }
  .ph-empty {
    display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 44px 24px; text-align: center;
    border: 1px solid color-mix(in srgb, #818CF8 35%, var(--border)); border-radius: 14px;
    background: radial-gradient(120% 140% at 50% 0%, rgba(129, 140, 248, .16), transparent 65%), var(--surface-1);
  }
  .ph-empty p { margin: 0; max-width: 56ch; font: 500 13.5px/1.5 'Manrope', sans-serif; color: var(--text-1); }
  .ph-empty a {
    padding: 8px 16px; border-radius: 9px; text-decoration: none; font: 700 12.5px 'Manrope', sans-serif; color: #fff;
    background: linear-gradient(135deg, #6366F1, #A855F7); box-shadow: 0 4px 18px -6px rgba(129, 140, 248, .8);
  }
  .ph-empty a:focus-visible { outline: 2px solid #C4B5FD; outline-offset: 2px; }
  .ph-err { margin: 0; padding: 6px 10px; border-radius: 6px; background: rgba(240, 71, 112, .12); color: #ff9fb5; font: 500 11.5px 'Manrope', sans-serif; }
</style>
