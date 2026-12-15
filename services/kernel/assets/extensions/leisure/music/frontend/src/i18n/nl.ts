/** Dutch copy for the /music page (informal je/jij, sentence case). */
import type { Dict } from "$shared/i18n";

const nl: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "hero.title": "Muziek",
  // {link} marks where the archive.org link is rendered.
  "hero.sub":
    "Blader door vinyl, netlabels, liveoptredens en radioarchieven van {link}. Klik op een hoes om te luisteren — de speler blijft doorspelen terwijl je door de kernel navigeert.",
  "stat.results": "resultaten",
  "stat.library": "in bibliotheek",

  // ── Mode tabs ──────────────────────────────────────────────────
  "mode.search": "Zoeken",
  "mode.library": "Mijn bibliotheek",

  // ── Creator filter ─────────────────────────────────────────────
  "creator.filtering": "Gefilterd op uploader",
  "creator.clear": "wissen",
  "creator.clear.hint": "Filter wissen",
  "creator.uploads.hint": "Alle uploads van {creator} bekijken",

  // ── Tags ───────────────────────────────────────────────────────
  "tags.label": "Tags",
  "tags.clear": "wissen",
  "tags.match.hint": "Wisselen tussen EN en OF",
  "tags.match.all": "EN",
  "tags.match.any": "OF",
  "tags.search.placeholder": "Zoek tags (bijv. blues, opera, jazz, cumbia)…",
  "tags.search.busy": "zoeken…",

  // ── Search controls ────────────────────────────────────────────
  "search.placeholder": "Zoek albums, artiesten, labels…",
  "search.button": "Zoeken",
  "year.from": "van",
  "year.to": "tot",
  "sort.downloads": "Meest gedownload",
  "sort.date_added": "Recent toegevoegd",
  "sort.year_desc": "Nieuwste jaar",
  "sort.year_asc": "Oudste jaar",
  "sort.title_asc": "Titel A→Z",

  // ── Grid states ────────────────────────────────────────────────
  "state.loading": "laden…",
  "empty.library":
    "Je bibliotheek is leeg. Zoek muziek en klik op ⭐ om albums hier te bewaren.",
  "empty.search":
    "Geen resultaten. Probeer een andere zoekopdracht, soort, jaarperiode of tag.",
  "error.notracks": "Dit item bevat geen nummers die je kunt streamen.",

  // ── Cards ──────────────────────────────────────────────────────
  "card.play": "Afspelen",
  "card.nowplaying": "Speelt nu",
  "kind.vinyl_78": "Vinyl 78",
  "kind.vinyl_lp": "Vinyl-lp",
  "kind.netlabel": "Netlabel",
  "kind.live": "Live",
  "kind.radio": "Radio",
  "kind.audiobook": "Luisterboek",
  "kind.audio": "Audio",

  // ── Pager ──────────────────────────────────────────────────────
  "pager.prev": "vorige",
  "pager.next": "volgende",
  "pager.info": "pagina {page} van {pages}",
};

export default nl;
