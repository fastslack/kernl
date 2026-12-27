<script lang="ts">
  // The team: what runs right now, then each agent's latest result, for every office or the one chosen.
  import Icon from '$lib/components/ui/Icon.svelte';
  import { t, dateLocale } from '$lib/i18n/index.js';
  import { activity, latestByAgent, type OfficeRun, type OfficeSummary } from '$lib/today';
  import { runPreview } from '$lib/run-preview';
  import { goalParts } from '$lib/goal-parts';

  export let summary: OfficeSummary | null = null;
  /** The office chosen, '' for all. */
  export let office = '';
  export let choose: (id: string) => void = () => {};

  const PALETTE = ['#A78BFA', '#22D3EE', '#FBBF24', '#34D399', '#F472B6', '#60A5FA'];
  function offices(data: OfficeSummary | null) {
    const sizes = new Map<string, number>();
    for (const a of data?.agents ?? []) sizes.set(a.flow_id, (sizes.get(a.flow_id) ?? 0) + 1);
    return (data?.flows ?? []).map((f, i) => ({
      ...f, count: sizes.get(f.id) ?? 0,
      hue: f.color && /^#[a-f0-9]{6}$/i.test(f.color) ? f.color : PALETTE[i % PALETTE.length],
    })).sort((a, b) => b.count - a.count);
  }
  $: list = offices(summary);
  $: byId = new Map(list.map((f) => [f.id, f]));
  $: view = summary ? activity(summary, office) : null;
  $: rows = view ? [...view.running.map((run: OfficeRun) => ({ run, times: 1, live: true })), ...latestByAgent(view.recent).map((r) => ({ ...r, live: false }))] : [];
  $: time = new Intl.DateTimeFormat($dateLocale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
</script>

<section class="ol-card team" style="--oc:#A78BFA">
  <h2 class="ol-h">
    <Icon name="users" /> {$t('today.team')}
    {#if view?.running.length}<span class="ol-st live" style="--sc:#22D3EE"><i></i>{$t('today.runningN', { n: view.running.length })}</span>{/if}
    <select class="ol-select" aria-label={$t('today.choose')} value={office} on:change={(e) => choose(e.currentTarget.value)}>
      <option value="">{$t('today.all')}</option>
      {#each list as f (f.id)}<option value={f.id}>{f.name} · {f.count}</option>{/each}
    </select>
  </h2>
  <div class="scroll">
    {#if !view}
      {#each Array(6) as _, i}<div class="sk" style="--i:{i}" aria-hidden="true"></div>{/each}
    {:else}
      {#each rows as { run, times, live } (run.id)}
        {@const date = run.completed_at || run.started_at}
        {@const agent = view.agents.get(run.agent_id)}
        {@const flow = byId.get(agent?.flow_id ?? '')}
        <a class="run" class:live style="--oc:{live ? '#22D3EE' : flow?.hue ?? '#A78BFA'}" href={'/agents-flow?agent=' + encodeURIComponent(run.agent_id)} title={$t('today.open')}>
          <span class="ol-mark" aria-hidden="true">{agent?.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
          <span class="tx">
            <span class="top">
              <b>{agent?.name}</b>
              {#if times > 1}<span class="times" title={$t('today.times', { n: times })}>×{times}</span>{/if}
              <span class="ol-st" class:live style="--sc:{live ? '#22D3EE' : run.status === 'failed' ? '#FB7185' : '#34D399'}" title={$t(live ? 'today.running' : run.status === 'failed' ? 'today.failed' : 'today.complete')}>
                <i></i>{#if live}{$t('today.running')}{:else if run.status === 'failed'}{$t('today.failed')}{:else}<span class="sr">{$t('today.complete')}</span>{/if}
              </span>
              {#if date && Number.isFinite(Date.parse(date))}<time>{time.format(new Date(date))}</time>{/if}
            </span>
            {#if flow && !office}<small>{flow.name}</small>{/if}
            <span class="say">{(live ? '' : runPreview(run.error || run.result)) || goalParts(run.goal || '').title || $t('today.open')}</span>
          </span>
        </a>
      {:else}
        <p class="none">{$t('today.empty')}</p>
      {/each}
    {/if}
  </div>
  <a class="all" href="/ai-overview">{$t('today.teamAll')} <Icon name="chev-r" size={13} /></a>
</section>

<style>
  .team { min-height: 0; padding: 12px 8px 10px 14px; gap: 8px; }
  h2 { flex: none; margin: 0 6px 0 0; font-size: 12px; color: color-mix(in srgb, var(--oc) 75%, white); }
  h2 .ol-st { text-transform: none; letter-spacing: 0; }
  h2 select { margin-left: auto; min-width: 0; max-width: 52%; height: 30px; text-transform: none; letter-spacing: 0; font-size: 12.5px; }
  .scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; padding-right: 6px; }
  .run { display: flex; gap: 11px; padding: 9px 6px; border-radius: 10px; color: var(--text-1); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent); transition: background .15s; }
  .run:hover { background: color-mix(in srgb, var(--oc) 9%, transparent); }
  .run.live { background: color-mix(in srgb, var(--oc) 8%, transparent); }
  .tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .top { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .top b { min-width: 0; font: 700 14px/1.3 var(--font-display); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .top .ol-st { margin-left: auto; }
  .times { flex: none; font: 600 11px var(--font-mono); color: var(--text-3); }
  time { flex: none; font: 12px var(--font-mono); color: var(--text-2); }
  .tx small { font-size: 12px; color: color-mix(in srgb, var(--oc) 55%, var(--text-2)); }
  .say { font-size: 13px; line-height: 1.45; color: color-mix(in srgb, var(--text-1) 40%, var(--text-2)); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .all { flex: none; display: inline-flex; align-items: center; gap: 4px; color: #67e8f9; font: 600 12.5px var(--font-body); text-decoration: none; }
  .all:hover { text-decoration: underline; }
  .none { font-size: 13px; color: var(--text-2); }
  .sk { height: 58px; margin-bottom: 7px; border-radius: 9px; background: var(--surface-2); opacity: calc(1 - var(--i) * .14); }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
</style>
