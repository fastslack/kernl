<!-- src/lib/components/panels/PanelGraph.svelte -->
<script lang="ts">
  /**
   * A graph view: nodes and edges laid out by force (see $lib/panels/graph.ts for what the data says). Drag a node to
   * place it (double click lets it go), drag the background to pan, wheel to zoom; a click shows what the node says
   * and what it is tied to, and the view's `detail` opens it in full.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { locale } from '$lib/i18n/index.js';
  import { textOf } from '$lib/panels/template.js';
  import { readGraph, onlyDependencies, neighbours, shapeOf, rimSegment, type GraphData, type GNode } from '$lib/panels/graph.js';
  import { createSim, settle, tick, reheat, bounds, type Sim, type SimNode, type SimLink } from '$lib/panels/force.js';
  import { tone, hueOf, humanize, kindOf } from '$lib/panels/look.js';
  import type { PanelView } from '$lib/panels/types.js';
  import Icon from '$lib/components/ui/Icon.svelte';

  export let view: PanelView;
  export let data: unknown = null;
  const dispatch = createEventDispatcher<{ open: string }>();

  const HOLD = '#FBBF24';
  const EDGE = { arrow: '#A78BFA', dashed: '#22D3EE' };
  const uid = Math.random().toString(36).slice(2, 8);
  const DEFAULT_FIELDS = ['state', 'hold_reason', 'hold_until', 'waits_on', 'blocks', 'agent', 'waiting', 'prio', 'repo'];

  let only = false;
  let sel: string | null = null;
  let hov: string | null = null;
  let svgEl: SVGSVGElement;
  let sim: Sim = { nodes: [], links: [], alpha: 0, charge: 0, aspect: 1 };
  let shape = '';
  let vb = { x: -200, y: -200, w: 400, h: 400 };
  let userMoved = false;
  let raf = 0;

  $: en = $locale.startsWith('en');
  $: nl = $locale.startsWith('nl');
  $: full = readGraph(data);
  $: shown = only ? onlyDependencies(full) : full;
  $: rebuild(shown);
  $: byKey = new Map(shown.nodes.map((n) => [n.key, n]));
  $: at = new Map(sim.nodes.map((n) => [n.id, n]));
  $: lit = sel ? neighbours(shown, sel) : hov ? neighbours(shown, hov) : null;
  $: picked = sel ? full.nodes.find((n) => n.key === sel) ?? null : null;
  $: if (sel && !byKey.has(sel) && !full.nodes.some((n) => n.key === sel)) sel = null;
  // Labels keep a readable size on screen whatever the zoom: SVG units per screen pixel, held to a sane range.
  let stageW = 800;
  $: scale = Math.max(0.55, Math.min(2.4, vb.w / (stageW || 1)));
  // The side card opening or the window resizing changes the stage: frame the graph again unless the operator moved it.
  $: if (stageW && !userMoved && sim.nodes.length && typeof requestAnimationFrame !== "undefined") requestAnimationFrame(fit);
  /** Few enough nodes that every one can carry its name. */
  $: few = shown.nodes.length <= 40;
  $: deps = full.edges.filter((e) => e.style !== 'line').length;
  $: groupCounts = countGroups(full);

  function countGroups(g: GraphData) {
    const m = new Map<string, number>();
    for (const n of g.nodes) m.set(n.group, (m.get(n.group) ?? 0) + 1);
    const known = g.groups.filter((x) => m.has(x.id)).map((x) => ({ id: x.id, label: textOf(x.label, $locale), n: m.get(x.id) ?? 0 }));
    const rest = [...m.keys()].filter((k) => !g.groups.some((x) => x.id === k)).map((k) => ({ id: k, label: k ? humanize(k) : '—', n: m.get(k) ?? 0 }));
    return [...known, ...rest];
  }
  const colorOf = (group: string): string => {
    const g = full.groups.find((x) => x.id === group);
    return g ? tone(g.tone) : group ? tone(group) : hueOf('none');
  };
  const radius = (n: GNode) => (n.big ? 15 : 7);

  function rebuild(g: GraphData) {
    const s = shapeOf(g);
    if (s === shape) return;
    shape = s;
    const prev = new Map(sim.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    const pinned = new Map(sim.nodes.filter((n) => n.fx != null).map((n) => [n.id, n]));
    const links: SimLink[] = g.edges.map((e) => ({
      source: e.from, target: e.to,
      length: e.style === 'line' ? 36 : e.style === 'arrow' ? 64 : 150,
      strength: e.style === 'line' ? 0.9 : e.style === 'arrow' ? 0.5 : 0.12,
    }));
    const next = createSim(g.nodes.map((n) => ({ id: n.key, r: radius(n) })), links, prev.size ? prev : undefined);
    for (const n of next.nodes) { const p = pinned.get(n.id); if (p) { n.fx = p.fx; n.fy = p.fy; } }
    next.aspect = svgEl?.clientWidth && svgEl.clientHeight ? svgEl.clientWidth / svgEl.clientHeight : 1.8;
    // Many nodes came or went (the filter): let the rest find their places again, from where they were.
    if (prev.size && Math.abs(next.nodes.length - prev.size) > Math.max(4, prev.size / 4)) reheat(next, 0.8);
    if (!prev.size) settle(next, 320);
    sim = next;
    if (!userMoved) fit();
    run();
  }

  function fit() {
    const b = bounds(sim.nodes, 46);
    // Keep the box's shape to the element's, so the graph is centred rather than stretched.
    const w = svgEl?.clientWidth || 800;
    const h = svgEl?.clientHeight || 480;
    const k = Math.max(b.w / w, b.h / h);
    vb = { x: b.x + b.w / 2 - (w * k) / 2, y: b.y + b.h / 2 - (h * k) / 2, w: w * k, h: h * k };
  }
  function refit() { userMoved = false; fit(); }

  function run() {
    if (raf || typeof requestAnimationFrame === 'undefined') return;
    const step = () => {
      let moving = false;
      for (let i = 0; i < 2; i++) moving = tick(sim) || moving;
      sim = sim;
      if (!userMoved && !drag) fit();
      raf = moving || drag ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
  }
  onDestroy(() => { if (raf) cancelAnimationFrame(raf); });

  // Pointer: a node drags, the background pans; a press that barely moves is a click.
  let drag: { id: string; x0: number; y0: number; moved: boolean } | null = null;
  let pan: { x0: number; y0: number; vx: number; vy: number; moved: boolean } | null = null;
  function toSvg(e: PointerEvent | WheelEvent) {
    const m = svgEl.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }
  function nodeDown(e: PointerEvent, id: string) {
    e.stopPropagation();
    svgEl.setPointerCapture(e.pointerId);
    drag = { id, x0: e.clientX, y0: e.clientY, moved: false };
  }
  function bgDown(e: PointerEvent) {
    svgEl.setPointerCapture(e.pointerId);
    pan = { x0: e.clientX, y0: e.clientY, vx: vb.x, vy: vb.y, moved: false };
  }
  function move(e: PointerEvent) {
    if (drag) {
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
      drag.moved = true;
      const n = at.get(drag.id);
      if (!n) return;
      const p = toSvg(e);
      n.fx = p.x; n.fy = p.y; n.x = p.x; n.y = p.y;
      userMoved = true;
      reheat(sim, 0.25);
      run();
      sim = sim;
    } else if (pan) {
      const k = vb.w / (svgEl.clientWidth || 1);
      if (!pan.moved && Math.hypot(e.clientX - pan.x0, e.clientY - pan.y0) < 4) return;
      pan.moved = true;
      userMoved = true;
      vb = { ...vb, x: pan.vx - (e.clientX - pan.x0) * k, y: pan.vy - (e.clientY - pan.y0) * k };
    }
  }
  function up() {
    if (drag && !drag.moved) sel = sel === drag.id ? null : drag.id;
    if (pan && !pan.moved) sel = null;
    drag = null;
    pan = null;
  }
  function release(id: string) {
    const n = at.get(id);
    if (!n) return;
    n.fx = null; n.fy = null;
    reheat(sim, 0.3);
    run();
  }
  function wheel(e: WheelEvent) {
    e.preventDefault();
    const p = toSvg(e);
    const f = Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.0015)));
    const w = Math.max(120, Math.min(8000, vb.w * f));
    const k = w / vb.w;
    userMoved = true;
    vb = { x: p.x - (p.x - vb.x) * k, y: p.y - (p.y - vb.y) * k, w, h: vb.h * k };
  }
  function key(e: KeyboardEvent, id: string) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sel = sel === id ? null : id; }
    if (e.key === 'Escape') sel = null;
  }

  // What the clicked node shows: the view's fields, else the usual ones; lists of keys are chips that jump.
  const present = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
  $: fieldKeys = view.fields?.length ? view.fields.map((f) => f.key) : DEFAULT_FIELDS;
  $: labelOf = (k: string) => {
    const f = view.fields?.find((x) => x.key === k);
    return (f?.label ? textOf(f.label, $locale) : '') || (nl ? FIELD_NL[k] : !en && FIELD_ES[k]) || humanize(k);
  };
  const FIELD_ES: Record<string, string> = {
    state: 'Estado', hold_reason: 'Retenido por', hold_until: 'Retenido hasta', waits_on: 'Espera a', blocks: 'Lo esperan',
    agent: 'Agente', waiting: 'En este estado hace', prio: 'Prioridad', repo: 'Repo', parent: 'Issue',
  };
  const FIELD_NL: Record<string, string> = {
    state: 'Status', hold_reason: 'Reden van vasthouden', hold_until: 'Vastgehouden tot', waits_on: 'Wacht op', blocks: 'Wachten hierop',
    agent: 'Agent', waiting: 'Tijd in deze status', prio: 'Prioriteit', repo: 'Repo', parent: 'Issue',
  };
  $: rows = picked ? fieldKeys.filter((k) => present(picked?.row[k])).map((k) => {
    const v = picked?.row[k];
    const list = Array.isArray(v) ? v.map(String) : null;
    const text = list ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return { k, label: labelOf(k), list, text, url: !list && kindOf(k, v) === 'url', status: !list && /state|status|estado/i.test(k) };
  }) : [];
  $: pickedUrl = picked && typeof picked.row.url === 'string' && /^https?:\/\//.test(picked.row.url) ? picked.row.url : '';
  const short = (s: string, n = 34) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
