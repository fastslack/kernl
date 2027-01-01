<script lang="ts">
	// One extension's own section in Settings (lib/settings-panels.ts): the extension draws it with its own bundle.
	// A bundle that fails says so instead of leaving a blank.
	import { onDestroy } from 'svelte';
	import type { SettingsPanelHandle, SettingsPanelMount } from '$shared/settings-panel.js';
	import { buildExtPageContext } from '$lib/ext-host.js';
	import { t } from '$lib/i18n/index.js';
	import type { ExtSettingsPanelInfo } from '$lib/settings-panels.js';

	export let info: ExtSettingsPanelInfo;

	let target: HTMLDivElement;
	let handle: SettingsPanelHandle | null = null;
	let failed = '';
	let mountedKey = '';

	function unmount() {
		try { handle?.destroy(); } catch { /* gone */ }
		handle = null;
	}

	async function mount(key: string) {
		failed = '';
		try {
			const mod = await import(/* @vite-ignore */ `/ext-assets/${info.slug}/${info.entry}?v=${encodeURIComponent(info.version)}`);
			if (key !== mountedKey || !target) return;
			const fn = mod[info.export] as SettingsPanelMount | undefined;
			if (typeof fn !== 'function') throw new Error(`${info.slug}/${info.entry} does not export ${info.export}()`);
			handle = fn(target, buildExtPageContext({ view: info.slug, slug: info.slug, entry: info.entry, version: info.version })) || null;
		} catch (err) {
			if (key !== mountedKey) return;
			failed = err instanceof Error ? err.message : String(err);
			console.warn('[settings-panel]', info.slug, err);
		}
	}

	$: key = `${info.slug}/${info.entry}@${info.version}#${info.export}`;
	$: if (target && key !== mountedKey) { mountedKey = key; unmount(); void mount(key); }

	onDestroy(() => { mountedKey = ''; unmount(); });
</script>

{#if failed}<p class="k-error" role="alert">{$t('settings.ext_panel_failed', { why: failed })}</p>{/if}
<div bind:this={target}></div>
