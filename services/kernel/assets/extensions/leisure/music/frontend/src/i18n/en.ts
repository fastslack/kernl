/** English copy for the /music page (source language). */
import type { Dict } from "$shared/i18n";

const en: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "hero.title": "Music",
  // {link} marks where the archive.org link is rendered.
  "hero.sub":
    "Browse vinyls, netlabels, live shows and radio archives from {link}. Click any cover to stream — the player keeps going as you roam the kernel.",
  "stat.results": "results",
  "stat.library": "in library",

  // ── Mode tabs ──────────────────────────────────────────────────
  "mode.search": "Search",
  "mode.library": "My Library",

  // ── Creator filter ─────────────────────────────────────────────
  "creator.filtering": "Filtering by uploader",
  "creator.clear": "clear",
  "creator.clear.hint": "Clear filter",
  "creator.uploads.hint": "See all uploads by {creator}",

  // ── Tags ───────────────────────────────────────────────────────
  "tags.label": "Tags",
  "tags.clear": "clear",
  "tags.match.hint": "Toggle AND/OR",
  "tags.match.all": "AND",
  "tags.match.any": "OR",
  "tags.search.placeholder": "Search tags (e.g. blues, opera, jazz, cumbia)…",
  "tags.search.busy": "searching…",

  // ── Search controls ────────────────────────────────────────────
  "search.placeholder": "Search albums, artists, labels…",
  "search.button": "Search",
  "year.from": "from",
  "year.to": "to",
  "sort.downloads": "Most downloaded",
  "sort.date_added": "Recently added",
  "sort.year_desc": "Newest year",
  "sort.year_asc": "Oldest year",
  "sort.title_asc": "Title A→Z",

  // ── Grid states ────────────────────────────────────────────────
  "state.loading": "loading…",
  "empty.library":
    "Your library is empty. Search for music and click ⭐ to save albums here.",
  "empty.search": "No results. Try a different search, kind, year range, or tag.",
  "error.notracks": "No streamable tracks in this item.",

  // ── Cards ──────────────────────────────────────────────────────
  "card.play": "Play",
  "card.nowplaying": "Now playing",
  "kind.vinyl_78": "Vinyl 78",
  "kind.vinyl_lp": "Vinyl LP",
  "kind.netlabel": "Netlabel",
  "kind.live": "Live",
  "kind.radio": "Radio",
  "kind.audiobook": "Audiobook",
  "kind.audio": "Audio",

  // ── Pager ──────────────────────────────────────────────────────
  "pager.prev": "prev",
  "pager.next": "next",
  "pager.info": "page {page} of {pages}",
};

export default en;
