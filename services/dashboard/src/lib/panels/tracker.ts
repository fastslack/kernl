/**
 * What became of an action run on a record, from the click until it is over, so the list and the detail can say
 * where it stands at every moment instead of a toast that fades: sent → the agent working (its steps, live) → the
 * record left its list (the office's data caught up) → finished, or failed.
 *
 * An action of type `run` answers with the run's short id ("Corrida 3e8393cd de Analista en marcha."); the run is
 * found by that prefix among the runs in flight, its full id kept, and once it is no longer in flight its own
 * record says how it ended. Any other action is over when it answers. Entries live in localStorage for an hour,
 * so leaving the office and coming back still shows them; the record's name is kept so a row that already left
 * the list can still be shown with its state.
 */
import { writable, get } from 'svelte/store';
import { apiFetch } from '$lib/api.js';

export type Stage = 'sending' | 'working' | 'finished' | 'failed';
export type Track = {
  flowId: string; key: string; action: string; label: string;
  /** The record's name when it was acted on: what to show once it left the list. */
  name: string;
  stage: Stage;
  /** The record is no longer in its list: the office's data caught up with the action. */
  left: boolean;
  runPrefix: string; runId: string; agent: string;
  steps: number; focus: string; result: string;
  at: number; updatedAt: number;
};
export type ActiveRun = { id: string; agent_name?: string; steps?: number; focus?: string };

const STORE_KEY = 'kernl.panel-tracks.v1';
const KEEP_MS = 60 * 60_000;
/** A run that never showed up among those in flight is taken as over after this long. */
const UNSEEN_MS = 45_000;

export const trackId = (flowId: string, key: string) => `${flowId}|${key}`;
export const isOver = (t: Track) => t.stage === 'finished' || t.stage === 'failed';

/** The run's short id and the agent's name in an action's answer, when it started a run. */
export function parseRun(result: string): { prefix: string; agent: string } | null {
  const m = /\b([0-9a-f]{8})\b(?:\s+(?:de|of|van)\s+(.+?)\s+(?:en marcha|started|gestart|running))?/i.exec(result);
  return m ? { prefix: m[1].toLowerCase(), agent: (m[2] ?? '').trim() } : null;
}

/** One poll's worth of news for a track: the runs in flight now, and how a run that left them ended. */
export function advance(t: Track, active: ActiveRun[], now: number, ended?: string): Track {
  if (t.stage !== 'working') return t;
  const run = active.find((r) => (t.runId ? r.id === t.runId : r.id.startsWith(t.runPrefix)));
  if (run) {
    return { ...t, runId: run.id, agent: run.agent_name || t.agent, steps: run.steps ?? t.steps, focus: run.focus ?? t.focus, updatedAt: now };
  }
  if (ended) return { ...t, stage: /fail|cancel|error/i.test(ended) ? 'failed' : 'finished', focus: '', updatedAt: now };
  if (!t.runId && now - t.at > UNSEEN_MS) return { ...t, stage: 'finished', focus: '', updatedAt: now };
  return t;
}

function load(): Record<string, Track> {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Record<string, Track>;
    const now = Date.now();
    return Object.fromEntries(Object.entries(all).filter(([, t]) => now - t.at < KEEP_MS));
  } catch { return {}; }
}

export const tracks = writable<Record<string, Track>>(typeof localStorage === 'undefined' ? {} : load());
tracks.subscribe((v) => { try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch { /* private mode */ } });

const put = (t: Track) => tracks.update((all) => ({ ...all, [trackId(t.flowId, t.key)]: t }));
export function forget(flowId: string, key: string) {
  tracks.update((all) => { const { [trackId(flowId, key)]: _, ...rest } = all; return rest; });
}

/** Marks the records of a list that are gone from it (the office's data caught up), for the actions that list runs. */
export function markLeft(flowId: string, actions: string[], keys: string[]) {
  const here = new Set(keys);
  const all = get(tracks);
  const gone = Object.values(all).filter((t) => t.flowId === flowId && actions.includes(t.action) && !t.left && t.stage !== 'sending' && t.stage !== 'failed' && !here.has(t.key));
  if (gone.length) tracks.update((a) => ({ ...a, ...Object.fromEntries(gone.map((t) => [trackId(t.flowId, t.key), { ...t, left: true, updatedAt: Date.now() }])) }));
}

/** Runs an action on a record and follows it to the end. */
export async function runTracked(
  flowId: string, action: string, key: string, label: string, name: string,
  run: (flowId: string, action: string, values: Record<string, unknown>) => Promise<{ ok: boolean; result: string }>,
): Promise<Track> {
  const now = Date.now();
  let t: Track = { flowId, key, action, label, name, stage: 'sending', left: false, runPrefix: '', runId: '', agent: '', steps: 0, focus: '', result: '', at: now, updatedAt: now };
  put(t);
  try {
    const r = await run(flowId, action, { key });
    const started = r.ok !== false ? parseRun(r.result ?? '') : null;
    t = { ...t, result: r.result ?? '', stage: r.ok === false ? 'failed' : started ? 'working' : 'finished', runPrefix: started?.prefix ?? '', agent: started?.agent ?? '', updatedAt: Date.now() };
  } catch (e) {
    t = { ...t, stage: 'failed', result: e instanceof Error ? e.message : String(e), updatedAt: Date.now() };
  }
  put(t);
  if (t.stage === 'working') ensurePolling();
  return t;
}

let timer: ReturnType<typeof setTimeout> | null = null;
function ensurePolling() { if (!timer) timer = setTimeout(pollOnce, 1500); }
async function pollOnce() {
  timer = null;
  const working = Object.values(get(tracks)).filter((t) => t.stage === 'working');
  if (!working.length) return;
  let active: ActiveRun[] = [];
  try { active = ((await apiFetch('/api/agents/runs/active')) as { runs: ActiveRun[] }).runs ?? []; } catch { /* try again next time */ }
  const now = Date.now();
  for (const t of working) {
    const inFlight = active.some((r) => (t.runId ? r.id === t.runId : r.id.startsWith(t.runPrefix)));
    let ended: string | undefined;
    if (!inFlight && t.runId) {
      try { ended = ((await apiFetch(`/api/agents/runs/${encodeURIComponent(t.runId)}`)) as { run?: { status?: string } }).run?.status; } catch { ended = undefined; }
      if (ended === 'running' || ended === 'pending') ended = undefined;
    }
    const next = advance(get(tracks)[trackId(t.flowId, t.key)] ?? t, active, now, ended);
    if (next !== t) put(next);
  }
  if (Object.values(get(tracks)).some((t) => t.stage === 'working')) timer = setTimeout(pollOnce, 3000);
}
// A page opened again while a run was still going picks it up where it was.
if (typeof window !== 'undefined' && Object.values(get(tracks)).some((t) => t.stage === 'working')) ensurePolling();

/** One record read on its own came back empty: it left its list. */
export function markGone(flowId: string, key: string) {
  const t = get(tracks)[trackId(flowId, key)];
  if (t && !t.left && t.stage !== 'sending' && t.stage !== 'failed') put({ ...t, left: true, updatedAt: Date.now() });
}
