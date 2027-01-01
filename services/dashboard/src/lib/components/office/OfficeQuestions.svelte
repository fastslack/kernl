<!--
  OfficeQuestions — what this office is waiting on from the operator: its
  open questions grouped by how long they have waited (QuestionAgeGroups),
  with the same card and buttons as the chief's office. The list is the panel's (it also
  feeds the tab's counter); every write here ends in onChanged so it reloads.
-->
<script lang="ts">
	import { t } from '$lib/i18n/index.js';
	import { urlForOption } from '$lib/agent-helpers.js';
	import QuestionAgeGroups from '../../../routes/agents-flow/QuestionAgeGroups.svelte';
	import QuestionList from '../../../routes/agents-flow/QuestionList.svelte';
	import type { PendingQuestion } from '../../../routes/agents-flow/world-types.js';

	export let questions: PendingQuestion[] = [];
	export let agentNames: Record<string, string> = {};
	export let color = '#f0b874';
	export let onChanged: (id: string) => void = () => {};
	/** One question picked from a list that already counts and dates them: the card alone, unfolded. */
	export let solo = false;
	/** Every question open right now: what an opinion's "also settles" may point at. */
	export let open: PendingQuestion[] | null = null;

	$: owed = questions.filter((q) => q.status === 'owed');
	// The wait is worded again on every reload of the list.
	const clock = (_list: PendingQuestion[]) => Date.now();
	$: now = clock(questions);
	const nameOf = (id: string) => agentNames[id] ?? id.slice(0, 8);

	let busy: Record<string, boolean> = {};

	// Same write path as the chief's office: the kernel decides whether the
	// question closes or moves to "Te toca". 409 = answered elsewhere.
	async function send(q: PendingQuestion, choice: Record<string, unknown>): Promise<boolean> {
		if (busy[q.id]) return false;
		busy = { ...busy, [q.id]: true };
		try {
			const res = await fetch(`/api/agents/questions/${q.id}/answer`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-Kernl-Via': 'dashboard' },
				body: JSON.stringify({ choice }),
			});
			return res.ok || res.status === 409;
		} catch {
			return false;
		} finally {
			busy = { ...busy, [q.id]: false };
			onChanged(q.id);
		}
	}

	function answer(q: PendingQuestion, idx: number, opt: { label: string; value?: string; url?: string }) {
		// Open the link inside the click: popup blockers reject it after an await.
		const target = urlForOption(q, opt);
		if (target) window.open(target, '_blank', 'noopener,noreferrer');
		return send(q, { kind: 'option', index: idx });
	}
	const free = (q: PendingQuestion, text: string) => send(q, { kind: 'free', text });
	const take = (q: PendingQuestion) => send(q, { kind: 'task' });
	const done = (q: PendingQuestion, note: string) => send(q, { kind: 'done', ...(note.trim() ? { note: note.trim() } : {}) });

	async function dismiss(q: PendingQuestion) {
		if (busy[q.id]) return;
		busy = { ...busy, [q.id]: true };
		try {
			await fetch(`/api/agents/questions/${q.id}/dismiss`, { method: 'POST', headers: { 'X-Kernl-Via': 'dashboard' } });
		} catch { /* network: the card stays until the next load */ }
		finally {
			busy = { ...busy, [q.id]: false };
			onChanged(q.id);
		}
	}
</script>

{#if questions.length === 0}
	<div class="ol-empty">{$t('office.chief.no_questions')}</div>
{/if}

{#if solo && questions.length > 0}
	<QuestionList {questions} open={open ?? questions} {nameOf} colorOf={() => color} {busy} {send} {now} aged={false}
		onAnswer={answer} onDismiss={dismiss} onFree={free} onTake={take} onDone={done} />
{:else if questions.length > 0}
	<h4 class="ol-h oq-h">
		{$t('office.chief.needs_answer', { n: String(questions.length) })}
		{#if owed.length > 0}<span class="ol-chip" style="--c:#FB923C"><i aria-hidden="true"></i>{$t('office.chief.owed_title', { n: String(owed.length) })}</span>{/if}
	</h4>
	<QuestionAgeGroups {questions} open={open ?? questions} {nameOf} colorOf={() => color} {busy} {send}
		onAnswer={answer} onDismiss={dismiss} onFree={free} onTake={take} onDone={done} />
{/if}

<style>
	.oq-h { margin: 0 0 8px; }
</style>