</script>

<div class="pg">
  <div class="pg-bar">
    <div class="pg-legend">
      {#each groupCounts as g (g.id)}
        <span class="pg-chip" style="--c:{colorOf(g.id)}"><i></i>{g.label}<b>{g.n}</b></span>
      {/each}
      <span class="pg-sep"></span>
      <span class="pg-key"><svg width="22" height="8" aria-hidden="true"><line x1="1" y1="4" x2="21" y2="4" stroke="var(--text-3)" stroke-width="1.2" /></svg>{nl ? 'onderdeel' : en ? 'part' : 'parte'}</span>
      <span class="pg-key"><svg width="22" height="8" aria-hidden="true"><line x1="1" y1="4" x2="16" y2="4" stroke={EDGE.arrow} stroke-width="1.6" /><path d="M15 1 L21 4 L15 7 Z" fill={EDGE.arrow} /></svg>{nl ? 'hangt af van' : en ? 'depends on' : 'depende de'}</span>
      <span class="pg-key"><svg width="22" height="8" aria-hidden="true"><line x1="1" y1="4" x2="16" y2="4" stroke={EDGE.dashed} stroke-width="1.6" stroke-dasharray="4 3" /><path d="M15 1 L21 4 L15 7 Z" fill={EDGE.dashed} /></svg>{nl ? 'wacht op' : en ? 'waits on' : 'espera a'}</span>
      <span class="pg-key"><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" fill="none" stroke={HOLD} stroke-width="1.6" /></svg>{nl ? 'vastgehouden' : en ? 'held' : 'retenido'}</span>
    </div>
    <div class="pg-tools">
      <label class="pg-toggle" class:on={only}>
        <input type="checkbox" bind:checked={only} />
        <span>{nl ? 'Alleen met afhankelijkheden' : en ? 'Only with dependencies' : 'Solo con dependencias'}</span><b>{deps}</b>
      </label>
      <button class="pg-btn" on:click={refit} title={nl ? 'Passend maken' : en ? 'Fit to view' : 'Encuadrar'}><Icon name="fit" size={13} />{nl ? 'Passend' : en ? 'Fit' : 'Encuadrar'}</button>
    </div>
  </div>

  <div class="pg-main" class:has-side={!!picked}>
    <div class="pg-stage" bind:clientWidth={stageW}>
      {#if !shown.nodes.length}
        <div class="pg-empty"><Icon name="branch" size={22} /><span>{only ? (nl ? 'Niets wacht op iets.' : en ? 'Nothing waits on anything.' : 'Nada espera a nada.') : (nl ? 'Nog geen knooppunten.' : en ? 'No nodes yet.' : 'Todavía no hay nodos.')}</span></div>
      {/if}
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <svg bind:this={svgEl} class="pg-svg" class:grabbing={!!pan?.moved || !!drag?.moved}
        viewBox="{vb.x} {vb.y} {vb.w} {vb.h}" role="img" aria-label={textOf(view.title, $locale)}
        on:pointerdown={bgDown} on:pointermove={move} on:pointerup={up} on:pointercancel={up} on:wheel={wheel}>
        <defs>
          <marker id="pg-a-{uid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill={EDGE.arrow} /></marker>
          <marker id="pg-d-{uid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill={EDGE.dashed} /></marker>
          <filter id="pg-glow-{uid}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3" /></filter>
        </defs>
        <g class="pg-edges">
          {#each shown.edges as e (e.from + '>' + e.to + e.style)}
            {#if at.get(e.from) && at.get(e.to)}
              {@const s = rimSegment(at.get(e.from) ?? { x: 0, y: 0, r: 0 }, at.get(e.to) ?? { x: 0, y: 0, r: 0 }, e.style === 'line' ? 1 : 3)}
              <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2}
                class="pg-e pg-e-{e.style}" class:dim={lit && !(lit.has(e.from) && lit.has(e.to))}
                stroke={e.style === 'arrow' ? EDGE.arrow : e.style === 'dashed' ? EDGE.dashed : 'var(--text-3)'}
                marker-end={e.style === 'arrow' ? `url(#pg-a-${uid})` : e.style === 'dashed' ? `url(#pg-d-${uid})` : null} />
            {/if}
          {/each}
        </g>
        <g class="pg-nodes">
          {#each shown.nodes as n (n.key)}
            {@const p = at.get(n.key)}
            {#if p}
              <!-- svelte-ignore a11y-no-static-element-interactions -->
              <g class="pg-n" class:dim={lit && !lit.has(n.key)} class:sel={sel === n.key} style="--c:{colorOf(n.group)}"
                transform="translate({p.x} {p.y})" tabindex="0" role="button" aria-label={n.label}
                on:pointerdown={(e) => nodeDown(e, n.key)} on:dblclick={() => release(n.key)}
                on:pointerenter={() => (hov = n.key)} on:pointerleave={() => (hov = null)} on:keydown={(e) => key(e, n.key)}>
                {#if sel === n.key}<circle r={p.r + 9} class="pg-halo" filter="url(#pg-glow-{uid})" />{/if}
                {#if n.ring}<circle r={p.r + 4.5} class="pg-ring" stroke={HOLD} />{/if}
                <circle r={p.r} class="pg-dot" />
                {#if p.fx != null}<circle r="2.2" class="pg-pin" />{/if}
                {#if n.big || few || sel === n.key || hov === n.key || (lit && lit.has(n.key) && (sel || hov))}
                  <text y={p.r + (n.ring ? 6 : 3) + 10 * scale} class="pg-label" class:big={n.big} style="font-size:{(n.big ? 11 : 9.5) * scale}px;stroke-width:{3 * scale}px">{n.big ? short(n.label, 34) : only ? short(n.key, 30) : short(n.label, 20)}</text>
                {/if}
                <title>{n.label}{n.title ? ` — ${n.title}` : ''}</title>
              </g>
            {/if}
          {/each}
        </g>
      </svg>
      <p class="pg-hint">{nl ? 'Sleep een knooppunt om het te plaatsen · dubbelklik laat het los · wiel om te zoomen' : en ? 'Drag a node to place it · double click lets it go · wheel to zoom' : 'Arrastrá un nodo para ubicarlo · doble click lo suelta · rueda para hacer zoom'}</p>
    </div>

    {#if picked}
      <aside class="pg-side" style="--c:{colorOf(picked.group)}">
        <header>
          <span class="pg-side-dot" class:ring={picked.ring}></span>
          <strong>{picked.key}</strong>
          <button class="pg-x" on:click={() => (sel = null)} aria-label={nl ? 'Sluiten' : en ? 'Close' : 'Cerrar'}><Icon name="x" size={13} /></button>
        </header>
        {#if picked.title}<p class="pg-title">{picked.title}</p>{/if}
        <div class="pg-tags">
          {#if picked.group}<span class="pg-tag" style="--t:{colorOf(picked.group)}">{groupCounts.find((g) => g.id === picked?.group)?.label ?? picked.group}</span>{/if}
          {#if picked.ring}<span class="pg-tag" style="--t:{HOLD}">{nl ? 'Vastgehouden' : en ? 'Held' : 'Retenido'}</span>{/if}
          {#if picked.big}<span class="pg-tag muted">issue</span>{:else}<span class="pg-tag muted">{nl ? 'onderdeel' : en ? 'part' : 'parte'}</span>{/if}
        </div>
        <dl>
          {#each rows as r (r.k)}
            <dt>{r.label}</dt>
            <dd>
              {#if r.list}
                <span class="pg-links">
                  {#each r.list as k (k)}
                    {#if full.nodes.some((x) => x.key === k)}
                      <button class="pg-jump" style="--t:{colorOf(full.nodes.find((x) => x.key === k)?.group ?? '')}" on:click={() => { if (only && !byKey.has(k)) only = false; sel = k; }}>{k}</button>
                    {:else}<span class="pg-jump off">{k}</span>{/if}
                  {/each}
                </span>
              {:else if r.url}<a href={r.text} target="_blank" rel="noopener noreferrer">{r.text}</a>
              {:else if r.status}<span class="pg-tag" style="--t:{tone(r.text)}">{r.text}</span>
              {:else}{r.text}{/if}
            </dd>
          {/each}
        </dl>
        <div class="pg-acts">
          {#if view.detail}<button class="pg-btn primary" on:click={() => picked && dispatch('open', picked.key)}><Icon name="eye" size={13} />{nl ? 'Details openen' : en ? 'Open detail' : 'Ver detalle'}</button>{/if}
          {#if pickedUrl}<a class="pg-btn" href={pickedUrl} target="_blank" rel="noopener noreferrer"><Icon name="globe" size={13} />{nl ? 'Issue openen' : en ? 'Open issue' : 'Abrir issue'}</a>{/if}
        </div>
      </aside>
    {/if}
  </div>
</div>

<style>
  .pg { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
  .pg-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .pg-legend, .pg-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .pg-chip { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px; border-radius: 999px; font: 600 11.5px 'Manrope', sans-serif; color: var(--text-2);
    background: color-mix(in srgb, var(--c) 10%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--c) 30%, var(--border)); }
  .pg-chip i { width: 8px; height: 8px; border-radius: 50%; background: var(--c); box-shadow: 0 0 6px var(--c); }
  .pg-chip b { font-weight: 800; color: var(--text-1); }
  .pg-sep { width: 1px; height: 16px; background: var(--border); margin: 0 2px; }
  .pg-key { display: inline-flex; align-items: center; gap: 5px; font: 500 11px 'Manrope', sans-serif; color: var(--text-3); }
  .pg-toggle { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 8px; cursor: pointer; user-select: none;
    font: 600 11.5px 'Manrope', sans-serif; color: var(--text-2); background: var(--surface-1); border: 1px solid var(--border); }
  .pg-toggle input { accent-color: #A78BFA; margin: 0; }
  .pg-toggle b { font-weight: 800; color: #A78BFA; }
  .pg-toggle.on { color: var(--text-1); border-color: color-mix(in srgb, #A78BFA 55%, var(--border)); background: color-mix(in srgb, #A78BFA 12%, var(--surface-1)); }
  .pg-btn { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 10px; border-radius: 8px; cursor: pointer; text-decoration: none;
    font: 600 11.5px 'Manrope', sans-serif; color: var(--text-2); background: var(--surface-1); border: 1px solid var(--border); }
  .pg-btn:hover { color: var(--text-1); border-color: var(--text-3); }
  .pg-btn.primary { color: var(--text-1); border-color: color-mix(in srgb, var(--c, #22D3EE) 55%, var(--border)); background: color-mix(in srgb, var(--c, #22D3EE) 16%, var(--surface-1)); }

  .pg-main { display: grid; grid-template-columns: 1fr; gap: 10px; min-height: 0; }
  .pg-main.has-side { grid-template-columns: minmax(0, 1fr) 300px; }
  @media (max-width: 900px) { .pg-main.has-side { grid-template-columns: 1fr; } }
  .pg-stage { position: relative; min-width: 0; border-radius: 12px; border: 1px solid var(--border); overflow: hidden;
    background: radial-gradient(circle at 50% 40%, color-mix(in srgb, #A78BFA 6%, var(--surface-1)), var(--surface-1) 70%); }
  .pg-svg { display: block; width: 100%; height: 62vh; min-height: 380px; cursor: grab; touch-action: none; user-select: none; }
  .pg-svg.grabbing { cursor: grabbing; }
  .pg-hint { position: absolute; left: 12px; bottom: 8px; margin: 0; font: 500 10.5px 'Manrope', sans-serif; color: var(--text-3); pointer-events: none; }
  .pg-empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
    color: var(--text-3); font: 500 12.5px 'Manrope', sans-serif; pointer-events: none; }

  .pg-e { stroke-linecap: round; transition: opacity .15s; }
  .pg-e-line { stroke-width: 1.3; opacity: .7; stroke: color-mix(in srgb, var(--text-2) 70%, transparent); }
  .pg-e-arrow { stroke-width: 1.7; opacity: .95; }
  .pg-e-dashed { stroke-width: 1.7; stroke-dasharray: 6 4; opacity: .95; }
  .pg-e.dim { opacity: .08; }
  .pg-n { cursor: pointer; outline: none; transition: opacity .15s; }
  .pg-n.dim { opacity: .18; }
  .pg-dot { fill: color-mix(in srgb, var(--c) 78%, #0b0f19); stroke: var(--c); stroke-width: 1.6; }
  .pg-n:hover .pg-dot, .pg-n:focus-visible .pg-dot { stroke-width: 2.6; }
  .pg-n.sel .pg-dot { stroke: #fff; stroke-width: 2.2; }
  .pg-halo { fill: var(--c); opacity: .45; }
  .pg-ring { fill: none; stroke-width: 2.2; }
  .pg-pin { fill: #fff; opacity: .9; }
  .pg-label { text-anchor: middle; font: 600 9.5px 'JetBrains Mono', ui-monospace, monospace; fill: var(--text-2); paint-order: stroke; stroke: var(--surface-1); stroke-width: 3px; pointer-events: none; }
  .pg-label.big { font-size: 11px; font-weight: 700; fill: var(--text-1); }

  .pg-side { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; border-radius: 12px; min-width: 0; max-height: 62vh; overflow: auto;
    background: linear-gradient(170deg, color-mix(in srgb, var(--c) 12%, var(--surface-1)), var(--surface-1) 60%);
    border: 1px solid color-mix(in srgb, var(--c) 35%, var(--border)); }
  .pg-side header { display: flex; align-items: center; gap: 8px; }
  .pg-side header strong { flex: 1; min-width: 0; font: 700 13px 'JetBrains Mono', ui-monospace, monospace; color: var(--text-1); overflow-wrap: anywhere; }
  .pg-side-dot { flex: none; width: 12px; height: 12px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); }
  .pg-side-dot.ring { outline: 2px solid #FBBF24; outline-offset: 2px; }
  .pg-x { display: inline-flex; padding: 4px; border: 0; border-radius: 6px; background: transparent; color: var(--text-3); cursor: pointer; }
  .pg-x:hover { color: var(--text-1); background: var(--surface-2); }
  .pg-title { margin: 0; font: 600 12.5px/1.45 'Manrope', sans-serif; color: var(--text-1); }
  .pg-tags { display: flex; flex-wrap: wrap; gap: 5px; }
  .pg-tag { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; font: 700 10.5px 'Manrope', sans-serif;
    color: var(--t, var(--text-2)); background: color-mix(in srgb, var(--t, #94A3B8) 14%, transparent); border: 1px solid color-mix(in srgb, var(--t, #94A3B8) 40%, transparent); }
  .pg-tag.muted { --t: #94A3B8; }
  .pg-side dl { margin: 0; display: grid; grid-template-columns: 1fr; gap: 3px; }
  .pg-side dt { margin-top: 6px; font: 700 10px 'Manrope', sans-serif; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
  .pg-side dd { margin: 0; font: 500 12px/1.45 'Manrope', sans-serif; color: var(--text-1); overflow-wrap: anywhere; }
  .pg-side dd a { color: #60A5FA; }
  .pg-links { display: flex; flex-wrap: wrap; gap: 4px; }
  .pg-jump { min-height: 22px; padding: 2px 8px; text-align: left; overflow-wrap: anywhere; border-radius: 6px; cursor: pointer; font: 600 11px 'JetBrains Mono', ui-monospace, monospace;
    color: var(--text-1); background: color-mix(in srgb, var(--t, #94A3B8) 14%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--t, #94A3B8) 45%, var(--border)); }
  .pg-jump:hover { background: color-mix(in srgb, var(--t, #94A3B8) 26%, var(--surface-1)); }
  .pg-jump.off { cursor: default; opacity: .6; display: inline-flex; align-items: center; }
  .pg-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
  @media (prefers-reduced-motion: reduce) { .pg-e, .pg-n { transition: none; } }
</style>
