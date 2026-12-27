export interface OfficeRun {
  id: string;
  agent_id: string;
  status: string;
  started_at?: string;
  completed_at?: string;
  goal?: string;
  result?: string;
  error?: string;
}
export interface OfficeSummary {
  agents: { id: string; name: string; flow_id: string }[];
  flows: { id: string; name: string; color?: string }[];
  recentRuns: OfficeRun[];
  overviewRuns?: OfficeRun[];
}

export function activity(summary: OfficeSummary, office: string) {
  const agents = new Map(summary.agents.map(a => [a.id, a]));
  const visible = (r: OfficeRun) => agents.has(r.agent_id) && (!office || agents.get(r.agent_id)?.flow_id === office);
  const running = summary.recentRuns.filter(r => r.status === 'running' && visible(r));
  const runs = [...summary.overviewRuns ?? [], ...summary.recentRuns];
  const recent = [...new Map(runs.filter(visible).map(r => [r.id, r])).values()]
    .filter(r => r.status === 'completed' || r.status === 'failed')
    .sort((a, b) => (b.completed_at ?? b.started_at ?? '').localeCompare(a.completed_at ?? a.started_at ?? ''));
  return { agents, running, recent };
}

/** The latest result of each agent with how many it had: one that runs every five minutes takes one row, not the list. */
export function latestByAgent<T extends { agent_id: string }>(recent: T[], max = 12): { run: T; times: number }[] {
  const rows = new Map<string, { run: T; times: number }>();
  for (const run of recent) {
    const row = rows.get(run.agent_id);
    if (row) row.times++;
    else rows.set(run.agent_id, { run, times: 1 });
  }
  return [...rows.values()].slice(0, max);
}
