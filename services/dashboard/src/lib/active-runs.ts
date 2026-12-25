/**
 * Who is working right now: one list for every place that shows it.
 *
 * The header box and /ai-overview each polled on their own clock (15 s and
 * 20 s), so an agent showed as working in one while the other still said
 * nobody was. They read this store instead: it refetches as soon as a run
 * starts or ends on the socket, and polls for when the socket is down.
 */
import { writable, type Readable } from 'svelte/store';
import type { AgentFlowEvent } from './stores.js';
import { agentsAtWork, type ActiveRun } from './header-boxes.js';

const STARTED = 'agent:flow:run_started';
const ENDED = 'agent:flow:run_completed';

export interface ActiveRunsOptions {
  /** GET /api/agents/runs/active */
  fetchRuns: () => Promise<unknown>;
  /** The live events, newest first. */
  events: Readable<AgentFlowEvent[]>;
  /** Several runs starting together make one request. */
  settleMs?: number;
  pollMs?: number;
  hiddenPollMs?: number;
  hidden?: () => boolean;
}

export interface ActiveRunsStore extends Readable<ActiveRun[]> {
  refresh(): Promise<void>;
}

export function createActiveRuns(o: ActiveRunsOptions): ActiveRunsStore {
  const { settleMs = 100, pollMs = 15_000, hiddenPollMs = 60_000, hidden = () => false } = o;
  /** Runs that ended on the socket: the kernel's row stays open a little longer, until the run is evaluated. */
  const ended = new Set<string>();
  let raw: unknown = null;
  let on = false;
  let asked = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const store = writable<ActiveRun[]>([], () => {
    on = true;
    let last: AgentFlowEvent | undefined;
    let first = true;
    const off = o.events.subscribe((events) => {
      const seen = events.indexOf(last as AgentFlowEvent);
      const fresh = first ? [] : seen < 0 ? events : events.slice(0, seen);
      first = false;
      last = events[0];
      let changed = false;
      // Oldest first: a resumed run ends and starts again under the same id.
      for (const e of [...fresh].reverse()) {
        const id = String(e.data.run_id ?? '');
        if (e.event === STARTED) { ended.delete(id); changed = true; }
        else if (e.event === ENDED) { ended.add(id); changed = true; }
      }
      if (!changed) return;
      publish();
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => void refresh(), settleMs);
    });
    void refresh();
    return () => { on = false; off(); clearTimeout(pollTimer); clearTimeout(settleTimer); };
  });

  function publish() { store.set(agentsAtWork(raw, ended)); }

  async function refresh(): Promise<void> {
    clearTimeout(pollTimer);
    const mine = ++asked;
    try {
      const got = await o.fetchRuns();
      // A slower, older answer must not undo a newer one.
      if (mine !== asked) return;
      raw = got;
      publish();
    } catch { /* the kernel is restarting: keep the last list */ }
    if (on && mine === asked) pollTimer = setTimeout(refresh, hidden() ? hiddenPollMs : pollMs);
  }

  return { subscribe: store.subscribe, refresh };
}
