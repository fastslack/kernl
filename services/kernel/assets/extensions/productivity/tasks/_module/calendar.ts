/**
 * Tasks on the dashboard calendar: open tasks by due date, plus the overdue
 * ones, and the day each task was started (▶) and finished (✓), at the time
 * it happened. Registered through the module's dashboard descriptor; `order`
 * is the slot the calendar has always shown tasks in (see `queryCalendar`).
 * A suggestion is not on the calendar until the operator takes it.
 */

import { type CalendarSource, safeAll, localDateOf, localParts } from "@lifekernl/extension-sdk";

const COLOR = "#5B9BF7";
const DONE_COLOR = "#4CC38A";

export const tasksCalendarSource: CalendarSource = {
  id: "tasks",
  order: 10,
  query(db, { start, end }) {
    // Tasks with due_date (in range + overdue)
    const rows = safeAll<{ id: string; title: string; due_date: string; priority: string; status: string }>(db,
      `SELECT id, title, due_date, priority, status FROM tasks
       WHERE due_date IS NOT NULL AND due_date >= ? AND due_date < ? AND status != 'done' AND deleted_at IS NULL AND review = ''
       ORDER BY due_date`,
      [start, end],
    );
    // Overdue tasks
    const od = safeAll<{ id: string; title: string; due_date: string; priority: string }>(db,
      `SELECT id, title, due_date, priority FROM tasks
       WHERE status NOT IN ('done') AND due_date IS NOT NULL AND due_date < ? AND deleted_at IS NULL AND review = ''
       ORDER BY due_date LIMIT 30`,
      [start],
    );
    // Started and finished in the range: start/end are local days, the stamps are UTC instants, so a day on each
    // side is read and the local day decides.
    const from = new Date(Date.parse(start) - 86_400_000).toISOString();
    const to = new Date(Date.parse(end) + 86_400_000).toISOString();
    const moves = safeAll<{ id: string; title: string; priority: string; started_at: string | null; completed_at: string | null }>(db,
      `SELECT id, title, priority, started_at, completed_at FROM tasks
       WHERE deleted_at IS NULL AND review = ''
         AND ((started_at >= ? AND started_at < ?) OR (completed_at >= ? AND completed_at < ?))
       ORDER BY COALESCE(started_at, completed_at) LIMIT 400`,
      [from, to, from, to],
    );
    const inRange = (day: string) => day >= start.slice(0, 10) && day < end.slice(0, 10);
    const marks = moves.flatMap((r) => {
      const out: Array<{ date: string; id: string; type: string; title: string; time: string | null; color: string; extra: string }> = [];
      for (const [at, mark, color] of [[r.started_at, "▶", COLOR], [r.completed_at, "✓", DONE_COLOR]] as const) {
        if (!at) continue;
        const day = localDateOf(at);
        if (inRange(day)) out.push({ date: day, id: r.id, type: "task", title: `${mark} ${r.title}`, time: localParts(at).time, color, extra: r.priority });
      }
      return out;
    });
    return {
      events: [
        ...rows.map((r) => ({
          date: r.due_date,
          id: r.id, type: "task", title: r.title, time: null,
          color: COLOR, extra: r.priority,
        })),
        ...marks,
      ],
      overdue: od.map((r) => ({ id: r.id, type: "task", title: r.title, time: r.due_date, color: COLOR, extra: r.priority })),
    };
  },
};
