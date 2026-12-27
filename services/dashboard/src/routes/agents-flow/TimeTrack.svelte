<script lang="ts">
  /**
   * The time machine's track on a real time axis (lib/time-track.ts):
   *   · an overview strip — the whole story as a density histogram, stacked by
   *     kind, with the visible range as a window: drag across it to pick a
   *     range, click to move the window there;
   *   · four lanes (world, LifeKernl learns, runs, actions) over a date axis, where
   *     moments too close to tell apart fold into a pill with their count (a
   *     click zooms into it). Wheel zooms around the pointer, dragging pans.
   *   · important moments (an action on a stale belief or on late
   *     information) carry a red or amber flag; the current one a cursor.
   */
  import { createEventDispatcher } from 'svelte';
  import {
    LANES, bins, marks, axisTicks, msOf, isImportant,
    type Lane, type TrackTick,
  } from '$lib/time-track.js';

  export let ticks: TrackTick[] = [];
  export let idx = 0;
  /** Which moments are shown (filters); hidden ones are skipped but stay in the story. */
  export let ok: (t: TrackTick) => boolean = () => true;
  /** The whole story's span. */
  export let full: [number, number] = [0, 1];
  /** The visible span (bound). */
  export let view: [number, number] = [0, 1];
  export let laneLabel: (l: Lane) => string = (l) => l;
  /** Lanes drawn, top to bottom (the ones with moments); all four by default. */
  export let shown: Lane[] = [...LANES];
  export let fmt: (iso: string) => string = (s) => s;

  const dispatch = createEventDispatcher<{ go: { i: number } }>();

  const COLOR: Record<Lane, string> = { world: '#ffb020', learned: '#3dd68c', run: '#4fb3ff', action: '#c69cff' };
  const LANE_H = 15, AXIS_H = 15, LABEL_W = 70, OV_H = 26;

  let width = 0;
  $: plotW = Math.max(1, width - LABEL_W);
  $: [vf, vt] = view;
  $: pxPerMs = plotW / Math.max(1, vt - vf);
  $: xv = (ms: number) => LABEL_W + (ms - vf) * pxPerMs;
  $: xo = (ms: number) => ((ms - full[0]) / Math.max(1, full[1] - full[0])) * width;

  // Overview histogram over the whole story.
  $: ovBins = width ? bins(ticks, full[0], full[1], Math.max(20, Math.floor(width / 5)), ok) : [];
  $: ovMax = Math.max(1, ...ovBins.map((b) => b.total));
  $: lanesMarks = width ? marks(ticks, vf, vt, pxPerMs, 9, ok) : [];
  $: axis = width ? axisTicks(vf, vt, Math.max(3, Math.floor(plotW / 110))) : [];
  $: cur = ticks[idx] ? msOf(ticks[idx].at) : null;
  $: importantInView = ticks
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => isImportant(t) && ok(t) && msOf(t.at) >= vf && msOf(t.at) <= vt);
  $: rows = shown.length ? shown : [...LANES];
  $: laneY = (l: Lane) => OV_H + 8 + Math.max(0, rows.indexOf(l)) * LANE_H + LANE_H / 2;
  $: totalH = OV_H + 8 + rows.length * LANE_H + AXIS_H;

  function clampView(f: number, t: number): [number, number] {
    const minW = 60_000;
    let w = Math.max(minW, Math.min(full[1] - full[0], t - f));
    let a = Math.max(full[0], Math.min(full[1] - w, f));
    return [a, a + w];
  }
  export function zoom(factor: number, atMs = (vf + vt) / 2) {
    const w = (vt - vf) * factor;
    const r = (atMs - vf) / Math.max(1, vt - vf);
    view = clampView(atMs - w * r, atMs - w * r + w);
  }

  // ── Overview: drag to pick a range, click to move the window ──
  let ovDrag: { x0: number } | null = null;
  let ovSel: [number, number] | null = null;
  const msAtOv = (x: number) => full[0] + (x / Math.max(1, width)) * (full[1] - full[0]);
  function ovDown(e: PointerEvent) {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    ovDrag = { x0: e.offsetX };
    ovSel = null;
  }
  function ovMove(e: PointerEvent) {
    if (!ovDrag) return;
    if (Math.abs(e.offsetX - ovDrag.x0) > 4) ovSel = [Math.min(ovDrag.x0, e.offsetX), Math.max(ovDrag.x0, e.offsetX)];
  }
  function ovUp(e: PointerEvent) {
    if (!ovDrag) return;
    if (ovSel) view = clampView(msAtOv(ovSel[0]), msAtOv(ovSel[1]));
    else { const c = msAtOv(e.offsetX), w = vt - vf; view = clampView(c - w / 2, c + w / 2); }
    ovDrag = null; ovSel = null;
  }

  // ── Lanes: wheel zooms around the pointer, drag pans ──
  let pan: { x0: number; v: [number, number]; moved: boolean } | null = null;
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const x = e.offsetX - LABEL_W;
    zoom(e.deltaY > 0 ? 1.25 : 0.8, vf + x / pxPerMs);
  }
  function lanesDown(e: PointerEvent) {
    if ((e.target as Element).closest('[data-mark]')) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    pan = { x0: e.clientX, v: [vf, vt], moved: false };
  }
  function lanesMove(e: PointerEvent) {
    if (!pan) return;
    const dx = e.clientX - pan.x0;
    if (Math.abs(dx) > 3) pan.moved = true;
    const dms = dx / pxPerMs;
    view = clampView(pan.v[0] - dms, pan.v[1] - dms);
  }
  function lanesUp() { pan = null; }

  function openGroup(m: Extract<ReturnType<typeof marks>[number], { kind: 'group' }>) {
    const pad = Math.max(60_000, (m.to - m.from) * 0.25);
    view = clampView(m.from - pad, m.to + pad);
    dispatch('go', { i: m.first });
  }
  const groupTitle = (m: Extract<ReturnType<typeof marks>[number], { kind: 'group' }>) =>
    `${m.count} · ${fmt(ticks[m.first].at)} → ${fmt(ticks[m.last].at)}${m.agents.length ? `\n${m.agents.slice(0, 6).join(', ')}${m.agents.length > 6 ? '…' : ''}` : ''}`;
