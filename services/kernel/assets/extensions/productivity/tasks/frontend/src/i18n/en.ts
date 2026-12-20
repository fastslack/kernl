/** English copy for the /tasks page (source language). */
import type { Dict } from "$shared/i18n";

const en: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "state.loading": "Loading tasks...",
  "header.title": "Tasks",
  "header.sub": "{total} total · {active} active",
  "header.new": "New Task",
  "header.cancel": "Cancel",

  // ── New task form ──────────────────────────────────────────────
  "form.title.placeholder": "Task title...",
  "form.context.placeholder": "@context",
  "form.add": "Add",

  // ── Status / priority labels ───────────────────────────────────
  "status.todo": "todo",
  "status.in_progress": "in progress",
  "status.done": "done",
  "status.blocked": "blocked",
  "priority.urgent": "urgent",
  "priority.high": "high",
  "priority.medium": "medium",
  "priority.low": "low",

  // ── Filters / toolbar ──────────────────────────────────────────
  "filter.active": "Active",
  "filter.all": "All",
  "filter.priority.all": "All priorities",
  "search.placeholder": "Search tasks...",
  "sort.priority": "Sort: Priority",
  "sort.status": "Sort: Status",
  "sort.due": "Sort: Due date",
  "sort.recent": "Sort: Recent",
  "toolbar.shown": "{n} shown",
  "empty.filtered": "No tasks match your filters",

  // ── Task row actions ───────────────────────────────────────────
  "action.reopen": "Reopen",
  "action.markdone": "Mark done",
  "action.start": "Start",
  "action.done": "Done",
  "action.unblock": "Unblock → todo",
  "action.delete": "Delete",

  // ── Expanded details ───────────────────────────────────────────
  "field.status": "Status",
  "field.priority": "Priority",
  "field.context": "Context",
  "field.context.placeholder": "@home, @work...",
  "field.due": "Due date",
  "field.tags": "Tags",
  "field.tags.placeholder": "tag1, tag2",
  "field.progress": "Progress",
  "footer.created": "Created {ago}",
  "footer.started": "Started {ago}",
  "footer.completed": "Completed {ago}",

  // ── Relative time ──────────────────────────────────────────────
  "time.now": "just now",
  "time.minutes": "{n}m ago",
  "time.hours": "{n}h ago",
  "time.days": "{n}d ago",

  // ── Stats ──────────────────────────────────────────────────────
  "stats.velocity": "Velocity (8 weeks)",
  "stats.velocity.created": "{n} created",
  "stats.velocity.completed": "{n} completed",
  "stats.legend.created": "Created",
  "stats.legend.completed": "Completed",
  "stats.completion": "Completion",
  "stats.last7": "Last 7 days",
  "stats.last30": "Last 30 days",
  "stats.avgduration": "Avg duration",
  "stats.days": "{n}d",
  "stats.ontrack": "On track",
  "stats.bycontext": "By Context",

  // ── Suggestions and sources ────────────────────────────────────
  "suggest.title": "Suggestions",
  "suggest.sub": "What came in by itself (from a mail, for instance): accept it and it becomes a task.",
  "suggest.empty": "No suggestions waiting.",
  "suggest.accept": "Accept",
  "suggest.dismiss": "Dismiss",
  "source.mail": "Mail",
  "source.office": "Office",
  "source.office.hint": "An office left this to you: finish it and the office goes on by itself",
};

export default en;
