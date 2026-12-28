<!--
  OfficeInbox — everything that waits on the operator, in one list: the office's open questions and the items its
  extensions add (approvals and the like). The list scrolls on its own; the picked entry is answered on the right.
-->
<script lang="ts">
	import { t, locale } from '$lib/i18n/index.js';
	import { miniMd } from '$shared/mini-md.js';
	import Icon from '$lib/components/ui/Icon.svelte';
	import OfficeQuestions from './OfficeQuestions.svelte';
	import { entryKey, mergeInbox, type InboxEntry, type InboxItem, type InboxQuestion } from '$lib/office/inbox.js';

	export let questions: InboxQuestion[] = [];
	export let items: InboxItem[] = [];
	export let agentNames: Record<string, string> = {};
	export let color = '#f0b874';
	/** Only this repo's entries; '' for all. */
	export let repo = '';
	export let repoOf: (subject: string) => string | undefined = () => undefined;
	export let onChanged: () => void = () => {};
	export let onAct: (item: InboxItem, action: string, note: string) => Promise<void> = async () => {};
	export let onOpen: (item: InboxItem) => void = () => {};

	$: entries = mergeInbox(questions, items, { repo: repo || undefined, repoOf });
	let pickedKey = '';
	$: picked = entries.find((e) => entryKey(e) === pickedKey) ?? entries[0] ?? null;

	const KIND_HUE: Record<string, string> = { question: '#F0B874', approval: '#FBBF24', needs_input_orphan: '#A78BFA' };
	const hueOf = (e: InboxEntry) => (e.kind === 'question' ? KIND_HUE.question : KIND_HUE[e.item.kind] ?? '#22D3EE');
	const kindLabel = (e: InboxEntry) => (e.kind === 'question' ? $t('office.today.question') : e.item.subtitle || e.item.kind);
	const titleOf = (e: InboxEntry) => (e.kind === 'question' ? e.q.question : e.item.title);
	const repoLabel = (e: InboxEntry) => (e.kind === 'question' ? e.repo : e.item.repo);

	function ago(at: string): string {
		const ms = Date.now() - new Date(at).getTime();
		if (!Number.isFinite(ms)) return '';
		const rtf = new Intl.RelativeTimeFormat($locale, { numeric: 'auto', style: 'short' });
		const m = Math.round(ms / 60_000);
		if (m < 60) return rtf.format(-m, 'minute');
		const h = Math.round(m / 60);
		return h < 48 ? rtf.format(-h, 'hour') : rtf.format(-Math.round(h / 24), 'day');
	}

	let note = '';
	let busy = '';
	let err = '';
	$: if (picked) resetFor(entryKey(picked));
	let noteFor = '';
	function resetFor(k: string) { if (k !== noteFor) { noteFor = k; note = ''; err = ''; } }

	async function act(item: InboxItem, action: InboxItem['actions'][number]) {
		if (action.note === 'required' && !note.trim()) { err = $t('office.today.note_required'); return; }
		busy = action.id;
		err = '';
		try {
			await onAct(item, action.id, note.trim());
			note = '';
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		} finally {
			busy = '';
		}
	}
	$: needsNote = picked?.kind === 'item' && picked.item.actions.some((a) => a.note !== 'none');
</script>

