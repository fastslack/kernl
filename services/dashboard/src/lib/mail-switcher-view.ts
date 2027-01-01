/**
 * The mail account picker's list: every mailbox under the project it serves.
 *
 * A mailbox belongs to a project when the project links it, or, with no link,
 * when its address is on the project's own website domain. The rest stay
 * grouped by domain; domains with a single mailbox share one last group.
 * Pure: no fetch, no Svelte.
 */
import { buildAccountView, type AccountRecord, type AccountRow, type SyncEntry } from './mail-accounts-view.js';

export interface SwitcherProject {
  id: string;
  name: string;
  links: Array<{ kind: string; ref_id: string }>;
}

export interface SwitcherGroup<A extends AccountRecord = AccountRecord> {
  key: string;
  kind: 'project' | 'domain' | 'other';
  /** The project's name or the domain; empty for `other`, which the view words. */
  name: string;
  projectId: string;
  rows: AccountRow<A>[];
  unread: number;
}

const hostOf = (url: string): string => {
  try { return new URL(url.includes('://') ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return ''; }
};

/** Links hold `comms:<id>`; older ones hold the bare id or the address. */
function links(p: SwitcherProject, a: AccountRow): boolean {
  return p.links.some((l) => {
    if (l.kind !== 'email_account') return false;
    const ref = l.ref_id.trim().replace(/^comms:/, '');
    return ref === a.id || ref.toLowerCase() === a.email.toLowerCase();
  });
}

export function buildSwitcherGroups<A extends AccountRecord>(
  accounts: A[],
  projects: SwitcherProject[],
  sync: SyncEntry[],
  unread: Record<string, number>,
): SwitcherGroup<A>[] {
  const rows = buildAccountView(accounts, sync, unread).groups.flatMap((g) => g.rows);
  const make = (key: string, kind: SwitcherGroup['kind'], name: string, list: AccountRow<A>[], projectId = ''): SwitcherGroup<A> => ({
    key, kind, name, projectId,
    rows: [...list].sort((x, y) =>
      Number(y.isDefault) - Number(x.isDefault) || x.domain.localeCompare(y.domain) || x.email.localeCompare(y.email)),
    unread: list.reduce((n, r) => n + r.unread, 0),
  });

  const linked = new Set(rows.filter((r) => projects.some((p) => links(p, r))).map((r) => r.id));
  const placed = new Set<string>(linked);
  const out: SwitcherGroup<A>[] = [];
  for (const p of projects) {
    const sites = new Set(p.links.filter((l) => l.kind === 'website').map((l) => hostOf(l.ref_id)).filter(Boolean));
    // A mailbox two projects link shows under both: each of them uses it.
    const mine = rows.filter((r) => links(p, r) || (!placed.has(r.id) && sites.has(r.domain)));
    for (const r of mine) placed.add(r.id);
    if (mine.length) out.push(make(`project:${p.id}`, 'project', p.name, mine, p.id));
  }

  const byDomain = new Map<string, AccountRow<A>[]>();
  for (const r of rows) if (!placed.has(r.id)) byDomain.set(r.domain, [...(byDomain.get(r.domain) ?? []), r]);
  const singles: AccountRow<A>[] = [];
  for (const [domain, list] of [...byDomain].sort(([x], [y]) => x.localeCompare(y))) {
    if (list.length > 1) out.push(make(`domain:${domain}`, 'domain', domain, list));
    else singles.push(...list);
  }
  if (singles.length) out.push(make('other', 'other', '', singles));
  return out;
}

/** Keeps the rows that match; a group whose own name matches stays whole. */
export function searchSwitcher<A extends AccountRecord>(groups: SwitcherGroup<A>[], query: string): SwitcherGroup<A>[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  return groups
    .map((g) => g.name.toLowerCase().includes(q) ? g
      : { ...g, rows: g.rows.filter((r) => r.email.toLowerCase().includes(q) || r.account.label.toLowerCase().includes(q)) })
    .filter((g) => g.rows.length > 0);
}
