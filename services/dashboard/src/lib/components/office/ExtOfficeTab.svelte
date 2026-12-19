<script lang="ts">
	// One extension tab of the office modal (lib/office/ext-tabs.ts): the extension draws it with its own bundle.
	// Mounted again when another office or tab is shown; a bundle that fails says so instead of leaving a blank.
	import { onDestroy } from 'svelte';
	import type { OfficeTabHandle } from '$shared/office-tab.js';
	import { loadOfficeTab, officeTabContext } from '$lib/office/ext-tab-loader.js';
	import type { ExtOfficeTabInfo } from '$lib/office/ext-tabs.js';
	import { t } from '$lib/i18n/index.js';

	export let info: ExtOfficeTabInfo;
	export let office: { id: string; name: string; color: string; kind: string };
	/** What to open in the tab (Today's "open" on an inbox item): passed to the bundle, a new value mounts again. */
	export let params: Record<string, string> = {};

	let target: HTMLDivElement;
	let handle: OfficeTabHandle | null = null;
	let failed = '';
	let mountedKey = '';

	function unmount() {
		try { handle?.destroy(); } catch { /* gone */ }
		handle = null;
	}

	async function mount(key: string) {
		failed = '';
		try {
			const fn = await loadOfficeTab(info);
			if (key !== mountedKey || !target) return;
			unmount();
			handle = fn(target, { tab: info.id, office, params }, officeTabContext(info)) || null;
		} catch (err) {
			if (key !== mountedKey) return;
			failed = err instanceof Error ? err.message : String(err);
			console.warn('[office-tab]', info.slug, info.id, err);
		}
	}

	$: key = `${info.slug}/${info.entry}@${info.version}#${info.id}|${office.id}|${JSON.stringify(params)}`;
	$: if (target && key !== mountedKey) { mountedKey = key; unmount(); void mount(key); }

	onDestroy(unmount);
</script>

{#if failed}<p class="k-error" role="alert">{$t('office.panel.ext_tab_failed', { why: failed })}</p>{/if}
<div class="ext-office-tab" bind:this={target}></div>

<style>
	/* The tab fills the modal: an extension that fits one screen scrolls inside, never the modal. */
	.ext-office-tab { min-width: 0; height: 100%; min-height: 0; }
</style>
