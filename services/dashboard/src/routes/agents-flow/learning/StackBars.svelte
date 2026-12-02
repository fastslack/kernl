<script lang="ts">
  /**
   * Stacked bars, one column per bucket (a week). Thin marks with a 2px gap
   * between segments, rounded at the top, anchored to the baseline; hovering a
   * column shows every part with its value. Drawn in real pixels (the width is
   * measured), so labels never stretch.
   */
  export let cols: Array<{ label: string; parts: Array<{ key: string; name: string; value: number; color: string }> }> = [];
  export let height = 96;
  export let ariaLabel = '';
  /** Value under the bar that names the column in the tooltip footer (e.g. "3 retired"). */
  export let note: (i: number) => string = () => '';

  let width = 0;
  let hover = -1;
  const PAD_B = 16, PAD_T = 6;

  $: max = Math.max(1, ...cols.map((c) => c.parts.reduce((s, p) => s + p.value, 0)));
  $: step = cols.length ? width / cols.length : 0;
  $: barW = Math.max(3, Math.min(22, step * 0.62));
  $: plotH = height - PAD_B - PAD_T;
  const y = (v: number) => (v / max) * plotH;
  // Label every k-th column so the axis never crowds.
  $: every = Math.max(1, Math.ceil(cols.length / Math.max(1, Math.floor(width / 44))));
  const short = (w: string) => { const d = new Date(w + 'T00:00:00Z'); return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
</script>

<div class="sb" bind:clientWidth={width} style="height:{height}px" role="img" aria-label={ariaLabel}>
  {#if width > 0}
    <svg {width} {height}>
      <line x1="0" x2={width} y1={height - PAD_B + 0.5} y2={height - PAD_B + 0.5} class="sb-base" />
      {#each cols as c, i (c.label)}
        {@const x = i * step + (step - barW) / 2}
        <g class="sb-col" class:on={hover === i}>
          <rect class="sb-hit" x={i * step} y="0" width={step} height={height} on:mouseenter={() => (hover = i)} on:mouseleave={() => (hover = -1)} role="presentation" />
          {#each c.parts.filter((p) => p.value > 0) as p, pi (p.key)}
            {@const below = c.parts.filter((q) => q.value > 0).slice(0, pi).reduce((s, q) => s + q.value, 0)}
            {@const h = Math.max(1, y(p.value) - (pi > 0 ? 2 : 0))}
            <rect x={x} y={height - PAD_B - y(below) - y(p.value)} width={barW} height={h} rx="2" fill={p.color} pointer-events="none" />
          {/each}
          {#if i % every === 0 || (i === cols.length - 1 && i % every >= every / 2)}
            <text x={i * step + step / 2} y={height - 3} class="sb-tick" text-anchor="middle">{short(c.label)}</text>
          {/if}
        </g>
      {/each}
    </svg>
    {#if hover >= 0 && cols[hover]}
      {@const c = cols[hover]}
      <div class="sb-tip" style="left:{Math.min(width - 150, Math.max(0, hover * step + step / 2 - 75))}px">
        <b>{short(c.label)}</b>
        {#each c.parts as p (p.key)}
          <span><i style="background:{p.color}"></i>{p.name}<em>{p.value}</em></span>
        {/each}
        {#if note(hover)}<small>{note(hover)}</small>{/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .sb{position:relative;width:100%}
  svg{display:block;overflow:visible}
  .sb-base{stroke:rgba(150,160,190,.25);stroke-width:1}
  .sb-hit{fill:transparent;cursor:default}
  .sb-col.on .sb-hit{fill:rgba(255,255,255,.04)}
  .sb-tick{font:500 9px 'JetBrains Mono',monospace;fill:#7d849e}
  .sb-tip{position:absolute;top:-6px;transform:translateY(-100%);width:150px;z-index:5;pointer-events:none;
    display:flex;flex-direction:column;gap:2px;padding:7px 9px;border-radius:8px;
    background:rgba(14,15,22,.96);border:1px solid rgba(150,160,190,.25);box-shadow:0 8px 24px rgba(0,0,0,.45);
    font:500 11px 'Manrope',sans-serif;color:#dfe3ee}
  .sb-tip b{font:700 10px 'JetBrains Mono',monospace;color:#fff;margin-bottom:2px}
  .sb-tip span{display:flex;align-items:center;gap:6px}
  .sb-tip i{width:8px;height:8px;border-radius:2px;flex:none}
  .sb-tip em{margin-left:auto;font:600 11px 'JetBrains Mono',monospace;font-style:normal;color:#fff;font-variant-numeric:tabular-nums}
  .sb-tip small{color:#9aa1b8;font-size:10px;margin-top:2px}
</style>
