import { describe, it, expect } from 'bun:test';
import { get } from 'svelte/store';
import { issueOf, trackOf, type EngineTicket } from './track.js';
import { t as translate, loadLocale } from '../i18n/index.js';

// The texts asserted below are the Spanish ones.
await loadLocale('es');
const tr = get(translate);

const url = 'https://gitlab.com/acme/web/-/work_items/12';
const tk = (over: Partial<EngineTicket>): EngineTicket => ({ id: 't', parent_id: '', state: 'coding', external_url: url, pr_url: '', question: '', last_error: '', ...over });
const NOW = Date.parse('2026-12-16T12:00:00Z');
const sent = '2026-12-16T11:50:00Z';

describe('issueOf', () => {
  it('reads the issue a sent request opened, on either forge', () => {
    expect(issueOf(url)).toEqual({ url, label: 'web#12' });
    expect(issueOf('https://github.com/acme/site/issues/7')?.label).toBe('site#7');
    expect(issueOf('oficina Dev: corrida 1')).toBeNull();
    expect(issueOf('')).toBeNull();
  });
});

describe('trackOf', () => {
  it('follows the ticket from the issue to done', () => {
    expect(trackOf(url, sent, [], tr, NOW)).toMatchObject({ step: 0, tone: 'wait' });
    expect(trackOf(url, sent, [tk({ state: 'triage' })], tr, NOW)).toMatchObject({ step: 1, tone: 'live' });
    expect(trackOf(url, sent, [tk({ state: 'coding' })], tr, NOW)).toMatchObject({ step: 2, tone: 'live' });
    expect(trackOf(url, sent, [tk({ state: 'awaiting_approval', pr_url: 'mr' })], tr, NOW)).toMatchObject({ step: 3, prs: ['mr'] });
    expect(trackOf(url, sent, [tk({ state: 'ci_watch' })], tr, NOW)).toMatchObject({ step: 4 });
    expect(trackOf(url, sent, [tk({ state: 'done' })], tr, NOW)).toMatchObject({ step: 5, tone: 'done' });
  });

  it('says what stopped it', () => {
    expect(trackOf(url, sent, [tk({ state: 'needs_input', question: '¿Cuál?' })], tr, NOW)).toMatchObject({ tone: 'stuck', reason: '¿Cuál?' });
    expect(trackOf(url, sent, [tk({ state: 'blocked', last_error: 'sin token', pr_url: 'mr' })], tr, NOW)).toMatchObject({ tone: 'stuck', step: 3, reason: 'sin token' });
    expect(trackOf(url, sent, [tk({ state: 'discarded' })], tr, NOW)?.tone).toBe('closed');
  });

  it('a split ticket is as far as its slowest open part', () => {
    const p = tk({ id: 'p', state: 'split' });
    const parts = [tk({ id: 'a', parent_id: 'p', state: 'done', pr_url: 'm1' }), tk({ id: 'b', parent_id: 'p', state: 'reviewing', pr_url: 'm2' }), tk({ id: 'c', parent_id: 'p', state: 'coding' })];
    expect(trackOf(url, sent, [p, ...parts], tr, NOW)).toMatchObject({ step: 2, tone: 'live', parts: '1 de 3 partes listas', prs: ['m1', 'm2'] });
    // Every part done but the parent still open: it is closing, not done.
    expect(trackOf(url, sent, [p, parts[0]], tr, NOW)).toMatchObject({ step: 4, tone: 'live' });
  });

  it('an old issue the board no longer lists has no progress to show', () => {
    expect(trackOf(url, '2026-11-01T00:00:00Z', [], tr, NOW)).toBeNull();
    // The board could not be read: nothing is claimed either.
    expect(trackOf(url, sent, null, tr, NOW)).toBeNull();
    expect(trackOf('aprobado: aplicar a mano', sent, [], tr, NOW)).toBeNull();
  });
});
