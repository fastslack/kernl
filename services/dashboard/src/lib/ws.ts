import { wsConnected, storeMap, data, ensureStore, agentFlowEvents, archEvents, notifications, unreadCount, type DashboardNotification } from './stores.js';
import { WS_CHANNEL_MAP } from './constants.js';
import { callWithFallback, RpcAnsweredError, RpcNotSentError } from './rpc-call.js';

let ws: WebSocket | null = null;
let retryDelay = 1000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const MAX_DELAY = 30000;
/**
 * Slow down on /mtw after this many failures IF it has never once connected.
 *
 * Not every deployment runs the mtw-request server — the public stack says so
 * in nginx.public.conf and omits the `/mtw` block entirely. There the socket
 * can never connect, and retrying with backoff printed four console lines per
 * attempt (`connecting`, the browser's own failure notice, an `error`, and
 * `closed: 1006`) for the life of the tab. Polling already covers the data.
 *
 * It used to give up for good, and that was worse where the socket is only
 * missing for a while: a tunnel route added later, a proxy restarted. The tab
 * stayed on polling, with no live steps, until someone thought to reload it.
 * Now it keeps trying quietly every few minutes, and at once when the tab
 * comes back into view or the network returns.
 *
 * A socket that HAS connected before is a different story: that is a restart
 * or a blip, and it keeps retrying with backoff indefinitely.
 */
const MAX_COLD_ATTEMPTS = 4;
const QUIET_RETRY_MS = 5 * 60_000;
let everConnected = false;
let coldAttempts = 0;
/** Past MAX_COLD_ATTEMPTS without ever connecting: retry slowly and without console noise. */
let quiet = false;
let quietTimer: ReturnType<typeof setTimeout> | null = null;
let fallbackTimer: ReturnType<typeof setInterval> | null = null;

// Dynamic channel map — starts with hardcoded defaults, extended by manifest
const dynamicChannelMap: Record<string, string> = { ...WS_CHANNEL_MAP };

/** Merge manifest-provided wsChannelMap into the dynamic lookup */
export function mergeChannelMap(wsMap: Record<string, string[]>) {
	for (const [moduleKey, channels] of Object.entries(wsMap)) {
		for (const ch of channels) {
			if (!(ch in dynamicChannelMap)) {
				dynamicChannelMap[ch] = ch;
			}
		}
	}
}

// Cache of last JSON hash per store to avoid unnecessary re-renders
const lastHash: Record<string, string> = {};

// Fields to ignore when comparing (timestamps that change every tick)
const VOLATILE_FIELDS = ['lastRunAt', 'nextRunAt', 'runCount', 'lastRefresh', 'uptimeMs', 'uptimeFormatted'];

function stableHash(obj: unknown, depth = 0): string {
	if (depth > 4) return '~';  // Don't recurse too deep into large payloads
	if (obj === null || obj === undefined) return String(obj);
	if (typeof obj !== 'object') return String(obj);
	if (Array.isArray(obj)) {
		// For large arrays, sample instead of hashing every element
		if (obj.length > 20) return `[${obj.length}:${stableHash(obj[0], depth + 1)}:${stableHash(obj[obj.length - 1], depth + 1)}]`;
		return '[' + obj.map(v => stableHash(v, depth + 1)).join(',') + ']';
	}
	const sorted = Object.keys(obj as Record<string, unknown>)
		.filter(k => !VOLATILE_FIELDS.includes(k))
		.sort()
		.map(k => `${k}:${stableHash((obj as Record<string, unknown>)[k], depth + 1)}`);
	return '{' + sorted.join(',') + '}';
}

function updateIfChanged<T>(store: { set: (v: T) => void }, key: string, newData: T): boolean {
	const newHash = stableHash(newData);
	if (lastHash[key] === newHash) {
		return false;
	}
	lastHash[key] = newHash;
	store.set(newData);
	return true;
}

// ── mtwRequest connection (Rust) ────────────────────────────

let mtwWs: WebSocket | null = null;

/**
 * Recently seen agentFlow events, keyed by what makes one unique: the kernel
 * stamps `ts` when it publishes, so two copies of one event share it exactly.
 * Kept on globalThis so a reloaded copy of this module still sees what the
 * old one already let through.
 */
