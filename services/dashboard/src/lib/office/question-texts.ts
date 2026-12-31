/**
 * The agents' questions in the operator's language, shared by every place that
 * shows one. The kernel translates each once and keeps it; here they are asked
 * for two at a time, the open one first. Without one the original stays.
 */
import { writable } from 'svelte/store';
import { needsTranslation } from './question-language.js';
import type { PendingQuestion } from '../../routes/agents-flow/world-types.js';

export interface QuestionText { question: string; context: string; note: string; options: string[] }

/** By textKey: a translation, 'loading', or null when it could not be had (not asked again until a reload). */
export const questionTexts = writable<Record<string, QuestionText | 'loading' | null>>({});

/** The chief's note is written after the question, so it is part of what is translated. */
export const textKey = (q: PendingQuestion, locale: string) => `${locale}:${q.id}:${q.chief_note ?? ''}`;

const AT_ONCE = 2;
const known = new Set<string>();
let queue: Array<{ key: string; id: string; locale: string }> = [];
let running = 0;

const put = (key: string, value: QuestionText | 'loading' | null) => questionTexts.update((all) => ({ ...all, [key]: value }));

/** `first`: the operator has it open, it goes ahead of the rest of the list. */
export function wantText(q: PendingQuestion, locale: string, first = false): void {
	// What was still waiting for the language left behind is not asked for.
	if (queue.some((x) => x.locale !== locale)) {
		for (const x of queue) if (x.locale !== locale) known.delete(x.key);
		queue = queue.filter((x) => x.locale === locale);
	}
	const key = textKey(q, locale);
	if (known.has(key)) {
		const waiting = first ? queue.find((x) => x.key === key) : undefined;
		if (waiting) queue = [waiting, ...queue.filter((x) => x !== waiting)];
		return;
	}
	if (!needsTranslation(q, locale)) return;
	known.add(key);
	// The list may already carry it (?lang=).
	if (q.text) { put(key, q.text); return; }
	put(key, 'loading');
	const item = { key, id: q.id, locale };
	queue = first ? [item, ...queue] : [...queue, item];
	next();
}

function next(): void {
	while (running < AT_ONCE && queue.length) {
		const [item, ...rest] = queue;
		queue = rest;
		running++;
		void load(item).finally(() => { running--; next(); });
	}
}

async function load({ key, id, locale }: { key: string; id: string; locale: string }): Promise<void> {
	try {
		const res = await fetch(`/api/agents/questions/${id}/text`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: locale }),
		});
		put(key, res.ok ? ((await res.json()).text ?? null) : null);
	} catch {
		put(key, null);
	}
}
