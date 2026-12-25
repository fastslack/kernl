import { describe, expect, it } from 'bun:test';
import { get, writable } from 'svelte/store';
import type { AgentFlowEvent } from './stores.js';
import { createActiveRuns } from './active-runs.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const run = (id: string, agent_id: string) => ({ id, agent_id, agent_name: agent_id, started_at: '2026-01-01T00:00:00Z' });
const ev = (event: string, run_id: string): AgentFlowEvent => ({ event, data: { run_id }, ts: '' });

function setup(first: unknown[] = []) {
  const events = writable<AgentFlowEvent[]>([]);
  const server = { runs: first, calls: 0 };
  const store = createActiveRuns({
    fetchRuns: async () => { server.calls++; return { runs: server.runs }; },
    events, settleMs: 5, pollMs: 60_000,
  });
  const push = (e: AgentFlowEvent) => events.update((l) => [e, ...l]);
  return { store, server, push };
}

describe('active runs', () => {
  it('shows a run as soon as it starts, without waiting for the poll', async () => {
    const { store, server, push } = setup();
    const off = store.subscribe(() => {});
    await wait(1);
    server.runs = [run('r1', 'a')];
    push(ev('agent:flow:run_started', 'r1'));
    await wait(20);
    expect(get(store).map((r) => r.id)).toEqual(['r1']);
    off();
  });

  it('asks once for runs that start together, and not at all for steps', async () => {
    const { store, server, push } = setup();
    const off = store.subscribe(() => {});
    await wait(1);
    push(ev('agent:flow:run_started', 'r1'));
    push(ev('agent:flow:run_started', 'r2'));
    await wait(20);
    expect(server.calls).toBe(2);
    push(ev('agent:flow:step', 'r1'));
    await wait(20);
    expect(server.calls).toBe(2);
    off();
  });

  it('drops a run that ended while its row is still open, and takes it back when it resumes', async () => {
    const { store, push } = setup([run('r1', 'a')]);
    const off = store.subscribe(() => {});
    await wait(1);
    expect(get(store)).toHaveLength(1);
    push(ev('agent:flow:run_completed', 'r1'));
    expect(get(store)).toHaveLength(0);
    await wait(20);
    expect(get(store)).toHaveLength(0);
    push(ev('agent:flow:run_started', 'r1'));
    await wait(20);
    expect(get(store)).toHaveLength(1);
    off();
  });

  it('shares one request between subscribers and stops with the last one', async () => {
    const { store, server, push } = setup();
    const a = store.subscribe(() => {});
    const b = store.subscribe(() => {});
    await wait(1);
    expect(server.calls).toBe(1);
    a(); b();
    push(ev('agent:flow:run_started', 'r1'));
    await wait(20);
    expect(server.calls).toBe(1);
  });
});
