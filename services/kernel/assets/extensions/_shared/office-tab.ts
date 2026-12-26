/**
 * Office tabs — how an extension adds its own tabs to the office modal (the drawer that opens on an office), so
 * everything about an office lives in one place instead of a page of its own.
 *
 * An extension declares them in its manifest, for the office kinds it serves:
 *
 *   "frontend": { "officeTabs": [{ "id": "work", "icon": "branch", "title": { "en": "Work", "es": "Trabajo" },
 *                                  "entry": "frontend/entry.js", "export": "mountOfficeTab", "kinds": ["devops"] }] }
 *
 * The kind `own-office` stands for the offices this extension created, whatever their kind: most are "general", and a
 * tab keyed on that would show on all of them. An older kernel simply never matches it.
 *
 * When the operator opens that tab, the dashboard imports `/ext-assets/<slug>/<entry>?v=<version>` and calls the
 * export with a target element, the office and the same `ctx` an extension page gets. It mounts again when another
 * office is opened, and calls `destroy` when the tab closes. The tab draws inside the modal: no page header, and the
 * modal's width (between 480 and 1080 px).
 *
 * Several tabs may share one export: `office.tab` says which one is being drawn.
 */
import type { ExtPageContext } from './types.js';

export interface OfficeTabInput {
  /** The tab's id as the manifest names it. */
  tab: string;
  /** The office: its flow id, name and colour (#rrggbb). */
  office: { id: string; name: string; color: string; kind: string };
  /** What to open (an inbox item's `open.params`, e.g. a repo and a ticket); empty on a plain open. */
  params?: Record<string, string>;
}

export interface OfficeTabHandle {
  destroy(): void;
}

export type OfficeTabMount = (target: HTMLElement, input: OfficeTabInput, ctx: ExtPageContext) => OfficeTabHandle | void;
