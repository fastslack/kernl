<!-- src/lib/components/panels/TrackSteps.svelte -->
<script lang="ts">
  /**
   * Where an action on a record stands (lib/panels/tracker): sent, the agent working, out of the list, finished.
   * Full, it is a stepper with the agent's live step under it; compact, one pill for a table row. Every state
   * moves (a spinner, a pulse, a running bar) until it is over, so a glance says whether anything is happening.
   */
  import { onDestroy } from 'svelte';
  import { locale } from '$lib/i18n/index.js';
  import { isOver, forget, type Track } from '$lib/panels/tracker.js';
  export let t: Track;
  export let compact = false;
  $: en = $locale.startsWith('en');
  $: nl = $locale.startsWith('nl');
  const L = (es: string, e: string, n: string) => (nl ? n : en ? e : es);
  $: agent = t.agent || L('El agente', 'The agent', 'De agent');
  type St = 'done' | 'now' | 'wait' | 'fail';
  $: steps = [
    { id: 'sent', label: t.stage === 'sending' ? L('Enviando', 'Sending', 'Versturen') : L('Enviada', 'Sent', 'Verstuurd'), st: (t.stage === 'sending' ? 'now' : t.stage === 'failed' && !t.runPrefix ? 'fail' : 'done') as St },
    { id: 'work', label: t.stage === 'working' ? L(`${agent} trabajando`, `${agent} working`, `${agent} bezig`) : L(`${agent}`, `${agent}`, `${agent}`), st: (t.stage === 'working' ? 'now' : t.stage === 'finished' ? 'done' : t.stage === 'failed' && t.runPrefix ? 'fail' : 'wait') as St },
    { id: 'left', label: t.left ? L('Fuera de la lista', 'Out of the list', 'Uit de lijst') : L('Sale de la lista', 'Leaves the list', 'Verlaat de lijst'), st: (t.left ? 'done' : t.stage === 'failed' ? 'wait' : t.stage === 'sending' ? 'wait' : 'now') as St },
    { id: 'end', label: L('Terminada', 'Finished', 'Klaar'), st: (t.stage === 'finished' && t.left ? 'done' : t.stage === 'failed' ? 'fail' : 'wait') as St },
  ];
  $: pill = t.stage === 'failed' ? { tone: 'fail', text: L('Falló', 'Failed', 'Mislukt') }
    : t.stage === 'sending' ? { tone: 'now', text: L('Enviando…', 'Sending…', 'Versturen…') }
    : t.stage === 'working' ? { tone: 'work', text: t.steps ? L(`${agent} · ${t.steps} ${t.steps === 1 ? 'paso' : 'pasos'}`, `${agent} · ${t.steps} ${t.steps === 1 ? 'step' : 'steps'}`, `${agent} · ${t.steps} ${t.steps === 1 ? 'stap' : 'stappen'}`) : L(`${agent} empezando`, `${agent} starting`, `${agent} begint`) }
    : !t.left ? { tone: 'leave', text: L('Hecha · sale de la lista', 'Done · leaving the list', 'Klaar · verlaat de lijst') }
    : { tone: 'done', text: L('Terminada', 'Finished', 'Klaar') };
  // The clock ticks every second: the elapsed time while it runs, how long ago once it is over.
  let now = Date.now();
  const tickT = setInterval(() => (now = Date.now()), 1000);
  onDestroy(() => clearInterval(tickT));
  $: s = Math.max(0, Math.round((now - t.at) / 1000));
  $: ago = s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
  $: secs = s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
</script>

