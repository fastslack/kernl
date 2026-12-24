<script lang="ts">
	/**
	 * Somebody else's office, from its file: what its agents are told to do and
	 * which tools they ask for, before anything is created. Ticks start empty;
	 * the kernel enforces the same rules whatever this dialog sends.
	 */
	import { createEventDispatcher } from 'svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import { t } from '$lib/i18n/index.js';
	import {
		importOfficeFile, reviewOfficeFile, type ImportedOffice, type OfficeReview, type ToolRisk,
	} from '$lib/office/office-api.js';
	import { errorMessage } from '$lib/office/office-errors.js';

	export let open = false;

	const dispatch = createEventDispatcher<{ close: void; imported: ImportedOffice }>();
	const ASK = ['system', 'colleagues', 'private'] as const satisfies readonly ToolRisk[];
	const MAX_BYTES = 2_000_000;

	let input: HTMLInputElement;
	let office: unknown = null;
	let review: OfficeReview | null = null;
	let name = '';
	let allowed: Record<string, boolean> = {};
	let busy = false;
	let error = '';

	$: if (!open) reset();
	function reset() {
		office = null;
		review = null;
		name = '';
		allowed = {};
		busy = false;
		error = '';
	}

	$: groups = ASK.map((risk) => ({ risk, tools: (review?.tools ?? []).filter((x) => x.risk === risk) })).filter((g) => g.tools.length);
	$: sends = (review?.tools ?? []).filter((x) => x.risk === 'sends');
	$: ordinary = (review?.tools ?? []).filter((x) => x.risk === 'ordinary');
	$: missing = (review?.tools ?? []).filter((x) => x.risk === 'missing');
	$: wantsAll = (review?.agents ?? []).filter((a) => a.wants_all_tools);
	$: variables = [...new Set((review?.agents ?? []).flatMap((a) => a.variables))];

	function explain(err: unknown): string {
		const message = errorMessage(err);
		if (message.startsWith('not_an_office_file')) return $t('office.share.bad_file', { detail: message.replace(/^not_an_office_file:?\s*/, '') });
		if (message === 'office_exists') return $t('office.share.name_taken');
		return message;
	}

	async function pick() {
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		reset();
		busy = true;
		try {
			if (file.size > MAX_BYTES) throw new Error('not_an_office_file: > 2 MB');
			try {
				office = JSON.parse(await file.text());
			} catch {
				throw new Error('not_an_office_file: JSON');
			}
			review = await reviewOfficeFile(office);
			name = review.name;
		} catch (err) {
			error = explain(err);
		} finally {
			busy = false;
		}
	}

	async function create() {
		busy = true;
		error = '';
		try {
			dispatch('imported', await importOfficeFile(office, name.trim(), Object.keys(allowed).filter((k) => allowed[k])));
		} catch (err) {
			error = explain(err);
		} finally {
			busy = false;
		}
	}
</script>

<Modal {open} title={$t('office.share.import_title')} width="760px" on:close>
	<div class="im">
		<p class="im-lead">{$t('office.share.import_lead')}</p>
		<div>
			<button class="k-btn" type="button" disabled={busy} on:click={() => input.click()}>{$t(review ? 'office.share.pick_other' : 'office.share.pick')}</button>
			<input bind:this={input} type="file" accept=".json,application/json" hidden on:change={pick} />
		</div>
		{#if error}<p class="k-error" role="alert">{error}</p>{/if}

		{#if review}
			<label class="k-field"><span class="k-label">{$t('office.share.office_name')}</span>
				<input class="k-input" maxlength="120" bind:value={name} /></label>
			{#if review.name_taken && name.trim().toLowerCase() === review.name.toLowerCase()}<p class="k-error">{$t('office.share.name_taken')}</p>{/if}
			{#if review.description}<p class="im-text">{review.description}</p>{/if}

			<h3>{$t('office.share.agents', { n: review.agents.length })}</h3>
			{#each review.agents as agent (agent.ref)}
				<details>
					<summary><b>{agent.name}</b>{#if agent.description}<span>{agent.description}</span>{/if}</summary>
					<pre>{agent.system_prompt || '—'}</pre>
					{#if agent.goal_template}<pre>{agent.goal_template}</pre>{/if}
				</details>
			{/each}

			<h3>{$t('office.share.permissions')}</h3>
			{#if wantsAll.length}<p class="im-warn">{$t('office.share.wants_all', { names: wantsAll.map((a) => a.name).join(', ') })}</p>{/if}
			{#each groups as group (group.risk)}
				<fieldset>
					<legend>{$t(`office.share.risk_${group.risk}`)}</legend>
					{#each group.tools as tool (tool.name)}
						<label class="im-tool" title={tool.description}>
							<input type="checkbox" bind:checked={allowed[tool.name]} />
							<span><code>{tool.name}</code><small>{tool.agents.join(', ')}</small></span>
						</label>
					{/each}
				</fieldset>
			{/each}
			<p class="im-text">{$t('office.share.drafts')}{#if sends.length} <code>{sends.map((x) => x.name).join(', ')}</code>{/if}</p>
			{#if ordinary.length}<p class="im-text">{$t('office.share.ordinary', { names: ordinary.map((x) => x.name).join(', ') })}</p>{/if}
			{#if missing.length}<p class="im-text">{$t('office.share.missing', { names: missing.map((x) => x.name).join(', ') })}</p>{/if}
			{#if variables.length}<p class="im-text">{$t('office.share.fill_in', { names: variables.join(', ') })}</p>{/if}
		{/if}
	</div>
	<svelte:fragment slot="footer">
		<span class="spacer"></span>
		<button class="k-btn k-btn--ghost" type="button" on:click={() => dispatch('close')}>{$t('office.common.cancel')}</button>
		<button class="k-btn k-btn--primary" type="button" disabled={!review || busy || !name.trim()} on:click={create}>{$t('office.share.create')}</button>
	</svelte:fragment>
</Modal>

<style>
	.im { display: grid; gap: 12px; }
	.im-lead { margin: 0; color: var(--text-1); font-size: 14px; line-height: 1.55; }
	.im-text { margin: 0; color: var(--text-2); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
	.im-warn { margin: 0; color: var(--gold); font-size: 13px; line-height: 1.55; }
	h3 { margin: 8px 0 0; font: 600 15px/1.2 var(--font-display); color: var(--text-1); }
	details { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
	summary { cursor: pointer; font-size: 13.5px; color: var(--text-1); }
	summary span { margin-left: 8px; color: var(--text-2); }
	pre { margin: 10px 0 0; max-height: 260px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: 400 12.5px/1.55 var(--font-mono); color: var(--text-2); }
	fieldset { display: grid; gap: 8px; margin: 0; min-width: 0; padding: 10px 12px 12px; border: 1px solid var(--border); border-radius: 10px; }
	legend { padding: 0 6px; font-size: 13px; color: var(--text-1); }
	.im-tool { display: flex; gap: 10px; align-items: flex-start; cursor: pointer; }
	.im-tool span { display: grid; gap: 2px; min-width: 0; }
	.im-tool code { font: 400 12.5px/1.4 var(--font-mono); color: var(--text-1); overflow-wrap: anywhere; }
	.im-tool small { font-size: 12px; color: var(--text-3); }
	.spacer { flex: 1; }
</style>