const FLOW_SEEN_MAX = 500;
const flowSeen: Set<string> =
	((globalThis as any).__kernlFlowSeen ??= new Set<string>());

function seenFlowEvent(inner: Record<string, unknown>): boolean {
	const d = (inner.data ?? {}) as Record<string, unknown>;
	const key = [
		inner.event, inner.ts, d.run_id ?? '', d.type ?? '', d.message_id ?? '', d.comm_id ?? '', d.tool_name ?? '',
	].join('|');
	if (flowSeen.has(key)) return true;
	flowSeen.add(key);
	if (flowSeen.size > FLOW_SEEN_MAX) {
		const oldest = flowSeen.values().next().value;
		if (oldest !== undefined) flowSeen.delete(oldest);
	}
	return false;
}

// A dev reload re-runs this module and opens a new socket; close the old one
// so it stops feeding the shared stores.
let disposed = false;
if (import.meta.hot) {
	import.meta.hot.dispose(() => {
		disposed = true;
		wsDisconnect();
	});
}
let mtwConnected = false;
const subscribedChannels = new Set<string>();
const channelRequests = new Map<string, Promise<void>>();

/**
 * A user's session on the live socket (wsConnectAsUser). The broker holds a
 * user to `changes` (which modules changed, no data) and to RPC, which the
 * kernel runs with their roles and offices. Page channels stay on HTTP, for
 * the same reason: their snapshot is filtered for the user there. A note on
 * `changes` refetches them at once instead of waiting for the next poll.
 */
let userMode = false;
const CHANGES_CHANNEL = 'changes';
/** While a user's socket is up, still re-poll this often: not every change is announced. */
const USER_SAFETY_POLL_MS = 60_000;
let userPollTimer: ReturnType<typeof setInterval> | null = null;
let changeTimer: ReturnType<typeof setTimeout> | null = null;
let userOnMessage: (() => void) | undefined;

function refetchPageChannels(): void {
	for (const ch of subscribedChannels) if (ch !== CHANGES_CHANNEL) void hydrateChannelHttp(ch);
	userOnMessage?.();
}

/** Several changes in a burst refetch once. */
function onChangeNote(): void {
	if (changeTimer) return;
	changeTimer = setTimeout(() => { changeTimer = null; refetchPageChannels(); }, 250);
}

function mtwWsUrl(): string {
	const p = location.protocol === 'https:' ? 'wss:' : 'ws:';
	// A browser cannot set headers on a WebSocket, so the kernel's token rides in
	// the query: the tunnel's guard checks it before it lets the live socket
	// through (nginx and the broker ignore it; the guard drops it upstream).
	// Read here rather than from api.ts, which imports this module.
	let token = '';
	try { token = localStorage.getItem('kernel_auth_token') ?? ''; } catch { /* storage blocked */ }
	return p + '//' + location.host + '/mtw' + (token ? '?token=' + encodeURIComponent(token) : '');
}


/** Subscribe to a channel on mtwRequest */
function mtwSubscribe(channel: string) {
	subscribedChannels.add(channel);
	if (userMode && channel !== CHANGES_CHANNEL) {
		// The broker would refuse it; HTTP holds this user's view of it.
		void hydrateChannelHttp(channel);
		return;
	}
	if (!mtwWs || mtwWs.readyState !== WebSocket.OPEN) {
		// No live WS (e.g. the zero-config stack has no mtwRequest broker).
		// Hydrate the channel store over HTTP so push-driven pages still load.
		void hydrateChannelHttp(channel);
		return;
	}
	mtwWs.send(JSON.stringify({
		id: crypto.randomUUID(),
		type: 'subscribe',
		channel,
		payload: { kind: 'None' },
		metadata: {},
		timestamp: Date.now(),
	}));
}

/** HTTP fallback for a single channel: fetch the kernel's snapshot and apply
 *  it to the matching store using the same channel→store mapping the WS path
 *  uses. Silent on failure — the page keeps its empty state. */
