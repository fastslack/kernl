<!--
  OfficeReports — what the office's agents found: its numbers on top, then the closing report of each finished run,
  newest first. Reads only; the numbers are the ones the control panel shows.
-->
<script lang="ts">
	import { apiFetch } from '$lib/api.js';
	import { t, locale, dateLocale } from '$lib/i18n';
	import { renderMarkdown } from '$lib/workspace-md.js';
	import { relative, resultText, type Result } from '$lib/office/panel.js';
	import { hueOf } from '$lib/panels/look.js';

	export let flowId: string;
	export let color = '#22D3EE';

	interface Report {
		id: string; agent_id: string; agent_name: string; status: 'completed' | 'failed'; at: string;
		project_name: string | null; text: string; truncated: boolean;
	}
	interface Page { reports: Report[]; agents: Array<{ id: string; name: string; count: number }>; next: string | null }

	let reports: Report[] = [];
	let agents: Page['agents'] = [];
	let next: string | null = null;
	let results: Result[] = [];
	let agentId = '';
	/** Which reports the operator opened or closed; the newest starts open. */
	let open: Record<string, boolean> = {};
	let loading = true;
	let more = false;
	let error = '';
	let seq = 0;
	let now = Date.now();

	const base = () => `/api/offices/${encodeURIComponent(flowId)}`;
	const reportsUrl = (before = '') => {
		const q = new URLSearchParams();
		if (agentId) q.set('agent_id', agentId);
		if (before) q.set('before', before);
		return `${base()}/reports?${q.toString()}`;
	};

	async function load() {
		const mine = ++seq;
		loading = true;
		error = '';
		try {
			const page = (await apiFetch(reportsUrl())) as Page;
			if (mine !== seq) return;
			reports = page.reports; agents = page.agents; next = page.next;
			open = reports[0] ? { [reports[0].id]: true } : {};
			now = Date.now();
		} catch (e) {
			if (mine === seq) { reports = []; next = null; error = e instanceof Error ? e.message : String(e); }
		} finally {
			if (mine === seq) loading = false;
		}
	}

	async function older() {
		if (!next || more) return;
		const mine = seq;
		more = true;
		try {
			const page = (await apiFetch(reportsUrl(next))) as Page;
			if (mine !== seq) return;
			reports = [...reports, ...page.reports]; next = page.next;
		} catch (e) {
			if (mine === seq) error = e instanceof Error ? e.message : String(e);
		} finally {
			more = false;
		}
	}

	/** The office's own numbers. Missing ones are not an error: the reports stand on their own. */
	async function loadResults(id: string, lang: string) {
		try {
			const body = (await apiFetch(`/api/offices/${encodeURIComponent(id)}/summary?lang=${encodeURIComponent(lang)}`)) as { summary?: { results?: Result[] } };
			if (id === flowId) results = body.summary?.results ?? [];
		} catch {
			if (id === flowId) results = [];
		}
	}

	let shown = '';
	$: if (flowId !== shown) { shown = flowId; agentId = ''; results = []; reports = []; agents = []; void load(); }
	$: void loadResults(flowId, $locale);

	function pick(id: string) {
		if (id === agentId) return;
		agentId = id;
		void load();
	}
</script>

