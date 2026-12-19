/**
 * Office inbox — how an extension puts what waits on the operator into the office modal's Today tab, next to the
 * office's own questions, so every decision the office needs is in one list.
 *
 * An extension declares it in its manifest, for the office kinds it serves:
 *
 *   "frontend": { "officeInbox": { "list": "acme.officeInbox", "act": "acme.officeInboxAct", "kinds": ["devops"] } }
 *
 * While an office of one of those kinds is open, the dashboard calls `list` with `{ flow_id }` (about every 20 s)
 * and shows the items it answers. A click on one of an item's actions calls `act` with `{ id, action, note? }`; the
 * list is read again afterwards.
 *
 * One subject, one entry: an item whose `subject` is the subject of an open office question is not shown (the
 * question is the same decision, answered through the kernel). Contribute an item only for what no question asks.
 */

export interface OfficeInboxAction {
  id: string;
  label: string;
  tone: 'primary' | 'ghost' | 'danger';
  /** Whether the action takes the operator's note: none, optional, or required (the button waits for one). */
  note: 'none' | 'optional' | 'required';
}

export interface OfficeInboxItem {
  id: string;
  /** What kind of decision it is (e.g. "approval"); shown as the item's label unless `subtitle` says otherwise. */
  kind: string;
  title: string;
  subtitle?: string;
  repo?: string;
  /** The details, in markdown. */
  body_md?: string;
  url?: string;
  /** When it started waiting (ISO 8601). */
  at: string;
  /** The subject it is about, as office questions name it (their subject_key). */
  subject?: string;
  /** Where the full view of it lives in the modal: one of the extension's office tabs, and what to open there. */
  open?: { tab: string; params?: Record<string, string> };
  actions: OfficeInboxAction[];
}
