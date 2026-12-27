<script lang="ts">
  /*
    /office — every office's control panel, the same page for all of them.

    /office            the directory: each office's state at a glance.
    /office?id=<flow>  one office: its work as a line of stages, its team,
                       what waits for the operator, what it is missing and
                       its numbers. `&project=<id>` narrows it to a project.

    The kernel draws team, inbox and activity from what it already keeps;
    the office supplies its stages, needs and results (offices.registerBoard).
    Nothing is approved here: every link lands in the inbox.
  */
  import { onMount, onDestroy } from 'svelte';
  import { apiFetchRaw, readApiError } from '$lib/api.js';
  import { agentFlowEvents } from '$lib/stores.js';
  import { t, locale, dateLocale } from '$lib/i18n';
  import PageShell from '$shared/components/page/PageShell.svelte';
  import StatTile from '$shared/components/page/StatTile.svelte';
  import Card from '$shared/components/page/Card.svelte';
  import Btn from '$shared/components/page/Btn.svelte';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import { PALETTE } from '$shared/components/page/palette';
  import {
    HEALTH_COLOR, STATE_COLOR, TONE_COLOR, compact, flows, inboxHref, money, relative, resultText,
    type OfficeCard, type Summary,
  } from '$lib/office/panel.js';

  interface OfficeProject { project_id: string; active: boolean | number; project: { id: string; name: string } }

  let officeId = '';
  let projectId = '';
  let summary: Summary | null = null;
  let projects: OfficeProject[] = [];
  let offices: OfficeCard[] = [];
  let loading = true;
  let error = '';
  let missing = false;
  let now = Date.now();
  let timer: ReturnType<typeof setInterval> | null = null;
  let seq = 0;

  function readUrl() {
    const u = new URL(window.location.href);
    officeId = u.searchParams.get('id') ?? '';
    projectId = u.searchParams.get('project') ?? '';
  }

  async function load(quiet = false) {
    const mine = ++seq;
    if (!quiet) loading = true;
    try {
      const lang = encodeURIComponent($locale);
      const url = officeId
        ? `/api/offices/${encodeURIComponent(officeId)}/summary?lang=${lang}${projectId ? `&project_id=${encodeURIComponent(projectId)}` : ''}`
        : `/api/offices/summary?lang=${lang}`;
      const r = await apiFetchRaw(url);
      if (mine !== seq) return;
      if (r.status === 404 && officeId) { missing = true; summary = null; error = ''; return; }
      if (!r.ok) { error = (await readApiError(r)) ?? `HTTP ${r.status}`; return; }
      const body = (await r.json()) as { summary?: Summary; projects?: OfficeProject[]; offices?: OfficeCard[] };
      missing = false; error = '';
      if (officeId) { summary = body.summary ?? null; projects = (body.projects ?? []).filter((p) => p.active); }
      else offices = body.offices ?? [];
      now = Date.now();
    } catch (e) {
      if (mine === seq) error = e instanceof Error ? e.message : String(e);
    } finally {
      if (mine === seq) loading = false;
    }
  }

  function go(id: string, project = '') {
    const u = new URL(window.location.href);
    if (id) u.searchParams.set('id', id); else u.searchParams.delete('id');
    if (project) u.searchParams.set('project', project); else u.searchParams.delete('project');
    history.pushState(history.state, '', u.toString());
    readUrl();
    summary = null;
    void load();
  }

  const onPop = () => { readUrl(); summary = null; void load(); };
  const onVisible = () => { if (document.visibilityState === 'visible') void load(true); };

  onMount(() => {
    readUrl();
    void load();
    timer = setInterval(() => { if (document.visibilityState === 'visible') void load(true); }, 15_000);
    window.addEventListener('popstate', onPop);
    document.addEventListener('visibilitychange', onVisible);
  });
  onDestroy(() => {
    if (timer) clearInterval(timer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('popstate', onPop);
      document.removeEventListener('visibilitychange', onVisible);
    }
  });

  // An agent of any office started or finished: read again, at most once every two seconds.
  let lastFeed = 0;
  let feedTimer: ReturnType<typeof setTimeout> | null = null;
  $: if ($agentFlowEvents.length !== lastFeed) {
    lastFeed = $agentFlowEvents.length;
    if (!feedTimer && typeof window !== 'undefined') feedTimer = setTimeout(() => { feedTimer = null; void load(true); }, 2000);
  }

  // The language changed: the office's own labels come translated from the kernel.
  let shownLocale = $locale;
  $: if ($locale !== shownLocale) { shownLocale = $locale; if (typeof window !== 'undefined') void load(true); }

  $: s = summary;
  $: waiting = s?.waiting ?? 0;
  $: hue = s ? HEALTH_COLOR[s.health.state] : PALETTE.cyan;
  $: ago = (iso: string | null | undefined) => relative(iso, now, $dateLocale);
  $: pageName = s?.page ? s.office.name : '';
  $: moreDrafts = s ? s.inbox.drafts - s.inbox.items.length : 0;
  $: agentLabel = (st: string) => $t(`opanel.agent.${st}`);
  $: runLabel = (st: string) => $t(`opanel.run.${st}`);