function hydrateChannelHttp(channel: string): Promise<void> {
	const pending = channelRequests.get(channel);
	if (pending) return pending;
	const request: Promise<void> = fetchChannel(channel, (): boolean => channelRequests.get(channel) === request)
		.finally(() => {
			if (channelRequests.get(channel) === request) channelRequests.delete(channel);
		});
	channelRequests.set(channel, request);
	return request;
}

async function fetchChannel(channel: string, current: () => boolean): Promise<void> {
	// Events and RPC replies have no HTTP snapshot. The office reads agents.graph separately.
	if (channel === 'agents.flow' || channel === CHANGES_CHANNEL || channel === 'rpc') return;
	try {
		const r = await fetch(`/api/channel/${encodeURIComponent(channel)}`);
		if (!r.ok) return;
		const msgData = await r.json();
		if (!current()) return;
		const key = dynamicChannelMap[channel] || channel;
		if (key === 'data') updateIfChanged(data, 'data', msgData);
		else if (key in storeMap) updateIfChanged(storeMap[key], key, msgData);
		else updateIfChanged(ensureStore(key), key, msgData);
	} catch { /* offline / unknown channel — leave the store as-is */ }
}

/** Re-poll every subscribed channel over HTTP. Driven by the fallback timer
 *  while the WS is down so the dashboard stays reasonably fresh in the
 *  zero-config stack. */
export function pollSubscribedChannels(): void {
	if (mtwWs && mtwWs.readyState === WebSocket.OPEN) return; // live WS covers it
	for (const ch of subscribedChannels) void hydrateChannelHttp(ch);
}

// ── RPC request/response ──────────────────────────────────

