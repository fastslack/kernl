// Copy for DayModal. The modal is mounted both by extension pages and by the
// dashboard shell, so it carries its own dictionaries and picks one from its
// `locale` prop instead of depending on either side's i18n store.

export type DayModalDict = Record<string, string>;

const en: DayModalDict = {
  "aria.label": "Day details",
  "today": "Today",
  "empty": "No events",
  "move": "Move",
  "cancel": "Cancel",
  "complete": "Complete",
  "rename": "Rename",
  "reschedule": "Reschedule",
  "delete": "Delete",
  "type.task": "Task",
  "type.event": "Event",
  "type.reminder": "Reminder",
  "title.placeholder": "Title…",
  "time.optional": "Time (optional)",
  "add": "Add",
  "add.toggle": "+ Add to this day",
};

const es: DayModalDict = {
  "aria.label": "Detalle del día",
  "today": "Hoy",
  "empty": "Sin eventos",
  "move": "Mover",
  "cancel": "Cancelar",
  "complete": "Completar",
  "rename": "Renombrar",
  "reschedule": "Reprogramar",
  "delete": "Eliminar",
  "type.task": "Tarea",
  "type.event": "Evento",
  "type.reminder": "Aviso",
  "title.placeholder": "Título…",
  "time.optional": "Hora (opcional)",
  "add": "Agregar",
  "add.toggle": "+ Agregar a este día",
};

const nl: DayModalDict = {
  "aria.label": "Dagdetails",
  "today": "Vandaag",
  "empty": "Geen items",
  "move": "Verplaatsen",
  "cancel": "Annuleren",
  "complete": "Afronden",
  "rename": "Naam wijzigen",
  "reschedule": "Verzetten",
  "delete": "Verwijderen",
  "type.task": "Taak",
  "type.event": "Afspraak",
  "type.reminder": "Herinnering",
  "title.placeholder": "Titel…",
  "time.optional": "Tijd (optioneel)",
  "add": "Toevoegen",
  "add.toggle": "+ Toevoegen aan deze dag",
};

const DICTS: Record<string, DayModalDict> = { en, es, nl };

/** Dictionary for a locale tag ("nl", "es-AR"…): its base language, else English. */
export function dayModalDict(locale: string | undefined | null): DayModalDict {
  const base = String(locale ?? "").toLowerCase().split(/[-_]/)[0];
  return DICTS[base] ?? en;
}
