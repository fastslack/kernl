<script lang="ts">
	/**
	 * What an exported office says, before it becomes a file. The kernel already
	 * left out variable values and blanked what looks private; only a person can
	 * spot a client's name in a prompt, so every text is here to read and edit.
	 */
	import { createEventDispatcher } from 'svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import { t } from '$lib/i18n/index.js';
	import { exportOfficeFile, type SharedOffice } from '$lib/office/office-api.js';
	import { errorMessage } from '$lib/office/office-errors.js';

	export let open = false;
	export let officeId: string;

	const dispatch = createEventDispatcher<{ close: void }>();
	let data: SharedOffice | null = null;
	let error = '';
	let wasOpen = false;

	$: if (open !== wasOpen) {
		wasOpen = open;
		data = null;
		error = '';
		if (open) void load(officeId);
	}

	async function load(id: string) {
		try {
			const res = await exportOfficeFile(id);
			if (open && id === officeId) data = res;
		} catch (err) {
			error = errorMessage(err);
		}
	}

	$: refs = data ? Object.keys(data.agents) : [];
	$: variables = data ? [...new Set(Object.values(data.agents).flatMap((a) => Object.keys(a.variables)))] : [];
	$: blanked = data ? (JSON.stringify([data.flow, data.agents]).match(/\[(?:email|secret|hex|phone|address)\]/g) ?? []).length : 0;

	function download() {
		if (!data) return;
		// The header repeats the office's name and description for catalogues.
		const file = { ...data, name: data.flow.name, description: data.flow.description };
		const slug = data.flow.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'office';
		const url = URL.createObjectURL(new Blob([JSON.stringify({ ...file, slug }, null, 2)], { type: 'application/json' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = `${slug}.json`;
		link.click();
		URL.revokeObjectURL(url);
		dispatch('close');
	}
</script>

<Modal {open} title={$t('office.share.export_title')} width="760px" on:close>
	<div class="ex">
		<p class="ex-lead">{$t('office.share.export_lead')}</p>
		{#if error}<p class="k-error" role="alert">{error}</p>{/if}
		{#if data}
			<ul class="ex-facts">
				{#if variables.length}<li>{$t('office.share.variables_emptied', { names: variables.join(', ') })}</li>{/if}
				{#if blanked}<li>{$t('office.share.blanked', { n: blanked })}</li>{/if}
				<li>{$t('office.share.not_included')}</li>
			</ul>
			<label class="k-field"><span class="k-label">{$t('office.share.office_name')}</span>
				<input class="k-input" bind:value={data.flow.name} /></label>
			<label class="k-field"><span class="k-label">{$t('office.share.about')}</span>
				<textarea class="k-input" rows="2" bind:value={data.flow.description}></textarea></label>
			{#each refs as ref (ref)}
				<fieldset>
					<legend>{data.agents[ref].name}</legend>
					<label class="k-field"><span class="k-label">{$t('office.share.agent_name')}</span>
						<input class="k-input" bind:value={data.agents[ref].name} /></label>
					<label class="k-field"><span class="k-label">{$t('office.share.about')}</span>
						<textarea class="k-input" rows="2" bind:value={data.agents[ref].description}></textarea></label>
					<label class="k-field"><span class="k-label">{$t('office.share.prompt')}</span>
						<textarea class="k-input" rows="8" bind:value={data.agents[ref].system_prompt}></textarea></label>
					<label class="k-field"><span class="k-label">{$t('office.share.goal')}</span>
						<textarea class="k-input" rows="3" bind:value={data.agents[ref].goal_template}></textarea></label>
				</fieldset>
			{/each}
		{:else if !error}
			<p class="k-help">{$t('office.share.loading')}</p>
		{/if}
	</div>
	<svelte:fragment slot="footer">
		<span class="spacer"></span>
		<button class="k-btn k-btn--ghost" type="button" on:click={() => dispatch('close')}>{$t('office.common.cancel')}</button>
		<button class="k-btn k-btn--primary" type="button" disabled={!data || !data.flow.name.trim()} on:click={download}><Icon name="download" size={15} />{$t('office.share.download')}</button>
	</svelte:fragment>
</Modal>

<style>
	.ex { display: grid; gap: 14px; }
	.ex-lead { margin: 0; color: var(--text-1); font-size: 14px; line-height: 1.55; }
	.ex-facts { margin: 0; padding-left: 18px; color: var(--text-2); font-size: 13px; line-height: 1.6; }
	fieldset { display: grid; gap: 12px; margin: 0; min-width: 0; padding: 12px 14px 14px; border: 1px solid var(--border); border-radius: 10px; }
	legend { padding: 0 6px; font: 600 14px/1.2 var(--font-display); color: var(--text-1); }
	.spacer { flex: 1; }
</style>
