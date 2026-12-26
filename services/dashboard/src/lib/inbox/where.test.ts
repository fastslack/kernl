import { describe, it, expect } from 'bun:test';
import { whereOfDraft, whereOfQuestion, whereOfTask } from './where.js';

const projects = [{ id: 'P1', slug: 'acme', name: 'Acme' }];
const flows = [{ id: 'dev', name: 'Workshop' }, { id: 'ask', name: 'Growth' }];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const draft = (x: Record<string, unknown> = {}): any => ({ id: 'd', status: 'draft', project_id: 'P1', flow_id: 'ask', channel: 'web_change', payload: { repo: 'site' }, ...x });

describe('what an item is for', () => {
  it('a draft: its project, its repo and the office it goes to, else the one that brought it', () => {
    const choice = { field: 'target', label: '', value: 'office:dev', options: [] };
    expect(whereOfDraft(draft({ preview: { choice } }), projects, flows)).toEqual({ project: { id: 'P1', name: 'Acme' }, repo: 'site', office: { id: 'dev', name: 'Workshop', role: 'to' } });
    expect(whereOfDraft(draft({ payload: {} }), projects, flows)).toEqual({ project: { id: 'P1', name: 'Acme' }, repo: '', office: { id: 'ask', name: 'Growth', role: 'by' } });
    // Turned down: it went nowhere.
    expect(whereOfDraft(draft({ status: 'rejected', preview: { choice } }), projects, flows).office?.role).toBe('by');
  });
  it('a task names its project by id or slug, or has none', () => {
    expect(whereOfTask({ project_id: 'acme' }, projects).project).toEqual({ id: 'P1', name: 'Acme' });
    expect(whereOfTask({ project_id: '' }, projects).project).toBe(null);
    expect(whereOfTask({ project_id: 'gone' }, projects).project).toBe(null);
  });
  it('a question: its project and the office that asks', () => {
    expect(whereOfQuestion({ flow_id: 'ask', project: { id: 'P1', name: 'Acme' } }, projects, flows)).toMatchObject({ project: { id: 'P1' }, office: { id: 'ask', role: 'by' } });
  });
});
