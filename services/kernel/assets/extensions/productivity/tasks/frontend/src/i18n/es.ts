/** Rioplatense Spanish copy for the /tasks page. */
import type { Dict } from "$shared/i18n";

const es: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "state.loading": "Cargando tareas...",
  "header.title": "Tareas",
  "header.sub": "{total} en total · {active} activas",
  "header.new": "Nueva tarea",
  "header.cancel": "Cancelar",

  // ── New task form ──────────────────────────────────────────────
  "form.title.placeholder": "Título de la tarea...",
  "form.context.placeholder": "@contexto",
  "form.add": "Agregar",

  // ── Status / priority labels ───────────────────────────────────
  "status.todo": "pendiente",
  "status.in_progress": "en curso",
  "status.done": "hecha",
  "status.blocked": "bloqueada",
  "priority.urgent": "urgente",
  "priority.high": "alta",
  "priority.medium": "media",
  "priority.low": "baja",

  // ── Filters / toolbar ──────────────────────────────────────────
  "filter.active": "Activas",
  "filter.all": "Todas",
  "filter.priority.all": "Todas las prioridades",
  "search.placeholder": "Buscá tareas...",
  "sort.priority": "Orden: prioridad",
  "sort.status": "Orden: estado",
  "sort.due": "Orden: vencimiento",
  "sort.recent": "Orden: recientes",
  "toolbar.shown": "{n} a la vista",
  "empty.filtered": "Ninguna tarea coincide con tus filtros",

  // ── Task row actions ───────────────────────────────────────────
  "action.reopen": "Reabrir",
  "action.markdone": "Marcar como hecha",
  "action.start": "Empezar",
  "action.done": "Hecha",
  "action.unblock": "Desbloquear → pendiente",
  "action.delete": "Eliminar",

  // ── Expanded details ───────────────────────────────────────────
  "field.status": "Estado",
  "field.priority": "Prioridad",
  "field.context": "Contexto",
  "field.context.placeholder": "@casa, @trabajo...",
  "field.due": "Vencimiento",
  "field.tags": "Etiquetas",
  "field.tags.placeholder": "etiqueta1, etiqueta2",
  "field.progress": "Progreso",
  "footer.created": "Creada {ago}",
  "footer.started": "Empezada {ago}",
  "footer.completed": "Completada {ago}",

  // ── Relative time ──────────────────────────────────────────────
  "time.now": "recién",
  "time.minutes": "hace {n} min",
  "time.hours": "hace {n} h",
  "time.days": "hace {n} d",

  // ── Stats ──────────────────────────────────────────────────────
  "stats.velocity": "Ritmo (8 semanas)",
  "stats.velocity.created": "{n} creadas",
  "stats.velocity.completed": "{n} completadas",
  "stats.legend.created": "Creadas",
  "stats.legend.completed": "Completadas",
  "stats.completion": "Completadas",
  "stats.last7": "Últimos 7 días",
  "stats.last30": "Últimos 30 días",
  "stats.avgduration": "Duración media",
  "stats.days": "{n} d",
  "stats.ontrack": "Al día",
  "stats.bycontext": "Por contexto",

  // ── Suggestions and sources ────────────────────────────────────
  "suggest.title": "Sugerencias",
  "suggest.sub": "Lo que llegó solo (por ejemplo, de un mail): aceptalo y pasa a tus tareas.",
  "suggest.empty": "No hay sugerencias pendientes.",
  "suggest.accept": "Aceptar",
  "suggest.dismiss": "Descartar",
  "source.mail": "Mail",
  "source.office": "Oficina",
  "source.office.hint": "Te la dejó una oficina: al terminarla, la oficina sigue sola",
};

export default es;