</script>

<svelte:head><title>{s ? s.office.name : $t('opanel.dir.title')} · LifeKernl</title></svelte:head>

{#if !officeId}
  <PageShell title={$t('opanel.dir.title')} sub={$t('opanel.dir.sub')} flow>
    {#if loading && !offices.length}
      <Skeleton />
    {:else if error}
      <p class="ol-empty" role="alert">{$t('opanel.error', { error })}</p>
    {:else if !offices.length}
      <p class="ol-empty">{$t('opanel.dir.empty')}</p>
    {:else}
      <ul class="dir">
        {#each offices as o (o.id)}
          <li>
            <button type="button" class="door" style="--oc: {HEALTH_COLOR[o.state]}" on:click={() => go(o.id)}>
              <span class="door-top">
                <b>{o.name}</b>
                <span class="ol-chip" style="--c: {HEALTH_COLOR[o.state]}"><i></i>{$t(`opanel.state.${o.state}`)}</span>
              </span>
              <span class="door-line">
                <span>{$t('opanel.dir.agents', { n: o.agents })}</span>
                {#if o.running}<span class="live">{$t('opanel.dir.running', { n: o.running })}</span>{/if}
                {#if o.waiting}<span class="you">{$t('opanel.dir.waiting', { n: o.waiting })}</span>{/if}
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </PageShell>
{:else if missing}
  <PageShell title={$t('opanel.dir.title')} flow>
    <svelte:fragment slot="actions"><Btn on:click={() => go('')}>{$t('opanel.open.all')}</Btn></svelte:fragment>
    <p class="ol-empty" role="alert">{$t('opanel.not_found')}</p>
  </PageShell>
{:else if !s}
  <PageShell title={$t('opanel.eyebrow')} flow>
    {#if error}<p class="ol-empty" role="alert">{$t('opanel.error', { error })}</p>{:else}<Skeleton />{/if}
  </PageShell>
{:else}
  <PageShell
    title={s.office.name}
    eyebrow={$t('opanel.eyebrow')}
    sub={$t(`opanel.state.${s.health.state}`)}
    rows="auto minmax(0, 1fr)"
    cols="minmax(0, 1.25fr) minmax(0, 1fr) minmax(0, .9fr)"
    cls="op"
  >
    <svelte:fragment slot="tiles">
      <StatTile value={s.activity.running} label={$t('opanel.tile.running')} color={PALETTE.cyan} live={s.activity.running > 0} />
      <StatTile value={waiting} label={$t('opanel.tile.waiting')} color={PALETTE.gold} alert={waiting > 0} />
      <StatTile value={compact(s.activity.runs_24h)} label={$t('opanel.tile.runs')} color={PALETTE.emerald} />
      <StatTile value={s.activity.failed_24h} label={$t('opanel.tile.failed')} color={s.activity.failed_24h ? PALETTE.rose : PALETTE.slate} />
      {#if s.activity.cost_7d != null}
        <StatTile value={money(s.activity.cost_7d)} label={$t('opanel.tile.cost')} color={PALETTE.violet} />
      {:else}
        <StatTile value={compact(s.activity.tokens_7d)} label={$t('opanel.tile.tokens')} color={PALETTE.violet} />
      {/if}
    </svelte:fragment>
    <svelte:fragment slot="actions">
      {#if projects.length > 1}
        <select class="pick" value={projectId} aria-label={$t('opanel.project')} on:change={(e) => go(officeId, e.currentTarget.value)}>
          <option value="">{$t('opanel.all_projects')}</option>
          {#each projects as p (p.project_id)}<option value={p.project_id}>{p.project.name}</option>{/each}
        </select>
      {/if}
      {#if s.page}<Btn variant="primary" href={s.page}>{$t('opanel.open.page', { name: pageName })}</Btn>{/if}
      <Btn href={`/agents-flow?office=${encodeURIComponent(s.office.id)}`}>{$t('opanel.open.world')}</Btn>
      <Btn on:click={() => go('')}>{$t('opanel.open.all')}</Btn>
    </svelte:fragment>

    <!-- The work: one line of stages, left to right. -->
    <section class="line" aria-label={$t('opanel.flow.title')} style="--hue: {hue}">
      {#if s.flow}
        <ol class="stations">
          {#each s.flow.stages as st, i (st.id)}
            {@const c = TONE_COLOR[st.tone ?? 'idle']}
            <li class="station" class:empty={!st.count} class:turn={st.tone === 'wait' && st.count > 0} style="--c: {c}">
              {#if st.tone === 'wait' && st.count > 0}
                <a class="stop" href={st.href ?? inboxHref(s.office.id, s.project_id)}>
                  <b>{compact(st.count)}</b><span>{st.label}</span>
                  <small>{st.hint ?? $t('opanel.flow.your_turn')}</small>
                </a>
              {:else}
                <div class="stop">
                  <b>{compact(st.count)}</b><span>{st.label}</span>
                  {#if st.hint}<small>{st.hint}</small>{/if}
                </div>
              {/if}
              {#if i < s.flow.stages.length - 1}<span class="track" class:moving={flows(s.flow.stages, i)} aria-hidden="true"></span>{/if}
            </li>
          {/each}
        </ol>
        {#if s.flow.side.some((x) => x.count > 0)}
          <ul class="siding">
            {#each s.flow.side.filter((x) => x.count > 0) as st (st.id)}
              <li class="ol-chip" style="--c: {TONE_COLOR[st.tone ?? 'bad']}">{st.count} {st.label}</li>
            {/each}
          </ul>
        {/if}
      {:else}
        <p class="noline">{$t('opanel.flow.none')}</p>
      {/if}
    </section>

    <Card title={$t('opanel.team.title')} count={s.team.length} color={PALETTE.cyan}>
      {#if !s.team.length}
        <p class="ol-empty">{$t('opanel.team.empty')}</p>
      {:else}
        <ul class="ol-list">
          {#each s.team as a (a.id)}
            <li class="ol-row agent" style="--oc: {STATE_COLOR[a.state]}">
              <span class="dot" class:pulse={a.state === 'running'} aria-hidden="true"></span>
              <span class="ol-row-txt">
                <b>{a.name}{#if a.role === 'manager'}<em class="lead">{$t('opanel.team.lead')}</em>{/if}</b>
                <small title={a.pause_reason || a.last_run?.error || ''}>
                  {#if a.state === 'blocked' && a.pause_reason}{a.pause_reason}
                  {:else if a.last_run}{$t('opanel.team.last')}: {runLabel(a.last_run.status)}, {ago(a.last_run.at)}
                  {:else}{$t('opanel.team.never')}{/if}
                </small>
              </span>
              <span class="when">
                <span class="st">{agentLabel(a.state)}</span>
                <small>
                  {#if a.state === 'off' || a.state === 'blocked'}—
                  {:else if a.next_run_at}{$t('opanel.team.next')}: {ago(a.next_run_at)}
                  {:else}{$t('opanel.team.no_schedule')}{/if}
                </small>
              </span>
              <span class="week" title={$t('opanel.team.week', { runs: a.runs_7d, failed: a.failed_7d })}>
                <b>{compact(a.runs_7d)}</b>{#if a.failed_7d}<i>{a.failed_7d}</i>{/if}
                <small>{a.cost_7d != null ? money(a.cost_7d) : compact(a.tokens_7d)}</small>
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </Card>

    <Card title={$t('opanel.inbox.title')} count={s.inbox.drafts + s.inbox.questions || ''} color={PALETTE.gold}>
      <svelte:fragment slot="head">
        <Btn small href={inboxHref(s.office.id, s.project_id)}>{$t('opanel.inbox.open')}</Btn>
      </svelte:fragment>
      <svelte:fragment slot="top">
        <div class="tally">
          <span class:has={s.inbox.drafts > 0}><b>{s.inbox.drafts}</b>{$t('opanel.inbox.drafts')}</span>
          <span class:has={s.inbox.questions > 0}><b>{s.inbox.questions}</b>{$t('opanel.inbox.questions')}</span>
          <span class:bad={s.inbox.failed > 0}><b>{s.inbox.failed}</b>{$t('opanel.inbox.failed')}</span>
          <span><b>{s.inbox.letters}</b>{$t('opanel.inbox.letters')}</span>
        </div>
      </svelte:fragment>
      {#if !s.inbox.items.length}
        <p class="ol-empty">{$t('opanel.inbox.empty')}</p>
      {:else}
        <ul class="ol-list">
          {#each s.inbox.items as it (it.id)}
            <li>
              <a class="ol-row" style="--oc: {PALETTE.gold}" href={inboxHref(s.office.id, null, it.id)}>
                <span class="ol-row-txt"><b>{it.title}</b><small>{it.channel} · {ago(it.created_at)}</small></span>
              </a>
            </li>
          {/each}
          {#if moreDrafts > 0}<li class="more">{$t('opanel.inbox.more', { n: moreDrafts })}</li>{/if}
        </ul>
      {/if}
    </Card>

    <div class="side">
      <Card title={$t('opanel.needs.title')} count={s.health.needs.length || ''} color={hue}>
        {#if !s.health.needs.length}
          <p class="fine"><span aria-hidden="true">✓</span> {$t('opanel.needs.ok')}</p>
        {:else}
          <ul class="needs">
            {#each s.health.needs as n (n.id)}
              <li class:block={n.severity === 'block'}>
                <span>{n.label}</span>
                {#if n.href}<a href={n.href}>{$t('opanel.needs.fix')}</a>{/if}
              </li>
            {/each}
          </ul>
        {/if}
      </Card>
      {#if s.results.length}
        <Card title={$t('opanel.results.title')} color={PALETTE.emerald} scroll={false}>
          <dl class="results">
            {#each s.results as r (r.id)}
              {@const v = resultText(r)}
              <div title={r.hint ?? ''}>
                <dd class:none={v == null}>{v ?? $t('opanel.results.none')}</dd>
                <dt>{r.label}{#if r.hint}<small>{r.hint}</small>{/if}</dt>
              </div>
            {/each}
          </dl>
        </Card>
      {/if}
    </div>
  </PageShell>
{/if}

<style>
  /* ---- directory */
  .dir { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
  .door {
    width: 100%; display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border-radius: 14px; text-align: left; font: inherit; color: var(--text-1); cursor: pointer;
    background: radial-gradient(120% 120% at 0% 0%, color-mix(in srgb, var(--oc) 9%, transparent), transparent 55%), var(--surface-1);
    border: 1px solid color-mix(in srgb, var(--oc) 22%, var(--border)); transition: border-color .15s;
  }
  .door:hover { border-color: color-mix(in srgb, var(--oc) 60%, transparent); }
  .door:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
  .door-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; }
  .door-top b { font: 700 16px/1.2 var(--font-display); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .door-line { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12.5px; color: var(--text-3); }
  .door-line .live { color: #67e8f9; }
  .door-line .you { color: var(--gold); font-weight: 700; }

  /* ---- the line of work */
  .line {
    grid-column: 1 / -1; display: flex; flex-direction: column; gap: 10px; padding: 16px 18px 14px; border-radius: 16px;
    background: linear-gradient(180deg, color-mix(in srgb, var(--hue) 5%, var(--surface-1)), var(--surface-1));
    border: 1px solid color-mix(in srgb, var(--hue) 18%, var(--border));
  }
  .stations { list-style: none; margin: 0; padding: 2px 2px 6px; display: flex; align-items: stretch; min-width: 0; overflow-x: auto; }
  .station { flex: 1 1 0; min-width: 148px; display: flex; align-items: center; }
  .station:last-child { min-width: 120px; }
  .stop {
    flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; padding: 8px 12px 9px; border-radius: 12px; color: var(--text-1); text-decoration: none;
    border: 1px solid color-mix(in srgb, var(--c) 34%, transparent); background: color-mix(in srgb, var(--c) 9%, var(--surface-2));
  }
  .stop b { font: 800 30px/1 var(--font-display); font-variant-numeric: tabular-nums; color: color-mix(in srgb, var(--c) 78%, white); }
  .stop span { font: 700 12.5px/1.3 var(--font-body); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .stop small { font-size: 11px; line-height: 1.3; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .station.empty .stop { border-style: dashed; background: transparent; }
  .station.empty .stop b { color: var(--text-3); }
  .station.turn .stop { border-color: var(--c); box-shadow: 0 0 0 1px var(--c), 0 0 22px color-mix(in srgb, var(--c) 30%, transparent); cursor: pointer; }
  .station.turn .stop small { color: var(--c); font-weight: 700; }
  a.stop:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
  .track { flex: none; width: 26px; height: 2px; margin: 0 2px; border-radius: 2px; background: color-mix(in srgb, var(--text-3) 35%, transparent); }
  .track.moving {
    background: repeating-linear-gradient(90deg, var(--c) 0 6px, transparent 6px 12px); background-size: 12px 2px;
    animation: move 0.9s linear infinite;
  }
  @keyframes move { to { background-position: 12px 0; } }
  .siding { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
  .noline { margin: 0; color: var(--text-2); font-size: 13px; line-height: 1.5; max-width: 70ch; }

  /* ---- team */
  .agent { gap: 12px; }
  .dot { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--oc); box-shadow: 0 0 10px var(--oc); }
  .dot.pulse { animation: pulse 1.4s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: .35; } }
  .lead { margin-left: 7px; font: 800 9.5px var(--font-body); font-style: normal; letter-spacing: .04em; color: var(--gold); }
  .when { flex: none; display: flex; flex-direction: column; align-items: flex-end; min-width: 92px; }
  .when .st { font: 700 11.5px var(--font-body); color: color-mix(in srgb, var(--oc) 75%, white); }
  .when small, .week small { font-size: 10.5px; color: var(--text-3); white-space: nowrap; }
  .week { flex: none; display: flex; flex-flow: row wrap; justify-content: flex-end; align-items: baseline; min-width: 46px; font-variant-numeric: tabular-nums; }
  .week b { font: 700 13px var(--font-display); }
  .week i { margin-left: 4px; font-style: normal; font-size: 11px; font-weight: 700; color: #fb7185; }
  .week small { flex-basis: 100%; text-align: right; }

  /* ---- inbox */
  .tally { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
  .tally span { display: flex; flex-direction: column; gap: 1px; padding: 6px 8px; border-radius: 9px; background: var(--surface-2); font-size: 10.5px; line-height: 1.25; color: var(--text-3); }
  .tally b { font: 800 17px/1.1 var(--font-display); color: var(--text-2); font-variant-numeric: tabular-nums; }
  .tally .has b { color: var(--gold); }
  .tally .bad b { color: #fb7185; }
  .more { padding: 4px 10px; font-size: 11.5px; color: var(--text-3); }

  /* ---- health and results */
  .side { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .side > :global(.ol-card:first-child) { flex: 1; min-height: 0; }
  .fine { margin: 0; font-size: 13px; color: #6ee7b7; }
  .needs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .needs li { display: flex; align-items: flex-start; gap: 10px; padding: 8px 10px; border-radius: 10px; font-size: 12.5px; line-height: 1.45; border-left: 3px solid var(--gold); background: color-mix(in srgb, var(--gold) 7%, var(--surface-2)); }
  .needs li.block { border-left-color: #F43F5E; background: color-mix(in srgb, #F43F5E 9%, var(--surface-2)); }
  .needs span { flex: 1; min-width: 0; }
  .needs a { flex: none; font-weight: 700; font-size: 12px; color: #93c5fd; text-decoration: none; }
  .needs a:hover { text-decoration: underline; }
  .needs a:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; border-radius: 3px; }
  .results { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; }
  .results div { display: flex; flex-direction: column; min-width: 0; }
  .results dd { margin: 0; font: 800 20px/1.15 var(--font-display); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .results dd.none { font: 600 12.5px/1.9 var(--font-body); color: var(--text-3); }
  .results dt { font-size: 11.5px; color: var(--text-2); }
  .results dt small { display: block; font-size: 10.5px; color: var(--text-3); }

  .pick { height: 32px; padding: 0 10px; border-radius: 9px; font: inherit; font-size: 12.5px; color: var(--text-1); background: var(--surface-2); border: 1px solid var(--border); }
  .pick:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }

  @media (max-width: 1100px) { .side > :global(.ol-card:first-child) { flex: none; } }
  @media (prefers-reduced-motion: reduce) { .track.moving, .dot.pulse { animation: none; } }
</style>
