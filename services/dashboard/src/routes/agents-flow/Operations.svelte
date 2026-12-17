<script lang="ts">
  import { onMount, createEventDispatcher } from 'svelte';
  import { locale } from '$lib/i18n/index.js';
  import { fetchPanel, pollSource } from '$lib/panels/client.js';
  import { tabViews } from '$lib/panels/views.js';
  import { groupBy, toRows } from '$lib/panels/rows.js';
  import { pipelineOf } from '$lib/panels/pipeline.js';
  import type { PanelView } from '$lib/panels/types.js';
  import PanelHost from '$lib/components/panels/PanelHost.svelte';
  import { workstation } from './office3d/operations.js';
  import type { RoomInfo } from './office3d/types.js';
  import type { WorldAgent, PendingQuestion } from './world-types.js';

  export let scene: any;
  export let room: RoomInfo;
  export let id: string;
  export let team: WorldAgent[];
  export let running: Set<string>;
  export let questions: PendingQuestion[];
  export let workingOn: Map<string, { tag: string; title: string }>;
  export let expanded = false;
  const dispatch = createEventDispatcher();
  let station: ReturnType<typeof workstation> | undefined;
  let board: PanelView | undefined;
  let rows: Record<string, unknown>[] | null = null;
  let counts: Record<string, number> | null = null;
  let failed = false;
  let countsFailed = false;
  $: en = $locale.startsWith('en');
  $: workers = team.filter(a => running.has(a.id));
  $: waiting = questions.filter(q => q.flow_id === id || team.some(a => a.id === q.from_agent_id));
  $: pipe = rows && board && !failed && !countsFailed ? pipelineOf(groupBy(rows, board.columns ?? 'state', board.order),
    (key, shown) => Math.max(shown, Number(counts?.[key]) || 0)) : null;
  $: metrics = {
    title: room.name + (pipe ? '   /   Issues' : ''),
    values: [
      { label: en ? 'Working' : 'Trabajando', count: workers.length, color: '#5af1c1' },
      { label: pipe ? (en ? 'Waiting' : 'Detenidos') : (en ? 'Team' : 'Equipo'), count: pipe?.summary.stuck ?? team.length, color: '#a5c8ff' },
      { label: en ? 'Questions' : 'Preguntas', count: waiting.length, color: '#ffc375' }
    ]
  };
  $: station?.paint(metrics, pipe ? [...pipe.flow, ...pipe.stuck, ...pipe.done].map(l => ({
    count: l.total, color: l.phase === 'done' ? '#65d4ba' : l.phase === 'stuck' ? '#ff9867' : l.live ? '#87fbd6' : '#7798db'
  })) : metrics.values);

  function open() {
    if (board) expanded = true;
    else dispatch('office', id);
  }

  onMount(() => {
    let disposed = false;
    const stops: Array<() => void> = [];
    station = workstation(scene, room, open, en ? 'Open operations' : 'Abrir operaciones');
    dispatch('target', station.group);
    void fetchPanel(id).then(panel => {
      if (!panel || disposed) return;
      board = tabViews(panel.spec).find(v => v.component === 'board');
      if (!board?.data) return;
      function watch(ref: string, update: (value: unknown) => void, fail: () => void) {
        const colon = ref.indexOf(':');
        if (colon < 0) return;
        stops.push(pollSource(id, ref.slice(0, colon), { select: ref.slice(colon + 1) }, update, fail, 15000));
      }
      watch(board.data, data => { rows = toRows(data); failed = false; }, () => failed = true);
      if (board.counts) watch(board.counts, data => { counts = data as Record<string, number>; countsFailed = false; }, () => countsFailed = true);
    });
    return () => {
      disposed = true;
      stops.forEach(stop => stop());
      station?.dispose();
      dispatch('target', null);
    };
  });

  function escape(event: KeyboardEvent) {
    if (expanded && event.key === 'Escape' && !event.defaultPrevented) expanded = false;
  }
</script>

