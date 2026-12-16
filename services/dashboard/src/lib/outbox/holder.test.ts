import { describe, expect, it } from 'bun:test';
import { holderOfLetter, holderOfTickets, intakeOf, knownRuns, leadOf, ticketOf } from './holder.js';

const ev = (event: string, data: Record<string, unknown>, ts = '2026-01-01T10:05:00Z') => ({ event, data, ts });

describe('who has a sent request', () => {
  it('reads the ticket of an engine run', () => {
    expect(ticketOf('Ticket dv_1_a. Your input:')).toBe('dv_1_a');
    expect(ticketOf('Review Ticket dv_1_a.')).toBe('');
  });

  it('prefers the run at work, and moves with the live events', () => {
    const recent = [{ id: 'r1', agent_id: 'triager', goal: 'Ticket t1. x', status: 'completed', started_at: '2026-01-01T10:00:00Z' }];
    expect(holderOfTickets(['t1'], knownRuns([], recent, []))).toMatchObject({ agentId: 'triager', running: false });
    const started = ev('agent:flow:run_started', { run_id: 'r2', agent_id: 'coder', goal: 'Ticket t1. x' });
    expect(holderOfTickets(['t1'], knownRuns([], recent, [started]))).toMatchObject({ agentId: 'coder', running: true });
    // Over by the feed, though the list in flight was read before it ended.
    const active = [{ id: 'r2', agent_id: 'coder', goal: 'Ticket t1. x', started_at: '2026-01-01T10:05:00Z' }];
    const ended = ev('agent:flow:run_completed', { run_id: 'r2', agent_id: 'coder' });
    expect(holderOfTickets(['t1'], knownRuns(active, recent, [ended, started]))).toMatchObject({ agentId: 'coder', running: false });
    expect(holderOfTickets(['other'], knownRuns(active, recent, []))).toBeNull();
  });

  it('gives a letter to the lead, at work only on a run after it', () => {
    const before = { id: 'r0', agent_id: 'lead', started_at: '2026-01-01T09:00:00Z' };
    expect(holderOfLetter('lead', '2026-01-01T10:00:00Z', knownRuns([before], [], []))).toMatchObject({ agentId: 'lead', runId: '', running: false });
    const after = { id: 'r1', agent_id: 'lead', started_at: '2026-01-01T10:00:03Z' };
    expect(holderOfLetter('lead', '2026-01-01T10:00:00Z', knownRuns([after], [], []))).toMatchObject({ runId: 'r1', running: true });
    expect(holderOfLetter('', '2026-01-01T10:00:00Z', [])).toBeNull();
  });

  it('finds the lead and the intake of an office', () => {
    const agents = [
      { id: 'top', name: 'Top', flow_id: 'f', role: 'manager', rank_id: 'r-top', active: 1, created_at: '1' },
      { id: 'off', name: 'Off', flow_id: 'f', role: 'manager', active: 0, created_at: '2' },
      { id: 'b', name: 'B', flow_id: 'f', role: 'manager', active: 1, created_at: '4' },
      { id: 'a', name: 'A', flow_id: 'f', role: 'manager', active: 1, created_at: '3' },
      { id: 'w', name: 'W', flow_id: 'f', active: 1, builtin_handler: 'devops:watch:acme-intake' },
      { id: 'x', name: 'X', flow_id: 'g', active: 1, builtin_handler: 'devops:watch:status' },
    ];
    expect(leadOf('f', agents, new Set(['r-top']))).toBe('a');
    expect(intakeOf('f', agents)).toBe('w');
    expect(intakeOf('g', agents)).toBe('');
  });
});
