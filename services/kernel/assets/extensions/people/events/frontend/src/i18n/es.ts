/** Rioplatense Spanish copy for the /planner page. */
import type { Dict } from "$shared/i18n";

const es: Dict = {
  // ── Header band ────────────────────────────────────────────────
  "header.title": "Agenda",
  "sub.loading": "Cargando la agenda…",
  "sub.total": "{n} en el calendario",
  "sub.today": "{n} para hoy",
  "sub.next.today": "próximo: {title} (hoy)",
  "sub.next.tomorrow": "próximo: {title} (mañana)",
  "sub.next.days": "próximo: {title} (en {n} días)",

  // ── Item types ─────────────────────────────────────────────────
  "type.task": "Tarea",
  "type.reminder": "Aviso",
  "type.event": "Evento",
  "tile.task": "Tareas",
  "tile.reminder": "Avisos",
  "tile.event": "Eventos",
  "legend.task": "tareas",
  "legend.reminder": "avisos",
  "legend.event": "eventos",
  "legend.important": "Importante",

  // ── KPI tiles ──────────────────────────────────────────────────
  "tile.overdue": "Vencidas",
  "tile.week": "7 días",
  "tile.week.title": "Próximos 7 días",
  "tile.important": "Importantes",
  "tile.important.title": "Solo tareas importantes (alta o urgente)",

  // ── Actions ────────────────────────────────────────────────────
  "action.density.title": "Compacto o con títulos",
  "action.expanded": "▤ Ampliado",
  "action.compact": "▦ Compacto",
  "action.today": "+ Hoy",
  "filter.important": "Solo importantes",

  // ── Calendar board ─────────────────────────────────────────────
  "calendar.title": "Calendario",
  "calendar.unavailable": "Los datos del calendario no están disponibles.",
  "cell.today": "HOY",
  "cell.more": "+{n} más",

  // ── Lists ──────────────────────────────────────────────────────
  "today.title": "Hoy y vencido",
  "today.count": "{overdue} vencidas · {today} hoy",
  "today.empty": "Nada para hoy.",
  "week.title": "Próximos 7 días",
  "week.empty": "Nada en la semana.",
  "important.title": "Importantes",
  "important.empty": "Ninguna tarea con prioridad alta o urgente.",
  "day.today": "Hoy",
  "day.tomorrow": "Mañana",

  // ── Agenda brain reasons ───────────────────────────────────────
  "why.overdue": "vencida hace {n} d",
  "why.due.today": "vence hoy",
  "why.due.tomorrow": "vence mañana",
  "why.due.in": "vence en {n} d",
  "why.high": "prioridad alta",
  "why.urgent": "urgente",
  "why.not.urgent": "sin apuro",
};

export default es;
