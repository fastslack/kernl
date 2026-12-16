/** Dutch copy for the /books page (informal je/jij, sentence case). */
import type { Dict } from "$shared/i18n";

const nl: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "hero.title": "Boeken",
  // {link} marks where the archive.org link is rendered.
  "hero.sub":
    "Blader door boeken uit het publieke domein van {link} en lees ze. Zoek op titel, auteur of onderwerp. Klik op een omslag om in de browser te lezen.",
  "stat.results": "resultaten",
  "stat.saved": "bewaard",

  // ── Mode tabs ──────────────────────────────────────────────────
  "mode.search": "Zoeken",
  "mode.watchlist": "Mijn lijst",

  // ── Search controls ────────────────────────────────────────────
  "search.placeholder": "Zoek boeken, auteurs, onderwerpen…",
  "search.button": "Zoeken",
  "filter.language.all": "Alle talen",
  "sort.downloads": "Meest gedownload",
  "sort.date_added": "Recent toegevoegd",
  "sort.year_desc": "Nieuwste jaar",
  "sort.year_asc": "Oudste jaar",

  // ── Grid states ────────────────────────────────────────────────
  "state.loading": "laden…",
  "empty.watchlist":
    "Je lijst is leeg. Zoek boeken en klik op ⭐ om ze hier te bewaren.",
  "empty.search": "Geen resultaten. Probeer een andere zoekopdracht.",

  // ── Cards ──────────────────────────────────────────────────────
  "card.read": "Lezen",

  // ── Pager ──────────────────────────────────────────────────────
  "pager.prev": "vorige",
  "pager.next": "volgende",
  "pager.info": "pagina {page} van {pages}",

  // ── Reader modal ───────────────────────────────────────────────
  "reader.loading": "laden…",
  "reader.loading.meta": "metadata laden…",
  "reader.close": "sluiten",
  "reader.nopreview": "Geen voorbeeld in de browser beschikbaar voor {format}.",
  "reader.download": "{format} downloaden",
  "reader.nofile": "dit item bevat geen leesbaar bestand.",
};

export default nl;
