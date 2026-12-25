import { describe, expect, test } from 'bun:test';
import { buildDetail, relDays } from './day-detail';
import { dayModalDict } from './components/day-modal-i18n';

const d = dayModalDict('es');
const tr = (k: string, v: Record<string, string | number> = {}) => (d[k] ?? k).replace(/\{(\w+)\}/g, (_m, n) => String(v[n] ?? ''));
const fmt = (t: number, withTime: boolean) => new Date(t).toISOString().slice(0, withTime ? 16 : 10);
const now = new Date('2026-12-25T12:00:00').getTime();

describe('relDays', () => {
  test('says the distance in calendar days', () => {
    expect(relDays(new Date('2026-12-25T23:00:00').getTime(), now, tr)).toBe('hoy');
    expect(relDays(new Date('2026-12-26T01:00:00').getTime(), now, tr)).toBe('mañana');
    expect(relDays(new Date('2026-12-12T10:00:00').getTime(), now, tr)).toBe('hace 13 días');
  });
});

describe('buildDetail', () => {
  test('a late task says it is late and explains its priority', () => {
    const x = buildDetail('task', { status: 'todo', priority: 'high', due_date: '2026-12-12', tags: 'cve, security', description: 'Bump it', created_at: '2026-12-01T10:00:00Z' }, {}, now, tr, fmt);
    expect(x.late).toBe('Vencida · hace 13 días');
    expect(x.summary).toContain('ya venció');
    expect(x.status).toEqual({ label: 'Por hacer', tone: '' });
    expect(x.facts.find((f) => f.key === 'priority')).toMatchObject({ value: 'Alta', hint: 'conviene hacerlo esta semana', tone: 'amber' });
    expect(x.facts.find((f) => f.key === 'tags')?.tags).toEqual(['cve', 'security']);
    expect(x.text).toBe('Bump it');
  });
  test('a reminder says when it rings and how it reaches you', () => {
    const x = buildDetail('reminder', { status: 'active', trigger_at: '2026-12-29T09:00:00', repeat: 'none', notify_telegram: 1, notify_mattermost: 0, body: 'Pagar' }, {}, now, tr, fmt);
    expect(x.summary).toContain('en 4 días');
    expect(x.facts.find((f) => f.key === 'via')?.value).toBe('Telegram');
    expect(x.facts.find((f) => f.key === 'repeat')?.value).toBe('No se repite');
  });
  test('a draft event says nobody was invited, even from the calendar entry alone', () => {
    const x = buildDetail('event', null, { extra: 'professional · draft', time: '09:00' }, now, tr, fmt);
    expect(x.status?.label).toBe('Borrador');
    expect(x.summary).toContain('borrador');
    expect(x.facts.find((f) => f.key === 'kind')?.value).toBe('Trabajo');
  });
});
