// ── Shell data fetching ─────────────────────────────────────────────
import { storeMap, lastRefresh, activeTheme, type ActiveTheme } from './stores.js';
import { rpcOrCall } from './ws.js';

/** GET `url` as JSON; `null` on a non-2xx answer, a network error or a bad body. */
export async function safeFetch(url: string) {
	try {
		const r = await fetch(url);
		if (!r.ok) return null;
		return await r.json();
	} catch {
		return null;
	}
}

/**
 * Start HTTP immediately. A socket opening during startup only retries missing
 * data. Later reconnects refresh everything, including after a kernel restart.
 * State belongs to one shell mount, never to the next signed-in session.
 */
export function startShellReads(reads: Array<() => Promise<boolean>>) {
	const started = Date.now();
	const run = (read: () => Promise<boolean>) => read().catch(() => false);
	let first = true;
	const initial = reads.map(run);
	return async () => {
		const reuse = first && Date.now() - started < 5000;
		first = false;
		await Promise.all(reads.map(async (read, i) => {
			if (reuse && await initial[i]) return;
			await run(read);
		}));
	};
}

/** Only data without a live channel needs an initial read. */
export function startInitialData(readNotifications: () => Promise<boolean>) {
	const load = (action: string, url: string, apply: (data: any) => void) => async () => {
		const data = action
			? await rpcOrCall(action, {}, () => safeFetch(url))
			: await safeFetch(url);
		if (data == null) return false;
		apply(data);
		lastRefresh.set(new Date());
		return true;
	};
	return startShellReads([
		load('', '/api/extensions?type=skill&status=active', d => storeMap.skills.set({ skills: d.items ?? [] })),
		load('marketplace.list', '/api/marketplace', d => storeMap.marketplace.set(d)),
		load('config.ai.get', '/api/config/ai', d => storeMap.aiConfig.set(d)),
		load('google.status', '/api/google/status', d => storeMap.google.set(d)),
		load('registry.apis.list', '/api/registry/apis', d => storeMap.apiRegistry.set(d)),
		load('registry.rss.list', '/api/registry/rss', d => storeMap.rssRegistry.set(d)),
		load('marketplace.theme.active', '/api/marketplace/theme/active', d => {
			if (d.theme) activeTheme.set(d.theme as ActiveTheme);
		}),
		readNotifications,
	]);
}
