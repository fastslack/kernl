/** Netherlands Dutch copy for the /planner page (informal, sentence case). */
import type { Dict } from "$shared/i18n";

const nl: Dict = {
  // ── Header band ────────────────────────────────────────────────
  "header.title": "Agenda",
  "sub.loading": "Agenda laden…",
  "sub.total": "{n} in de kalender",
  "sub.today": "{n} voor vandaag",
  "sub.next.today": "volgende: {title} (vandaag)",
  "sub.next.tomorrow": "volgende: {title} (morgen)",
  "sub.next.days": "volgende: {title} (over {n} dagen)",

  // ── Item types ─────────────────────────────────────────────────
  "type.task": "Taak",
  "type.reminder": "Herinnering",
  "type.event": "Afspraak",
  "tile.task": "Taken",
  "tile.reminder": "Herinneringen",
  "tile.event": "Afspraken",
  "legend.task": "taken",
  "legend.reminder": "herinneringen",
  "legend.event": "afspraken",
  "legend.important": "Belangrijk",

  // ── KPI tiles ──────────────────────────────────────────────────
  "tile.overdue": "Verlopen",
  "tile.week": "7 dagen",
  "tile.week.title": "Komende 7 dagen",
  "tile.important": "Belangrijk",
  "tile.important.title": "Alleen belangrijke taken (hoog of dringend)",

  // ── Actions ────────────────────────────────────────────────────
  "action.density.title": "Compact of met titels",
  "action.expanded": "▤ Uitgebreid",
  "action.compact": "▦ Compact",
  "action.today": "+ Vandaag",
  "filter.important": "Alleen belangrijke",

  // ── Calendar board ─────────────────────────────────────────────
  "calendar.title": "Kalender",
  "calendar.unavailable": "De kalendergegevens zijn niet beschikbaar.",
  "cell.today": "NU",
  "cell.more": "+{n} meer",

  // ── Lists ──────────────────────────────────────────────────────
  "today.title": "Vandaag en verlopen",
  "today.count": "{overdue} verlopen · {today} vandaag",
  "today.empty": "Niets voor vandaag.",
  "week.title": "Komende 7 dagen",
  "week.empty": "Niets deze week.",
  "important.title": "Belangrijk",
  "important.empty": "Geen taken met hoge of dringende prioriteit.",
  "day.today": "Vandaag",
  "day.tomorrow": "Morgen",

  // ── Agenda brain reasons ───────────────────────────────────────
  "why.overdue": "{n} d verlopen",
  "why.due.today": "verloopt vandaag",
  "why.due.tomorrow": "verloopt morgen",
  "why.due.in": "verloopt over {n} d",
  "why.high": "hoge prioriteit",
  "why.urgent": "dringend",
  "why.not.urgent": "geen haast",
};

export default nl;