</script>

<div class="tt" bind:clientWidth={width}>
  {#if width}
    <svg {width} height={totalH} role="presentation">
      <!-- Overview: the whole story -->
      <g class="ov" on:pointerdown={ovDown} on:pointermove={ovMove} on:pointerup={ovUp} role="presentation">
        <rect x="0" y="0" {width} height={OV_H} class="ov-bg" />
        {#each ovBins as b, bi (bi)}
          {@const bw = Math.max(1, xo(b.to) - xo(b.from) - 1)}
          {#if b.total}
            {@const h = Math.max(2, (b.total / ovMax) * (OV_H - 4))}
            {#each LANES as l, li (l)}
              {#if b.counts[l]}
                {@const below = LANES.slice(0, li).reduce((s, k) => s + b.counts[k], 0)}
                <rect x={xo(b.from)} width={bw} y={OV_H - 2 - ((below + b.counts[l]) / b.total) * h} height={(b.counts[l] / b.total) * h} fill={COLOR[l]} opacity=".85" />
              {/if}
            {/each}
            {#if b.important}<rect x={xo(b.from)} width={bw} y="1" height="3" class="ov-imp" />{/if}
          {/if}
        {/each}
        <rect x={xo(vf)} y="0.5" width={Math.max(4, xo(vt) - xo(vf))} height={OV_H - 1} rx="3" class="ov-win" />
        {#if cur !== null}<line x1={xo(cur)} x2={xo(cur)} y1="0" y2={OV_H} class="ov-cur" />{/if}
        {#if ovSel}<rect x={ovSel[0]} y="0.5" width={ovSel[1] - ovSel[0]} height={OV_H - 1} class="ov-sel" />{/if}
      </g>

      <!-- Lanes over the visible span -->
      <g class="lanes" on:wheel={onWheel} on:pointerdown={lanesDown} on:pointermove={lanesMove} on:pointerup={lanesUp} role="presentation">
        <rect x={LABEL_W} y={OV_H + 4} width={plotW} height={rows.length * LANE_H + 8} class="lane-bg" />
        {#each rows as l (l)}
          <text x={LABEL_W - 8} y={laneY(l) + 3.5} class="lane-l" text-anchor="end" fill={COLOR[l]}>{laneLabel(l)}</text>
          <line x1={LABEL_W} x2={width} y1={laneY(l)} y2={laneY(l)} class="lane-line" />
        {/each}
        {#each axis as a (a.ms)}
          <line x1={xv(a.ms)} x2={xv(a.ms)} y1={OV_H + 4} y2={totalH - AXIS_H + 2} class="grid" />
          <text x={xv(a.ms)} y={totalH - 3} class="axis" text-anchor="middle">{a.label}</text>
        {/each}
        {#each importantInView as { t, i } (i)}
          <line x1={xv(msOf(t.at))} x2={xv(msOf(t.at))} y1={OV_H + 4} y2={totalH - AXIS_H} class="imp-line imp-{t.verdict}" />
        {/each}
        {#each lanesMarks as m (m.kind === 'dot' ? `d${m.i}` : `g${m.first}`)}
          {#if m.kind === 'dot'}
            {@const t = ticks[m.i]}
            <circle data-mark cx={xv(m.ms)} cy={laneY(m.lane)} r={m.i === idx ? 6 : 4.2} fill={COLOR[m.lane]}
              class="dot" class:on={m.i === idx} class:imp={isImportant(t)} class:wrong={t.verdict === 'wrong_belief'}
              on:click={() => dispatch('go', { i: m.i })} on:keydown={(e) => e.key === 'Enter' && dispatch('go', { i: m.i })} role="button" tabindex="-1">
              <title>{fmt(t.at)} — {t.label}{t.agent_name ? ` · ${t.agent_name}` : ''}{t.why ? `\n${t.why}` : ''}</title>
            </circle>
          {:else}
            {@const x1 = xv(m.from) - 5}
            {@const w = Math.max(22, xv(m.to) - xv(m.from) + 10)}
            {@const has = idx >= m.first && idx <= m.last}
            <g data-mark class="grp" class:on={has} on:click={() => openGroup(m)} on:keydown={(e) => e.key === 'Enter' && openGroup(m)} role="button" tabindex="-1">
              <title>{groupTitle(m)}</title>
              <rect x={x1} y={laneY(m.lane) - 6} width={w} height="12" rx="6" fill={COLOR[m.lane]} />
              {#if w >= 22}<text x={x1 + w / 2} y={laneY(m.lane) + 3.5} text-anchor="middle" class="grp-n">{m.count}</text>{/if}
            </g>
          {/if}
        {/each}
        {#if cur !== null && cur >= vf && cur <= vt}
          <line x1={xv(cur)} x2={xv(cur)} y1={OV_H + 2} y2={totalH - AXIS_H + 2} class="cursor" />
        {/if}
      </g>
    </svg>
  {/if}
</div>

<style>
  .tt{position:relative;width:100%;margin:8px 0 2px;user-select:none}
  svg{display:block;overflow:visible}
  .ov{cursor:crosshair}
  .ov-bg{fill:rgba(255,255,255,.04);stroke:rgba(255,255,255,.08)}
  .ov-imp{fill:#ff4d4d}
  .ov-win{fill:rgba(124,200,255,.10);stroke:#7cc8ff;stroke-width:1}
  .ov-sel{fill:rgba(124,200,255,.22);stroke:#7cc8ff;stroke-dasharray:3 3}
  .ov-cur{stroke:#fff;stroke-width:1.5}
  .lanes{cursor:grab}
  .lanes:active{cursor:grabbing}
  .lane-bg{fill:rgba(255,255,255,.02)}
  .lane-l{font:700 9.5px 'Manrope',sans-serif;letter-spacing:.04em;text-transform:uppercase}
  .lane-line{stroke:rgba(255,255,255,.08)}
  .grid{stroke:rgba(255,255,255,.06)}
  .axis{font:500 9.5px 'JetBrains Mono',monospace;fill:#8d9bb6}
  .dot{stroke:rgba(8,14,24,.95);stroke-width:1.5;cursor:pointer}
  .dot:hover{stroke:#fff}
  .dot.on{stroke:#fff;stroke-width:2}
  .dot.imp{stroke:#ffb020;stroke-width:2.5}
  .dot.imp.wrong{stroke:#ff4d4d}
  .imp-line{stroke-width:1.5;stroke-dasharray:2 3;opacity:.75}
  .imp-late_information{stroke:#ffb020}
  .imp-wrong_belief{stroke:#ff4d4d}
  .grp{cursor:zoom-in}
  .grp rect{opacity:.55;stroke:rgba(8,14,24,.9);stroke-width:1}
  .grp:hover rect{opacity:.85}
  .grp.on rect{opacity:.95;stroke:#fff;stroke-width:1.5}
  .grp-n{font:700 9px 'JetBrains Mono',monospace;fill:#0b1220;pointer-events:none}
  .cursor{stroke:#fff;stroke-width:1.5;opacity:.85}
</style>
