/**
 * What an item of the Bandeja is for: its project, its repo and an office. One answer for the list, the detail and the
 * requests being followed, so the three never say it differently.
 */
import { issueOffice, type OfficeFlow } from '$lib/outbox/destinations.js';
import { startValue } from '$shared/send-to/targets.js';
import type { OutboxItem, OutboxProject } from '$lib/outbox/view.js';

export interface Where {
  /** Null when the item has none: the page says so. */
  project: { id: string; name: string } | null;
  repo: string;
  /** `to`: it goes there. `by`: the office that brought it, when it goes to none. */
  office: { id: string; name: string; role: 'to' | 'by' } | null;
}

/** By id, or by slug: a task may name its project either way. An unknown one keeps what it was called. */
function projectRef(projects: OutboxProject[], ref: string | null | undefined, name = ''): Where['project'] {
  if (!ref) return null;
  const p = projects.find((x) => x.id === ref || x.slug === ref);
  return p ? { id: p.id, name: p.name } : name ? { id: ref, name } : null;
}

const office = (flows: OfficeFlow[], id: string | null | undefined, role: 'to' | 'by', name = ''): Where['office'] => {
  const n = flows.find((f) => f.id === id)?.name ?? name;
  return id && n ? { id, name: n, role } : null;
};

export function whereOfDraft(it: OutboxItem, projects: OutboxProject[], flows: OfficeFlow[]): Where {
  const c = it.preview?.choice;
  const value = it.status === 'rejected' ? '' : !c ? '' : it.status === 'draft' ? startValue(c, it.payload) : c.value;
  const via = value === 'issue' ? issueOffice(it, flows, projects) : undefined;
  const to = value.startsWith('office:') ? office(flows, value.slice(7), 'to') : via ? office(flows, via.id, 'to') : null;
  return { project: projectRef(projects, it.project_id), repo: typeof it.payload?.repo === 'string' ? it.payload.repo : '',
    office: to ?? office(flows, it.flow_id, 'by') };
}

export const whereOfQuestion = (q: { flow_id?: string; project_id?: string; project?: { id: string; name: string } | null }, projects: OutboxProject[], flows: OfficeFlow[]): Where =>
  ({ project: projectRef(projects, q.project?.id ?? q.project_id, q.project?.name), repo: '', office: office(flows, q.flow_id, 'by') });

export const whereOfTask = (t: { project_id?: string | null }, projects: OutboxProject[]): Where =>
  ({ project: projectRef(projects, t.project_id), repo: '', office: null });
