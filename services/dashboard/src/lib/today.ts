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
    .sort((a, b) => (b.completed_at ?? b.started_at ?? '').localeCompare(a.completed_at ?? a.started_at ?? ''))
    .slice(0, 8);
  return { agents, running, recent };
}
