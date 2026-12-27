/**
 * Where a task came from, told whole — what the detail panel shows so a suggestion can be decided on the spot.
 *
 * A mail suggestion carries what the mail reader knew when it made it (`source_meta`). Older ones carry only the
 * one-line origin in their description; for those the mail is looked up through `mail_agenda_links`, and read
 * from the inbox when it is still there. An office task carries its question, its context and the answer given.
 * Every lookup into another module's table is best effort: a missing table or row leaves that part out.
 */
import type { SqliteDb } from "@lifekernl/extension-sdk";
import type { Task } from "./types.js";

export interface MailOrigin {
  kind: "mail";
  from: string;          // the address
  from_name: string;
  to: string;
  subject: string;
  date: string;          // ISO, "" when unknown
  evidence: string;      // the sentence the date was read from
  summary: string;       // the triage's one-paragraph summary
  urgency: string;
  text: string;          // the mail's text (capped)
  html: string;          // the mail's design, when the inbox still has it
  attachments: boolean;
  in_inbox: boolean;     // the mail itself is still in the inbox
}

export interface OfficeOrigin {
  kind: "office";
  agent: string;
  question: string;
  context: string;
  options: string[];
  answer: string;
  note: string;
  asked_at: string;
  answered_at: string;
}

export interface TaskDetail {
  task: Task;
  origin: MailOrigin | OfficeOrigin | null;
  /** Other suggestions from the same sender: one mail often brings several, and they are decided together. */
  related: Array<Pick<Task, "id" | "title" | "due_date" | "created_at">>;
}

const TEXT_CAP = 20_000;
const HTML_CAP = 400_000;

const parse = (raw: string): Record<string, unknown> => {
  try { const v = JSON.parse(raw || "{}"); return v && typeof v === "object" ? v as Record<string, unknown> : {}; } catch { return {}; }
};
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const addressOf = (from: string) => ((/<([^>]+)>/.exec(from)?.[1]) ?? from).trim().toLowerCase();
const nameOf = (from: string) => (/^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? "").trim();

/** The origin line the mail reader always wrote: `De: sender — «subject»` and the quoted evidence under it. */
export function parseMailDescription(description: string): { from: string; subject: string; evidence: string } {
  const m = /^De:\s*(.*?)\s+—\s+«([\s\S]*?)»\s*(?:\n"?([\s\S]*?)"?)?\s*$/.exec(description.trim());
  return m ? { from: m[1], subject: m[2], evidence: m[3] ?? "" } : { from: "", subject: "", evidence: "" };
}

function one<T>(db: SqliteDb, sql: string, ...args: unknown[]): T | undefined {
  try { return db.prepare(sql).get(...args) as T | undefined; } catch { return undefined; }
}

function mailOrigin(db: SqliteDb, task: Task): MailOrigin {
  const meta = parse(task.source_meta);
  const line = parseMailDescription(task.description);
  const fromRaw = str(meta.from) || line.from;
  const origin: MailOrigin = {
    kind: "mail",
    from: addressOf(fromRaw), from_name: str(meta.from_name) || nameOf(fromRaw), to: str(meta.to),
    subject: str(meta.subject) || line.subject, date: str(meta.date), evidence: str(meta.evidence) || line.evidence,
    summary: str(meta.summary), urgency: str(meta.urgency), text: str(meta.text), html: "", attachments: false, in_inbox: false,
  };

  // Which mail it was: what the reader stored on the task, else the link it kept for its own dedup.
  let table = str(meta.mail_table), id = str(meta.mail_id);
  if (!id) {
    const link = one<{ source_table: string; source_id: string }>(db,
      "SELECT source_table, source_id FROM mail_agenda_links WHERE local_table = 'tasks' AND local_id = ? LIMIT 1", task.id);
    if (link) { table = link.source_table; id = link.source_id; }
  }
  if (table === "google_emails" && id) {
    const g = one<Record<string, unknown>>(db,
      `SELECT from_email, from_name, to_emails, subject, date, body_text, snippet, body_html, ai_summary, urgency, has_attachments
         FROM google_emails WHERE gmail_id = ? OR id = ? LIMIT 1`, id, id);
    if (g) {
      origin.in_inbox = true;
      origin.from ||= addressOf(str(g.from_email)); origin.from_name ||= str(g.from_name); origin.to ||= str(g.to_emails);
      origin.subject ||= str(g.subject); origin.date ||= str(g.date); origin.summary ||= str(g.ai_summary); origin.urgency ||= str(g.urgency);
      origin.text = str(g.body_text) || str(g.snippet) || origin.text;
      origin.html = str(g.body_html);
      origin.attachments = Number(g.has_attachments) === 1;
    }
  } else if (table === "communications" && id) {
    const c = one<Record<string, unknown>>(db,
      "SELECT subject, body, body_html, recipients_to, metadata, sent_at, created_at FROM communications WHERE id = ? LIMIT 1", id);
    if (c) {
      const m = parse(str(c.metadata));
      origin.in_inbox = true;
      origin.subject ||= str(c.subject); origin.to ||= str(c.recipients_to);
      origin.date ||= str(c.sent_at) || str(c.created_at);
      const from = str(m.from);
      if (from) { origin.from ||= addressOf(from); origin.from_name ||= nameOf(from); }
      origin.text = str(c.body) || origin.text;
      origin.html = str(c.body_html);
    }
  }
  origin.text = origin.text.slice(0, TEXT_CAP);
  origin.html = origin.html.length > HTML_CAP ? "" : origin.html;
  return origin;
}

function officeOrigin(db: SqliteDb, task: Task): OfficeOrigin | null {
  const q = one<Record<string, unknown>>(db,
    `SELECT q.question, q.context, q.options, q.selected_option, q.answered_note, q.created_at, q.answered_at, COALESCE(a.name, '') AS agent
       FROM agent_questions q LEFT JOIN agents a ON a.id = q.from_agent_id WHERE q.id = ?`, task.source_ref);
  if (!q) return null;
  let options: string[] = [];
  try {
    const raw = JSON.parse(str(q.options) || "[]");
    if (Array.isArray(raw)) options = raw.map((o) => (typeof o === "string" ? o : str((o as Record<string, unknown>)?.label))).filter(Boolean);
  } catch { /* free-form question */ }
  return {
    kind: "office", agent: str(q.agent), question: str(q.question), context: str(q.context), options,
    answer: str(q.selected_option), note: str(q.answered_note), asked_at: str(q.created_at), answered_at: str(q.answered_at),
  };
}

export function taskDetail(db: SqliteDb, task: Task): TaskDetail {
  const origin = task.source === "mail" ? mailOrigin(db, task)
    : task.source === "agent_question" ? officeOrigin(db, task)
    : null;
  let related: TaskDetail["related"] = [];
  if (origin?.kind === "mail" && origin.from) {
    const rows = db.prepare(
      `SELECT id, title, due_date, created_at, description, source_meta FROM tasks
        WHERE review = 'suggested' AND source = 'mail' AND deleted_at IS NULL AND id <> ? ORDER BY created_at DESC LIMIT 200`,
    ).all(task.id) as Array<Task>;
    related = rows
      .filter((r) => addressOf(str(parse(r.source_meta).from) || parseMailDescription(r.description).from) === origin.from)
      .slice(0, 8)
      .map(({ id, title, due_date, created_at }) => ({ id, title, due_date, created_at }));
  }
  return { task, origin, related };
}
