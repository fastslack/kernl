/** Dutch copy for the /tasks page (informal je/jij, sentence case). */
import type { Dict } from "$shared/i18n";

const nl: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "state.loading": "Taken laden...",
  "header.title": "Taken",
  "header.sub": "{total} totaal · {active} actief",
  "header.new": "Nieuwe taak",
  "header.cancel": "Annuleren",

  // ── New task form ──────────────────────────────────────────────
  "form.title.placeholder": "Titel van de taak...",
  "form.context.placeholder": "@context",
  "form.add": "Toevoegen",

  // ── Status / priority labels ───────────────────────────────────
  "status.todo": "te doen",
  "status.in_progress": "bezig",
  "status.done": "klaar",
  "status.blocked": "geblokkeerd",
  "priority.urgent": "urgent",
  "priority.high": "hoog",
  "priority.medium": "normaal",
  "priority.low": "laag",

  // ── Filters / toolbar ──────────────────────────────────────────
  "filter.active": "Actief",
  "filter.all": "Alle",
  "filter.priority.all": "Alle prioriteiten",
  "search.placeholder": "Taken zoeken...",
  "sort.priority": "Sorteren: prioriteit",
  "sort.status": "Sorteren: status",
  "sort.due": "Sorteren: deadline",
  "sort.recent": "Sorteren: recent",
  "toolbar.shown": "{n} getoond",
  "empty.filtered": "Geen taken die bij je filters passen",

  // ── Task row actions ───────────────────────────────────────────
  "action.reopen": "Heropenen",
  "action.markdone": "Markeren als klaar",
  "action.start": "Starten",
  "action.done": "Klaar",
  "action.unblock": "Deblokkeren → te doen",
  "action.delete": "Verwijderen",

  // ── Expanded details ───────────────────────────────────────────
  "field.status": "Status",
  "field.priority": "Prioriteit",
  "field.context": "Context",
  "field.context.placeholder": "@thuis, @werk...",
  "field.due": "Deadline",
  "field.tags": "Tags",
  "field.tags.placeholder": "tag1, tag2",
  "field.progress": "Voortgang",
  "footer.created": "Aangemaakt: {ago}",
  "footer.started": "Gestart: {ago}",
  "footer.completed": "Afgerond: {ago}",

  // ── Relative time ──────────────────────────────────────────────
  "time.now": "zojuist",
  "time.minutes": "{n} min geleden",
  "time.hours": "{n} u geleden",
  "time.days": "{n} d geleden",

  // ── Stats ──────────────────────────────────────────────────────
  "stats.velocity": "Tempo (8 weken)",
  "stats.velocity.created": "{n} aangemaakt",
  "stats.velocity.completed": "{n} afgerond",
  "stats.legend.created": "Aangemaakt",
  "stats.legend.completed": "Afgerond",
  "stats.completion": "Afgerond",
  "stats.last7": "Laatste 7 dagen",
  "stats.last30": "Laatste 30 dagen",
  "stats.avgduration": "Gem. duur",
  "stats.days": "{n} d",
  "stats.ontrack": "Op schema",
  "stats.bycontext": "Per context",

  // ── Suggestions and sources ────────────────────────────────────
  "suggest.title": "Suggesties",
  "suggest.sub": "Wat vanzelf binnenkwam (bijvoorbeeld uit een mail): accepteer het en het wordt een taak.",
  "suggest.empty": "Geen suggesties die wachten.",
  "suggest.accept": "Accepteren",
  "suggest.dismiss": "Afwijzen",
  "source.mail": "Mail",
  "source.office": "Kantoor",
  "source.office.hint": "Een kantoor liet dit aan jou: rond het af en het kantoor gaat vanzelf verder",
};

export default nl;
