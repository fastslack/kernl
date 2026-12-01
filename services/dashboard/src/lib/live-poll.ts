/**
 * LIVE without the socket.
 *
 * LIVE is fed by the `/mtw` socket's `agent:flow:*` events. When that socket
 * is down (or the install never serves it), the panel polls the run's stored
 * detail instead and turns it into the same events, so the timeline still
 * fills in — a few seconds late rather than never.
 */
import type { AgentFlowEvent } from './stores.js';
import { eventLogToFlowEvents, isHistoryEventRow, stepAsFlowEvent, type EventLogRow, type HistoryStep, type StoredStep } from './history-steps.js';
import { liveEventType } from './live-steps.js';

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

/**
 * The run's timeline as HISTORY draws it, oldest first: the stored steps plus
 * the event log (run started/completed, self-grading and the lessons it drew)
 * carried as flow events. The log's "step" rows duplicate agent_run_steps and
 * are skipped, except the Claude account ones, which are not stored as steps.
 * LIVE draws the open run with the same rows, so it shows what the agent
 * already did before the panel was opened.
 */
export function runDetailToHistorySteps(detail: RunDetail, runId: string): HistoryStep[] {
  const eventSteps = (detail.events ?? [])
    .filter((row) => isHistoryEventRow(row))
    .flatMap((row) => eventLogToFlowEvents(row, runId))
    .map((fe): HistoryStep => ({
      step_number: 0, type: liveEventType(fe), content: '', tool_name: '',
      is_event: true, event: fe, created_at: fe.ts,
    }));
  const stored = (detail.steps ?? []).map((s): HistoryStep => ({
    ...s, step_number: 0, content: String(s.content ?? ''), tool_name: String(s.tool_name ?? ''), is_event: false,
  }));
  // One timeline in time order; the stable sort keeps same-instant rows in place.
  return [...stored, ...eventSteps]
    .map((m, i) => ({ m, i, t: Date.parse(m.created_at ?? '') || 0 }))
    .sort((x, y) => x.t - y.t || x.i - y.i)
    .map(({ m }, n) => ({ ...m, step_number: n + 1 }));
}

/** The run LIVE should follow: the open one, else the latest. */
export function pickLiveRun<R extends { id: string; status?: string }>(runs: R[]): R | null {
  return runs.find((r) => r.status === 'running') ?? runs[0] ?? null;
}
