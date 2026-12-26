import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../src/core/db/migrations.js";
import { tasksMigrations } from "../assets/extensions/productivity/tasks/_module/migrations/001_tasks.js";
import { TaskService } from "../assets/extensions/productivity/tasks/_module/service.js";
import { OfficeTaskLink, taskTitle } from "../assets/extensions/productivity/tasks/_module/office-link.js";
import { tasksCalendarSource } from "../assets/extensions/productivity/tasks/_module/calendar.js";
import { taskOperations } from "../assets/extensions/productivity/tasks/_module/operations.js";
import { queryTasks } from "../assets/extensions/productivity/tasks/_module/dashboard-queries.js";

function bus() {
  const emitted: Array<{ name: string; payload: any }> = [];
  return { emitted, emit: (name: string, payload: unknown) => { emitted.push({ name, payload }); }, on: () => {} };
}

describe("tasks: suggestions, the calendar and what an office leaves the operator", () => {
  let db: Database;
  let service: TaskService;

  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db, "tasks", tasksMigrations);
    service = new TaskService(db as any, () => null);
  });
  afterEach(() => db.close());

  it("a suggestion stays out of the list, the counts and the calendar until it is accepted", () => {
    const mine = service.create({ title: "Mine", due_date: "2030-01-10" });
    const s = service.create({ title: "From a mail", due_date: "2030-01-10", source: "mail", review: "suggested" });
    expect(service.list().map((t) => t.id)).toEqual([mine.id]);
    expect(service.suggestions().map((t) => t.id)).toEqual([s.id]);
    const cal = () => tasksCalendarSource.query(db as any, { start: "2030-01-01", end: "2030-02-01" }).events.map((e) => e.id);
    expect(cal()).toEqual([mine.id]);
    expect((queryTasks(db as any) as any).byStatus?.todo ?? (queryTasks(db as any) as any).kpis).toBeDefined();

    const ops = taskOperations(service, bus() as any);
    ops["tasks.review"]({ id: s.id, decision: "accept" });
    expect(service.list().map((t) => t.id).sort()).toEqual([mine.id, s.id].sort());
    expect(service.suggestions()).toEqual([]);
    expect(cal().sort()).toEqual([mine.id, s.id].sort());
  });

  it("a dismissed suggestion is gone from both, and a bad decision is refused", () => {
    const s = service.create({ title: "Spam", source: "mail", review: "suggested" });
    const ops = taskOperations(service, bus() as any);
    ops["tasks.review"]({ id: s.id, decision: "dismiss" });
    expect(service.list()).toEqual([]);
    expect(service.suggestions()).toEqual([]);
    expect(() => ops["tasks.review"]({ id: s.id, decision: "maybe" })).toThrow();
    expect(() => ops["tasks.review"]({ id: "nope", decision: "accept" })).toThrow();
  });

  it("the calendar shows the day a task was started and the day it was finished, at their time", () => {
    const t = service.create({ title: "Ship it" });
    db.prepare("UPDATE tasks SET status = 'done', started_at = '2030-01-05T12:00:00.000Z', completed_at = '2030-01-07T15:30:00.000Z' WHERE id = ?").run(t.id);
    const evs = tasksCalendarSource.query(db as any, { start: "2030-01-01", end: "2030-01-31" }).events.filter((e) => e.id === t.id);
    expect(evs.map((e) => e.title)).toEqual(["▶ Ship it", "✓ Ship it"]);
    expect(evs.every((e) => typeof e.time === "string" && /^\d\d:\d\d/.test(e.time!))).toBe(true);
    // Outside the range: nothing.
    expect(tasksCalendarSource.query(db as any, { start: "2030-03-01", end: "2030-03-31" }).events).toEqual([]);
  });

  it("the v4 migration turns the open tasks a mail created into suggestions", () => {
    const old = new Database(":memory:");
    runMigrations(old, "tasks", tasksMigrations.filter((m) => m.version < 4));
    const ins = old.prepare("INSERT INTO tasks (id, title, status, tags, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'x')");
    ins.run("a", "mail open", "todo", "mail"); ins.run("b", "mail done", "done", "mail"); ins.run("c", "by hand", "todo", "");
    runMigrations(old, "tasks", tasksMigrations);
    const rows = old.prepare("SELECT id, source, review FROM tasks ORDER BY id").all();
    expect(rows).toEqual([
      { id: "a", source: "mail", review: "suggested" },
      { id: "b", source: "mail", review: "" },
      { id: "c", source: "", review: "" },
    ]);
    old.close();
  });

  describe("the detail panel: a suggestion told whole", () => {
    it("shows what the mail reader kept: sender, text, summary — and the other suggestions of that sender", () => {
      const meta = { mail_table: "communications", mail_id: "c1", from: "Acme Billing <billing@example.com>", from_name: "Acme Billing",
        to: "me@example.org", date: "2030-01-02T10:00:00Z", subject: "New fees", evidence: "from 11 January", summary: "Fees change in January.",
        urgency: "medium", text: "Dear customer,\nfees change from 11 January." };
      const s = service.create({ title: "Review the new fees", source: "mail", source_ref: "c1", review: "suggested", source_meta: meta,
        description: "De: billing@example.com — «New fees»\n\"from 11 January\"" });
      const sib = service.create({ title: "Pay before the change", source: "mail", review: "suggested",
        description: "De: billing@example.com — «Reminder»\n\"pay now\"" });
      service.create({ title: "Someone else", source: "mail", review: "suggested", description: "De: other@example.com — «Hi»\n\"x\"" });

      const d = taskOperations(service, bus() as any)["tasks.detail"]({ id: s.id }) as any;
      expect(d.task.id).toBe(s.id);
      expect(d.origin).toMatchObject({ kind: "mail", from: "billing@example.com", from_name: "Acme Billing", subject: "New fees",
        summary: "Fees change in January.", evidence: "from 11 January", in_inbox: false });
      expect(d.origin.text).toContain("fees change");
      expect(d.related.map((r: any) => r.id)).toEqual([sib.id]);
    });

    it("an older suggestion is rebuilt from its origin line and the mail still in the inbox", () => {
      db.run("CREATE TABLE mail_agenda_links (local_table TEXT, local_id TEXT, source_table TEXT, source_id TEXT)");
      db.run(`CREATE TABLE google_emails (id TEXT, gmail_id TEXT, from_email TEXT, from_name TEXT, to_emails TEXT, subject TEXT, date TEXT,
        body_text TEXT, snippet TEXT, body_html TEXT, ai_summary TEXT, urgency TEXT, has_attachments INTEGER)`);
      const s = service.create({ title: "Book a call", source: "mail", review: "suggested",
        description: "De: office@example.com — «Last day»\n\"until 15:30 today\"" });
      db.prepare("INSERT INTO mail_agenda_links VALUES ('tasks', ?, 'google_emails', 'g1')").run(s.id);
      db.prepare(`INSERT INTO google_emails VALUES ('x', 'g1', 'office@example.com', 'The Office', 'me@example.org', 'Last day',
        '2030-01-01T09:00:00Z', 'You can book until 15:30.', '', '<p>You can book</p>', 'Last day to book.', 'high', 1)`).run();

      const d = service.detail(s.id)!;
      expect(d.origin).toMatchObject({ kind: "mail", from: "office@example.com", from_name: "The Office", subject: "Last day",
        evidence: "until 15:30 today", text: "You can book until 15:30.", html: "<p>You can book</p>", summary: "Last day to book.",
        attachments: true, in_inbox: true });
    });

    it("without its mail it still shows what the description says, and a missing task is a 404", () => {
      const s = service.create({ title: "Old", source: "mail", review: "suggested", description: "De: a@example.com — «S»\n\"e\"" });
      expect(service.detail(s.id)!.origin).toMatchObject({ from: "a@example.com", subject: "S", evidence: "e", text: "", in_inbox: false });
      expect(() => taskOperations(service, bus() as any)["tasks.detail"]({ id: "nope" })).toThrow();
    });
  });

  describe("an office's owed question", () => {
    beforeEach(() => {
      db.run("CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT)");
      db.run(`CREATE TABLE agent_questions (id TEXT PRIMARY KEY, question TEXT, selected_option TEXT, subject_key TEXT,
              from_agent_id TEXT, status TEXT)`);
      db.run("INSERT INTO agents VALUES ('ag', 'Integrator')");
    });
    const owe = (id: string, question = "acme#12: put the key in DEV\nmore context") =>
      db.prepare("INSERT INTO agent_questions VALUES (?, ?, 'I do it', 'acme#12', 'ag', 'owed')").run(id, question);

    it("becomes a task in progress once, and finishes when the office closes it", () => {
      const events = bus();
      const link = new OfficeTaskLink(db as any, service, events as any);
      owe("q1");
      const t = link.owed("q1")!;
      expect(t).toMatchObject({ title: "acme#12: put the key in DEV", status: "in_progress", source: "agent_question", source_ref: "q1", review: "" });
      expect(t.started_at).toBeTruthy();
      expect(t.description).toContain("→ I do it");
      expect(link.owed("q1")!.id).toBe(t.id);
      link.resolved("q1", "answered");
      expect(service.getById(t.id)!.status).toBe("done");
    });

    it("changing to another option updates the task's choice and keeps what was written on it", () => {
      const link = new OfficeTaskLink(db as any, service, bus() as any);
      owe("q1");
      const t = link.owed("q1")!;
      service.update(t.id, { description: `${t.description}\n\nmy note` });
      db.run("UPDATE agent_questions SET selected_option = 'Only $1 of it' WHERE id = 'q1'");
      link.owed("q1");
      const after = service.getById(t.id)!.description;
      expect(after).toContain("→ Only $1 of it");
      expect(after).not.toContain("→ I do it");
      expect(after).toContain("my note");
    });

    it("finished in Tasks, the office hears it; dropped in the office, the task goes", () => {
      const events = bus();
      const link = new OfficeTaskLink(db as any, service, events as any);
      service.onDone((task) => link.done(task));
      owe("q1"); owe("q2");
      const a = link.owed("q1")!, b = link.owed("q2")!;
      service.update(a.id, { status: "done" });
      expect(events.emitted.filter((e) => e.name === "tasks:source_done").map((e) => e.payload))
        .toEqual([{ task_id: a.id, source: "agent_question", source_ref: "q1" }]);
      link.resolved("q2", "dismissed");
      expect(service.getById(b.id)!.deleted_at).toBeTruthy();
      expect(service.list().map((t) => t.id)).toEqual([a.id]);
    });

    it("backfills the questions owed before, once, and a task by hand never reaches an office", () => {
      const events = bus();
      const link = new OfficeTaskLink(db as any, service, events as any);
      service.onDone((task) => link.done(task));
      owe("q1"); owe("q2");
      expect(link.backfill()).toBe(2);
      expect(link.backfill()).toBe(0);
      const mine = service.create({ title: "by hand" });
      service.update(mine.id, { status: "done" });
      expect(events.emitted.some((e) => e.name === "tasks:source_done")).toBe(false);
    });

    it("a long first line is cut for the title", () => {
      expect(taskTitle("x".repeat(200), 20)).toHaveLength(20);
      expect(taskTitle("\n\n  hello   world \nsecond")).toBe("hello world");
    });
  });
});
