export interface Task {
  id: string;
  title: string;
  description: string;
  status: "todo" | "in_progress" | "done" | "blocked";
  priority: "low" | "medium" | "high" | "urgent";
  context: string; // GTD context: @home, @work, @errands, etc.
  due_date: string | null;
  started_at: string | null;
  completed_at: string | null;
  target_date: string | null;
  estimated_minutes: number;
  progress: number;
  tags: string; // comma-separated cache; canonical source is tags/task_tags
  // ── v3 additions ──
  project_id: string | null;
  parent_task_id: string | null;
  sort_order: number;
  recurrence: string; // RRULE; "" = non-recurring
  recurrence_parent_id: string | null;
  reminder_id: string; // "" = none
  deleted_at: string | null;
  // ── v4 additions ──
  source: string; // "mail" | "agent_question" | "" (by hand or by a tool)
  source_ref: string; // the row it stands for in its source ("" = none)
  review: TaskReview;
  // ── v5 ──
  source_meta: string; // JSON: what the source knew when it made the task (the mail's sender, text, summary…)
  created_at: string;
  updated_at: string;
}

/** "" a task; "suggested" waits for the operator to take it; "dismissed" was not wanted. */
export type TaskReview = "" | "suggested" | "dismissed";

export interface TaskProject {
  id: string;
  name: string;
  color: string;
  icon: string;
  area: string;
  status: "active" | "archived";
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface TaskDependencyRow {
  task_id: string;
  depends_on_id: string;
  created_at: string;
}

export interface TaskChecklistItem {
  id: string;
  task_id: string;
  text: string;
  done: number;
  sort_order: number;
  created_at: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}