{#if entries.length === 0}
<div class="ol-empty oi-none">{$t('office.today.empty')}</div>
{:else}
<div class="oi">
	<div class="oi-list" role="listbox" aria-label={$t('office.today.waiting')}>
		{#each entries as e (entryKey(e))}
			{@const k = entryKey(e)}
			<button type="button" role="option" class="oi-row" class:on={picked && entryKey(picked) === k} aria-selected={picked ? entryKey(picked) === k : false}
				style:--c={hueOf(e)} on:click={() => (pickedKey = k)}>
				<span class="oi-top">
					<span class="oi-kind">{kindLabel(e)}</span>
					{#if repoLabel(e)}<span class="oi-repo">{repoLabel(e)}</span>{:else if repo}<span class="oi-repo dim">{$t('office.today.no_repo')}</span>{/if}
					<time datetime={e.at}>{ago(e.at)}</time>
				</span>
				<span class="oi-title">{titleOf(e)}</span>
			</button>
		{/each}
	</div>

	<div class="oi-detail">
		{#if !picked}
			<div class="ol-empty">{$t('office.today.pick')}</div>
		{:else if picked.kind === 'question'}
			<OfficeQuestions questions={[picked.q]} open={questions} solo {agentNames} {color} {onChanged} />
		{:else}
			{@const it = picked.item}
			<div class="oi-item" style:--c={hueOf(picked)}>
				<h4 class="oi-h">{it.title}</h4>
				<div class="oi-chips">
					<span class="ol-chip soft" style="--c:{hueOf(picked)}">{kindLabel(picked)}</span>
					{#if it.repo}<span class="ol-chip soft" style="--c:#60A5FA">{it.repo}</span>{/if}
					{#if it.url}<a class="ol-chip soft" style="--c:#94A3B8" href={it.url} target="_blank" rel="noopener noreferrer">{it.url.replace(/^https?:\/\//, '').slice(0, 48)}</a>{/if}
				</div>
				{#if it.body_md}<div class="oi-body">{@html miniMd(it.body_md)}</div>{/if}
				<div class="oi-acts">
					{#if needsNote}
						<textarea class="k-input" rows="2" bind:value={note} placeholder={$t('office.today.note')} aria-label={$t('office.today.note')}></textarea>
					{/if}
					<div class="oi-btns">
						{#each it.actions as a (a.id)}
							<button type="button" class="ol-btn sm" class:ghost={a.tone === 'ghost'} class:danger={a.tone === 'danger'} disabled={!!busy} on:click={() => act(it, a)}>{a.label}</button>
						{/each}
						{#if it.open}
							<button type="button" class="ol-btn ghost sm" on:click={() => onOpen(it)}><Icon name="chev-r" size={13} />{$t('office.today.open')}</button>
						{/if}
					</div>
					{#if err}<p class="k-error" role="alert">{err}</p>{/if}
				</div>
			</div>
		{/if}
	</div>
</div>
{/if}

<style>
	.oi-none { margin-top: 6px; }
	.oi { display: grid; grid-template-columns: minmax(170px, min(420px, 38%)) minmax(0, 1fr); gap: 10px; height: 100%; min-height: 0; }
	.oi-list { overflow: auto; min-height: 0; display: flex; flex-direction: column; gap: 4px; padding-right: 2px; overscroll-behavior: contain; }
	.oi-row { --c: #22D3EE; display: grid; gap: 3px; text-align: left; padding: 7px 9px; border-radius: 10px; font: inherit; color: inherit; cursor: pointer;
		background: color-mix(in srgb, var(--c) 6%, var(--surface-1, #111)); border: 1px solid color-mix(in srgb, var(--c) 18%, var(--border, #222));
		border-left: 3px solid var(--c); transition: background .15s, border-color .15s; }
	.oi-row:hover { background: color-mix(in srgb, var(--c) 12%, var(--surface-1, #111)); }
	.oi-row.on { background: color-mix(in srgb, var(--c) 16%, var(--surface-1, #111)); border-color: var(--c); }
	.oi-row:focus-visible { outline: 2px solid var(--c); outline-offset: 1px; }
	.oi-top { display: flex; align-items: center; gap: 6px; font-size: 11px; min-width: 0; }
	.oi-kind { color: color-mix(in srgb, var(--c) 80%, white); font-weight: 700; text-transform: uppercase; letter-spacing: .04em; font-size: 10.5px; white-space: nowrap; }
	.oi-repo { padding: 0 6px; border-radius: 6px; background: rgba(96, 165, 250, .14); color: #93c5fd; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; }
	.oi-repo.dim { background: rgba(148, 163, 184, .12); color: var(--text-3, #6b7280); }
	.oi-top time { margin-left: auto; color: var(--text-3, #6b7280); white-space: nowrap; }
	.oi-title { font-size: 12.5px; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
	.oi-detail { overflow: auto; min-height: 0; min-width: 0; overscroll-behavior: contain; }
	.oi-item { display: flex; flex-direction: column; gap: 8px; min-height: 100%; }
	.oi-h { margin: 0; font-size: 15px; line-height: 1.3; }
	.oi-chips { display: flex; flex-wrap: wrap; gap: 6px; }
	.oi-chips a { text-decoration: none; }
	.oi-body { font-size: 12.5px; line-height: 1.55; color: var(--text-2, #cbd5e1); }
	.oi-body :global(p) { margin: 0 0 6px; }
	.oi-acts { margin-top: auto; position: sticky; bottom: 0; display: grid; gap: 6px; padding-top: 8px;
		background: linear-gradient(transparent, var(--surface-0, #0b0d10) 30%); }
	.oi-btns { display: flex; flex-wrap: wrap; gap: 6px; }
	.oi :global(.ol-btn.sm) { padding: 5px 11px; font-size: 12px; }
	@media (max-width: 700px) { .oi { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 40%) minmax(0, 1fr); } }
</style>
