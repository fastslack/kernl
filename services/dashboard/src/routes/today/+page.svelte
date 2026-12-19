<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { t, dateLocale } from '$lib/i18n/index.js';
  import { session } from '$lib/session';
  import { apiFetch } from '$lib/api';
  import { activity, type OfficeSummary } from '$lib/today';
  import { runPreview } from '$lib/run-preview';
  import { goalParts } from '$lib/goal-parts';

  const groups = ['answer', 'approve', 'failed', 'task'] as const;
  type Group = typeof groups[number];
  const accents = { answer: '#FBBF24', approve: '#22D3EE', failed: '#F43F5E', task: '#60A5FA' };
  const icons = { answer: 'chat', approve: 'check', failed: 'alert', task: 'inbox' } as const;
  const palette = ['#A78BFA', '#22D3EE', '#FBBF24', '#34D399', '#F472B6', '#60A5FA'];
  function officeStats(data: OfficeSummary | null) {
    const sizes = new Map<string, number>();
    for (const a of data?.agents ?? []) sizes.set(a.flow_id, (sizes.get(a.flow_id) ?? 0) + 1);
    return (data?.flows ?? []).map((f, i) => ({
      ...f, count: sizes.get(f.id) ?? 0,
      hue: f.color && /^#[a-f0-9]{6}$/i.test(f.color) ? f.color : palette[i % palette.length],
    })).sort((a,b) => b.count - a.count);
  }
  let counts: Partial<Record<Group, number>> = {};
  let unavailable: Group[] = [];
  let busy = true;
  let updated: Date | null = null;
  let summary: OfficeSummary | null = null;
  let graphError = false;
  let preferred = '';
  let panel = 'recent';
  let now = new Date();
  const controller = new AbortController();

  $: userKey = 'kernl.today.office.' + ($session?.id || 'local');
  $: if (typeof window !== 'undefined') {
    try { preferred = localStorage.getItem(userKey) ?? ''; } catch { preferred = ''; }
  }
  $: office = summary?.flows.some(f => f.id === preferred) ? preferred : '';
  $: offices = officeStats(summary);
  $: byId = new Map(offices.map(f => [f.id, f]));
  $: view = summary ? activity(summary, office) : null;
  $: time = new Intl.DateTimeFormat($dateLocale, { hour: '2-digit', minute: '2-digit' });

  function selectOffice(id: string) {
    preferred = id;
    try { localStorage.setItem(userKey, id); } catch { /* keep the tab selection */ }
  }

  async function read(path: string) {
    return apiFetch(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
  }

  async function count(path: string, field: string, status: string) {
    const result = await read(path) as Record<string, unknown>;
    const rows = Array.isArray(result) ? result : result[field];
    if (!Array.isArray(rows)) throw Error('Missing list');
    return rows.filter(row => row.status === status).length;
  }

  async function refresh() {
    busy = true;
    const graph = read('/api/agents/graph?view=overview').then(result => {
      const g = result as OfficeSummary;
      if (![g.agents, g.flows, g.recentRuns].every(Array.isArray)) throw Error('Invalid summary');
      summary = g;
      graphError = false;
    }).catch(() => { graphError = true; });
    const totals = await Promise.allSettled([
      Promise.all(['pending', 'owed'].map(status => count('/api/agents/questions?limit=200&status=' + status, 'questions', status))).then(([a,b]) => a+b),
      count('/api/outbox?status=draft&limit=500', 'items', 'draft'),
      count('/api/outbox?status=failed&limit=500', 'items', 'failed'),
      count('/api/tasks/all', 'tasks', 'todo'),
    ]);
    unavailable = groups.filter((_, i) => totals[i].status === 'rejected');
    totals.forEach((r, i) => { if (r.status === 'fulfilled') counts[groups[i]] = r.value; });
    await graph;
    now = new Date();
    if (!graphError && !unavailable.length) updated = now;
    busy = false;
  }

  onMount(() => {
    void refresh();
    const update = () => { if (!document.hidden && !busy) void refresh(); };
    const timer = setInterval(update, 30000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', update);
    };
  });
</script>

<svelte:head><title>{$t('today.today')} · Kernl</title></svelte:head>
<div class="today ol-page">
  <header>
    <div>
      <p class="ol-eyebrow">{now.toLocaleDateString($dateLocale, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      <h1 class="ol-title">{$session?.kind === 'user' && $session.name ? $t('today.hello', {name:$session.name}) : $t('today.heading')}</h1>
    </div>
    <nav aria-label={$t('today.shortcuts')}>
      <a href="/chat" class="ol-btn ghost"><Icon name="chat" /> {$t('nav.view.chat')}</a>
      <a href="/agents-flow" class="ol-btn primary"><Icon name="cube" /> {$t('today.office')}</a>
    </nav>
  </header>

  <div class="section-line attention">
    <h2 class="ol-h">{$t('today.attention')}</h2>
    <button aria-label={$t('action.refresh')} on:click={refresh} disabled={busy}>
      {#if busy}{$t('live.loading')}{:else if unavailable.length || graphError}{$t('ux.retry')}{:else if updated}{$t('today.updated', { time: time.format(updated) })}{/if}
      <span aria-hidden="true">↻</span>
    </button>
  </div>
  {#if unavailable.length || graphError}
    <p role="alert">{$t('ux.stale')} · {[...unavailable.map(k => $t(`inbox.kind.${k}`)), graphError && $t('today.activity')].filter(Boolean).join(', ')}</p>
  {/if}
  <div class="queue ol-kpis">
    {#each groups as k (k)}
      <a href={'/inbox?kind=' + k} class="ol-kpi" style:--c={accents[k]}>
        <span class="ol-mark lg"><Icon name={icons[k]} size={22} /></span>
        <span class="kind">{$t(`inbox.kind.${k}`)}</span>
        <strong>{unavailable.includes(k) ? '—' : counts[k] ?? '…'}</strong>
        <Icon name="chev-r" />
      </a>
    {/each}
  </div>
  <div class="section-line filter">
    <h2 class="ol-h">{$t('today.recentHint')}</h2>
    <div class="switcher">
      {#each ['running', 'recent', 'offices'] as key}
        <button aria-pressed={panel === key} on:click={() => panel = key}>
          {key === 'running' ? $t('today.activity') : key === 'recent' ? $t('today.recent') : $t('nav.view.offices')}
          <b>{key === 'running' ? view?.running.length ?? '–' : key === 'recent' ? view?.recent.length ?? '–' : offices.length}</b>
        </button>
      {/each}
    </div>
    <select aria-label={$t('today.choose')} value={office} on:change={e => selectOffice(e.currentTarget.value)}>
      <option value="">{$t('today.all')}</option>
      {#each summary?.flows ?? [] as flow (flow.id)}
        <option value={flow.id}>{flow.name}</option>
      {/each}
    </select>
  </div>
  {#if view}
    <div class="streams">
      {#each ['running','recent'] as section (section)}
        {@const live = section === 'running'}
        {@const rows = live ? view.running : view.recent}
        <section class="ol-card" class:results={!live} class:current={panel === section} style:--oc={live ? '#22D3EE' : '#A78BFA'}>
          <h3 class="ol-h"><Icon name={live ? 'activity' : 'clock'} /> {$t(live ? 'today.activity' : 'today.recent')} <em>{rows.length}</em></h3>
          <div class="scroll">
          {#each rows as run (run.id)}
            {@const date = run.completed_at || run.started_at}
            {@const label = $t(live ? 'today.running' : run.status === 'failed' ? 'today.failed' : 'today.complete')}
            {@const agent = view.agents.get(run.agent_id)}
            {@const team = byId.get(agent?.flow_id ?? '')}
            <a class="run ol-tile" style:--oc={team?.hue ?? '#A78BFA'} href={'/agents-flow?agent=' + encodeURIComponent(run.agent_id)} title={$t('today.open')}>
              <div class="ol-row1">
                <span class="ol-mark" aria-hidden="true">{agent?.name.split(/\s+/).slice(0,2).map(w => w[0]).join('').toUpperCase()}</span>
                <b class="ol-name">{agent?.name}</b>
                {#if team}<span class="team">{team.name}</span>{/if}
                <span class="ol-st" style:--sc={live ? '#22D3EE' : run.status === 'failed' ? '#FB7185' : '#34D399'}><i></i>{label}</span>
                {#if date && Number.isFinite(Date.parse(date))}<time>{time.format(new Date(date))}</time>{/if}
              </div>
              <p>{(live ? '' : runPreview(run.error || run.result)) || goalParts(run.goal || '').title || $t('today.open')}</p>
            </a>
          {:else}
            <p class="empty">{$t(live ? 'today.quiet' : 'today.empty')}</p>
          {/each}
          </div>
          {#if live}<a class="more" href="/ai-overview">{$t('nav.view.ai-overview')} <Icon name="chev-r" /></a>{/if}
        </section>
      {/each}
        <section class="ol-card offices" class:current={panel === 'offices'} style="--oc:#FBBF24">
          <h3 class="ol-h"><Icon name="users" /> {$t('today.byOffice')} <em>{offices.length}</em></h3>
          <div class="scroll">
          {#each offices as f (f.id)}
            <button style:--oc={f.hue} aria-pressed={office === f.id} on:click={() => selectOffice(office === f.id ? '' : f.id)}>
              <span>{f.name}</span>
              <span class="ol-meter"><i style:width={100 * f.count / (offices[0].count || 1) + '%'}></i></span>
              <b>{f.count}</b>
            </button>
          {:else}
            <p class="empty">{$t('today.empty')}</p>
          {/each}
          </div>
        </section>
    </div>
  {:else if busy}<p role="status">{$t('live.loading')}</p>{/if}
</div>

<style>
  .today { height:100%; flex:1; padding:12px 18px; gap:8px; }
  .today button { background:transparent; color:inherit; border:0; cursor:pointer; font-family:inherit; }
  .today a { text-decoration:none; }
  .today .section-line button { color:var(--text-2); }
  .today .ol-card .more { color:#67e8f9; }
  header, .section-line, nav, .more, button { display: flex; align-items: center; gap: 10px; }
  header, .section-line { justify-content: space-between; flex-wrap: wrap; }
  header { margin-bottom: 0; }
  .ol-title { font-size: clamp(22px,1.8vw,28px); overflow-wrap: anywhere; }
  .ol-eyebrow { color: #fbbf24; }
  .primary { --gold: #fbbf24; }
  .section-line button, .more { font-size: 12px; color: var(--text-2); }
  button span[aria-hidden] { color: #22D3EE; font-size: 19px; }
  .ol-h { color: var(--text-1); font-size: 12px; }
  .queue { grid-template-columns: repeat(4,minmax(0,1fr)); }
  .queue a { --oc:var(--c); display:grid; grid-template-columns:auto 1fr auto; align-items:center; column-gap:14px; padding:8px 14px; }
  .queue a:hover { border-color:var(--c); box-shadow:0 8px 24px -16px var(--c); }
  .queue .ol-mark { grid-row:1/3; }
  .queue .kind { font-size:13px; font-weight:600; }
  .queue strong { grid-area:2/2; color:color-mix(in srgb,var(--c) 80%,white); font:800 28px/1.1 var(--font-display); font-variant-numeric:tabular-nums; text-shadow:0 0 20px color-mix(in srgb,var(--c) 40%,transparent); }
  .queue a > :global(svg) { grid-area:1/3/3; color:var(--c); }
  .filter { margin-top:0; }
  select { max-width:100%; min-height:34px; }
  .streams { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,3fr); grid-template-rows:minmax(0, 2fr) minmax(0, 3fr); gap:10px; flex:1; min-height:0; }
  .results { grid-area:1/2/3; }
  h3.ol-h { color:color-mix(in srgb,var(--oc) 75%,white); }
  h3 em, .team { padding:3px 8px; border-radius:6px; background:color-mix(in srgb,var(--oc) 15%,transparent); }
  .ol-card { gap:6px; min-height:0; padding:10px 12px; container-type:inline-size; }
  .ol-card > :not(.scroll) { flex:none; }
  .scroll { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; padding:2px 4px 2px 2px; }
  .scroll > :focus-visible { outline-offset:-2px; }
  .scroll > .run + .run { margin-top:6px; }
  .offices .scroll button { width:100%; }
  .scroll .empty { padding:4px; margin:0; }
  .switcher { display:none; }
  .ol-card h3 { margin-bottom:4px; }
  .run { gap:2px; padding:6px 10px; }
  .team { color:color-mix(in srgb,var(--oc) 65%,white); font:600 11px var(--font-body); max-width:25%; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
  .ol-st { margin-left:auto; }
  time { font:11px var(--font-mono); white-space:nowrap; color:var(--text-2); }
  .run p, .empty { font-size:13px; line-height:1.5; font-weight:400; color:color-mix(in srgb,var(--text-1) 36%,var(--text-2)); overflow-wrap:anywhere; }
  .run p { padding-left:39px; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; }
  .more { color:#67e8f9; justify-content:space-between; min-height:20px; }
  .offices { gap:2px; }
  .offices button { display:grid; grid-template-columns:40% 1fr 30px; min-height:28px; padding:3px 8px; border-radius:8px; text-align:left; font-size:13px; }
  .today .offices button:hover, .today .offices button[aria-pressed=true] { background:color-mix(in srgb,var(--oc) 16%,transparent); }
  .offices button[aria-pressed=true] { box-shadow:inset 3px 0 var(--oc); }
  .offices span:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .offices b { color:color-mix(in srgb,var(--oc) 70%,white); text-align:right; }
  .ol-meter { height:7px; }
  .ol-meter i { background:linear-gradient(90deg,color-mix(in srgb,var(--oc) 55%,transparent),var(--oc)); box-shadow:none; }
  @container (max-width:560px) {
    .ol-row1 { flex-wrap:wrap; gap:6px; }
    .ol-name { max-width:calc(100% - 36px); }
    .team { max-width:45%; }
    .run p { padding-left:0; margin-top:4px; }
  }
  @media (max-height:850px) {
    .today { gap:6px; padding:8px 12px; }
    .streams { grid-template-rows:minmax(0, 1fr) minmax(0, 2fr); }
    .queue a { padding:5px 12px; }
    .queue strong { font-size:24px; }
    .offices .scroll button { min-height:25px; }
    .ol-card { padding:8px; gap:3px; }
    .run p { -webkit-line-clamp:1; line-clamp:1; }
    .ol-card h3 { margin-bottom:0; }
  }
  @media (max-width:1000px), (max-height:650px) {
    .streams { display:flex; }
    .ol-card { width:100%; }
    .ol-card:not(.current), .filter h2 { display:none; }
    .switcher { display:flex; gap:4px; }
    .switcher button { font-size:12px; min-height:36px; border-radius:8px; padding:4px 8px; gap:6px; background:var(--surface-2); }
    .switcher button[aria-pressed=true] { color:#67e8f9; background:color-mix(in srgb,#22d3ee 15%,var(--surface-1)); box-shadow:inset 0 -2px #22d3ee; }
    .offices .scroll button { min-height:40px; }
  }
  @media (max-width:760px) {
    .today { padding:8px; gap:6px; }
    .queue { grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; }
    .queue a { padding:6px 8px; column-gap:6px; }
    .queue strong { font-size:22px; }
    .queue .ol-mark { width:28px; height:28px; }
    .queue a > :global(svg), .attention h2 { display:none; }
    .queue .kind { font-size:12px; }
    .filter { gap:5px; }
    .switcher { width:100%; }
    .switcher button { flex:1; justify-content:center; font-size:11px; padding:4px; gap:4px; }
    .section-line.attention { position:absolute; right:8px; top:56px; }
    .today { position:relative; }
    .attention button { font-size:0; padding:0 8px; min-height:34px; }
    header { gap:6px; }
    header > div { width:100%; }
    .ol-title { font-size:21px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .ol-card { padding:8px; }
    nav { gap:6px; }
    nav a { padding-inline:9px; }
    .offices .scroll button { min-height:42px; }
    select { width:100%; }
  }
  @media (max-height:550px) {
    .today header > div, .attention h2 { display:none; }
    .today { position:relative; }
    .today .attention { position:absolute; top:4px; right:8px; }
    .attention button { font-size:0; min-height:34px; }
    .filter { flex-wrap:nowrap; }
    .filter select { max-width:32%; min-width:0; }
    .switcher button { font-size:10px; padding:2px; }
    .ol-card { padding:4px 8px; }
    .ol-card h3 { font-size:10px; }
    .queue { gap:4px; }
    .queue .kind { font-size:11px; }
    .today { gap:4px; padding:4px 8px; }
    .queue a { padding:3px 6px; gap:3px; grid-template-columns:1fr auto; }
    .queue strong { grid-area:1/2; font-size:18px; }
    .queue .ol-mark, .queue a > :global(svg) { display:none; }
    .filter .switcher { flex:1; min-width:0; }
    .switcher button { flex:1; justify-content:center; }
  }
  @media (max-height:550px) and (max-width:550px) {
    .filter { flex-wrap:wrap; }
    .filter .switcher { flex-basis:100%; }
    .filter select { max-width:100%; }
  }
</style>
