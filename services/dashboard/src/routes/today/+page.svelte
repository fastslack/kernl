<script lang="ts">
  // The one landing page: what waits for you, your day, the team and the panels you chose. It took in the old Home.
  import { onMount } from 'svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import DayCard from '$lib/components/today/DayCard.svelte';
  import TeamCard from '$lib/components/today/TeamCard.svelte';
  import { t, dateLocale } from '$lib/i18n/index.js';
  import { session } from '$lib/session';
  import { apiFetch } from '$lib/api';
  import type { OfficeSummary } from '$lib/today';
  import { myDay, type AgendaData, type MyDay } from '$lib/my-day';

  const groups = ['answer', 'approve', 'failed', 'task'] as const;
  type Group = typeof groups[number];
  const accents = { answer: '#FBBF24', approve: '#22D3EE', failed: '#F43F5E', task: '#60A5FA' };
  const icons = { answer: 'chat', approve: 'check', failed: 'alert', task: 'inbox' } as const;
  let counts: Partial<Record<Group, number>> = {};
  let unavailable: Group[] = [];
  let busy = true;
  let again = false;
  let updated: Date | null = null;
  let summary: OfficeSummary | null = null;
  let graphError = false;
  let agendaError = false;
  let day: MyDay | null = null;
  let late = 0;
  let preferred = '';
  /** Narrow screens show one column at a time. */
  let column: 'day' | 'team' | 'panels' = 'day';
  let now = new Date();
  const controller = new AbortController();

  $: userKey = 'kernl.today.office.' + ($session?.id || 'local');
  $: if (typeof window !== 'undefined') {
    try { preferred = localStorage.getItem(userKey) ?? ''; } catch { preferred = ''; }
  }
  $: office = summary?.flows.some(f => f.id === preferred) ? preferred : '';
  $: time = new Intl.DateTimeFormat($dateLocale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  $: hour = now.getHours();
  $: greeting = $t(hour < 6 || hour >= 22 ? 'home.greeting.night' : hour < 12 ? 'home.greeting.morning' : hour < 18 ? 'home.greeting.afternoon' : 'home.greeting.evening');

  function selectOffice(id: string) {
    preferred = id;
    try { localStorage.setItem(userKey, id); } catch { /* keep the tab selection */ }
  }

  async function read(path: string) {
    return apiFetch(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
  }

  async function list(path: string, field: string): Promise<any[]> {
    const result = await read(path) as Record<string, unknown>;
    const rows = Array.isArray(result) ? result : result[field];
    if (!Array.isArray(rows)) throw Error('Missing list');
    return rows;
  }
  const count = async (path: string, field: string, status: string) => (await list(path, field)).filter(row => row.status === status).length;

  async function refresh() {
    // Asked while a read is on its way (an action just changed something): read once more after it.
    if (busy && updated) { again = true; return; }
    busy = true;
    const graph = read('/api/agents/graph?view=overview').then(result => {
      const g = result as OfficeSummary;
      if (![g.agents, g.flows, g.recentRuns].every(Array.isArray)) throw Error('Invalid summary');
      summary = g;
      graphError = false;
    }).catch(() => { graphError = true; });
    const agenda = read('/api/dashboard/agenda').then(a => { agendaError = false; return a as AgendaData; }).catch(() => { agendaError = true; return null; });
    const tasks = list('/api/tasks/all', 'tasks');
    // The day paints as soon as its two reads are in, without waiting for the slower totals.
    const mine = Promise.all([tasks, agenda]).then(([rows, a]) => {
      now = new Date();
      day = myDay(rows, a, now);
      late = day.overdue.filter(i => i.kind === 'task').length;
    }).catch(() => { /* the task total reports it */ });
    const totals = await Promise.allSettled([
      Promise.all(['pending', 'owed'].map(status => count('/api/agents/questions?limit=200&status=' + status, 'questions', status))).then(([a,b]) => a+b),
      count('/api/outbox?status=draft&limit=500', 'items', 'draft'),
      count('/api/outbox?status=failed&limit=500', 'items', 'failed'),
      tasks.then(rows => rows.filter(r => r.status === 'todo').length),
    ]);
    unavailable = groups.filter((_, i) => totals[i].status === 'rejected');
    totals.forEach((r, i) => { if (r.status === 'fulfilled') counts[groups[i]] = r.value; });
    await Promise.all([graph, mine]);
    now = new Date();
    if (!graphError && !agendaError && !unavailable.length) updated = now;
    busy = false;
    if (again) { again = false; void refresh(); }
  }

  let Panels: typeof import('$lib/components/today/SidePanels.svelte').default | null = null;

  onMount(() => {
    void refresh();
    void import('$lib/components/today/SidePanels.svelte').then(m => (Panels = m.default));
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

<svelte:head><title>{$t('today.today')} · LifeKernl</title></svelte:head>
<div class="today ol-page">
  <header>
    <div class="hello">
      <p class="ol-eyebrow">{now.toLocaleDateString($dateLocale, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      <h1 class="ol-title">{$session?.kind === 'user' && $session.name ? `${greeting}, ${$session.name}` : greeting}</h1>
    </div>
    <button class="fresh" title={$t('action.refresh')} on:click={refresh} disabled={busy}>
      {#if busy && !updated}{$t('live.loading')}{:else if unavailable.length || graphError || agendaError}{$t('ux.retry')}{:else if updated}{$t('today.updated', { time: time.format(updated) })}{/if}
      <span aria-hidden="true">↻</span>
    </button>
    <nav aria-label={$t('today.shortcuts')}>
      <a href="/chat" class="ol-btn ghost"><Icon name="chat" /> {$t('nav.view.chat')}</a>
      <a href="/agents-flow" class="ol-btn primary"><Icon name="cube" /> {$t('today.office')}</a>
    </nav>
  </header>

  {#if unavailable.length || graphError || agendaError}
    <p class="ol-banner" role="alert">{$t('ux.stale')} · {[...unavailable.map(k => $t(`inbox.kind.${k}`)), graphError && $t('today.team'), agendaError && $t('home.panel.agenda')].filter(Boolean).join(', ')}</p>
  {/if}

  <div class="queue ol-kpis" role="group" aria-label={$t('today.attention')}>
    {#each groups as k (k)}
      <a href={'/inbox?kind=' + k} class="ol-kpi" style:--c={accents[k]}>
        <span class="ol-mark lg"><Icon name={icons[k]} size={20} /></span>
        <span class="kind">{$t(`inbox.kind.${k}`)}</span>
        <span class="num"><strong>{unavailable.includes(k) ? '—' : counts[k] ?? '…'}</strong>{#if k === 'task' && late}<small>{$t(late === 1 ? 'home.day.late_n.one' : 'home.day.late_n.other', { n: late })}</small>{/if}</span>
        <Icon name="chev-r" />
      </a>
    {/each}
  </div>

  <div class="switcher ol-seg">
    <button class:on={column === 'day'} aria-pressed={column === 'day'} on:click={() => (column = 'day')}>{$t('home.day.title')}</button>
    <button class:on={column === 'team'} aria-pressed={column === 'team'} on:click={() => (column = 'team')}>{$t('today.team')}</button>
    <button class:on={column === 'panels'} aria-pressed={column === 'panels'} on:click={() => (column = 'panels')}>{$t('home.panels.title')}</button>
  </div>

  <div class="columns">
    <div class="col" class:current={column === 'day'}><DayCard {day} {now} on:change={refresh} /></div>
    <div class="col" class:current={column === 'team'}><TeamCard {summary} {office} choose={selectOffice} /></div>
    <div class="col" class:current={column === 'panels'}>{#if Panels}<svelte:component this={Panels} />{/if}</div>
  </div>
</div>

<style>
  .today { height:100%; flex:1; padding:12px 18px; gap:12px; }
  .today a { text-decoration:none; }
  header, nav { display:flex; align-items:center; gap:10px; }
  .hello { min-width:0; margin-right:auto; }
  .ol-title { font-size:clamp(22px,1.8vw,28px); overflow-wrap:anywhere; }
  .ol-eyebrow { color:#fbbf24; }
  .primary { --gold:#fbbf24; }
  .fresh { display:flex; align-items:center; gap:8px; padding:4px 6px; border:0; border-radius:8px; background:none; color:var(--text-2); font:12.5px var(--font-body); cursor:pointer; }
  .fresh:hover:not(:disabled) { color:var(--text-1); }
  .fresh span { color:#22D3EE; font-size:18px; }
  .queue { flex:none; grid-template-columns:repeat(4,minmax(0,1fr)); }
  .queue a { --oc:var(--c); display:grid; grid-template-columns:auto 1fr auto; align-items:center; column-gap:14px; padding:8px 14px; }
  .queue a:hover { border-color:var(--c); box-shadow:0 8px 24px -16px var(--c); }
  .queue .ol-mark { grid-row:1/3; }
  .queue .kind { font-size:13px; font-weight:600; }
  .num { grid-area:2/2; display:flex; align-items:baseline; gap:10px; min-width:0; }
  .num strong { color:color-mix(in srgb,var(--c) 80%,white); font:800 26px/1.1 var(--font-display); font-variant-numeric:tabular-nums; }
  .num small { color:#fda4af; font:700 12.5px var(--font-body); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:none; }
  .queue a > :global(svg) { grid-area:1/3/3; color:var(--c); }
  .switcher { display:none; }
  .columns { flex:1; min-height:0; display:grid; grid-template-columns:minmax(0,1.15fr) minmax(0,1.15fr) minmax(0,.9fr); grid-template-rows:minmax(0,1fr); gap:12px; }
  .col { min-width:0; min-height:0; display:grid; grid-template:minmax(0,1fr)/minmax(0,1fr); }
  @media (max-width:1050px) { .queue a { column-gap:10px; padding:8px 10px; } .queue a > :global(svg) { display:none; } }
  @media (max-width:1050px), (max-height:560px) {
    .switcher { display:flex; flex:none; }
    .switcher button { flex:1; justify-content:center; height:34px; }
    .columns { display:block; }
    .col { display:none; height:100%; }
    .col.current { display:grid; }
  }
  @media (max-width:760px), (max-height:560px) {
    .today { padding:8px; gap:8px; }
    .queue { gap:6px; }
    .queue a { padding:6px 10px; grid-template-columns:1fr; }
    .queue .ol-mark, .queue a > :global(svg) { display:none; }
    .num { grid-area:auto; }
    .num strong { font-size:21px; }
    .ol-title { font-size:20px; }
  }
  @media (max-width:760px) {
    .queue { grid-template-columns:repeat(2,minmax(0,1fr)); }
    header { flex-wrap:wrap; }
    .fresh { font-size:0; }
    .hello { flex:1; }
    nav { width:100%; }
    nav a { flex:1; justify-content:center; }
  }
  @media (max-height:560px) { header { display:none; } }
</style>
