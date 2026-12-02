/**
 * The world's View menu, in sections with submenus.
 *
 * Extension buildings hand the menu a flat list (`WorldViewItem`). One that
 * names a `group` gets a submenu of that name; one that does not is grouped by
 * its label: entries that share a "Prefix: rest" with another one fold into a
 * "Prefix" submenu, and a prefix that only repeats the section's own title
 * ("La Plaza: whole tower" under "La Plaza") is dropped. Order is kept: a
 * submenu sits where its first entry was.
 *
 * Pure — no Svelte — so it is pinned by tests.
 */

export interface MenuEntry { id: string; label: string; section?: string; group?: string }

export type MenuNode =
  | { kind: 'item'; id: string; label: string }
  | { kind: 'group'; label: string; items: Array<{ id: string; label: string }> };

const PREFIX = /^(.{2,40}?):\s+(.+)$/;
const cap = (s: string) => (s ? s[0].toLocaleUpperCase() + s.slice(1) : s);

/** One section's entries as menu nodes: plain items and submenus. */
export function groupEntries(entries: MenuEntry[], sectionTitle = ''): MenuNode[] {
  const title = sectionTitle.trim().toLocaleLowerCase();
  // Decide each entry's group and label first.
  const shaped = entries.map((e) => {
    if (e.group) return { id: e.id, label: e.label, group: e.group };
    const m = PREFIX.exec(e.label);
    if (!m) return { id: e.id, label: e.label, group: '' };
    // "La Plaza: …" under "La Plaza" (or "La Plaza · Acme"): the section already says it.
    if (title && title.startsWith(m[1].trim().toLocaleLowerCase())) return { id: e.id, label: cap(m[2]), group: '' };
    // Inside a submenu the rest stands as written: often a name or a host (acme.com).
    return { id: e.id, label: e.label, group: m[1].trim(), rest: m[2] };
  });
  const count = new Map<string, number>();
  for (const s of shaped) if (s.group) count.set(s.group, (count.get(s.group) ?? 0) + 1);
  const out: MenuNode[] = [];
  const groups = new Map<string, Extract<MenuNode, { kind: 'group' }>>();
  for (const s of shaped) {
    const explicit = entries.find((e) => e.id === s.id)?.group;
    // A prefix seen once is just part of the label; an explicit group always folds.
    if (!s.group || (!explicit && (count.get(s.group) ?? 0) < 2)) {
      out.push({ kind: 'item', id: s.id, label: s.label });
      continue;
    }
    let g = groups.get(s.group);
    if (!g) {
      g = { kind: 'group', label: s.group, items: [] };
      groups.set(s.group, g);
      out.push(g);
    }
    // An explicit group may still carry a "Prefix: " for older shells that list entries flat: drop it here.
    const rest = explicit ? (PREFIX.exec(s.label)?.[2] ?? s.label) : ('rest' in s && s.rest ? s.rest : s.label);
    g.items.push({ id: s.id, label: rest });
  }
  return out;
}

/** Entries split into sections, in the order sections first appear. */
export function sectionEntries(entries: MenuEntry[]): Array<{ title: string; nodes: MenuNode[] }> {
  const order: string[] = [];
  const by = new Map<string, MenuEntry[]>();
  for (const e of entries) {
    const s = e.section ?? '';
    if (!by.has(s)) { by.set(s, []); order.push(s); }
    by.get(s)!.push(e);
  }
  return order.map((title) => ({ title, nodes: groupEntries(by.get(title)!, title) }));
}
