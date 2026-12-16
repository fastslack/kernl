/** English copy for the /books page (source language). */
import type { Dict } from "$shared/i18n";

const en: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "hero.title": "Books",
  // {link} marks where the archive.org link is rendered.
  "hero.sub":
    "Browse and read public-domain books from {link}. Search by title, author, or subject. Click any cover to read in-browser.",
  "stat.results": "results",
  "stat.saved": "saved",

  // ── Mode tabs ──────────────────────────────────────────────────
  "mode.search": "Search",
  "mode.watchlist": "My Watchlist",

  // ── Search controls ────────────────────────────────────────────
  "search.placeholder": "Search books, authors, subjects…",
  "search.button": "Search",
  "filter.language.all": "All languages",
  "sort.downloads": "Most downloaded",
  "sort.date_added": "Recently added",
  "sort.year_desc": "Newest year",
  "sort.year_asc": "Oldest year",

  // ── Grid states ────────────────────────────────────────────────
  "state.loading": "loading…",
  "empty.watchlist":
    "Your watchlist is empty. Search for books and click ⭐ to save them here.",
  "empty.search": "No results. Try a different search.",

  // ── Cards ──────────────────────────────────────────────────────
  "card.read": "Read",

  // ── Pager ──────────────────────────────────────────────────────
  "pager.prev": "prev",
  "pager.next": "next",
  "pager.info": "page {page} of {pages}",

  // ── Reader modal ───────────────────────────────────────────────
  "reader.loading": "loading…",
  "reader.loading.meta": "loading metadata…",
  "reader.close": "close",
  "reader.nopreview": "Browser preview not available for {format}.",
  "reader.download": "Download {format}",
  "reader.nofile": "no readable file in this item.",
};

export default en;
