<script lang="ts">
	import { createEventDispatcher, onMount } from 'svelte';
	import { t } from '$lib/i18n/index.js';

	export let initial = '';

	let value = initial;
	let inputEl: HTMLInputElement;

	const dispatch = createEventDispatcher<{
		run: { cmd: string };
		cancel: undefined;
	}>();

	function onKey(ev: KeyboardEvent) {
		if (ev.key === 'Escape') {
			ev.preventDefault();
			dispatch('cancel');
		} else if (ev.key === 'Enter') {
			ev.preventDefault();
			if (value.trim()) dispatch('run', { cmd: value.trim() });
			else dispatch('cancel');
		}
	}

	onMount(() => {
		setTimeout(() => inputEl?.focus(), 10);
	});
</script>

<div class="cmd-prompt" role="dialog" aria-label={$t('commander.ops.cmd')}>
	<span class="colon">:</span>
	<input
		bind:this={inputEl}
		bind:value
		placeholder={$t('commander.cmdbar.placeholder')}
		on:keydown={onKey}
	/>
	<span class="hint">{$t('commander.cmdbar.hint')}</span>
</div>
