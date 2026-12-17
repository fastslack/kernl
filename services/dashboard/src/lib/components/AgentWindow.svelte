<script lang="ts">
  /*
    A small floating window with the 3D office, the camera on one agent (/agents-flow?embed=1&follow=<id>).
    The world loads only while the window is open and is gone when it closes. It can be dragged by its title bar.
  */
  import { createEventDispatcher, onMount } from 'svelte';
  import { t } from '$lib/i18n';
  import { elapsed, type ActiveRun } from '$lib/header-boxes.js';

  export let run: ActiveRun;
  /** The agent is no longer in the running list. */
  export let ended = false;
  export let now = Date.now();

  const dispatch = createEventDispatcher<{ close: void }>();
  let x = 0, y = 0, placed = false;
  onMount(() => { x = Math.max(12, window.innerWidth - 560 - 24); y = 76; placed = true; });

  let drag: { dx: number; dy: number } | null = null;
  function down(e: PointerEvent) {
    if ((e.target as HTMLElement).closest('button, a')) return;
    drag = { dx: e.clientX - x, dy: e.clientY - y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    x = Math.min(window.innerWidth - 120, Math.max(-400, e.clientX - drag.dx));
    y = Math.min(window.innerHeight - 40, Math.max(0, e.clientY - drag.dy));
  }
  $: src = `/agents-flow?embed=1&follow=${encodeURIComponent(run.agent_id)}`;
</script>

<svelte:window on:keydown={(e) => { if (e.key === 'Escape') dispatch('close'); }} />

{#if placed}
  <div class="win" style="left: {x}px; top: {y}px; --c: {run.color || '#22d3ee'}" role="dialog" aria-label={run.agent_name}>
    <div class="bar" on:pointerdown={down} on:pointermove={move} on:pointerup={() => (drag = null)} role="presentation">
      <span class="dot" class:off={ended} aria-hidden="true"></span>
      <b>{run.agent_name}</b>
      {#if run.office}<small>{run.office}</small>{/if}
      <button class="x" on:click={() => dispatch('close')} title={$t('work.win.close')} aria-label={$t('work.win.close')}>✕</button>
    </div>
    <div class="stage">
      {#key run.agent_id}<iframe title={run.agent_name} {src}></iframe>{/key}
      {#if ended}<div class="ended">{$t('work.win.gone')}</div>{/if}
    </div>
    <div class="foot">
      <span class="what" title={run.goal}>{run.focus || run.goal}</span>
      {#if !ended}<time>{elapsed(run.started_at, now)}</time>{/if}
      <a href="/agents-flow" on:click={() => dispatch('close')}>{$t('work.win.open')} →</a>
    </div>
  </div>
{/if}

<style>
  .win { position: fixed; z-index: 1200; width: 560px; max-width: calc(100vw - 24px); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column;
    background: var(--surface-1); border: 1px solid color-mix(in srgb, var(--c) 45%, var(--border));
    box-shadow: 0 30px 60px -20px rgba(0, 0, 0, .8), 0 0 0 1px rgba(255, 255, 255, .03), 0 0 40px -18px var(--c); }
  .bar { display: flex; align-items: center; gap: 8px; padding: 8px 10px 8px 12px; cursor: grab; user-select: none; touch-action: none;
    background: linear-gradient(90deg, color-mix(in srgb, var(--c) 22%, var(--surface-1)), var(--surface-1) 70%); border-bottom: 1px solid var(--border); }
  .bar:active { cursor: grabbing; }
  .bar b { font-size: 12.5px; color: var(--text-1); }
  .bar small { font-size: 11px; color: color-mix(in srgb, var(--c) 65%, var(--text-2)); }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); }
  .dot.off { background: var(--text-3); box-shadow: none; }
  .x { margin-left: auto; width: 24px; height: 24px; border-radius: 6px; border: 0; background: none; color: var(--text-2); cursor: pointer; font-size: 12px; }
  .x:hover { background: var(--surface-3); color: var(--text-1); }
  .stage { position: relative; height: 330px; background: #05070d; }
  iframe { width: 100%; height: 100%; border: 0; display: block; }
  .ended { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); padding: 6px 12px; border-radius: 999px; font-size: 11.5px; white-space: nowrap;
    color: var(--text-1); background: rgba(10, 12, 20, .85); border: 1px solid var(--border); }
  .foot { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-top: 1px solid var(--border); font-size: 11.5px; }
  .what { flex: 1; min-width: 0; font: 500 11px ui-monospace, 'JetBrains Mono', monospace; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  time { font-weight: 800; color: var(--text-1); font-variant-numeric: tabular-nums; }
  .foot a { color: color-mix(in srgb, var(--c) 70%, var(--text-1)); text-decoration: none; white-space: nowrap; }
  .foot a:hover { text-decoration: underline; }
</style>
