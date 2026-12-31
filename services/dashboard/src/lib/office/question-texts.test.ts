import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { get } from 'svelte/store';
import { questionTexts, textKey, wantText } from './question-texts.js';
import type { PendingQuestion } from '../../routes/agents-flow/world-types.js';

const ask = (id: string, over: Partial<PendingQuestion> = {}): PendingQuestion => ({
	id, from_agent_id: 'a', flow_id: '', question: 'How should we do it?', context: '', options: [], created_at: '', ...over,
});
const words = { question: '¿Cómo lo hacemos?', context: '', note: '', options: [] };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('wantText', () => {
	const real = globalThis.fetch;
	let asked: string[];
	let answer: Array<(ok?: boolean) => void>;
	beforeEach(() => {
		asked = [];
		answer = [];
		globalThis.fetch = ((url: string, init: RequestInit) => {
			asked.push(`${JSON.parse(String(init.body)).lang}:${url.split('/')[4]}`);
			return new Promise((r) => answer.push((ok = true) => r(new Response(JSON.stringify({ text: words }), { status: ok ? 200 : 500 }))));
		}) as unknown as typeof fetch;
	});
	afterEach(async () => {
		while (answer.length) { answer.shift()!(); await tick(); await tick(); }
		globalThis.fetch = real;
	});

	it('asks for nothing until the language is known, nor for what is already in it', () => {
		wantText(ask('n1'), '');
		wantText(ask('n2', { question: '¿Cómo lo hacemos?' }), 'es');
		expect(asked).toEqual([]);
	});

	it('asks two at a time, the open one next, and once each', async () => {
		for (const id of ['a1', 'a2', 'a3', 'a4', 'a1']) wantText(ask(id), 'es');
		wantText(ask('a4'), 'es', true);
		expect(asked).toEqual(['es:a1', 'es:a2']);
		answer.shift()!();
		await tick(); await tick();
		expect(asked).toEqual(['es:a1', 'es:a2', 'es:a4']);
		expect(get(questionTexts)[textKey(ask('a1'), 'es')]).toEqual(words);
	});

	it('uses the translation the list brought', () => {
		wantText(ask('b1', { text: words }), 'es');
		expect(asked).toEqual([]);
		expect(get(questionTexts)[textKey(ask('b1'), 'es')]).toEqual(words);
	});

	it('drops what was waiting when the language changes, and takes it up again', async () => {
		for (const id of ['c1', 'c2', 'c3']) wantText(ask(id), 'es');
		wantText(ask('c4', { question: '¿Cómo lo hacemos?' }), 'en');
		answer.shift()!(false);
		await tick(); await tick();
		expect(asked).toEqual(['es:c1', 'es:c2', 'en:c4']);
		expect(get(questionTexts)[textKey(ask('c1'), 'es')]).toBeNull();
		wantText(ask('c3'), 'es');
		answer.shift()!();
		await tick(); await tick();
		expect(asked.at(-1)).toBe('es:c3');
	});
});
