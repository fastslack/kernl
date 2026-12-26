<!--
  OfficeToday — what waits on the operator, across the whole width, and beside it the office's own pulse (its recent
  movements and its flow) only when its panels place views here. Who is in the office lives in the Team tab.
-->
<script lang="ts">
	import { t } from '$lib/i18n/index.js';
	import Icon from '$lib/components/ui/Icon.svelte';
	import OfficeInbox from './OfficeInbox.svelte';
	import PanelHost from '$lib/components/panels/PanelHost.svelte';
	import type { RailAgent } from '$lib/office/rail-model.js';
	import type { InboxItem, InboxQuestion } from '$lib/office/inbox.js';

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

	$: workingNow = agents.filter((a) => a.state === 'working');
	$: waiting = questions.length + extInbox.filter((i) => !(i.subject && questions.some((q) => q.subject_key === i.subject))).length;
	$: side = !!(todayViews.timeline || todayViews.board);
</script>

<div class="td" style:--oc={color}>
	<header class="td-top">
		<span class="ol-kpi td-kpi" style="--c:#FBBF24"><b>{waiting}</b><small>{$t('office.today.waiting')}</small></span>
		<span class="ol-kpi td-kpi" style="--c:#34D399"><b>{workingNow.length}</b><small>{$t('office.today.working')}</small></span>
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

		{#if side}
		<div class="td-right">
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
		{/if}
	</div>
</div>

<style>
	.td { display: flex; flex-direction: column; gap: 10px; height: 100%; min-height: 0; padding-top: 12px; box-sizing: border-box; }
	.td-top { display: flex; align-items: stretch; gap: 8px; flex-wrap: wrap; flex: none; }
	.td-kpi { min-width: 110px; }
	.td-panelkpis { flex: 1; min-width: 260px; }
	.td-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
	.td-body.side { grid-template-columns: minmax(0, 1.25fr) minmax(300px, 1fr); }
	/* The office's flow on Today needs width: the 3D track reads at about 40% of the modal, not in a rail. */
	.td-body.wide { grid-template-columns: minmax(0, 1.6fr) minmax(300px, 1fr); }
	.td-inbox, .td-track, .td-moves { display: flex; flex-direction: column; min-height: 0; margin: 0; }
	.td-fill { flex: 1; min-height: 0; position: relative; }
	.td-right { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
	.td-track { flex: 1.8; min-height: 220px; }
	.td-moves { flex: 1; }
	.td-go { margin-left: auto; padding: 0 8px; height: 22px; min-height: 0; font-size: 11px; }
	.td :global(.ol-h) { display: flex; align-items: center; gap: 6px; }
	/* A short screen keeps the flow readable: the movements stay one click away, in Work. */
	@media (max-height: 860px) { .td-moves, .td-body.side:not(.wide) .td-right { display: none; } .td-body.side:not(.wide) { grid-template-columns: minmax(0, 1fr); } }
	@media (max-width: 900px) { .td-body, .td-body.side, .td-body.wide { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) auto; } .td-right { max-height: 40%; } }
</style>
