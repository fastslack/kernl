/**
 * What an office left the operator to do, as a task. A question answered with an option that leaves work to the
 * operator stays open in its office ("owed") until "Done"; it was nowhere else — not in the task list, not on the
 * calendar. Now each one is a task in progress from the moment it was taken, and the two close together: "Done" in the
 * office finishes the task, and finishing the task in Tasks says "Done" to the office (the kernel listens for
 * `tasks:source_done`). A question dropped while owed takes its task with it.
 */

import { safeAll, type SqliteDb, type EventBus } from "@lifekernl/extension-sdk";
import type { TaskService } from "./service.js";
import type { Task } from "./types.js";

export const QUESTION_SOURCE = "agent_question";

interface OwedRow { id: string; question: string; selected_option: string; subject_key: string; agent: string | null }

/** The title of a question's task: its first line, without the subject it opens with when the subject is long. */
export function taskTitle(question: string, max = 140): string {
  const line = (question.split("\n").find((l) => l.trim()) ?? "").trim().replace(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export function officeTaskDescription(q: Pick<OwedRow, "question" | "selected_option" | "agent">): string {
  const parts = [q.question.trim().slice(0, 2000)];
  if (q.selected_option.trim()) parts.push(`→ ${q.selected_option.trim()}`);
  if (q.agent) parts.push(`(${q.agent})`);
  return parts.join("\n\n");
}

export class OfficeTaskLink {
  constructor(private db: SqliteDb, private service: TaskService, private events: EventBus | null) {}

  private owedRows(where: string, args: unknown[]): OwedRow[] {
    return safeAll<OwedRow>(this.db,
      `SELECT q.id, q.question, COALESCE(q.selected_option, '') AS selected_option, COALESCE(q.subject_key, '') AS subject_key,
              a.name AS agent
         FROM agent_questions q LEFT JOIN agents a ON a.id = q.from_agent_id
        WHERE q.status = 'owed' AND ${where}`, args);
  }

  /** The task for an owed question, made once. Changing to another option updates its "→" line and nothing else. */
  owed(questionId: string): Task | null {
    const existing = this.service.findBySource(QUESTION_SOURCE, questionId);
    const [q] = this.owedRows("q.id = ?", [questionId]);
    if (existing) {
      const chosen = q?.selected_option.trim();
      const description = chosen ? existing.description.replace(/^→ .*$/m, () => `→ ${chosen}`) : existing.description;
      if (description === existing.description) return existing;
      const updated = this.service.update(existing.id, { description });
      this.events?.emit("data.changed", { module: "tasks", action: "office_task" });
      return updated ?? existing;
    }
    if (!q) return null;
    const task = this.service.create({
      title: taskTitle(q.question) || q.subject_key || questionId,
      description: officeTaskDescription(q),
      priority: "high",
      tags: "office",
      status: "in_progress",
      source: QUESTION_SOURCE,
      source_ref: q.id,
    });
    this.events?.emit("data.changed", { module: "tasks", action: "office_task" });
    return task;
  }

  /** The office closed or dropped the question: its task finishes, or goes when the question was dropped. */
  resolved(questionId: string, status: string): void {
    const task = this.service.findBySource(QUESTION_SOURCE, questionId);
    if (!task || task.status === "done") return;
    if (status === "dismissed") this.service.softDelete(task.id);
    else this.service.update(task.id, { status: "done" });
    this.events?.emit("data.changed", { module: "tasks", action: "office_task" });
  }

  /** Owed questions from before this link (or taken while Tasks was off): their tasks, once. */
  backfill(): number {
    let n = 0;
    for (const q of this.owedRows("1 = 1", [])) if (!this.service.findBySource(QUESTION_SOURCE, q.id) && this.owed(q.id)) n++;
    return n;
  }

  /** A task of an office finished in Tasks: the office hears "Done". */
  done(task: Task): void {
    if (task.source !== QUESTION_SOURCE || !task.source_ref) return;
    this.events?.emit("tasks:source_done", { task_id: task.id, source: task.source, source_ref: task.source_ref });
  }
}
