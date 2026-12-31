import { describe, expect, it } from 'bun:test';
import { needsTranslation, otherLanguage } from './question-language.js';

describe('otherLanguage', () => {
	it('tells the three languages apart', () => {
		const en = 'The sandbox blocks curl. How should we handle the postings?';
		const es = '¿Cómo destrabo el commit que quedó en la rama?';
		const nl = 'Het script is niet gevonden. Hoe moet dit worden opgelost?';
		expect([en, es, nl].map((x) => otherLanguage(x, 'es'))).toEqual([true, false, true]);
		expect([en, es, nl].map((x) => otherLanguage(x, 'en'))).toEqual([false, true, true]);
		expect([en, es, nl].map((x) => otherLanguage(x, 'nl'))).toEqual([true, true, false]);
	});
	it('leaves names, code and a locale the kernel does not write in alone', () => {
		expect(otherLanguage('CVE-2026-161184 (OpenSSH)', 'es')).toBe(false);
		expect(otherLanguage('How should we do it?', 'fr')).toBe(false);
	});
});

describe('needsTranslation', () => {
	it('looks at every part that is read', () => {
		const q = { question: '¿Qué hacemos con el borrador?', context: '', options: [{ label: 'Lo dejo en la cola' }] };
		expect(needsTranslation(q, 'es')).toBe(false);
		expect(needsTranslation({ ...q, options: [{ label: 'Leave it in the queue' }] }, 'es')).toBe(true);
		expect(needsTranslation({ ...q, chief_note: 'Only you can decide this' }, 'es')).toBe(true);
	});
});
