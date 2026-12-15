import { describe, it, expect } from 'bun:test';
import { destinationsOf, defaultDest, primaryLabel, officeChoices, officeFor, isConfidential, optionReady } from './destinations.js';
import type { OutboxItem } from './view.js';
import { get } from 'svelte/store';
import { t as translate, locale } from '../i18n/index.js';

// The texts asserted below are the Spanish ones.
locale.set('es');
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

  it('a plain draft goes out as it is; a failed one retries; a rehearsal never goes out', () => {
    expect(destinationsOf(item({ channel: 'email' }), 'Sale un mail a x', 'mail', tr).map((d) => d.label)).toEqual(['Enviar el mail', 'Otra oficina o proyecto']);
    expect(destinationsOf(item({ status: 'failed' }), 'x', 'post', tr)[0].kind).toBe('retry');
    expect(destinationsOf(item({ payload: { rehearsal: true } }), 'x', 'mail', tr)[0].ready).toBe(false);
  });

  it('the main button says what the chosen card does', () => {
    expect(primaryLabel({ id: 'opt:manual', kind: 'option', label: 'Lo aplico a mano', hint: '', ready: true }, 'post', tr)).toBe('Aprobar · Lo aplico a mano');
    expect(primaryLabel({ id: 'handoff', kind: 'handoff', label: '', hint: '', ready: true }, 'post', tr, 'Legales')).toBe('Pasar a Legales');
    expect(primaryLabel({ id: 'send', kind: 'send', label: '', hint: '', ready: true }, 'mail', tr)).toBe('Aprobar y enviar');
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

  it('reads the confidential flag and the availability however they come', () => {
    expect(isConfidential({ confidential: 'true' })).toBe(true);
    expect(isConfidential({ confidential: true })).toBe(true);
    expect(isConfidential({ confidential: 'false' })).toBe(false);
    expect(optionReady({ label: 'X (no disponible)' })).toBe(false);
    expect(optionReady({ label: 'X', ready: false })).toBe(false);
    expect(optionReady({ label: 'X' })).toBe(true);
  });
});
