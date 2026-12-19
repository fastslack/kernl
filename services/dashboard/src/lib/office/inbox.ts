/**
 * Today's inbox: everything that waits on the operator in one list. The office's open questions come from the
 * kernel; extensions add their own items (frontend.officeInbox), such as approvals. One subject is shown once: an
 * item about a subject that already has an open question is the same decision, and the question wins.
 */
import type { PendingQuestion } from '../../routes/agents-flow/world-types.js';

export interface InboxAction {
	id: string;
	label: string;
	tone: 'primary' | 'ghost' | 'danger';
	note: 'none' | 'optional' | 'required';
}

export interface InboxItem {
	id: string;
	/** The extension that contributed it (its slug). */
	source: string;
	kind: string;
	title: string;
	subtitle?: string;
	repo?: string;
	body_md?: string;
	url?: string;
	at: string;
	/** The subject it is about, in the kernel's terms (a question's subject_key). */
	subject?: string;
	open?: { tab: string; params?: Record<string, string> };
	actions: InboxAction[];
}

/** A question as the kernel sends it: the subject it is about rides along. */
export type InboxQuestion = PendingQuestion & { subject_key?: string };

export type InboxEntry =
	| { kind: 'question'; q: InboxQuestion; repo?: string; at: string }
	| { kind: 'item'; item: InboxItem; at: string };

export interface MergeOptions {
	/** Only this repo's entries (questions with no repo stay: nothing says they belong elsewhere). */
	repo?: string;
	/** A question's repo, from its subject. */
	repoOf?: (subject: string) => string | undefined;
}

export function mergeInbox(questions: InboxQuestion[], items: InboxItem[], opts: MergeOptions = {}): InboxEntry[] {
	const asked = new Set(questions.map((q) => q.subject_key).filter((s): s is string => !!s));
	const out: InboxEntry[] = [];
	for (const q of questions) {
		const repo = q.subject_key && opts.repoOf ? opts.repoOf(q.subject_key) : undefined;
		if (opts.repo && repo && repo !== opts.repo) continue;
		out.push({ kind: 'question', q, repo, at: q.created_at });
	}
	for (const item of items) {
		if (item.subject && asked.has(item.subject)) continue;
		if (opts.repo && item.repo !== opts.repo) continue;
		out.push({ kind: 'item', item, at: item.at });
	}
	return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** The key an entry keeps across reloads (what stays picked). */
export const entryKey = (e: InboxEntry) => (e.kind === 'question' ? `q:${e.q.id}` : `i:${e.item.source}:${e.item.id}`);
