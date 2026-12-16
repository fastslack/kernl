import { describe, it, expect } from 'bun:test';
import { destinationsOf, defaultDest, primaryLabel, officeChoices, officeFor, isConfidential, optionReady, officeRoute, issueOption, withNote } from './destinations.js';
import type { OutboxItem } from './view.js';

const item = (over: Partial<OutboxItem> = {}): OutboxItem => ({
  id: 'i', project_id: 'P1', flow_id: 'F', agent_id: 'A', channel: 'web_change', account_ref: 'growth', payload: {}, scheduled_for: null,
  status: 'draft', review_note: '', sent_ref: '', error: '', created_at: '2026-12-09T00:00:00Z',
  preview: { title: 't', body: 'b' }, ...over,
});

describe('destinations', () => {
  const choice = { field: 'target', label: '¿Adónde?', value: 'office:dev', options: [
    { value: 'issue', label: 'Issue en GitHub (no disponible)', hint: 'es confidencial' },
    { value: 'office:dev', label: 'Oficina DevOps', hint: 'su líder', ready: true },
    { value: 'manual', label: 'Lo aplico a mano', hint: 'queda anotado' },
  ] };

  it("lists the channel's own destinations, then the hand-off; an unavailable one stays, marked", () => {
    const d = destinationsOf(item({ preview: { title: 't', body: 'b', choice } }), 'x', 'post');
    expect(d.map((x) => x.id)).toEqual(['opt:issue', 'opt:office:dev', 'opt:manual', 'handoff']);
    expect(d[0]).toMatchObject({ label: 'Issue en GitHub', ready: false });
    expect(defaultDest(d, item({ preview: { title: 't', body: 'b', choice } }))).toBe('opt:office:dev');
  });

  it('a plain draft goes out as it is; a failed one retries; a rehearsal never goes out', () => {
    expect(destinationsOf(item({ channel: 'email' }), 'Sale un mail a x', 'mail').map((d) => d.label)).toEqual(['Enviar el mail', 'Otra oficina o proyecto']);
    expect(destinationsOf(item({ status: 'failed' }), 'x', 'post')[0].kind).toBe('retry');
    expect(destinationsOf(item({ payload: { rehearsal: true } }), 'x', 'mail')[0].ready).toBe(false);
  });

  it('the main button says what the chosen card does', () => {
    expect(primaryLabel({ id: 'opt:manual', kind: 'option', label: 'Lo aplico a mano', hint: '', ready: true }, 'post')).toBe('Aprobar · Lo aplico a mano');
    expect(primaryLabel({ id: 'handoff', kind: 'handoff', label: '', hint: '', ready: true }, 'post', 'Legales')).toBe('Pasar a Legales');
    expect(primaryLabel({ id: 'send', kind: 'send', label: '', hint: '', ready: true }, 'mail')).toBe('Aprobar y enviar');
  });

  it("offers the project's own offices first and keeps the chosen office when it serves the new project", () => {
    const projects = [{ id: 'P1', slug: 'p1', name: 'Uno', offices: [{ flow_id: 'b', name: 'B' }, { flow_id: 'z', name: 'Z', active: 0 }] }, { id: 'P2', slug: 'p2', name: 'Dos', offices: [] }];
    const flows = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'z', name: 'Z' }];
    const c = officeChoices(projects, flows, 'P1');
    expect(c.own.map((o) => o.id)).toEqual(['b']);
    expect(c.rest.map((o) => o.id)).toEqual(['a', 'z']);
    expect(officeFor(c, 'a')).toBe('b');
    expect(officeFor(officeChoices(projects, flows, 'P2'), 'z')).toBe('z');
    expect(officeFor(officeChoices(projects, flows, ''), '')).toBe('a');
    // The office that asked is not offered back by default.
    const two = officeChoices([{ id: 'P', slug: 'p', name: 'P', offices: [{ flow_id: 'a', name: 'A' }, { flow_id: 'b', name: 'B' }] }], flows, 'P');
    expect(officeFor(two, '', 'a')).toBe('b');
  });

  it('an office without a lead takes the draft as an issue when it works from them, or cannot be picked', () => {
    const projects = [{ id: 'P1', slug: 'p1', name: 'Uno', offices: [{ flow_id: 'eng', name: 'Motor' }, { flow_id: 'gen', name: 'General' }] }, { id: 'P2', slug: 'p2', name: 'Dos', offices: [{ flow_id: 'eng', name: 'Motor' }] }];
    const eng = { id: 'eng', name: 'Motor', kind: 'devops', has_lead: false };
    const gen = { id: 'gen', name: 'General', kind: 'general', has_lead: false };
    const dev = { id: 'dev', name: 'Dev', kind: 'devops', has_lead: true };
    const withIssue = item({ preview: { title: 't', body: 'b', choice: { ...choice, options: [{ value: 'issue', label: 'Issue en GitLab', hint: '', ready: true }] } } });
    expect(issueOption(withIssue)?.value).toBe('issue');
    expect(officeRoute(eng, projects, 'P1', withIssue)).toBe('issue');
    // Another project's work, a general office, a closed issue option, a failed send or a task: no way in.
    expect(officeRoute(eng, projects, 'P2', withIssue)).toBe('none');
    expect(officeRoute(gen, projects, 'P1', withIssue)).toBe('none');
    expect(officeRoute(eng, projects, 'P1', item({ preview: { title: 't', body: 'b', choice } }))).toBe('none');
    expect(officeRoute(eng, projects, 'P1', { ...withIssue, status: 'failed' })).toBe('none');
    expect(officeRoute(eng, projects, 'P1')).toBe('none');
    expect(officeRoute(dev, projects, 'P1', withIssue)).toBe('lead');
    // A kernel that does not say who has a lead: the letter is tried, as before.
    expect(officeRoute({ id: 'x', name: 'X' }, projects, 'P1')).toBe('lead');
  });

  it('does not preselect an office that cannot take the item', () => {
    const c = { own: [{ id: 'a' }, { id: 'b' }], rest: [{ id: 'c' }] };
    expect(officeFor(c, 'a', '', (id) => id !== 'a')).toBe('b');
    expect(officeFor(c, '', '', (id) => id === 'c')).toBe('c');
    expect(officeFor(c, '', '', () => false)).toBe('');
  });

  it("puts the operator's note at the end of the issue's text", () => {
    expect(withNote({ title: 't', body: 'b' }, 'en una branch ')).toEqual({ title: 't', body: 'b\n\nNota del operador: en una branch' });
    expect(withNote(withNote({ body: 'b' }, 'n'), 'n')).toEqual({ body: 'b\n\nNota del operador: n' });
    expect(withNote({ body: 'b' }, ' ')).toEqual({ body: 'b' });
  });

  it('reads the confidential flag and the availability however they come', () => {
    expect(isConfidential({ confidential: 'true' })).toBe(true);
    expect(isConfidential({ confidential: true })).toBe(true);
    expect(isConfidential({ confidential: 'false' })).toBe(false);
    expect(optionReady({ label: 'X (no disponible)' })).toBe(false);
    expect(optionReady({ label: 'X', ready: false })).toBe(false);
    expect(optionReady({ label: 'X' })).toBe(true);
  });
});
