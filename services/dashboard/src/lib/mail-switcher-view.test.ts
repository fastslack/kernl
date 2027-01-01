import { describe, it, expect } from 'bun:test';
import { buildSwitcherGroups, searchSwitcher } from './mail-switcher-view.js';

const acc = (id: string, email: string, is_default = 0) => ({ id, email, label: `VPS ${email}`, type: 'work', provider: 'imap_smtp', is_default });
const accounts = [
  acc('g', 'me@mail.example', 1), acc('a', 'admin@shop.example'), acc('s', 'sales@shop.example'),
  acc('n', 'hi@nodes.example'), acc('m', 'pro@nodes.example'), acc('x', 'one@single.example'),
];
const projects = [
  { id: 'p1', name: 'Shop', links: [{ kind: 'website', ref_id: 'https://www.shop.example/nl' }] },
  { id: 'p2', name: 'Wholesale', links: [{ kind: 'email_account', ref_id: 'comms:s' }] },
  { id: 'p3', name: 'Toys', links: [{ kind: 'email_account', ref_id: 'Sales@shop.example' }, { kind: 'email_account', ref_id: 's' }] },
  { id: 'p4', name: 'No mail', links: [] },
];
const groups = buildSwitcherGroups(accounts, projects, [], { a: 2, s: 3, n: 1 });
const shape = (gs: typeof groups) => gs.map((g) => [g.kind, g.name, g.rows.map((r) => r.id)]);

describe('buildSwitcherGroups', () => {
  it('puts projects first, then shared domains, then the single mailboxes with the default one on top', () => {
    expect(shape(groups)).toEqual([
      ['project', 'Shop', ['a']],
      ['project', 'Wholesale', ['s']],
      ['project', 'Toys', ['s']],
      ['domain', 'nodes.example', ['n', 'm']],
      ['other', '', ['g', 'x']],
    ]);
  });
  it('adds up the unread mail of each group', () => {
    expect(groups.map((g) => g.unread)).toEqual([2, 3, 3, 1, 0]);
  });
  it('still lists every mailbox when the projects are unknown', () => {
    expect(shape(buildSwitcherGroups(accounts, [], [], {}))).toEqual([
      ['domain', 'nodes.example', ['n', 'm']],
      ['domain', 'shop.example', ['a', 's']],
      ['other', '', ['g', 'x']],
    ]);
  });
});

describe('searchSwitcher', () => {
  it('matches addresses, and a project name keeps its whole group', () => {
    expect(shape(searchSwitcher(groups, 'pro@'))).toEqual([['domain', 'nodes.example', ['m']]]);
    expect(shape(searchSwitcher(groups, 'whole'))).toEqual([['project', 'Wholesale', ['s']]]);
    expect(searchSwitcher(groups, 'zzz')).toEqual([]);
  });
});
