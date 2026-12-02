<script lang="ts">
  /**
   * One series as a 2px line over a soft area, on a fixed domain [min, max].
   * A null value breaks the line (no data that bucket). Hover puts a crosshair
   * on the nearest point with its value; an optional reference line (a floor,
   * a baseline) is drawn dashed with its label.
   */
  export let points: Array<{ label: string; value: number | null; sub?: string }> = [];
  export let min = 0;
  export let max = 1;
  export let color = '#9887ef';
  export let height = 96;
  export let fmt: (v: number) => string = (v) => String(v);
  export let ref: { value: number; label: string } | null = null;
  export let ariaLabel = '';
  /** Labels on the x axis: week keys (YYYY-MM-DD) read as dates; anything else as is. */
  export let dates = true;
  export let ticks: number[] = [];

  let width = 0;
  let hover = -1;
  const PAD_B = 16, PAD_T = 8, PAD_L = 30;
  const uid = Math.random().toString(36).slice(2, 8);

  $: plotW = Math.max(1, width - PAD_L - 4);
  $: plotH = height - PAD_B - PAD_T;
  $: x = (i: number) => PAD_L + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2);
  $: y = (v: number) => PAD_T + plotH - ((Math.min(max, Math.max(min, v)) - min) / (max - min || 1)) * plotH;
  // Runs of consecutive non-null points, each drawn as its own line + area.
  $: segments = (() => {
    const out: Array<Array<{ i: number; v: number }>> = [];
    let cur: Array<{ i: number; v: number }> = [];
    points.forEach((p, i) => {
      if (p.value == null) { if (cur.length) out.push(cur); cur = []; } else cur.push({ i, v: p.value });
    });
    if (cur.length) out.push(cur);
    return out;
  })();
  $: every = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(plotW / (short ? 84 : 52)))));
  const asDate = (s: string) => new Date(s.length === 10 ? s + 'T00:00:00Z' : s);
  // A series that spans a few days only gets the hour too, or every tick reads the same day.
  $: short = (() => {
    if (!dates || points.length < 2) return false;
    const a = asDate(points[0].label).getTime(), b = asDate(points[points.length - 1].label).getTime();
    return Number.isFinite(a) && Number.isFinite(b) && b - a < 4 * 86_400_000;
  })();
  $: lbl = (s: string) => {
    if (!dates) return s;
    const d = asDate(s);
    if (!Number.isFinite(d.getTime())) return s;
    return short
      ? `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${String(d.getHours()).padStart(2, '0')}h`
      : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  };
  function onMove(e: MouseEvent): void {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = e.clientX - r.left;
    if (points.length < 2) { hover = 0; return; }
    hover = Math.max(0, Math.min(points.length - 1, Math.round(((px - PAD_L) / plotW) * (points.length - 1))));
  }
</script>

<div class="la" bind:clientWidth={width} style="height:{height}px" role="img" aria-label={ariaLabel}>
  {#if width > 0}
    <svg {width} {height} on:mousemove={onMove} on:mouseleave={() => (hover = -1)} role="presentation">
      <defs>
        <linearGradient id="la-g-{uid}" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stop-color={color} stop-opacity=".28" />
          <stop offset="1" stop-color={color} stop-opacity="0" />
        </linearGradient>
      </defs>
      {#each ticks as tk (tk)}
        <line x1={PAD_L} x2={width - 4} y1={y(tk)} y2={y(tk)} class="la-grid" />
        <text x={PAD_L - 5} y={y(tk) + 3} class="la-ytick" text-anchor="end">{fmt(tk)}</text>
      {/each}
      {#if ref}
        <line x1={PAD_L} x2={width - 4} y1={y(ref.value)} y2={y(ref.value)} class="la-ref" />
        <text x={width - 6} y={y(ref.value) - 3} class="la-ref-t" text-anchor="end">{ref.label}</text>
      {/if}
      {#each segments as seg, si (si)}
        {#if seg.length > 1}
          <path d={`M${x(seg[0].i)},${PAD_T + plotH} ` + seg.map((p) => `L${x(p.i)},${y(p.v)}`).join(' ') + ` L${x(seg[seg.length - 1].i)},${PAD_T + plotH} Z`} fill="url(#la-g-{uid})" />
          <polyline points={seg.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        {:else}
          <circle cx={x(seg[0].i)} cy={y(seg[0].v)} r="3" fill={color} />
        {/if}
      {/each}
      {#each points as p, i (i)}
        {#if i % every === 0 || (i === points.length - 1 && i % every >= every / 2)}
          <text x={x(i)} y={height - 3} class="la-tick" text-anchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>{lbl(p.label)}</text>
        {/if}
      {/each}
      {#if hover >= 0 && points[hover]}
        <line x1={x(hover)} x2={x(hover)} y1={PAD_T} y2={PAD_T + plotH} class="la-cross" />
        {#if points[hover].value != null}
          <circle cx={x(hover)} cy={y(points[hover].value ?? 0)} r="4.5" fill={color} stroke="#0e0f16" stroke-width="2" />
        {/if}
      {/if}
    </svg>
    {#if hover >= 0 && points[hover]}
      {@const p = points[hover]}
      <div class="la-tip" style="left:{Math.min(width - 140, Math.max(0, x(hover) - 70))}px">
        <b>{lbl(p.label)}</b>
        <span>{p.value == null ? '—' : fmt(p.value)}</span>
        {#if p.sub}<small>{p.sub}</small>{/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .la{position:relative;width:100%}
  svg{display:block;overflow:visible}
  .la-grid{stroke:rgba(150,160,190,.12);stroke-width:1}
  .la-ytick{font:500 9px 'JetBrains Mono',monospace;fill:#7d849e}
  .la-tick{font:500 9px 'JetBrains Mono',monospace;fill:#7d849e}
  .la-ref{stroke:rgba(235,98,99,.6);stroke-dasharray:3 4;stroke-width:1}
  .la-ref-t{font:600 9px 'JetBrains Mono',monospace;fill:#eb8a8b}
  .la-cross{stroke:rgba(220,225,240,.35);stroke-width:1}
  .la-tip{position:absolute;top:-6px;transform:translateY(-100%);width:140px;z-index:5;pointer-events:none;
    display:flex;flex-direction:column;gap:1px;padding:6px 9px;border-radius:8px;
    background:rgba(14,15,22,.96);border:1px solid rgba(150,160,190,.25);box-shadow:0 8px 24px rgba(0,0,0,.45);
    font:500 11px 'Manrope',sans-serif;color:#dfe3ee}
  .la-tip b{font:700 10px 'JetBrains Mono',monospace;color:#fff}
  .la-tip span{font:700 14px 'JetBrains Mono',monospace;color:#fff;font-variant-numeric:tabular-nums}
  .la-tip small{color:#9aa1b8;font-size:10px}
</style>
