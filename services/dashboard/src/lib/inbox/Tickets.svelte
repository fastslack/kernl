<script lang="ts">
  /**
   * The Inbox's «In progress» and «Resolved» views: the open or the closed tickets on the left; on the right all the
   * picked one kept — its data and each state it went through, how long it stayed there and what happened meanwhile,
   * with its parts told the same way. An open one also says who has it now, and the view keeps itself up to date.
   */
  import type { ComponentProps } from 'svelte';
  import { onDestroy, onMount, tick } from 'svelte';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import Title from './Title.svelte';
  import TicketPath from './TicketPath.svelte';
  import TrackSteps from '$lib/outbox/TrackSteps.svelte';
  import { trackOfTicket, type Track } from '$lib/outbox/track.js';
  import { renderMarkdown } from '$lib/workspace-md.js';
  import { t, dateLocale } from '$lib/i18n/index.js';
  import { ago, projectHue, rich, type OutboxProject } from '$lib/outbox/view.js';
  import { isQuiet, lasted, linkOf, mrOf, numberOf, stateName, toneOf, type OpenTicket, type ResolvedTicket, type TicketHistory } from './resolved.js';

  export let mode: 'progress' | 'resolved';
  export let search = '';
  export let project = '';
  export let projects: OutboxProject[] = [];
  /** Agent names by slug. */
  export let agents: Record<string, string> = {};
  /** The engine's actions, over the socket or HTTP. */
  export let ask: <T>(action: string, args: Record<string, unknown>) => Promise<T>;
  /** The open ticket: `?ticket=` keeps it in the address. */
  export let selected = '';
  /** Who has an open ticket and how to answer it, from the page's live feed. */
  export let follow: ((track: Track, titles: string[]) => Pick<ComponentProps<TrackSteps>, 'holder' | 'step' | 'onAgent' | 'onAnswer'>) | null = null;
  /** Changes when a run starts or ends: read the board then, not at the next round. */
  export let pulse = 0;

  const PAGE = 50;
  const EVERY = 20_000;
  const open = mode === 'progress';
  const STATES = open
    ? ([['', 'inbox.resolved.all'], ['waiting', 'inbox.progress.state.waiting'], ['stuck', 'inbox.progress.state.stuck'], ['moving', 'inbox.progress.state.moving']] as const)
    : ([['', 'inbox.resolved.all'], ['done', 'inbox.resolved.state.done'], ['discarded', 'inbox.resolved.state.discarded'], ['reverted', 'inbox.resolved.state.reverted']] as const);
  type Listed = ResolvedTicket & Partial<OpenTicket>;
  type Page = { tickets: Listed[]; counts: Record<string, number>; total: number };

  let state: string = '';
  let list: Listed[] = [];
  let counts: Record<string, number> = {};
  let total = 0;
  let loading = true;
  let failed = false;
  let more = false;
  let history: TicketHistory | null = null;
  let historyFailed = false;
  let technical = false;
  let reading = !!selected;
  let detail: HTMLElement;
  let turn = 0;
  let now = Date.now();
  let wait: ReturnType<typeof setTimeout> | undefined;

  async function load(append = false) {
    const mine = append ? turn : ++turn;
    if (append) more = true; else loading = true;
    try {
      const r = await ask<Page>(open ? 'devops.openTickets' : 'devops.resolvedTickets', { q: search, project_id: project, state, limit: PAGE, offset: append ? list.length : 0 });
      if (mine !== turn) return;
      // A ticket that closed since the last page pushes the rest down: the repeated one is dropped.
      list = append ? [...list, ...r.tickets.filter((x) => !list.some((y) => y.id === x.id))] : r.tickets;
      counts = r.counts; total = r.total; failed = false;
      if (!append && !selected && list.length && !matchMedia('(max-width: 900px)').matches) selected = list[0].id;
    } catch { if (mine === turn) failed = true; }
    finally { if (mine === turn) loading = false; more = false; }
  }
  // Typing waits for a pause; picking a filter does not.
  let asked: string | null = null;
  function changed(q: string, rest: string) {
    clearTimeout(wait);
    const typed = asked !== null && asked !== q;
    asked = q; void rest;
    if (typed) wait = setTimeout(() => void load(), 250); else void load();
  }
  $: changed(search, `${project}|${state}`);
  /** What is on screen, read again in place: nothing blinks, scrolls or closes, and a failed round changes nothing. */
  async function refresh() {
    if (document.hidden || loading || more) return;
    const mine = turn, id = selected;
    const [page, h] = await Promise.all([
      ask<Page>('devops.openTickets', { q: search, project_id: project, state, limit: Math.max(PAGE, list.length) }).catch(() => null),
      id ? ask<TicketHistory>('devops.ticketHistory', { id }).catch(() => null) : null,
    ]);
    now = Date.now();
    if (page && mine === turn) { list = page.tickets; counts = page.counts; total = page.total; failed = false; }
    if (h && id === selected) { history = h; historyFailed = false; }
  }
  let every: ReturnType<typeof setInterval> | undefined;
  onMount(() => { if (open) every = setInterval(() => void refresh(), EVERY); });
  let beat = pulse;
  $: if (open && pulse !== beat) { beat = pulse; void refresh(); }
  onDestroy(() => { clearTimeout(wait); clearInterval(every); turn++; });

  async function read(id: string) {
    history = null; historyFailed = false;
    if (!id) return;
    try {
      const h = await ask<TicketHistory>('devops.ticketHistory', { id });
      if (id === selected) { history = h; detail?.scrollTo?.(0, 0); }
    } catch { if (id === selected) historyFailed = true; }
  }
  $: void read(selected);

  function pick(id: string) { selected = id; reading = true; }
  function back() { reading = false; void tick().then(() => document.querySelector<HTMLElement>('.rs-row.on')?.focus()); }

  const when = (iso: string, loc: string) => (iso ? new Date(iso).toLocaleString(loc, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');
  $: nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? '';
  $: all = Object.values(counts).reduce((a, b) => a + b, 0);
  $: tk = history?.ticket ?? null;
  $: began = tk ? tk.events[0]?.at || tk.created_at : '';
  /** An open one's progress; one that closed while it was being read has none. */
  $: live = open && tk && !['done', 'closed'].includes(toneOf(tk.state)) ? trackOfTicket(tk, history?.parts ?? [], $t) : null;
  $: following = live && tk ? follow?.(live, [tk.title, ...(history?.parts ?? []).map((p) => p.title)]) ?? {} : {};
  $: facts = tk ? ([
    ['opened', when(began, $dateLocale)], ['closed', live ? '' : when(tk.state_since, $dateLocale)],
    ['open_for', live ? lasted(now - Date.parse(began), $t) : ''], ['here_for', live?.since ? lasted(now - Date.parse(live.since), $t) : ''],
    ['took', live ? '' : lasted(Date.parse(tk.state_since) - Date.parse(began), $t)],
    ['coder', tk.coder_slug && (agents[tk.coder_slug] ?? tk.coder_slug)], ['attempts', tk.attempts ? String(tk.attempts) : ''],
    ['branch', tk.branch], ['commit', tk.merged_sha.slice(0, 9)],
  ] as const).filter(([, v]) => v) : [];
</script>

<div class="rs" class:reading>
  <section class="rs-list" aria-label={$t(`inbox.view.${mode}`)}>
    <div class="rs-head">
      <span class="rs-n">{#each rich($t(`inbox.${mode}.count`), { n: total.toLocaleString($dateLocale) }) as p}{#if p.b}<b>{p.s}</b>{:else}{p.s}{/if}{/each}</span>
      <div class="ol-seg" role="radiogroup" aria-label={$t('inbox.resolved.filter')}>
        {#each STATES as [s, label] (s)}
          {#if !s || counts[s] || state === s}
            <button role="radio" aria-checked={state === s} class:on={state === s} on:click={() => (state = s)}>{$t(label)} <small>{s ? counts[s] ?? 0 : all}</small></button>
          {/if}
        {/each}
      </div>
    </div>
    {#if failed}
      <p class="ol-empty" role="alert">{$t(`inbox.${mode}.failed`)} <button class="ol-btn ghost" on:click={() => load()}>{$t('ux.retry')}</button></p>
    {:else if loading && !list.length}
      <div class="pad"><Skeleton variant="rows" rows={7} /></div>
    {:else if !list.length}
      <p class="ol-empty">{$t(`inbox.${mode}.empty`)}</p>
    {:else}
      <ul class:dim={loading}>
        {#each list as x (x.id)}
          <li>
            <button class="rs-row tone-{toneOf(x.now ?? x.state)}" class:on={selected === x.id} aria-current={selected === x.id} on:click={() => pick(x.id)}>
              <b title={x.title}><Title title={x.title} /></b>
              <small>
                {#if x.state !== 'done'}<span class="pill">{stateName(x.now ?? x.state, $t)}</span>{/if}
                <span class="num">{numberOf(x)}</span>
                {#if nameOf(x.project_id)}<span style="color:{projectHue(projects, x.project_id)}">{nameOf(x.project_id)}</span>{/if}
                {#if x.parts && open}<span>{$t('inbox.track.parts', { done: x.parts_done ?? 0, n: x.parts })}</span>
                {:else if x.parts}<span>{$t(x.parts === 1 ? 'inbox.resolved.part_n.one' : 'inbox.resolved.part_n.other', { n: x.parts })}</span>{/if}
                {#if x.now_since && isQuiet({ group: x.group ?? 'moving', now_since: x.now_since }, now)}
                  <time class="quiet" datetime={x.now_since} title={when(x.now_since, $dateLocale)}>{$t('inbox.progress.quiet', { ago: ago(x.now_since, $t) })}</time>
                {:else}<time datetime={x.now_since ?? x.state_since} title={when(x.now_since ?? x.state_since, $dateLocale)}>{ago(x.now_since ?? x.state_since, $t)}</time>{/if}
              </small>
            </button>
          </li>
        {/each}
      </ul>
      {#if list.length < total}<button class="ol-btn ghost rs-more" disabled={more || loading} on:click={() => load(true)}>{more ? '…' : $t('inbox.resolved.more')}</button>{/if}
    {/if}
  </section>

  <section class="rs-detail" aria-label={$t('inbox.detail.label')} bind:this={detail}>
    <button class="rs-back ol-btn ghost" on:click={back}>← {$t(`inbox.view.${mode}`)}</button>
    {#if !selected}
      <p class="ol-empty">{$t('inbox.resolved.pick')}</p>
    {:else if historyFailed}
      <p class="ol-empty" role="alert">{$t(`inbox.${mode}.failed`)} <button class="ol-btn ghost" on:click={() => read(selected)}>{$t('ux.retry')}</button></p>
    {:else if !tk || !history}
      <div class="pad"><Skeleton variant="rows" rows={6} /></div>
    {:else}
      <header class="tone-{toneOf(tk.state)}">
        <p class="top"><span class="pill">{stateName(tk.state, $t)}</span><span class="num">{numberOf(tk)}</span>{#if nameOf(tk.project_id)}<span style="color:{projectHue(projects, tk.project_id)}">{nameOf(tk.project_id)}</span>{/if}</p>
        <h2><Title title={tk.title} /></h2>
        {#if linkOf(tk.external_url) || (linkOf(tk.pr_url) && !live)}
          <p class="links">
            {#if linkOf(tk.external_url)}<a href={tk.external_url} target="_blank" rel="noreferrer">{$t('inbox.track.see_issue')}</a>{/if}
            {#if linkOf(tk.pr_url) && !live}<a href={tk.pr_url} target="_blank" rel="noreferrer">{mrOf(tk.pr_url)}</a>{/if}
          </p>
        {/if}
      </header>
      {#if live}<div class="now"><TrackSteps track={{ ...live, prs: live.prs.filter(linkOf) }} {...following} /></div>{/if}
      <dl>
        {#each facts as [k, v] (k)}<div class:code={k === 'branch' || k === 'commit'}><dt>{$t(k === 'open_for' || k === 'here_for' ? `inbox.progress.${k}` : `inbox.resolved.${k}`)}</dt><dd>{v}</dd></div>{/each}
      </dl>
      {#if tk.body}<details class="body"><summary>{$t('inbox.resolved.request')}</summary><div class="md">{@html renderMarkdown(tk.body)}</div></details>{/if}
      <div class="h">
        <h3>{$t('inbox.resolved.path')}</h3>
        <label><input type="checkbox" bind:checked={technical} /> {$t('inbox.resolved.technical')}</label>
      </div>
      <TicketPath ticket={tk} {technical} now={live ? now : 0} />
      {#if history.parts.length}
        <div class="h"><h3>{$t('inbox.resolved.parts')}</h3></div>
        {#each history.parts as p (p.id)}
          <details class="part tone-{toneOf(p.state)}">
            <summary><span class="pill">{stateName(p.state, $t)}</span><b>{p.part || p.title}</b>
              {#if p.events.length}<small>{lasted((live && !['done', 'closed'].includes(toneOf(p.state)) ? now : Date.parse(p.state_since)) - Date.parse(p.events[0].at), $t)}</small>{/if}</summary>
            {#if linkOf(p.pr_url)}<p class="links"><a href={p.pr_url} target="_blank" rel="noreferrer">{mrOf(p.pr_url)}</a></p>{/if}
            <TicketPath ticket={p} {technical} now={live ? now : 0} />
          </details>
        {/each}
      {/if}
    {/if}
  </section>
</div>

<style>
  .rs { flex: 1; min-height: 0; display: grid; grid-template: minmax(0, 1fr) / minmax(340px, 42%) minmax(0, 1fr); gap: 6px; }
  section { min-height: 0; min-width: 0; overflow: auto; border-radius: 9px; border: 1px solid var(--border); background: var(--surface-1); }
  .pad { padding: 10px; }
  .tone-done { --c: #34D399; } .tone-stuck { --c: #F43F5E; } .tone-closed { --c: #94A3B8; } .tone-live { --c: #22D3EE; } .tone-wait { --c: #FBBF24; }
  .rs-head { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; min-height: 30px; box-sizing: border-box; padding: 1px 4px 1px 12px; background: var(--surface-1); border-bottom: 1px solid var(--border); }
  .rs-n { font-size: 11.5px; color: var(--text-2); } .rs-n b { font: 800 15px var(--font-display); color: var(--text-1); }
  .rs-head .ol-seg { flex-wrap: wrap; max-width: 100%; }
  .rs-head small { opacity: .7; font-variant-numeric: tabular-nums; }
  ul { list-style: none; margin: 0; padding: 0; transition: opacity .15s; } .dim { opacity: .55; }
  .rs-row { display: grid; gap: 2px; width: 100%; padding: 5px 10px 5px 9px; border: 0; border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent); border-left: 3px solid color-mix(in srgb, var(--c) 45%, transparent); background: none; color: var(--text-1); font: inherit; text-align: left; cursor: pointer; }
  .rs-row:hover { background: color-mix(in srgb, var(--c) 6%, transparent); }
  .rs-row.on { border-left-color: var(--c); background: color-mix(in srgb, var(--c) 13%, transparent); }
  .rs-row b { min-width: 0; font: 600 13px/18px var(--font-body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rs-row > * { min-width: 0; } .rs-row .pill { font-size: 10.5px; line-height: 13px; padding: 0 6px; }
  .rs-row small { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; font-size: 11px; line-height: 15px; color: var(--text-2); }
  .rs-row time { margin-left: auto; }
  .quiet { color: #FBBF24; }
  .now { padding: 10px 14px 0; }
  .num { font: 600 11.5px var(--font-mono, monospace); color: #93c5fd; }
  .rs-row time, .part small { font-family: var(--font-mono); font-size: 10.5px; }
  .rs-row small > span[style], .top > span[style] { font: 700 11.5px var(--font-display); }
  .rs-more { display: block; margin: 12px auto; }
  .pill { flex: none; padding: 1px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; color: color-mix(in srgb, var(--c) 70%, var(--text-1)); background: color-mix(in srgb, var(--c) 15%, transparent); border: 1px solid color-mix(in srgb, var(--c) 40%, transparent); }
  header { padding: 8px 12px; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--c) 6%, transparent); }
  .top, .links { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin: 0; font-size: 11.5px; color: var(--text-2); }
  .links { margin-top: 3px; } .links a { color: #93c5fd; font-weight: 600; }
  h2 { margin: 3px 0 0; font: 750 17px/22px var(--font-display); letter-spacing: -.02em; color: var(--text-1); overflow-wrap: anywhere; }
  dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 5px 14px; margin: 0; padding: 7px 12px; border-bottom: 1px solid var(--border); }
  dl .code { grid-column: span 2; }
  dt { font-size: 11px; line-height: 14px; color: var(--text-3); } dd { margin: 0; font: 700 13px/18px var(--font-display); color: var(--text-1); overflow-wrap: anywhere; } .code dd { font: 11.5px/16px var(--font-mono, monospace); }
  .h { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 14px; padding: 8px 12px 0; }
  h3 { margin: 0; font: 800 14px var(--font-display); color: var(--text-1); }
  label { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-2); cursor: pointer; }
  .body { padding: 6px 12px; border-bottom: 1px solid var(--border); }
  summary { cursor: pointer; font-size: 12px; color: var(--text-1); }
  .md { margin-top: 10px; max-width: 80ch; overflow-wrap: anywhere; font-size: 12.5px; line-height: 1.55; color: var(--text-2); }
  .md :global(:is(h1, h2, h3, h4)) { margin: 14px 0 4px; font: 700 13px var(--font-display); color: var(--text-1); }
  .md :global(pre) { overflow: auto; padding: 10px; border-radius: 8px; background: var(--surface-2); } .md :global(code) { font: 12.5px var(--font-mono, monospace); }
  .part { margin: 5px 12px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); }
  .part:last-child { margin-bottom: 14px; }
  .part summary b { margin: 0 8px; font-weight: 600; } .part summary small { color: var(--text-2); font-size: 11px; }
  .rs-back { display: none; margin: 10px 12px 0; }
  button:focus-visible, summary:focus-visible, a:focus-visible { outline: 2px solid var(--gold); outline-offset: -2px; }
  @media (max-width: 900px) {
    .rs { grid-template-columns: minmax(0, 1fr); }
    .rs:not(.reading) .rs-detail, .rs.reading .rs-list { display: none; }
    .rs-back { display: inline-flex; min-height: 40px; }
    .rs-head button { min-height: 36px; }
  }
</style>
