/** Which of the kernel's languages a text an agent wrote is in, by the small words it uses. */
const word = (list: string) => new RegExp(`(?<![\\p{L}'])(?:${list})(?![\\p{L}'])`, 'giu');
const WORDS: Record<string, RegExp> = {
	es: word('el|la|los|las|de|del|que|en|un|una|por|para|con|se|no|es|está|hay|cómo|qué|y|o'),
	en: word("the|of|and|to|is|are|in|on|it|this|that|for|with|can|can't|so|until|or|not|should|how|do|let|leave|we|you|your"),
	nl: word('de|het|een|van|en|is|in|op|dit|dat|voor|met|kan|niet|of|hoe|moet|wordt|zijn|naar|je|we|wij|ook'),
};

/** Whether `text` is in another language than `locale`. False for a locale the kernel does not write in. */
export function otherLanguage(text: string, locale: string): boolean {
	if (!WORDS[locale]) return false;
	const count = (l: string) => text.match(WORDS[l])?.length ?? 0;
	const own = count(locale);
	return Object.keys(WORDS).some((l) => l !== locale && count(l) > own);
}

interface Readable { question: string; context?: string; chief_note?: string; options?: Array<{ label: string }> }

/** Whether any part of the question the operator reads needs translating. */
export function needsTranslation(q: Readable, locale: string): boolean {
	return [q.question, q.context ?? '', q.chief_note ?? '', ...(q.options ?? []).map((o) => o.label)].some((x) => otherLanguage(x, locale));
}
