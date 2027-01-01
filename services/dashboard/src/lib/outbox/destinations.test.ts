import { describe, it, expect } from 'bun:test';
import { destinationsOf, defaultDest, startOf, primaryLabel, draftTargets, isConfidential, officeRoute, issueOption, issueOffice, withNote } from './destinations.js';
import type { OutboxItem } from './view.js';
import { get } from 'svelte/store';
import { t as translate, loadLocale } from '../i18n/index.js';

// The texts asserted below are the Spanish ones.
await loadLocale('es');
const tr = get(translate);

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
    const d = destinationsOf(item({ preview: { title: 't', body: 'b', choice } }), 'x', 'post', tr);
    expect(d.map((x) => x.id)).toEqual(['opt:issue', 'opt:office:dev', 'opt:manual', 'handoff']);
    expect(d[0]).toMatchObject({ label: 'Issue en GitHub', ready: false });
    expect(defaultDest(d, item({ preview: { title: 't', body: 'b', choice } }))).toBe('opt:office:dev');
  });

  it("starts on the project's main office, by the way that office takes work; what the operator saved wins", () => {
    const at = (home: string) => [{ id: 'P1', slug: 'p1', name: 'Uno', home_flow_id: home, offices: ['eng', 'dev', 'gen'].map((x) => ({ flow_id: x, name: x })) }];
    const flows = [{ id: 'eng', name: 'Motor', kind: 'devops', has_lead: false }, { id: 'dev', name: 'DevOps', kind: 'devops', has_lead: true }, { id: 'gen', name: 'General', has_lead: true }, { id: 'F', name: 'Asks', has_lead: true }];
    const open = { ...choice, options: [{ value: 'issue', label: 'Issue', ready: true }, ...choice.options.slice(1)] };
    const draft = (payload = {}, value = 'office:dev') => item({ payload, preview: { title: 't', body: 'b', choice: { ...open, value } } });
    expect(startOf(draft(), flows, at('eng'))).toEqual({ value: 'issue' });
    expect(startOf(draft({}, 'issue'), flows, at('dev'))).toEqual({ value: 'office:dev' });
    expect(startOf(draft(), flows, at('gen'))).toEqual({ flowId: 'gen' });
    expect(startOf(draft({ target: 'manual' }, 'manual'), flows, at('gen'))).toEqual({ value: 'manual' });
    // None set, or it is the one that asked: what the channel says.
    expect(startOf(draft(), flows, at(''))).toEqual({ value: 'office:dev' });
    expect(startOf(draft(), flows, at('F'))).toEqual({ value: 'office:dev' });
    // A mail is not a request for work.
    expect(startOf(item({ channel: 'email' }), flows, at('gen'))).toEqual({ value: undefined });
    const it1 = draft();
    const d = destinationsOf(it1, 'x', 'post', tr, undefined, flows);
    expect(defaultDest(d, it1, flows, at('gen'))).toBe('hand:gen');
    expect(draftTargets(d, it1, flows, at('gen'), 'P1').filter((x) => x.home).map((x) => x.id)).toEqual(['hand:gen']);
  });

  it('a plain draft goes out as it is; a failed one retries; a rehearsal never goes out', () => {
    expect(destinationsOf(item({ channel: 'email' }), 'Sale un mail a x', 'mail', tr).map((d) => d.label)).toEqual(['Enviar el mail', 'Otro proyecto…']);
    expect(destinationsOf(item({ status: 'failed' }), 'x', 'post', tr)[0].kind).toBe('retry');
    expect(destinationsOf(item({ payload: { rehearsal: true } }), 'x', 'mail', tr)[0].ready).toBe(false);
  });

  it('the main button says what the chosen card does', () => {
    expect(primaryLabel({ id: 'opt:manual', kind: 'option', label: 'Lo aplico a mano', hint: '', ready: true }, 'post', tr)).toBe('Aprobar · Lo aplico a mano');
    expect(primaryLabel({ id: 'handoff', kind: 'handoff', label: '', hint: '', ready: true }, 'post', tr, 'Legales')).toBe('Enviar a Legales');
    expect(primaryLabel({ id: 'send', kind: 'send', label: '', hint: '', ready: true }, 'mail', tr)).toBe('Aprobar y enviar');
  });

  it('a publish says publish, and handing it over says it does not', () => {
    const it1 = item({ channel: 'site_publish' });
    const d = destinationsOf(it1, 'x', 'post', tr);
    expect(d.map((x) => x.label)).toEqual(['Publicar el sitio', 'Devolver a una oficina']);
    expect(defaultDest(d, it1)).toBe('send');
    expect(primaryLabel(d[0], 'post', tr, '', 'site_publish')).toBe('Publicar ahora');
    expect(primaryLabel(d[1], 'post', tr, 'Acme', 'site_publish')).toBe('Devolver sin publicar');
  });

  it("in the shared form: this project's destinations with their ids, or the offices when another project is chosen", () => {
    const projects = [{ id: 'P1', slug: 'p1', name: 'Uno', offices: [{ flow_id: 'g', name: 'Growth' }] }, { id: 'P2', slug: 'p2', name: 'Dos', offices: [{ flow_id: 'dev', name: 'DevOps' }] }];
    const flows = [{ id: 'dev', name: 'DevOps', has_lead: true, hue: '#abc' }, { id: 'g', name: 'Growth', has_lead: true }, { id: 'n', name: 'Nadie', has_lead: false }];
    const it1 = item({ preview: { title: 't', body: 'b', choice } });
    const d = destinationsOf(it1, 'x', 'post', tr, undefined, flows);
    const here = draftTargets(d, it1, flows, projects, 'P1');
    expect(here.map((x) => [x.id, x.via, x.own])).toEqual([['opt:issue', 'repo', undefined], ['opt:office:dev', 'lead', true], ['hand:g', 'lead', true], ['opt:manual', 'manual', undefined]]);
    expect(here[0]).toMatchObject({ ready: false, why: 'es confidencial' });
    expect(here[1].hue).toBe('#abc');
    const other = draftTargets(d, it1, flows, projects, 'P2');
    expect(other.map((x) => [x.id, x.own, x.ready])).toEqual([['hand:dev', true, true], ['hand:g', false, true], ['hand:n', false, false]]);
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

  it('offers the office by its name when the issue is how it takes the work', () => {
    const projects = [{ id: 'P1', slug: 'p1', name: 'Uno', offices: [{ flow_id: 'eng', name: 'Motor' }, { flow_id: 'eng2', name: 'Otro' }] }];
    const eng = { id: 'eng', name: 'Motor', kind: 'devops', has_lead: false };
    const it1 = item({ preview: { title: 't', body: 'b', choice: { ...choice, value: 'issue', options: [{ value: 'issue', label: 'Issue en GitLab', hint: 'acme/web, con «Ready»: lo toma la oficina.', ready: true }, choice.options[2]] } } });
    expect(issueOffice(it1, [eng], projects)?.id).toBe('eng');
    // Two offices on the same board: the issue does not say which one takes it.
    expect(issueOffice(it1, [eng, { ...eng, id: 'eng2' }], projects)).toBeUndefined();
    const d = destinationsOf(it1, 'x', 'post', tr, eng);
    expect(d.map((x) => x.label)).toEqual(['Motor', 'Lo aplico a mano', 'Otro proyecto…']);
    expect(d[0]).toMatchObject({ id: 'opt:issue', office: 'Motor', hint: 'Lo toma su equipo. Queda como issue en GitLab (acme/web).' });
    expect(defaultDest(d, it1)).toBe('opt:issue');
    expect(primaryLabel(d[0], 'post', tr)).toBe('Enviar a Motor');
  });

  it('lists every office that can take a request, by name, but not the one that asked', () => {
    const flows = [{ id: 'F', name: 'Pide', has_lead: true }, { id: 'dev', name: 'DevOps', has_lead: true }, { id: 'g', name: 'Growth', has_lead: true, paused: 1 }, { id: 'n', name: 'Nadie', has_lead: false }];
    const d = destinationsOf(item({ preview: { title: 't', body: 'b', choice } }), 'x', 'post', tr, undefined, flows);
    expect(d.map((x) => x.label)).toEqual(['Issue en GitHub', 'DevOps', 'Growth', 'Lo aplico a mano', 'Otro proyecto…']);
    expect(d[2]).toMatchObject({ flowId: 'g', kind: 'handoff' });
    expect(d[2].hint).toContain('pausa');
    expect(primaryLabel(d[2], 'post', tr)).toBe('Enviar a Growth');
    // A mail is sent or handed over; it does not list the offices.
    expect(destinationsOf(item({ channel: 'email' }), 'x', 'mail', tr, undefined, flows)).toHaveLength(2);
  });

  it("puts the operator's note at the end of the issue's text", () => {
    expect(withNote({ title: 't', body: 'b' }, 'en una branch ', tr)).toEqual({ title: 't', body: 'b\n\nNota del operador: en una branch' });
    expect(withNote(withNote({ body: 'b' }, 'n', tr), 'n', tr)).toEqual({ body: 'b\n\nNota del operador: n' });
    expect(withNote({ body: 'b' }, ' ', tr)).toEqual({ body: 'b' });
  });

  it('reads the confidential flag however it comes', () => {
    expect(isConfidential({ confidential: 'true' })).toBe(true);
    expect(isConfidential({ confidential: true })).toBe(true);
    expect(isConfidential({ confidential: 'false' })).toBe(false);
  });
});