const pendingRpc = new Map<string, { resolve: (data: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();

/** Send an RPC request via mtwRequest WebSocket. Returns response data. */
export function rpc(action: string, args: Record<string, unknown> = {}, timeoutMs = 5000): Promise<unknown> {
	return new Promise((resolve, reject) => {
		if (!mtwWs || mtwWs.readyState !== WebSocket.OPEN) {
			reject(new RpcNotSentError(action));
			return;
		}
		const id = crypto.randomUUID();
		const timer = setTimeout(() => {
			pendingRpc.delete(id);
			reject(new Error(`RPC timeout: ${action}`));
		}, timeoutMs);
		pendingRpc.set(id, { resolve, reject, timer });
		mtwWs.send(JSON.stringify({
			id,
			type: 'publish',
			channel: 'rpc',
			payload: { kind: 'Json', data: { action, args, _requestId: id } },
			metadata: {},
			timestamp: Date.now(),
		}));
	});
}

/** Check if WebSocket is connected */
export function wsIsConnected(): boolean {
	return mtwConnected && !!mtwWs && mtwWs.readyState === WebSocket.OPEN;
}

/** RPC with instant HTTP fallback — no waiting for WS timeout */
export async function rpcOrFetch(action: string, args: Record<string, unknown>, httpUrl: string): Promise<unknown> {
	if (wsIsConnected()) {
		try {
			const result = await rpc(action, args, 5000);
			console.debug(`[WS] ${action}`);
			return result;
		} catch { /* fall through to HTTP */ }
	}
	console.debug(`[HTTP] ${action} → ${httpUrl}`);
	const res = await fetch(httpUrl);
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return res.json();
}

/** RPC with an HTTP fallback. Reads race the two roads; writes never run
 *  twice. See rpc-call.ts for the rules. */
export function rpcOrCall<T = unknown>(action: string, args: Record<string, unknown>, httpFallback: () => Promise<T>): Promise<T> {
	return callWithFallback<T>({
		action,
		connected: wsIsConnected(),
		ws: (timeoutMs) => rpc(action, args, timeoutMs) as Promise<T>,
		http: httpFallback,
	});
}

/** Handle a message from mtwRequest (MtwMessage format) */
function handleMtwMessage(msg: any, onMessage?: () => void) {
	// Handle RPC responses (correlated by ref_id — top-level field in MtwMessage)
	const refId = msg.ref_id ?? msg.metadata?.ref_id;
	if ((msg.type === 'response' || msg.type === 'error') && refId) {
		const payload = msg.payload?.kind === 'Json' ? msg.payload.data : null;
		// Skip publish ACKs — these are confirmations from mtwRequest, not RPC responses
		if (payload && typeof payload === 'object' && 'published' in payload) {
			return; // Ignore {published: "rpc", recipients: N}
		}
		const pending = pendingRpc.get(refId);
		if (pending) {
			clearTimeout(pending.timer);
			pendingRpc.delete(refId);
			if (msg.type === 'error' || payload?.ok === false) {
				pending.reject(new RpcAnsweredError(payload?.error ?? 'RPC error'));
			} else {
				pending.resolve(payload?.data ?? payload);
			}
			return;
		}
	}

	// Skip other ack/response/error messages (subscribe confirmations etc.)
	if (msg.type === 'response' || msg.type === 'ack' || msg.type === 'error') return;

	// Channel-based messages: msg.type === 'event' or 'publish', data in msg.payload
	const channel = msg.channel;
	if (!channel) return;

	// Skip RPC channel messages in the store handler (handled above via ref_id)
	if (channel === 'rpc') return;

	// A module changed: refetch what this page shows (user sessions only).
	if (channel === CHANGES_CHANNEL) {
		if (userMode) onChangeNote();
		return;
	}

	let msgData: unknown;
	if (msg.payload?.kind === 'Json') {
		msgData = msg.payload.data;
	} else if (msg.payload?.kind === 'Text') {
		try { msgData = JSON.parse(msg.payload.data); } catch { msgData = msg.payload.data; }
	} else {
		return;
	}

	// Special event types embedded in data (agentFlow, archEvent, notification)
	if (typeof msgData === 'object' && msgData !== null && 'type' in (msgData as any)) {
		const inner = msgData as Record<string, unknown>;
		if (inner.type === 'agentFlow' || inner.type === 'archEvent') {
			const { event, ts, data } = inner;
			if (typeof event !== 'string' || typeof ts !== 'string' || !data || typeof data !== 'object') return;
			const item = { event, ts, data: data as Record<string, unknown> };
			if (inner.type === 'archEvent') {
				archEvents.update(events => [item, ...events].slice(0, 200));
				return;
			}
			// The broker delivers each event once, but a page can hold more
			// than one live socket (a dev reload re-runs this module while the
			// old socket keeps writing into the same store). Every copy used to
			// spawn its own truck, packet and LIVE row, all on the same spot.
			if (seenFlowEvent(inner)) return;
			agentFlowEvents.update(events => {
				const updated = [item, ...events];
				// 100 was too tight: a rounds=10/15/20 meeting plus background
				// agent activity easily exceeds it within minutes, evicting
				// meeting_ended before AgentWorld3D's processEvents picked it
				// up — the live meeting indicator would then stay stuck.
				return updated.slice(0, 1000);
			});
			return;
		}
		if (inner.type === 'notification') {
			const n = inner.data as DashboardNotification;
			notifications.update(list => [n, ...list].slice(0, 100));
			unreadCount.update(c => c + 1);
			return;
		}
	}

	// Map channel to store (same logic as legacy WS)
	const key = dynamicChannelMap[channel] || channel;
	let changed = false;
	if (key === 'data') {
		if (msgData !== null && (typeof msgData !== 'object' || Array.isArray(msgData))) return;
		changed = updateIfChanged(data, 'data', msgData as Record<string, unknown> | null);
	} else if (key in storeMap) {
		changed = updateIfChanged(storeMap[key], key, msgData);
	} else {
		const store = ensureStore(key);
		changed = updateIfChanged(store, key, msgData);
	}
	if (changed) onMessage?.();
}

const onConnectedCbs = new Set<() => void>();

/** Subscribe to page-specific channels. Call on page mount. */
export function wsSubscribeChannels(channels: string[]) {
	for (const ch of channels) mtwSubscribe(ch);
}

/** Unsubscribe from page-specific channels. Call on page destroy. */
export function wsUnsubscribeChannels(channels: string[]) {
	for (const ch of channels) channelRequests.delete(ch);
	if (userMode) {
		// Page channels never reached the broker in a user's session.
		for (const ch of channels) if (ch !== CHANGES_CHANNEL) subscribedChannels.delete(ch);
		return;
	}
	for (const ch of channels) {
		if (!subscribedChannels.delete(ch)) continue;
		if (!mtwWs || mtwWs.readyState !== WebSocket.OPEN) continue;
		mtwWs.send(JSON.stringify({
			id: crypto.randomUUID(),
			type: 'unsubscribe',
			channel: ch,
			payload: { kind: 'None' },
			metadata: {},
			timestamp: Date.now(),
		}));
	}
}

/** Register a callback that fires every time WS (re)connects */
export function onWsConnected(cb: () => void) {
	onConnectedCbs.add(cb);
	return () => { onConnectedCbs.delete(cb); };
}

function connectMtwRequest(onMessage?: () => void) {
	if (disposed || mtwWs) return;
	if (retryTimer) {
		clearTimeout(retryTimer);
		retryTimer = null;
	}
	const url = mtwWsUrl();
	if (!quiet) console.log('[WS] connecting to', url.replace(/\?.*$/, ''));
	try {
		mtwWs = new WebSocket(url);
	} catch (e) {
		console.error('[WS] constructor failed:', e);
		return;
	}

	mtwWs.onopen = () => {
		mtwConnected = true;
		wsConnected.set(true);
		console.log('[WS] connected');
		retryDelay = 1000;
		everConnected = true;
		coldAttempts = 0;
		quiet = false;
		if (quietTimer) {
			clearTimeout(quietTimer);
			quietTimer = null;
		}
		if (fallbackTimer) {
			clearInterval(fallbackTimer);
			fallbackTimer = null;
		}

		// Subscribe only to essential channels — pages subscribe to their own.
		// A user gets `changes` alone, and catches up on what changed while
		// the socket was down.
		const essentialChannels = userMode ? [CHANGES_CHANNEL] : ['dashboard', 'notifications', 'rpc'];
		for (const ch of essentialChannels) {
			mtwSubscribe(ch);
		}
		if (userMode) refetchPageChannels();

		// Notify layout to re-fetch init data via RPC
		for (const cb of onConnectedCbs) cb();
	};

	mtwWs.onmessage = (ev) => {
		try {
			const msg = JSON.parse(ev.data);
			handleMtwMessage(msg, onMessage);
		} catch {
			// ignore parse errors
		}
	};

	mtwWs.onclose = (ev) => {
		if (!quiet) console.log('[WS] closed:', ev.code, ev.reason);
		mtwConnected = false;
		// A user's page channels live on HTTP and outlast the socket.
		if (!userMode) subscribedChannels.clear();
		if (disposed) return; // replaced by a reloaded copy of this module
		disconnected(onMessage);
	};

	// Not console.error: on a deployment without /mtw this fires on every
	// attempt, and a red row for an optional transport that has a working
	// fallback trains people to ignore the console.
	mtwWs.onerror = () => { if (mtwWs) mtwWs.close(); };
}

// ── Public API ─────────────────────────────────────────────

export function wsConnect(onMessage?: () => void) {
	connectMtwRequest(onMessage);
}

/**
 * A user's session with the live socket: RPC over it (run as the user, see
 * kernel core/mtw/rpc-handler.ts), `changes` for prompt refetches, and page
 * channels over HTTP. Only when the kernel says its broker can hold users
 * (`liveSocket` in /api/auth/me); otherwise use wsStartHttpOnly.
 */
export function wsConnectAsUser(onMessage?: () => void) {
	userMode = true;
	userOnMessage = onMessage;
	if (userPollTimer) clearInterval(userPollTimer);
	// Polls only while the socket is up; disconnected() polls faster while it is down.
	userPollTimer = setInterval(() => { if (wsIsConnected()) refetchPageChannels(); }, USER_SAFETY_POLL_MS);
	connectMtwRequest(onMessage);
}

/** How often a session that never opens the socket re-polls its channels. */
export const HTTP_ONLY_POLL_MS = 15_000;

/**
 * Keep the dashboard fed over HTTP alone, never opening /mtw.
 *
 * For a user's session when the broker cannot hold users to their
 * permissions (an older mtwRequest; `liveSocket` false in /api/auth/me), so
 * the kernel keeps them off it. Every RPC then goes to its HTTP fallback,
 * where the kernel applies the user's roles and offices, and subscribed
 * channels are polled here more often than the outage fallback does, since
 * this is the normal state of the session rather than a blip.
 */
export function wsStartHttpOnly(onMessage?: () => void, intervalMs = HTTP_ONLY_POLL_MS) {
	if (fallbackTimer) clearInterval(fallbackTimer);
	wsConnected.set(false);
	fallbackTimer = setInterval(() => { pollSubscribedChannels(); onMessage?.(); }, intervalMs);
	pollSubscribedChannels();
}

function disconnected(onMessage?: () => void) {
	wsConnected.set(false);
	mtwWs = null;
	if (!fallbackTimer) {
		// A user's session has no other way to fresh data, so it polls as often as HTTP-only does.
		const every = userMode ? HTTP_ONLY_POLL_MS : 60000;
		fallbackTimer = setInterval(() => { pollSubscribedChannels(); onMessage?.(); }, every);
	}
	// Immediate first poll so the page doesn't wait a full interval to hydrate.
	pollSubscribedChannels();
	scheduleRetry(onMessage);
}

function scheduleRetry(onMessage?: () => void) {
	if (!everConnected && ++coldAttempts >= MAX_COLD_ATTEMPTS) {
		if (!quiet) {
			quiet = true;
			console.info(
				`[WS] /mtw has not connected after ${coldAttempts} attempts — the deployment may not ` +
				`run the mtw-request server, or its route is not there yet. Polling meanwhile, and ` +
				`trying again every ${QUIET_RETRY_MS / 60_000} minutes.`,
			);
			wakeOnReturn(onMessage);
		}
		// The 60s poll started in disconnected() keeps the data flowing.
		if (!quietTimer) quietTimer = setTimeout(() => { quietTimer = null; connectMtwRequest(onMessage); }, QUIET_RETRY_MS);
		return;
	}
	retryTimer = setTimeout(() => {
		retryTimer = null;
		connectMtwRequest(onMessage);
	}, retryDelay);
	retryDelay = Math.min(retryDelay * 2, MAX_DELAY);
}

/** While retrying quietly: try at once when the tab is looked at again or the network comes back. */
let stopWakeListening: (() => void) | undefined;
function wakeOnReturn(onMessage?: () => void) {
	if (stopWakeListening || typeof window === 'undefined') return;
	const tryNow = () => {
		if (!quiet || mtwConnected || mtwWs || disposed) return;
		if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
		if (quietTimer) {
			clearTimeout(quietTimer);
			quietTimer = null;
		}
		connectMtwRequest(onMessage);
	};
	window.addEventListener('online', tryNow);
	document.addEventListener('visibilitychange', tryNow);
	stopWakeListening = () => {
		window.removeEventListener('online', tryNow);
		document.removeEventListener('visibilitychange', tryNow);
		stopWakeListening = undefined;
	};
}

export function wsDisconnect() {
	channelRequests.clear();
	// An intentional close must not start fallback polling or reopen a stale session.
	stopWakeListening?.();
	if (retryTimer) clearTimeout(retryTimer);
	retryTimer = null;
	retryDelay = 1000;
	quiet = everConnected = mtwConnected = false;
	coldAttempts = 0;
	wsConnected.set(false);
	if (mtwWs) {
		mtwWs.onopen = mtwWs.onmessage = mtwWs.onclose = mtwWs.onerror = null;
		mtwWs.close();
		mtwWs = null;
	}
	if (fallbackTimer) {
		clearInterval(fallbackTimer);
		fallbackTimer = null;
	}
	if (quietTimer) {
		clearTimeout(quietTimer);
		quietTimer = null;
	}
	if (userPollTimer) {
		clearInterval(userPollTimer);
		userPollTimer = null;
	}
	if (changeTimer) {
		clearTimeout(changeTimer);
		changeTimer = null;
	}
	userMode = false;
	userOnMessage = undefined;
	subscribedChannels.clear();
}
