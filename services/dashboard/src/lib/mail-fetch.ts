/**
 * "Check for new mail" on /mail: runs the IMAP Fetcher agent now instead of
 * waiting for its cron, and follows the run until it ends.
 *
 * It runs the agent rather than calling a fetch endpoint on purpose: the run
 * is what the office shows (the fetcher at its desk, the delivery truck), what
 * History records, and what the circuit breaker counts — a manual check is the
 * same work as a scheduled one and should look the same everywhere.
 */

import { apiFetchRaw } from './api.js';

/** The driver handler the comms extension registers for the IMAP Fetcher. */
export const FETCHER_HANDLER = 'comms:inbox-fetch';

/** The fetcher among the listed agents, or null when this install has none. */
export function pickFetcher(agents: unknown): string | null {
	return pickFetcherAgent(agents)?.id ?? null;
}

/** The fetcher's id and office (flow_id, '' when it has none). */
export function pickFetcherAgent(agents: unknown): { id: string; flow_id: string } | null {
	const list = Array.isArray(agents)
		? agents
		: Array.isArray((agents as { agents?: unknown })?.agents)
			? (agents as { agents: unknown[] }).agents
			: [];
	const hit = list.find(
		(a): a is { id: string } =>
			!!a && typeof a === 'object' && (a as { builtin_handler?: unknown }).builtin_handler === FETCHER_HANDLER
	);
	if (!hit) return null;
	const flow = (hit as { flow_id?: unknown }).flow_id;
	return { id: hit.id, flow_id: typeof flow === 'string' ? flow : '' };
}

/**
 * The fetcher's office is switched off: the kernel refuses every run of its
 * members, the manual one included. Carries the office so the button can
 * offer to switch it back on.
 */
export class OfficePausedError extends Error {
	readonly flowId: string;
	readonly officeName: string;
	constructor(flowId: string, officeName: string) {
		super(`The ${officeName} office is switched off`);
		this.name = 'OfficePausedError';
		this.flowId = flowId;
		this.officeName = officeName;
	}
}

/** The office, when the listed flows say it is paused; null otherwise. */
export function pausedOffice(flows: unknown, flowId: string): { id: string; name: string } | null {
	if (!flowId) return null;
	const list = Array.isArray((flows as { flows?: unknown })?.flows)
		? (flows as { flows: unknown[] }).flows
		: Array.isArray(flows)
			? flows
			: [];
	const f = list.find((x) => !!x && typeof x === 'object' && (x as { id?: unknown }).id === flowId) as
		| { id: string; name?: unknown; paused?: unknown }
		| undefined;
	if (!f || !(f.paused === 1 || f.paused === true)) return null;
	return { id: f.id, name: typeof f.name === 'string' && f.name ? f.name : flowId };
}

/** Switch an office back on (graceful: the same switch the office screen uses). */
export async function resumeOffice(flowId: string): Promise<void> {
	await json(
		await apiFetchRaw(`/api/agents/flows/${encodeURIComponent(flowId)}/paused`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ paused: false })
		})
	);
}

/** A run that has not reached a final state yet. */
export function runStillGoing(status: unknown): boolean {
	return status === 'running' || status === 'pending' || status === 'queued';
}

/** How many messages the run brought in, from the fetcher's summary line; null if it did not say. */
export function newCountFrom(text: string): number | null {
	const m = /Inbox fetch\s*[—-]\s*(\d+)\s+new/i.exec(text);
	return m ? Number(m[1]) : null;
}

async function json(r: Response): Promise<any> {
	const body = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(String(body?.error ?? `HTTP ${r.status}`));
	return body;
}

export interface FetchOutcome {
	status: string;
	/** The fetcher's own summary ("x@y: 3 new"), or the error it ended with. */
	text: string;
}

/**
 * Start the fetcher and wait for it, calling `onTick` every couple of seconds
 * so the page can reload the list as mail lands. Gives up waiting (not the
 * run) after `timeoutMs`.
 */
export async function runInboxFetch(
	onTick: () => void | Promise<void>,
	opts: { intervalMs?: number; timeoutMs?: number } = {}
): Promise<FetchOutcome> {
	const intervalMs = opts.intervalMs ?? 2500;
	const timeoutMs = opts.timeoutMs ?? 180_000;

	const fetcher = pickFetcherAgent(await json(await apiFetchRaw('/api/agents')));
	if (!fetcher) throw new Error('No IMAP Fetcher agent on this LifeKernl.');
	const agentId = fetcher.id;
	if (fetcher.flow_id) {
		const flows = await json(await apiFetchRaw('/api/agents/flows')).catch(() => null);
		const off = pausedOffice(flows, fetcher.flow_id);
		if (off) throw new OfficePausedError(off.id, off.name);
	}

	const started = await json(
		await apiFetchRaw('/api/agents/run', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ agent_id: agentId })
		})
	);
	const runId = String(started?.run_id ?? '');
	if (!runId) throw new Error('The fetcher did not start.');

	const deadline = Date.now() + timeoutMs;
	for (;;) {
		await new Promise((r) => setTimeout(r, intervalMs));
		await onTick();
		const detail = await json(await apiFetchRaw(`/api/agents/runs/${encodeURIComponent(runId)}`)).catch(() => null);
		const run = detail?.run;
		if (run && !runStillGoing(run.status)) {
			return { status: String(run.status), text: String(run.error || run.result || '') };
		}
		if (Date.now() > deadline) return { status: 'running', text: '' };
	}
}