<div class="rp" style:--oc={color}>
	{#if results.length}
		<div class="rp-kpis">
			{#each results as r (r.id)}
				{@const v = resultText(r)}
				<span class="ol-kpi" style="--c:#34D399" title={r.hint ?? ''}>
					<b class:none={v == null}>{v ?? $t('office.reports.no_data')}</b>
					<small>{r.label}</small>
				</span>
			{/each}
		</div>
	{/if}

	{#if agents.length > 1}
		<div class="ol-seg rp-filter" role="group" aria-label={$t('office.reports.filter')}>
			<button type="button" class:on={!agentId} aria-pressed={!agentId} on:click={() => pick('')}>{$t('office.reports.all')}</button>
			{#each agents as a (a.id)}
				<button type="button" style:--c={hueOf(a.name)} class:on={agentId === a.id} aria-pressed={agentId === a.id} on:click={() => pick(a.id)}>{a.name} <em>{a.count}</em></button>
			{/each}
		</div>
	{/if}

	{#if error}<p class="k-error" role="alert">{$t('office.reports.error', { error })}</p>{/if}

	{#if loading && !reports.length}
		<p class="k-help">{$t('office.reports.loading')}</p>
	{:else if !reports.length && !error}
		<p class="k-help">{$t('office.reports.empty')}</p>
	{:else}
		<ul class="rp-list">
			{#each reports as r (r.id)}
				<li class="ol-card" style="--oc:{r.status === 'failed' ? '#F87171' : hueOf(r.agent_name)}">
					<button type="button" class="rp-head" aria-expanded={!!open[r.id]} on:click={() => (open = { ...open, [r.id]: !open[r.id] })}>
						<b>{r.agent_name}</b>
						{#if r.status === 'failed'}<span class="ol-chip" style="--c:#F87171">{$t('office.reports.failed')}</span>{/if}
						{#if r.project_name}<span class="ol-chip">{r.project_name}</span>{/if}
						<time datetime={r.at} title={new Date(r.at).toLocaleString($dateLocale)}>{relative(r.at, now, $dateLocale)}</time>
					</button>
					<div class="rp-text" class:closed={!open[r.id]}>{@html renderMarkdown(r.text)}</div>
					{#if open[r.id] && r.truncated}<p class="k-help">{$t('office.reports.truncated')}</p>{/if}
				</li>
			{/each}
		</ul>
		{#if next}
			<button type="button" class="ol-btn ghost rp-more" disabled={more} on:click={older}>{$t('office.reports.older')}</button>
		{/if}
	{/if}
</div>

<style>
	.rp { display: flex; flex-direction: column; gap: 12px; height: 100%; min-height: 0; overflow: auto; padding: 12px 0; box-sizing: border-box; }
	.rp > * { flex: none; }
	.rp-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
	.rp-kpis b.none { font-size: 14px; color: var(--text-3); text-shadow: none; }
	.rp-filter { align-self: flex-start; flex-wrap: wrap; max-width: 100%; }
	.rp-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
	.rp-list li { gap: 8px; }
	.rp-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 0; border: 0; background: none; color: var(--text-1); font: inherit; text-align: left; cursor: pointer; }
	.rp-head b { font: 700 15px/1.3 var(--font-display); }
	.rp-head time { margin-left: auto; font-size: 12px; color: var(--text-3); }
	.rp-head:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
	.rp-text { font-size: 14.5px; line-height: 1.6; color: var(--text-1); overflow-wrap: anywhere; max-width: 80ch; }
	/* Closed: the first lines only, enough to tell the reports apart. */
	.rp-text.closed { max-height: 4.8em; overflow: hidden; color: var(--text-2); -webkit-mask-image: linear-gradient(#000 55%, transparent); mask-image: linear-gradient(#000 55%, transparent); }
	.rp-text :global(:first-child) { margin-top: 0; }
	.rp-text :global(:last-child) { margin-bottom: 0; }
	.rp-text :global(h1), .rp-text :global(h2), .rp-text :global(h3), .rp-text :global(h4) { font: 700 15px/1.35 var(--font-display); margin: 14px 0 6px; }
	.rp-text :global(p), .rp-text :global(ul), .rp-text :global(ol) { margin: 0 0 8px; }
	.rp-text :global(ul), .rp-text :global(ol) { padding-left: 20px; }
	.rp-text :global(code) { font-size: .9em; padding: 1px 4px; border-radius: 4px; background: var(--surface-2); }
	.rp-text :global(pre) { overflow: auto; padding: 10px; border-radius: 8px; background: var(--surface-2); }
	.rp-text :global(table) { display: block; overflow-x: auto; border-collapse: collapse; margin: 0 0 8px; }
	.rp-text :global(th), .rp-text :global(td) { border: 1px solid var(--border); padding: 4px 8px; text-align: left; }
	.rp-text :global(a) { color: #93c5fd; }
	.rp-more { align-self: center; }
</style>
