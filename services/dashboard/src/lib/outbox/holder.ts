/**
 * Which agent has a sent request. An engine run names its ticket in its goal («Ticket <id>. …»); a letter is with the
 * office's lead. Read from the runs in flight, the latest runs of the graph and the live events, so it moves with them.
 */
import type { AgentFlowEvent } from '../stores.js';

export interface RunRow { id: string; agent_id: string; goal?: string; status?: string; started_at?: string | null; created_at?: string }
export interface Holder { agentId: string; runId: string; running: boolean; since: string }
export interface AgentRow { id: string; name: string; flow_id?: string; role?: string; rank_id?: string; active?: number | boolean; builtin_handler?: string; created_at?: string }

const STARTED = 'agent:flow:run_started';
const ENDED = 'agent:flow:run_completed';

export const ticketOf = (goal: unknown): string => /^Ticket (\S+?)\.(?:\s|$)/.exec(String(goal ?? ''))?.[1] ?? '';

/**
 * Every run known here, once. `active` is the kernel's list of runs in flight, `recent` the latest ones whatever their
 * state, `events` the live feed (newest first). A run is at work while it is in flight and nothing says it ended.
 */
export function knownRuns(active: RunRow[], recent: RunRow[], events: AgentFlowEvent[]): Array<RunRow & { running: boolean }> {
  const ended = new Set(recent.filter((r) => r.status !== 'running' && r.status !== 'pending').map((r) => r.id));
  for (const e of events) if (e.event === ENDED) ended.add(String(e.data.run_id));
  const out = new Map<string, RunRow & { running: boolean }>();
  for (const r of recent) out.set(r.id, { ...r, running: false });
  for (const r of active) out.set(r.id, { ...r, running: !ended.has(r.id) });
  for (const e of events) {
    const id = String(e.data.run_id ?? '');
    if (e.event === STARTED && id && !out.has(id)) {
      out.set(id, { id, agent_id: String(e.data.agent_id), goal: String(e.data.goal ?? ''), started_at: e.ts, running: !ended.has(id) });
    }
  }
  return [...out.values()];
}

/** The run that matters: the one at work, else the latest. */
function pick(runs: Array<RunRow & { running: boolean }>): Holder | null {
  const at = (r: RunRow) => Date.parse(r.started_at || r.created_at || '') || 0;
  const r = runs.sort((a, b) => Number(b.running) - Number(a.running) || at(b) - at(a))[0];
  return r ? { agentId: r.agent_id, runId: r.id, running: r.running, since: r.started_at || r.created_at || '' } : null;
}

export function holderOfTickets(ids: string[], runs: Array<RunRow & { running: boolean }>): Holder | null {
  return ids.length ? pick(runs.filter((r) => ids.includes(ticketOf(r.goal)))) : null;
}

/** A letter: its lead has it from the moment it goes out, at work or not. */
export function holderOfLetter(leadId: string, since: string, runs: Array<RunRow & { running: boolean }>): Holder | null {
  if (!leadId) return null;
  const run = pick(runs.filter((r) => r.agent_id === leadId && (Date.parse(r.started_at || r.created_at || '') || 0) >= Date.parse(since) - 2000));
  return run ?? { agentId: leadId, runId: '', running: false, since };
}

/** The office's lead, as the kernel picks who gets a letter: its first active manager below the top ranks. */
export function leadOf(flowId: string, agents: AgentRow[], topRanks: Set<string>): string {
  return agents.filter((a) => a.flow_id === flowId && a.role === 'manager' && !!a.active && !topRanks.has(a.rank_id ?? ''))
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))[0]?.id ?? '';
}

/** The office's watcher that brings new issues to its engine (a host watcher named «intake» or «…-intake»). */
export function intakeOf(flowId: string, agents: AgentRow[]): string {
  return agents.find((a) => a.flow_id === flowId && !!a.active && /^devops:watch:(?:.+-)?intake$/.test(a.builtin_handler ?? ''))?.id ?? '';
}