<svelte:window on:keydown={escape} />
{#if expanded && board}
  <section class="surface" aria-label={room.name}>
    <header><strong>{room.name} <span>/ {en ? 'Operations' : 'Operaciones'}</span></strong>
      <button on:click={() => expanded = false}>← {en ? 'Return to office' : 'Volver a la oficina'}</button>
    </header>
    <PanelHost flowId={id} initialView={board.id} startInTrack />
  </section>
{:else}
  <section class="console" aria-label={room.name}>
    <header>
      <strong>{room.name}</strong>
      <button class="quiet" on:click={() => dispatch('office', id)}>{en ? 'Office' : 'Oficina'} ↗</button>
    </header>
    <div class="metrics">
      {#each metrics.values as m (m.label)}
        <div><b style:color={m.color}>{m.count}</b>{m.label}</div>
      {/each}
    </div>
    {#if pipe}
      <div class="flow" aria-label="Issues">
        {#each [...pipe.flow,...pipe.stuck].filter(l => l.total).sort((a,b) => b.total-a.total).slice(0,3) as lane (lane.column)}
          <div><span>{lane.column.replace(/[_-]/g,' ')}</span><i><em class:stuck={lane.phase === 'stuck'} style:width={100 * lane.total / Math.max(1,pipe.summary.open) + '%'}></em></i><b>{lane.total}</b></div>
        {/each}
      </div>
    {:else if failed || countsFailed}
      <small>{en ? 'Board unavailable' : 'Tablero no disponible'}</small>
    {/if}
    {#each workers.slice(0,2) as worker, i (worker.id)}
      <button class="worker" title={workingOn.get(worker.id)?.title ?? worker.name} on:click={() => dispatch('agent', worker.id)}>
        <span>{worker.name}</span><b>{workingOn.get(worker.id)?.tag || 'LIVE'}</b>
      </button>
      {#if i === 0 && workingOn.get(worker.id)?.title}
        <div class="task">{workingOn.get(worker.id)?.title}</div>
      {/if}
    {/each}
    {#if waiting.length}
      <button class="question" title={waiting[0].question} on:click={() => dispatch('inbox')}>{waiting[0].question || (en ? 'Open questions' : 'Ver preguntas')}</button>
    {/if}
    {#if board}
      <button class="primary" on:click={open}>{en ? 'Open 3D table' : 'Abrir mesa 3D'} <span>↗</span></button>
    {/if}
  </section>
{/if}

<style>
  section{position:absolute;z-index:9;color:#ecf5fc;background:#0b141eee;border:1px solid #9ac2d634;border-radius:14px;box-shadow:0 10px 34px #03090f55;font:500 12px Manrope,sans-serif}
  .console{left:16px;top:16px;width:min(256px,calc(100% - 32px));box-sizing:border-box;padding:14px;display:grid;gap:12px;max-height:calc(100% - 150px);overflow:auto}
  .surface{inset:0;z-index:18;background:#0a1019;padding:12px 16px;overflow:auto}
  header,button,.metrics{display:flex;align-items:center;justify-content:space-between;gap:6px}
  .surface header{margin-bottom:12px}
  strong{font-size:16px;letter-spacing:-.4px}strong span,.metrics{color:#a6b9c8}
  button{font:inherit;color:inherit;background:#ffffff08;border:1px solid #ffffff16;border-radius:7px;cursor:pointer;padding:8px 10px;min-width:0}
  button:hover,button:focus-visible{background:#214453;color:white}
  .quiet{font-size:11px;padding:5px 8px}
  .metrics{font-size:10px;border-block:1px solid #ffffff14;padding:10px 0}
  .metrics b{display:block;font-size:20px;font-variant-numeric:tabular-nums}
  .primary{background:#88f3d0;color:#082421;font-weight:800}
  .task{color:#c6d3e1;line-height:1.5;font-size:11px;display:-webkit-box;line-clamp:2;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .worker,.question{font-size:11px;text-align:left}.worker span,.question,.flow span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .worker b{color:#78ebc0;white-space:nowrap}.question{color:#ffcd86;display:block}
  .flow{display:grid;gap:6px}.flow div{display:grid;grid-template-columns:42% 1fr 20px;align-items:center;font-size:11px;color:#c4d1df;text-transform:capitalize}
  .flow b{text-align:right}.flow i,.flow em{display:block;height:4px;background:#2b3846;border-radius:4px}.flow em{background:#60ecc1}.flow .stuck{background:#efb879}
  @media(max-width:1050px){.console{top:auto;bottom:14px;width:210px;padding:10px;gap:6px}.flow,.question{display:none}.metrics{padding:5px 0}}
</style>
