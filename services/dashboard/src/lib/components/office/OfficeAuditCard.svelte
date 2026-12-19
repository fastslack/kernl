<script lang="ts">
	/**
	 * The office's actions log (what the operator ran from its panels), in Settings: dense rows, newest first,
	 * scrolling inside the card so the tab never scrolls as a page.
	 */
	import { fetchAudit } from '$lib/panels/client.js';
	import { t, locale } from '$lib/i18n/index.js';

	export let flowId: string;

	type Entry = Awaited<ReturnType<typeof fetchAudit>>[number];
	let items: Entry[] = [];
	let loadedFor = '';

	$: if (flowId && flowId !== loadedFor) void load(flowId);

	async function load(id: string) {
		loadedFor = id;
		items = [];
		try {
			const got = await fetchAudit(id);
			if (id === loadedFor) items = got ?? [];
		} catch { /* an office without panels has no log: the card says so */ }
	}

	function ago(at: string): string {
		const ms = Date.now() - new Date(at).getTime();
		if (!Number.isFinite(ms)) return '';
		const rtf = new Intl.RelativeTimeFormat($locale, { numeric: 'auto', style: 'short' });
		const m = Math.round(ms / 60_000);
		if (m < 60) return rtf.format(-m, 'minute');
		const h = Math.round(m / 60);
		if (h < 48) return rtf.format(-h, 'hour');
		return rtf.format(-Math.round(h / 24), 'day');
	}
</script>

<h3 class="ol-h">{$t('office.panel.audit')}{#if items.length > 0}<em>{items.length}</em>{/if}</h3>
{#if items.length === 0}
	<p class="k-help">{$t('office.panel.audit_empty')}</p>
{:else}
	<ul class="oa-list">
		{#each items as it, i (i)}
			<li class="oa-row" class:bad={!it.ok} title={it.result}>
				<span class="oa-dot" aria-hidden="true"></span>
				<b>{it.action}</b>
				<span class="oa-res">{#if !it.ok}<em>{$t('office.panel.audit_failed')}</em> {/if}{it.result}</span>
				<time datetime={it.at} title={new Date(it.at).toLocaleString($locale)}>{ago(it.at)}</time>
			</li>
		{/each}
	</ul>
{/if}

<style>
	.oa-list { list-style: none; margin: 6px 0 0; padding: 0; overflow: auto; min-height: 0; flex: 1; }
	.oa-row { display: grid; grid-template-columns: 8px auto minmax(0, 1fr) auto; gap: 8px; align-items: center;
		padding: 5px 6px; border-radius: 7px; font-size: 12px; }
	.oa-row:nth-child(odd) { background: rgba(255, 255, 255, 0.025); }
	.oa-dot { width: 7px; height: 7px; border-radius: 50%; background: #34d399; box-shadow: 0 0 6px #34d39988; }
	.oa-row.bad .oa-dot { background: #f87171; box-shadow: 0 0 6px #f8717188; }
	.oa-row b { font-weight: 600; color: var(--text-primary, #e5e7eb); }
	.oa-res { color: var(--text-secondary, #9ca3af); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.oa-res em { color: #f87171; font-style: normal; }
	.oa-row time { color: var(--text-tertiary, #6b7280); font-size: 11px; white-space: nowrap; }
</style>
