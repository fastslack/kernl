<!--
  OfficeToday — the office on one screen: what waits on the operator (one inbox), who is working right now, and
  the office's own pulse (its counters, its recent movements and its flow) when its panels place views here.
-->
<script lang="ts">
	import { t } from '$lib/i18n/index.js';
	import Icon from '$lib/components/ui/Icon.svelte';
	import OfficeInbox from './OfficeInbox.svelte';
	import PanelHost from '$lib/components/panels/PanelHost.svelte';
	import type { RailAgent } from '$lib/office/rail-model.js';
	import type { InboxItem, InboxQuestion } from '$lib/office/inbox.js';
	import { hueOf } from '$lib/panels/look.js';

	export let flowId: string;
	export let color = '#22D3EE';
	export let agents: RailAgent[] = [];
	export let questions: InboxQuestion[] = [];
	export let agentNames: Record<string, string> = {};
	export let onChanged: () => void = () => {};
	export let extInbox: InboxItem[] = [];
	export let onAct: (item: InboxItem, action: string, note: string) => Promise<void> = async () => {};
	export let onOpen: (item: InboxItem) => void = () => {};
	export let repoOf: (subject: string) => string | undefined = () => undefined;
	/** The office's panel views placed on Today, by component (null: none). */
	export let todayViews: { kpis: string | null; timeline: string | null; board: string | null } = { kpis: null, timeline: null, board: null };
	export let onOpenWork: (viewId: string) => void = () => {};
	export let onOpenTeam: () => void = () => {};

	$: workingNow = agents.filter((a) => a.state === 'working');
	$: waiting = questions.length + extInbox.filter((i) => !(i.subject && questions.some((q) => q.subject_key === i.subject))).length;
	$: side = !!(todayViews.timeline || todayViews.board);
	const STATE_HUE: Record<string, string> = { working: '#34D399', waiting: '#FBBF24', error: '#F87171', paused: '#64748B' };
	const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
</script>

