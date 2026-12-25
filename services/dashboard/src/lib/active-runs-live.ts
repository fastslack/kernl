/** The one shared list of running agents (see active-runs.ts). */
import { apiFetch } from './api';
import { createActiveRuns } from './active-runs.js';
import { agentFlowEvents } from './stores.js';

export const activeRuns = createActiveRuns({
  fetchRuns: () => apiFetch('/api/agents/runs/active'),
  events: agentFlowEvents,
  hidden: () => typeof document !== 'undefined' && document.hidden,
});