{#if compact}
  <span class="tk-pill tk-{pill.tone}" role="status" title={t.result || pill.text}>
    {#if pill.tone === 'now'}<span class="tk-spin" aria-hidden="true"></span>
    {:else if pill.tone === 'work'}<span class="tk-dot" aria-hidden="true"></span>
    {:else if pill.tone === 'fail'}<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
    {:else}<svg class="tk-check" viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10" /></svg>{/if}
    <span class="tk-pill-t">{pill.text}</span>
    {#if !isOver(t)}<span class="tk-run" aria-hidden="true"></span>{/if}
  </span>
{:else}
  <section class="tk" class:over={isOver(t)} class:failed={t.stage === 'failed'} role="status" aria-live="polite">
    <header class="tk-h">
      <span class="tk-k">{t.label}</span>
      <span class="tk-time">{isOver(t) ? L(`hace ${ago}`, `${ago} ago`, `${ago} geleden`) : secs}</span>
      {#if isOver(t)}
        <button type="button" class="tk-x" on:click={() => forget(t.flowId, t.key)} aria-label={L('Ocultar', 'Hide', 'Verbergen')} title={L('Ocultar', 'Hide', 'Verbergen')}>
          <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      {/if}
    </header>
    <ol class="tk-steps">
      {#each steps as s, i (s.id)}
        <li class="tk-s tk-s--{s.st}">
          <i aria-hidden="true">
            {#if s.st === 'done'}<svg class="tk-check" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10" /></svg>
            {:else if s.st === 'fail'}<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
            {:else}<b>{i + 1}</b>{/if}
          </i>
          <span>{s.label}</span>
        </li>
      {/each}
    </ol>
    {#if t.stage === 'working'}
      <p class="tk-live"><span class="tk-dot" aria-hidden="true"></span>{#if t.focus}{t.focus}{:else}{L('Arrancando…', 'Starting…', 'Opstarten…')}{/if}{#if t.steps}<small>{L(`${t.steps} ${t.steps === 1 ? 'paso' : 'pasos'}`, `${t.steps} ${t.steps === 1 ? 'step' : 'steps'}`, `${t.steps} ${t.steps === 1 ? 'stap' : 'stappen'}`)}</small>{/if}</p>
    {:else if t.stage === 'failed'}
      <p class="tk-live tk-err">{t.result}</p>
    {/if}
  </section>
{/if}

<style>
  /* ---- full: a card with a stepper whose line fills as it goes */
  .tk {
    --c: #A78BFA;
    position: relative; overflow: hidden; display: flex; flex-direction: column; gap: 10px; padding: 12px 16px 13px; border-radius: 14px;
    background: linear-gradient(165deg, color-mix(in srgb, var(--c) 12%, var(--surface-1)), var(--surface-1) 60%);
    border: 1px solid color-mix(in srgb, var(--c) 35%, var(--border)); animation: tk-in .35s cubic-bezier(.2, .9, .3, 1.2);
  }
  .tk::after {
    content: ''; position: absolute; inset: 0 auto auto 0; height: 2px; width: 40%;
    background: linear-gradient(90deg, transparent, var(--c), transparent); animation: tk-sweep 1.6s ease-in-out infinite;
  }
  .tk.over { --c: #34D399; }
  .tk.over::after { display: none; }
  .tk.failed { --c: #F43F5E; }
  .tk-h { display: flex; align-items: center; gap: 10px; }
  .tk-k { font: 700 9.5px var(--font-body, 'Manrope'), sans-serif; text-transform: uppercase; letter-spacing: .16em; color: color-mix(in srgb, var(--c) 70%, white); }
  .tk-time { margin-left: auto; font: 500 11px var(--font-mono, monospace); color: var(--text-3, var(--text-2)); font-variant-numeric: tabular-nums; }
  .tk-x { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 6px; cursor: pointer; color: var(--text-3, var(--text-2)); background: transparent; border: 1px solid transparent; }
  .tk-x:hover { color: var(--text-1); border-color: var(--border); }
  .tk-x:focus-visible { outline: 2px solid var(--c); outline-offset: 1px; }
  .tk-steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .tk-s { position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; min-width: 0; }
  /* the line to the previous step, filled when this one is reached */
  .tk-s::before { content: ''; position: absolute; top: 10px; right: 50%; width: 100%; height: 2px; background: var(--border); z-index: 0; }
  .tk-s:first-child::before { display: none; }
  .tk-s--done::before, .tk-s--now::before { background: linear-gradient(90deg, #34D399, var(--c)); background-size: 200% 100%; animation: tk-fill .5s ease-out both; }
  .tk-s i {
    position: relative; z-index: 1; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%;
    font-style: normal; background: var(--surface-2); border: 2px solid var(--border); color: var(--text-3, var(--text-2)); transition: background .3s, border-color .3s;
  }
  .tk-s i b { font: 700 10px var(--font-mono, monospace); }
  .tk-s--done i { background: #34D399; border-color: color-mix(in srgb, #34D399 55%, white); color: #04121a; animation: tk-pop .4s cubic-bezier(.2, .9, .3, 1.6); }
  .tk-s--now i { border-color: var(--c); color: var(--c); background: color-mix(in srgb, var(--c) 18%, var(--surface-2)); animation: tk-ring 1.4s ease-in-out infinite; }
  .tk-s--fail i { background: #F43F5E; border-color: color-mix(in srgb, #F43F5E 55%, white); color: #fff; animation: tk-shake .45s ease-in-out; }
  .tk-s span { font: 600 12px/1.25 var(--font-body, 'Manrope'), sans-serif; color: var(--text-3, var(--text-2)); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 4px; }
  .tk-s--done span { color: var(--text-1); }
  .tk-s--now span { color: color-mix(in srgb, var(--c) 65%, white); font-weight: 700; }
  .tk-s--fail span { color: #ff9fb5; }
  .tk-check path { stroke-dasharray: 24; stroke-dashoffset: 24; animation: tk-draw .4s .1s ease-out forwards; }
  .tk-live { margin: 0; display: flex; align-items: center; gap: 8px; min-width: 0; padding: 7px 10px; border-radius: 9px; font: italic 400 14px/1.3 var(--font-serif, Georgia), serif; color: var(--text-1); background: color-mix(in srgb, var(--surface-1) 70%, #000); }
  .tk-live small { margin-left: auto; flex: none; font: 500 10.5px var(--font-mono, monospace); font-style: normal; color: var(--text-3, var(--text-2)); }
  .tk-err { font: 500 12px/1.45 var(--font-mono, monospace); font-style: normal; color: #ff9fb5; }

  /* ---- compact: one pill in a table row, with a bar that runs under it until it is over */
  .tk-pill {
    --c: #A78BFA;
    position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 6px; max-width: 100%; height: 24px; padding: 0 9px; border-radius: 999px;
    font: 700 11px var(--font-body, 'Manrope'), sans-serif; white-space: nowrap;
    color: color-mix(in srgb, var(--c) 68%, white); background: color-mix(in srgb, var(--c) 14%, transparent); border: 1px solid color-mix(in srgb, var(--c) 42%, transparent);
    animation: tk-in .3s ease-out;
  }
  .tk-pill-t { overflow: hidden; text-overflow: ellipsis; }
  .tk-now { --c: #22D3EE; }
  .tk-work { --c: #A78BFA; }
  .tk-leave { --c: #34D399; }
  .tk-done { --c: #34D399; opacity: .85; }
  .tk-fail { --c: #F43F5E; animation: tk-shake .45s ease-in-out; }
  .tk-run { position: absolute; left: 0; bottom: 0; height: 2px; width: 45%; background: linear-gradient(90deg, transparent, var(--c), transparent); animation: tk-sweep 1.3s ease-in-out infinite; }
  .tk-spin { flex: none; width: 10px; height: 10px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--c) 30%, transparent); border-top-color: var(--c); animation: tk-rot .7s linear infinite; }
  .tk-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--c, #A78BFA); box-shadow: 0 0 0 0 var(--c, #A78BFA); animation: tk-beat 1.2s ease-out infinite; }
  .tk-live .tk-dot { --c: #A78BFA; }

  @keyframes tk-in { from { opacity: 0; transform: translateY(-4px) scale(.98); } }
  @keyframes tk-sweep { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  @keyframes tk-fill { from { background-position: 100% 0; opacity: .3; } }
  @keyframes tk-pop { 0% { transform: scale(.5); } 70% { transform: scale(1.18); } }
  @keyframes tk-ring { 50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--c) 18%, transparent); } }
  @keyframes tk-shake { 20%, 60% { transform: translateX(-3px); } 40%, 80% { transform: translateX(3px); } }
  @keyframes tk-draw { to { stroke-dashoffset: 0; } }
  @keyframes tk-rot { to { transform: rotate(360deg); } }
  @keyframes tk-beat { 70% { box-shadow: 0 0 0 6px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
  @media (prefers-reduced-motion: reduce) {
    .tk, .tk-pill, .tk-fail, .tk-s i, .tk-s::before, .tk-check path { animation: none !important; stroke-dashoffset: 0; }
    .tk::after, .tk-run { display: none; }
    .tk-spin, .tk-dot { animation-duration: 3s; }
  }
</style>
