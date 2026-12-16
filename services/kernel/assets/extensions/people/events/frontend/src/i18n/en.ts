/** English copy for the /planner page. */
import type { Dict } from "$shared/i18n";

const en: Dict = {
  // ── Header band ────────────────────────────────────────────────
  "header.title": "Planner",
  "sub.loading": "Loading the planner…",
  "sub.total": "{n} on the calendar",
  "sub.today": "{n} for today",
  "sub.next.today": "next: {title} (today)",
  "sub.next.tomorrow": "next: {title} (tomorrow)",
  "sub.next.days": "next: {title} (in {n} days)",

  // ── Item types ─────────────────────────────────────────────────
  "type.task": "Task",
  "type.reminder": "Reminder",
  "type.event": "Event",
  "tile.task": "Tasks",
  "tile.reminder": "Reminders",
  "tile.event": "Events",
  "legend.task": "tasks",
  "legend.reminder": "reminders",
  "legend.event": "events",
  "legend.important": "Important",

  // ── KPI tiles ──────────────────────────────────────────────────
  "tile.overdue": "Overdue",
  "tile.week": "7 days",
  "tile.week.title": "Next 7 days",
  "tile.important": "Important",
  "tile.important.title": "Only important tasks (high or urgent)",

  // ── Actions ────────────────────────────────────────────────────
  "action.density.title": "Compact or with titles",
  "action.expanded": "▤ Expanded",
  "action.compact": "▦ Compact",
  "action.today": "+ Today",
  "filter.important": "Only important",

  // ── Calendar board ─────────────────────────────────────────────
  "calendar.title": "Calendar",
  "calendar.unavailable": "Timeline data not available.",
  "cell.today": "TODAY",
  "cell.more": "+{n} more",

  // ── Lists ──────────────────────────────────────────────────────
  "today.title": "Today and overdue",
  "today.count": "{overdue} overdue · {today} today",
  "today.empty": "Nothing for today.",
  "week.title": "Next 7 days",
  "week.empty": "Nothing this week.",
  "important.title": "Important",
  "important.empty": "No tasks with high or urgent priority.",
  "day.today": "Today",
  "day.tomorrow": "Tomorrow",

  // ── Agenda brain reasons ───────────────────────────────────────
  "why.overdue": "{n}d overdue",
  "why.due.today": "due today",
  "why.due.tomorrow": "due tomorrow",
  "why.due.in": "due in {n}d",
  "why.high": "high priority",
  "why.urgent": "urgent",
  "why.not.urgent": "not urgent",
};

export default en;
