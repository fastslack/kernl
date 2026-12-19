<script lang="ts">
  /*
    Página de Sistema. Reúne lo que estaba repartido en tres rutas leyendo el
    mismo store `systemAgenda`: los KPI y las tarjetas de resumen que eran
    /sysoverview, las tablas de procesos que ya vivían acá, y el calendario de
    jobs que era /automations, ahora detrás del card-tab "Automation".
  */
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import { systemAgenda, aiConfig } from '$lib/stores.js';
  import { PageShell, StatTile, Card, Btn, PALETTE } from '$shared/components/page/index';
  import BarChart from '$shared/components/BarChart.svelte';
  import Empty from '$shared/components/Empty.svelte';
  import AutomationsPanel from '$lib/components/system/AutomationsPanel.svelte';
  import StoragePanel from '$lib/components/system/StoragePanel.svelte';
  import { t } from '$lib/i18n';
  import { fmtMs, fmtTimeShort } from '$shared/utils';

  $: sd = ($systemAgenda as any);
  $: ai = ($aiConfig as any);
  $: st = sd?.stats ?? {};
  $: procs = (sd?.processes ?? []) as any[];

  // Deep-linkable como las secciones de Settings: /automations redirige a
  // ?tab=automation, así que un bookmark viejo sigue aterrizando en su vista.
  const TABS = ['processes', 'automation', 'storage'] as const;
  $: activeTab = (TABS as readonly string[]).includes($page.url.searchParams.get('tab') ?? '')
    ? ($page.url.searchParams.get('tab') as (typeof TABS)[number])
    : 'processes';
  function gotoTab(id: string) {
    goto(id === 'processes' ? '/system' : `/system?tab=${id}`, { noScroll: true, keepFocus: true });
  }

  $: providers = (ai?.providers ?? {}) as Record<string, { configured?: boolean }>;
  $: configuredProviders = Object.values(providers).filter(p => p?.configured).length;

  $: intervals = procs.filter((p: any) => p.type === 'interval');
  $: listeners = procs.filter((p: any) => p.type === 'event-listener');
  $: caches = procs.filter((p: any) => p.type === 'cache');
  $: watchers = procs.filter((p: any) => p.type === 'watcher');

  $: moduleEntries = st.byModule
    ? (Object.keys(st.byModule) as string[])
        .map(k => ({ label: k, value: st.byModule[k], color: 'var(--blue)' }))
        .sort((a, b) => b.value - a.value)
    : [];


  // A state's color for the `ol-st` dot: running glows, errors are red, the rest stays slate.
  function stateColor(status: string): string {
    if (status === 'running') return PALETTE.emerald;
    if (status === 'error') return PALETTE.rose;
    return PALETTE.slate;
  }
  const TAB_LABELS = { processes: 'Processes', automation: 'Automation' } as const;
</script>

