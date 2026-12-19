/**
 * What extensions add to the office modal's Today inbox (`frontend.officeInbox`, listed by the kernel in
 * /api/manifest as `extOfficeInbox`). Contract: assets/extensions/_shared/office-inbox.ts. The RPC call is passed in,
 * so this stays a pure module; the modal hands it the extension's own context.
 */
import { writable } from 'svelte/store';
import type { InboxAction, InboxItem } from './inbox.js';

export interface ExtInboxInfo { slug: string; list: string; act: string; kinds: string[] }
export type InboxRpc = (action: string, params: Record<string, unknown>) => Promise<unknown>;

export const extOfficeInbox = writable<ExtInboxInfo[]>([]);

/** Publish the manifest's inbox sources (the layout calls it when /api/manifest arrives). */
export function setExtOfficeInbox(list: unknown): void {
	extOfficeInbox.set((Array.isArray(list) ? list : []).filter(
		(s): s is ExtInboxInfo => !!s && typeof s.slug === 'string' && typeof s.list === 'string' && typeof s.act === 'string'
			&& Array.isArray(s.kinds) && s.kinds.every((k: unknown) => typeof k === 'string'),
	));
}

/** The sources an office of `kind` reads. */
export const inboxSourcesFor = (list: ExtInboxInfo[], kind: string) => list.filter((s) => s.kinds.includes(kind));

const TONES = new Set(['primary', 'ghost', 'danger']);
const NOTES = new Set(['none', 'optional', 'required']);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

function toAction(a: unknown): InboxAction | null {
	if (!a || typeof a !== 'object') return null;
	const o = a as Record<string, unknown>;
	if (typeof o.id !== 'string' || typeof o.label !== 'string') return null;
	return { id: o.id, label: o.label, tone: TONES.has(String(o.tone)) ? (o.tone as InboxAction['tone']) : 'ghost', note: NOTES.has(String(o.note)) ? (o.note as InboxAction['note']) : 'none' };
}

function toItem(raw: unknown, source: string): InboxItem | null {
	if (!raw || typeof raw !== 'object') return null;
	const o = raw as Record<string, unknown>;
	if (typeof o.id !== 'string' || !o.id || typeof o.title !== 'string' || typeof o.kind !== 'string') return null;
	const open = o.open && typeof o.open === 'object' && typeof (o.open as { tab?: unknown }).tab === 'string' ? (o.open as InboxItem['open']) : undefined;
	return {
		id: o.id, source, kind: o.kind, title: o.title, at: str(o.at) ?? '',
		subtitle: str(o.subtitle), repo: str(o.repo), body_md: str(o.body_md), url: str(o.url), subject: str(o.subject), open,
		actions: (Array.isArray(o.actions) ? o.actions : []).map(toAction).filter((a): a is InboxAction => !!a),
	};
}

/** The items one extension has for this office. */
export async function fetchExtInbox(info: ExtInboxInfo, flowId: string, rpc: InboxRpc): Promise<InboxItem[]> {
	const got = await rpc(info.list, { flow_id: flowId });
	const list = Array.isArray(got) ? got : got && typeof got === 'object' && Array.isArray((got as { items?: unknown }).items) ? (got as { items: unknown[] }).items : [];
	return list.map((r) => toItem(r, info.slug)).filter((i): i is InboxItem => !!i);
}

/** Run one of an item's actions. */
export function actExtInbox(info: ExtInboxInfo, id: string, action: string, note: string, rpc: InboxRpc): Promise<unknown> {
	return rpc(info.act, { id, action, ...(note ? { note } : {}) });
}
