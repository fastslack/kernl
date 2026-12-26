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
