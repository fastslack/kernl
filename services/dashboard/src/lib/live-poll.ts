/**
 * LIVE without the socket.
 *
 * LIVE is fed by the `/mtw` socket's `agent:flow:*` events. When that socket
 * is down (or the install never serves it), the panel polls the run's stored
 * detail instead and turns it into the same events, so the timeline still
 * fills in — a few seconds late rather than never.
 */
import type { AgentFlowEvent } from './stores.js';
import { eventLogToFlowEvents, isHistoryEventRow, stepAsFlowEvent, type EventLogRow, type StoredStep } from './history-steps.js';

export interface RunDetail {
  run?: { id?: string; status?: string } | null;
  steps?: StoredStep[];
  events?: EventLogRow[];
}

/** The run's steps and log as LIVE events, newest first (the order LIVE reads). */
export function runDetailToLiveEvents(detail: RunDetail, agentId: string, runId: string): AgentFlowEvent[] {
  const tag = (e: AgentFlowEvent): AgentFlowEvent => ({ ...e, data: { ...e.data, agent_id: agentId, run_id: runId } });
  const fromSteps = (detail.steps ?? []).map((s) => tag(stepAsFlowEvent(s)));
  const fromLog = (detail.events ?? [])
    .filter((row) => isHistoryEventRow(row))
    .flatMap((row) => eventLogToFlowEvents(row, runId))
    .map(tag);
  return [...fromSteps, ...fromLog]
    .map((e, i) => ({ e, i, t: Date.parse(e.ts) || 0 }))
    .sort((a, b) => b.t - a.t || b.i - a.i)
    .map(({ e }) => e);
}

/** The run LIVE should follow: the open one, else the latest. */
export function pickLiveRun<R extends { id: string; status?: string }>(runs: R[]): R | null {
  return runs.find((r) => r.status === 'running') ?? runs[0] ?? null;
}
