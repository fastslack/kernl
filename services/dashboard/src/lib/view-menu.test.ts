import { describe, it, expect } from 'bun:test';
import { groupEntries, sectionEntries } from './view-menu.js';

const plaza = [
  { id: 'goto', label: 'Ir a La Plaza' },
  { id: 'tower', label: 'La Plaza: toda la torre' },
  { id: 'f1', label: 'Piso: acme.com' },
  { id: 'f2', label: 'Piso: acme.net' },
  { id: 'c1', label: 'Gráficos: acme.com' },
  { id: 'c2', label: 'Gráficos: acme.net' },
  { id: 'lures', label: 'La Plaza: ver carnadas' },
  { id: 'one', label: 'Nota: una sola' },
];

describe('view menu', () => {
  it('folds shared prefixes into submenus and drops the section title prefix', () => {
    expect(groupEntries(plaza, 'La Plaza')).toEqual([
      { kind: 'item', id: 'goto', label: 'Ir a La Plaza' },
      { kind: 'item', id: 'tower', label: 'Toda la torre' },
      { kind: 'group', label: 'Piso', items: [{ id: 'f1', label: 'acme.com' }, { id: 'f2', label: 'acme.net' }] },
      { kind: 'group', label: 'Gráficos', items: [{ id: 'c1', label: 'acme.com' }, { id: 'c2', label: 'acme.net' }] },
      { kind: 'item', id: 'lures', label: 'Ver carnadas' },
      { kind: 'item', id: 'one', label: 'Nota: una sola' },
    ]);
  });

  it('drops a prefix the section title starts with', () => {
    expect(groupEntries([{ id: 't', label: 'La Plaza: toda la torre' }, { id: 'l', label: 'La Plaza: ver carnadas' }], 'La Plaza · Acme'))
      .toEqual([{ kind: 'item', id: 't', label: 'Toda la torre' }, { kind: 'item', id: 'l', label: 'Ver carnadas' }]);
  });

  it('honours an explicit group, even for a single entry, dropping a leftover prefix', () => {
    expect(groupEntries([{ id: 'a', label: 'acme.com', group: 'Pisos' }, { id: 'b', label: 'Piso: acme.net', group: 'Pisos' }])).toEqual([
      { kind: 'group', label: 'Pisos', items: [{ id: 'a', label: 'acme.com' }, { id: 'b', label: 'acme.net' }] },
    ]);
  });

  it('splits entries by section in first-seen order', () => {
    const s = sectionEntries([
      { id: 'x', label: 'Uno', section: 'B' },
      { id: 'y', label: 'Dos', section: 'A' },
      { id: 'z', label: 'Tres', section: 'B' },
    ]);
    expect(s.map((x) => x.title)).toEqual(['B', 'A']);
    expect(s[0].nodes.map((n) => (n.kind === 'item' ? n.id : n.label))).toEqual(['x', 'z']);
  });
});