<div class="td" style:--oc={color}>
	<header class="td-top">
		<span class="ol-kpi td-kpi" style="--c:#FBBF24"><b>{waiting}</b><small>{$t('office.today.waiting')}</small></span>
		<span class="ol-kpi td-kpi" style="--c:#34D399"><b>{workingNow.length}</b><small>{$t('office.today.working')}</small></span>
		<button type="button" class="ol-kpi td-kpi" style="--c:#A78BFA" on:click={onOpenTeam}><b>{agents.length}</b><small>{$t('office.today.team')}</small></button>
		{#if todayViews.kpis}
			<div class="td-panelkpis"><PanelHost {flowId} only={todayViews.kpis} place="today" /></div>
		{/if}
	</header>

	<div class="td-body" class:side class:wide={!!todayViews.board}>
		<section class="ol-card td-inbox" style="--oc:#FBBF24">
			<h3 class="ol-h">{$t('office.today.waiting')}{#if waiting > 0}<em>{waiting}</em>{/if}</h3>
			<div class="td-fill">
				<OfficeInbox {questions} items={extInbox} {agentNames} {color} {repoOf} {onChanged} {onAct} {onOpen} />
			</div>
		</section>

		<div class="td-right">
			<section class="ol-card td-working" style="--oc:#34D399">
				<h3 class="ol-h">{$t('office.today.working')}{#if workingNow.length > 0}<em>{workingNow.length}</em>{/if}</h3>
				{#if workingNow.length === 0}
					<p class="k-help td-idle">{$t('office.today.idle')}</p>
				{:else}
					<ul class="td-agents">
						{#each workingNow as a (a.id)}
							<li style:--c={hueOf(a.name)}>
								<span class="ol-mark td-av" aria-hidden="true">{initials(a.name)}</span>
								<span class="td-name">{a.name}</span>
								<span class="ol-st live" style:--sc="#34D399"><i aria-hidden="true"></i>{$t('office.state.working')}</span>
							</li>
						{/each}
					</ul>
				{/if}
			</section>

			{#if !side}
				<section class="ol-card td-team" style="--oc:#A78BFA">
					<h3 class="ol-h">{$t('office.today.team')}<em>{agents.length}</em>
						<button type="button" class="ol-btn ghost td-go" on:click={onOpenTeam}>{$t('office.today.open')}<Icon name="chev-r" size={12} /></button>
					</h3>
					<ul class="td-agents">
						{#each agents as a (a.id)}
							<li style:--c={hueOf(a.name)}>
								<span class="ol-mark td-av" aria-hidden="true">{initials(a.name)}</span>
								<span class="td-name">{a.name}</span>
								{#if a.state !== 'idle'}<span class="ol-st" class:live={a.state === 'working'} style:--sc={STATE_HUE[a.state] ?? '#94A3B8'}><i aria-hidden="true"></i>{$t(`office.state.${a.state}`)}</span>{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			{#if todayViews.board}
				<section class="ol-card td-track" style="--oc:#22D3EE">
					<h3 class="ol-h">{$t('office.today.track')}
						<button type="button" class="ol-btn ghost td-go" on:click={() => todayViews.board && onOpenWork(todayViews.board)}>{$t('office.today.open_work')}<Icon name="chev-r" size={12} /></button>
					</h3>
					<div class="td-fill"><PanelHost {flowId} only={todayViews.board} place="today" compact /></div>
				</section>
			{/if}
			{#if todayViews.timeline}
				<section class="ol-card td-moves" style="--oc:#F472B6">
					<h3 class="ol-h">{$t('office.today.moves')}</h3>
					<div class="td-fill"><PanelHost {flowId} only={todayViews.timeline} place="today" compact /></div>
				</section>
			{/if}
		</div>
	</div>
</div>

<style>
	.td { display: flex; flex-direction: column; gap: 10px; height: 100%; min-height: 0; padding-top: 12px; box-sizing: border-box; }
	.td-top { display: flex; align-items: stretch; gap: 8px; flex-wrap: wrap; flex: none; }
	.td-kpi { min-width: 110px; }
	.td-panelkpis { flex: 1; min-width: 260px; }
	.td-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) minmax(240px, 300px); gap: 10px; }
	.td-body.side { grid-template-columns: minmax(0, 1.25fr) minmax(300px, 1fr); }
	/* The office's flow on Today needs width: the 3D track reads at about 40% of the modal, not in a rail. */
	.td-body.wide { grid-template-columns: minmax(0, 1.6fr) minmax(300px, 1fr); }
	.td-inbox, .td-working, .td-track, .td-moves { display: flex; flex-direction: column; min-height: 0; margin: 0; }
	.td-fill { flex: 1; min-height: 0; position: relative; }
	.td-right { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
	.td-working { flex: 0 1 auto; max-height: 34%; }
	.td-team { flex: 1; min-height: 0; display: flex; flex-direction: column; margin: 0; }
	.td-track { flex: 1.8; min-height: 220px; }
	.td-moves { flex: 1; }
	.td-idle { margin: 4px 0 0; }
	.td-agents { list-style: none; margin: 4px 0 0; padding: 0; overflow: auto; min-height: 0; display: grid; gap: 4px; }
	.td-agents li { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 8px; background: color-mix(in srgb, var(--c) 7%, transparent); font-size: 12.5px; min-width: 0; }
	.td-av { width: 24px; height: 24px; font-size: 10px; flex: none; }
	.td-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.td-go { margin-left: auto; padding: 0 8px; height: 22px; min-height: 0; font-size: 11px; }
	.td :global(.ol-h) { display: flex; align-items: center; gap: 6px; }
	/* A short screen keeps the flow readable: the movements stay one click away, in Work. */
	@media (max-height: 860px) { .td-moves { display: none; } }
	@media (max-width: 900px) { .td-body, .td-body.side, .td-body.wide { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) auto; } .td-right { max-height: 40%; } }
</style>
