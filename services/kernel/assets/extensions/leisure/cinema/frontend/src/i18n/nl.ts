/**
 * Dutch copy for the /cinema page chrome.
 *
 * Netherlands Dutch, matching the rest of the dashboard: informal address
 * ("je", never "u"), sentence case, and no calques from the English —
 * "watchlist" is "mijn lijst", not "volglijst".
 *
 * Any key missing here falls back to en.ts rather than rendering the raw key.
 */
import type { Dict } from "$shared/i18n";

const nl: Dict = {
  // ── Band ① — identity + quick actions ──────────────────────────
  "header.catalogue": "{n} titels · lokale catalogus",
  "header.results": "{n} resultaten voor “{q}”",
  "header.watchlist": "jouw lijst · {n} bewaard",
  "header.loading": "catalogus laden…",
  "nav.aria": "Onderdelen van cinema",
  "nav.watchlist": "mijn lijst",
  "nav.watchlist.hint": "Titels die je met de sterknop hebt bewaard",
  "nav.embeddings": "embeddings",
  "nav.embeddings.hint": "Status van de semantische index — de embedder bekijken of starten",
  "nav.embeddings.running": "Bezig met indexeren",
  "nav.directories": "directories",
  "nav.directories.hint": "Gefedereerde community-directories via Nostr",
  "nav.back": "terug naar de catalogus",

  // ── Band ② — command bar ───────────────────────────────────────
  "search.placeholder": "Zoek een film, of beschrijf er een — “stomme films met vampiers”",
  "search.aria": "Zoeken in de catalogus",
  "search.enter.hint": "Druk op Enter om te zoeken. Typ #tag om op tag te filteren.",
  "search.clear": "Zoekopdracht wissen",
  "search.busy": "Zoeken…",
  "filters.toggle": "Filters",
  "filters.toggle.hint": "Jaar, taal, type, duur, sortering en inhoud",
  "filters.toggle.count": "{n} actieve filters",
  "filters.open": "Filters tonen",
  "filters.close": "Filters verbergen",

  // ── Filters panel ──────────────────────────────────────────────
  "filters.aria": "Catalogusfilters",
  "filters.year": "Jaar",
  "filters.year.from": "Van",
  "filters.year.to": "Tot",
  "filters.year.from.ph": "1888",
  "filters.year.to.ph": "2099",
  "filters.language": "Taal",
  "filters.language.any": "Elke taal",
  "filters.kind": "Type",
  "filters.kind.any": "Films en series",
  "filters.kind.film": "Alleen films",
  "filters.kind.series": "Alleen series",
  "filters.duration": "Minimale duur",
  "filters.duration.hint":
    "Echte duur, gelezen uit de bestanden van het item zelf — filtert clips, testbeelden en verkeerd gelabelde audio weg",
  "filters.duration.any": "Elke duur",
  "filters.duration.20": "20 min of langer",
  "filters.duration.40": "40 min of langer",
  "filters.duration.60": "60 min of langer (speelfilms)",
  "filters.sort": "Sorteren op",
  "filters.sort.hint": "“Beste” weegt de beoordeling naar het aantal mensen dat heeft gestemd",
  "filters.sort.best": "Best beoordeeld",
  "filters.sort.downloads": "Meest bekeken",
  "filters.sort.rating": "Hoogste beoordeling",
  "filters.sort.year_desc": "Nieuwste eerst",
  "filters.sort.year_asc": "Oudste eerst",
  "filters.sort.added_desc": "Onlangs toegevoegd",
  "filters.content": "Inhoud",
  "filters.reset": "Filters herstellen",

  "toggle.collapse": "Kopieën groeperen",
  "toggle.collapse.hint":
    "Voegt de verschillende uploads van één film samen tot één rij en telt weergaven en stemmen op",
  "toggle.playable": "Afspeelbaar",
  "toggle.playable.hint":
    "Alleen items in een formaat dat de speler kan openen — niet hetzelfde als een torrent hebben",
  "toggle.subs": "Met ondertitels",
  "toggle.subs.hint": "Alleen items die ondertitels meeleveren",
  "toggle.identified": "Geïdentificeerd",
  "toggle.identified.hint":
    "Alleen titels die aan een gecatalogiseerd werk zijn gekoppeld — laat industriële en educatieve films weg die Wikidata niet kent",

  // ── Active-filter row ──────────────────────────────────────────
  "active.label": "Getoond",
  "active.aria": "Actieve filters",
  "active.clear": "alles wissen",
  "active.remove": "Filter verwijderen: {x}",
  "active.query": "“{q}”",
  "active.year.between": "{a}–{b}",
  "active.year.from": "vanaf {a}",
  "active.year.to": "tot en met {b}",
  "active.kind.film": "alleen films",
  "active.kind.series": "alleen series",
  "active.duration": "{n} min of langer",
  "active.playable": "afspeelbaar",
  "active.subs": "met ondertitels",
  "active.identified": "geïdentificeerd",
  "active.ungrouped": "kopieën niet gegroepeerd",
  "active.rail": "lijst: {x}",
  "active.match.all": "alle tags",
  "active.match.any": "een van de tags",
  "active.match.hint": "Wisselen tussen alle tags en een van de tags",

  // ── Band ③ — discover ──────────────────────────────────────────
  "discover.label": "Ontdekken",
  "discover.aria": "Ontdekken en samengestelde lijsten",
  "discover.forYou": "voor jou",
  "discover.forYou.hint":
    "Rangschikt de catalogus tegen het zwaartepunt van je lijst, wat je hebt bekeken en je beoordelingen",
  "discover.rail.hint": "{blurb} — de catalogus bevat {held} van {members}",
  "discover.clear": "Lijstfilter wissen",
  "foryou.noProfile":
    "Bewaar of beoordeel een paar films en deze rij gaat werken — tot nu toe {n}, er zijn er minstens 3 nodig.",
  "foryou.noVectors":
    "De catalogus is nog niet geïndexeerd. Start de embedding-indexer en probeer het opnieuw.",
  "foryou.noDirection":
    "Je beoordelingen heffen elkaar op — er is nog geen duidelijke richting om in te zoeken.",

  // ── Band ④ — tags ──────────────────────────────────────────────
  "transcode.note": "{fmt} wordt live getranscodeerd — je kunt kijken, maar niet vooruitspoelen",
  "boot.connecting": "Verbinden met de bron",
  "boot.buffering": "Bufferen",
  "boot.transcoding": "Transcoderen voor je browser",
  "boot.buffered": "gebufferd",
  "boot.noSeek": "spoelen kan niet tijdens het transcoderen",
  "tags.label": "Tags",
  "tags.aria": "Filteren op tag",
  "tags.hint": "{n} films · klik om aan het filter toe te voegen",
  "tags.remove": "Tag verwijderen: {x}",
  "tags.all": "alle tags",
  "tags.all.hint": "De volledige, doorzoekbare taglijst uitvouwen",
  "tags.less": "minder",
  "tags.less.hint": "Terug naar de populairste tags",
  "tags.search.placeholder": "Zoek een tag…",
  "tags.search.empty": "Niets gevonden voor “{q}”",
  "tags.search.busy": "Zoeken…",
  "tags.scroll.more": "Meer tags",

  // ── Embeddings panel ───────────────────────────────────────────
  "embed.title": "Embeddings",
  "embed.indexed": "{done} / {total} geïndexeerd",
  "embed.noModel": "geen model",
  "embed.close": "Het embeddings-paneel sluiten",
  "cc.community": "Uit de community",
  "cc.community.search": "Gedeelde ondertitels zoeken op Nostr en archive.org",
  "cc.community.none": "Nog niemand heeft ondertitels voor deze film gedeeld.",
  "cc.community.noneTrusted": "Geen vertrouwde uitgever heeft ondertitels voor deze film gedeeld.",
  "cc.community.human": "Handgemaakt",
  "cc.community.trusted": "vertrouwd",
  "cc.community.have": "Heb je al",
  "cc.community.use": "Gebruiken",
  "cc.community.noSource": "Nergens te downloaden",
  "cc.community.trustedOnly": "Alleen vertrouwde uitgevers",
};

export default nl;
