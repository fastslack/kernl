<script lang="ts" context="module">
	export interface BriefDraft {
		value_prop: string;
		audience: string;
		markets: string[];
		languages: string[];
		voice: string;
		pricing: string;
		competitors: string[];
	}

	export const emptyBrief = (): BriefDraft => ({
		value_prop: '', audience: '', markets: [], languages: [], voice: '', pricing: '', competitors: [],
	});
</script>

<script lang="ts">
	/*
	  The project brief, written for someone who has never written one: every
	  field says what it is for and how the agents use it, the two required
	  ones offer a fill-in template and an example, and the rest stay folded
	  under "Más detalles" until wanted.
	*/
	import ChipInput from './ChipInput.svelte';
	import { t } from '$lib/i18n';

	export let brief: BriefDraft;
	/** Product name, used to fill the templates. */
	export let productName = '';
	export let idPrefix = 'brief';
	/** Start with the optional section open (editing an existing project). */
	export let openExtras = false;

	let touched: Record<string, boolean> = {};
	let showExample: Record<string, boolean> = {};
	let extras = openExtras;

	const MIN = 25;
	const name = () => productName.trim() || $t('projects.brief.fallback_name');

	/** "a <b>b</b> c" as runs, so the markup stays in the template (scoped styles, no {@html}). */
	const rich = (s: string) => {
		const p = s.split(/<(b|code|a)>(.*?)<\/\1>/);
		const out: Array<{ tag: string; text: string }> = [];
		for (let i = 0; i < p.length; i += 3) {
			if (p[i]) out.push({ tag: '', text: p[i] });
			if (p[i + 1]) out.push({ tag: p[i + 1], text: p[i + 2] });
		}
		return out;
	};

	const BRACKETS = /\[[^\]]*\]/;
	$: errors = {
		value_prop: BRACKETS.test(brief.value_prop)
			? $t('projects.brief.err.brackets')
			: !brief.value_prop.trim()
			? $t('projects.brief.err.value_empty')
			: brief.value_prop.trim().length < MIN ? $t('projects.brief.err.value_short') : '',
		audience: BRACKETS.test(brief.audience)
			? $t('projects.brief.err.brackets')
			: !brief.audience.trim()
			? $t('projects.brief.err.audience_empty')
			: brief.audience.trim().length < MIN ? $t('projects.brief.err.audience_short') : '',
	};

	/** Mark everything touched, focus the first invalid field. True when valid. */
	export function validate(): boolean {
		touched = { value_prop: true, audience: true };
		const first = (['value_prop', 'audience'] as const).find((k) => errors[k]);
		if (first) document.getElementById(`${idPrefix}-${first}`)?.focus();
		return !first;
	}

	/** Unfold the optional section (it was just filled in from outside). */
	export function showExtras() { extras = true; }

	function useTemplate(field: 'value_prop' | 'audience') {
		if (brief[field].trim()) return;
		brief[field] = field === 'value_prop'
			? $t('projects.brief.tpl.value', { name: name() })
			: $t('projects.brief.tpl.audience');
		touched[field] = false;
		setTimeout(() => {
			const el = document.getElementById(`${idPrefix}-${field}`) as HTMLTextAreaElement | null;
			if (!el) return;
			el.focus();
			const i = el.value.indexOf('[');
			if (i >= 0) el.setSelectionRange(i, el.value.indexOf(']', i) + 1);
		});
	}
</script>