<PageShell title="System" sub="{procs.length} processes registered" flow>
  <svelte:fragment slot="tiles">
    {#if activeTab === 'processes' && sd?.available}
      <StatTile color={PALETTE.cyan} value={st.total ?? 0} label="Processes · registered" />
      <StatTile color={PALETTE.emerald} value={st.running ?? 0} label="Running · active" live={(st.running ?? 0) > 0} />
      <StatTile color={PALETTE.sky} value={st.byType?.['event-listener'] ?? 0} label="Listeners · events" />
      <StatTile color={PALETTE.gold} value={st.byType?.['cache'] ?? 0} label="Caches · entries" />
      {#if sd.uptimeFormatted}
        <StatTile color={PALETTE.violet} value={sd.uptimeFormatted} label="Uptime" />
      {/if}
      {#if ai?.providers}
        <StatTile color={PALETTE.pink} value={configuredProviders} label="AI Providers · configured" />
      {/if}
    {/if}
  </svelte:fragment>
  <svelte:fragment slot="actions">
    <div class="ol-seg" role="tablist">
      {#each TABS as id}
        <button type="button" role="tab" class:on={activeTab === id} aria-selected={activeTab === id}
          on:click={() => gotoTab(id)}>{id === 'storage' ? $t('storage.tab') : TAB_LABELS[id]}</button>
      {/each}
    </div>
  </svelte:fragment>

  <div class="sys-body">
  {#if activeTab === 'automation'}
    <AutomationsPanel />
  {:else if activeTab === 'storage'}
    <StoragePanel />
  {:else if !sd || !sd.available}
    <Card scroll={false}><Empty message="System registry not available." /></Card>
  {:else}
    <div class="ol-cards">
      <Card title="Running Processes" color={PALETTE.cyan} count={procs.length} scroll={false}>
        {#if procs.length > 0}
          <ul class="ol-list">
            {#each procs.slice(0, 5) as p}
              <li class="ol-row" style="--oc: {stateColor(p.status)}">
                <span class="ol-row-txt"><b>{p.name}</b></span>
                <span class="ol-st" class:live={p.status === 'running'} style="--sc: {stateColor(p.status)}"><i></i>{p.status}</span>
              </li>
            {/each}
          </ul>
        {:else}
          <Empty message="No processes running." />
        {/if}
      </Card>

      <Card title="AI Providers" color={PALETTE.violet} scroll={false}>
        <svelte:fragment slot="head">
          <span class="head-act"><Btn small href="/settings?section=ai">Configure</Btn></span>
        </svelte:fragment>
        {#if ai?.providers}
          <ul class="ol-list">
            {#each Object.entries(providers) as [name, prov]}
              <li class="ol-row" style="--oc: {prov?.configured ? PALETTE.emerald : PALETTE.rose}">
                <span class="ol-row-txt"><b>{name.charAt(0).toUpperCase() + name.slice(1)}</b></span>
                <span class="ol-st" style="--sc: {prov?.configured ? PALETTE.emerald : PALETTE.rose}"><i></i>{prov?.configured ? 'Configured' : 'Not set'}</span>
              </li>
            {/each}
          </ul>
        {:else}
          <Empty message="No provider info." />
        {/if}
      </Card>
    </div>

    {#if intervals.length}
      <Card title="Active Intervals" color={PALETTE.cyan} count={intervals.length} scroll={false}>
        <table class="ol-table">
          <thead><tr><th>Name</th><th>Module</th><th>Interval</th><th>Last Run</th><th>Next Run</th><th class="num">Runs</th><th>Status</th></tr></thead>
          <tbody>
            {#each intervals as p}
              <tr>
                <td>{p.name ?? ''}</td>
                <td><span class="ol-chip soft">{p.module ?? ''}</span></td>
                <td>{fmtMs(p.intervalMs)}</td>
                <td class="dim">{p.lastRunAt ? fmtTimeShort(p.lastRunAt) : '—'}</td>
                <td class="dim">{p.nextRunAt ? fmtTimeShort(p.nextRunAt) : '—'}</td>
                <td class="num">{p.runCount ?? 0}</td>
                <td><span class="ol-st" class:live={p.status === 'running'} style="--sc: {stateColor(p.status)}"><i></i>{p.status ?? ''}</span></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </Card>
    {/if}

    {#if listeners.length}
      <Card title="Event Listeners" color={PALETTE.sky} count={listeners.length} scroll={false}>
        <table class="ol-table">
          <thead><tr><th>Event</th><th>Module</th><th>Description</th><th class="num">Fires</th><th>Status</th></tr></thead>
          <tbody>
            {#each listeners as p}
              <tr>
                <td><code>{p.event ?? '—'}</code></td>
                <td><span class="ol-chip soft">{p.module ?? ''}</span></td>
                <td class="dim">{p.description ?? ''}</td>
                <td class="num">{p.runCount ?? 0}</td>
                <td><span class="ol-st" class:live={p.status === 'running'} style="--sc: {stateColor(p.status)}"><i></i>{p.status ?? ''}</span></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </Card>
    {/if}

    {#if caches.length}
      <Card title="Caches" color={PALETTE.gold} count={caches.length} scroll={false}>
        <table class="ol-table">
          <thead><tr><th>Name</th><th>TTL</th><th>Last Refresh</th><th>Expires</th><th class="num">Hits</th></tr></thead>
          <tbody>
            {#each caches as p}
              <tr>
                <td>{p.name ?? ''}</td>
                <td>{fmtMs(p.ttlMs)}</td>
                <td class="dim">{p.lastRunAt ? fmtTimeShort(p.lastRunAt) : '—'}</td>
                <td class="dim">{p.nextRunAt ? fmtTimeShort(p.nextRunAt) : '—'}</td>
                <td class="num">{p.runCount ?? 0}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </Card>
    {/if}

    {#if watchers.length}
      <Card title="Watchers" color={PALETTE.violet} count={watchers.length} scroll={false}>
        <ul class="ol-list">
          {#each watchers as p}
            <li class="ol-row" style="--oc: {PALETTE.violet}">
              <span class="ol-st" class:live={p.status === 'running'} style="--sc: {stateColor(p.status)}"><i></i></span>
              <span class="ol-row-txt"><b>{p.name ?? ''}</b><small>{p.description ?? ''}</small></span>
            </li>
          {/each}
        </ul>
      </Card>
    {/if}

    {#if moduleEntries.length}
      <Card title="By Module" color={PALETTE.slate} scroll={false}>
        <BarChart entries={moduleEntries} />
      </Card>
    {/if}
  {/if}
  </div>
</PageShell>

<style>
  .sys-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .head-act { margin-left: auto; }
</style>