<div class="field">
	<div class="lab">
		<label for="{idPrefix}-value_prop">{$t('projects.brief.value.label')} <span class="req" aria-hidden="true">*</span></label>
		<span class="tools">
			<button type="button" class="link" on:click={() => useTemplate('value_prop')} disabled={!!brief.value_prop.trim()}>{$t('projects.brief.use_template')}</button>
			<button type="button" class="link" aria-expanded={!!showExample.value_prop} on:click={() => (showExample.value_prop = !showExample.value_prop)}>{$t('projects.brief.see_example')}</button>
		</span>
	</div>
	<textarea id="{idPrefix}-value_prop" rows="3" bind:value={brief.value_prop}
		on:blur={() => (touched.value_prop = true)}
		aria-invalid={touched.value_prop && !!errors.value_prop}
		aria-describedby="{idPrefix}-value_prop-help {idPrefix}-value_prop-err"
		placeholder={$t('projects.brief.value.placeholder')}></textarea>
	<p class="help" id="{idPrefix}-value_prop-help">{#each rich($t('projects.brief.value.help')) as r}{#if r.tag === 'b'}<b>{r.text}</b>{:else}{r.text}{/if}{/each}</p>
	{#if showExample.value_prop}
		<p class="example">{$t('projects.brief.value.example')}</p>
	{/if}
	{#if touched.value_prop && errors.value_prop}<p class="err" id="{idPrefix}-value_prop-err" role="alert">{errors.value_prop}</p>{/if}
</div>

<div class="field">
	<div class="lab">
		<label for="{idPrefix}-audience">{$t('projects.brief.audience.label')} <span class="req" aria-hidden="true">*</span></label>
		<span class="tools">
			<button type="button" class="link" on:click={() => useTemplate('audience')} disabled={!!brief.audience.trim()}>{$t('projects.brief.use_template')}</button>
			<button type="button" class="link" aria-expanded={!!showExample.audience} on:click={() => (showExample.audience = !showExample.audience)}>{$t('projects.brief.see_example')}</button>
		</span>
	</div>
	<textarea id="{idPrefix}-audience" rows="3" bind:value={brief.audience}
		on:blur={() => (touched.audience = true)}
		aria-invalid={touched.audience && !!errors.audience}
		aria-describedby="{idPrefix}-audience-help {idPrefix}-audience-err"
		placeholder={$t('projects.brief.audience.placeholder')}></textarea>
	<p class="help" id="{idPrefix}-audience-help">{#each rich($t('projects.brief.audience.help')) as r}{#if r.tag === 'b'}<b>{r.text}</b>{:else}{r.text}{/if}{/each}</p>
	{#if showExample.audience}
		<p class="example">{$t('projects.brief.audience.example')}</p>
	{/if}
	{#if touched.audience && errors.audience}<p class="err" id="{idPrefix}-audience-err" role="alert">{errors.audience}</p>{/if}
</div>

<button type="button" class="extras-toggle" aria-expanded={extras} on:click={() => (extras = !extras)}>
	<span class="chev" class:open={extras} aria-hidden="true">›</span>
	{$t('projects.brief.extras')} <span class="opt">{$t('projects.brief.extras.opt')}</span>
</button>

{#if extras}
	<div class="extras">
		<div class="field">
			<label for="{idPrefix}-markets">{$t('projects.brief.markets.label')}</label>
			<ChipInput id="{idPrefix}-markets" bind:values={brief.markets} placeholder={$t('projects.brief.chip.placeholder')} suggestions={$t('projects.brief.markets.suggestions').split(', ')} />
		</div>
		<div class="field">
			<label for="{idPrefix}-languages">{$t('projects.brief.languages.label')}</label>
			<ChipInput id="{idPrefix}-languages" bind:values={brief.languages} placeholder={$t('projects.brief.chip.placeholder')} suggestions={$t('projects.brief.languages.suggestions').split(', ')} />
		</div>
		<div class="field">
			<label for="{idPrefix}-voice">{$t('projects.brief.voice.label')}</label>
			<input id="{idPrefix}-voice" bind:value={brief.voice} placeholder={$t('projects.brief.voice.placeholder')} />
			<p class="help">{$t('projects.brief.voice.help')}</p>
		</div>
		<div class="field">
			<label for="{idPrefix}-pricing">{$t('projects.brief.pricing.label')}</label>
			<input id="{idPrefix}-pricing" bind:value={brief.pricing} placeholder={$t('projects.brief.pricing.placeholder')} />
			<p class="help">{$t('projects.brief.pricing.help')}</p>
		</div>
		<div class="field">
			<label for="{idPrefix}-competitors">{$t('projects.brief.competitors.label')}</label>
			<ChipInput id="{idPrefix}-competitors" bind:values={brief.competitors} placeholder={$t('projects.brief.competitors.placeholder')} />
			<p class="help">{$t('projects.brief.competitors.help')}</p>
		</div>
	</div>
{/if}

<style>
	.field { display: flex; flex-direction: column; gap: 4px; }
	.lab { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
	label { font-size: 14px; font-weight: 600; color: var(--text-1); }
	.req { color: var(--teal); }
	.tools { display: flex; gap: 12px; }
	.link { background: none; border: 0; padding: 2px 0; color: var(--teal); font: inherit; font-size: 12.5px; cursor: pointer; }
	.link:disabled { color: var(--text-3); cursor: default; }
	.link:not(:disabled):hover { text-decoration: underline; }
	textarea, input {
		background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); color: var(--text-1);
		padding: 7px 10px; font: inherit; font-size: 14px; line-height: 1.45; resize: vertical;
	}
	textarea:focus, input:focus { outline: 2px solid var(--teal); outline-offset: 1px; border-color: transparent; }
	textarea[aria-invalid='true'] { border-color: var(--red); }
	.help { margin: 0; font-size: 12px; line-height: 1.4; color: var(--text-2); }
	.help b { color: var(--text-1); font-weight: 600; }
	.example {
		margin: 0; font-size: 13px; line-height: 1.5; color: var(--text-1);
		border-left: 3px solid var(--teal); background: var(--surface-2); padding: 8px 12px; border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
	}
	.err { margin: 0; font-size: 12.5px; color: var(--red); }
	.extras-toggle {
		display: flex; align-items: center; gap: 8px; background: none; border: 0; padding: 2px 0; cursor: pointer;
		color: var(--text-1); font: inherit; font-size: 14px; font-weight: 600; text-align: left;
	}
	.opt { font-weight: 400; font-size: 12.5px; color: var(--text-3); }
	.chev { display: inline-block; transition: transform 150ms ease-out; color: var(--text-2); }
	.chev.open { transform: rotate(90deg); }
	.extras { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 12px; }
	@media (prefers-reduced-motion: reduce) { .chev { transition: none; } }
	@media (max-width: 900px) { .extras { grid-template-columns: 1fr; } }
</style>
