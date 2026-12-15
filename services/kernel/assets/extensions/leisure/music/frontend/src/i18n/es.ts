/** Rioplatense Spanish copy for the /music page. */
import type { Dict } from "$shared/i18n";

const es: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "hero.title": "Música",
  // {link} marks where the archive.org link is rendered.
  "hero.sub":
    "Explorá vinilos, netlabels, recitales en vivo y archivos de radio de {link}. Hacé clic en una tapa para escuchar: el reproductor sigue sonando mientras recorrés el kernel.",
  "stat.results": "resultados",
  "stat.library": "en la biblioteca",

  // ── Mode tabs ──────────────────────────────────────────────────
  "mode.search": "Buscar",
  "mode.library": "Mi biblioteca",

  // ── Creator filter ─────────────────────────────────────────────
  "creator.filtering": "Filtrando por quien lo subió",
  "creator.clear": "quitar",
  "creator.clear.hint": "Quitar el filtro",
  "creator.uploads.hint": "Ver todo lo que subió {creator}",

  // ── Tags ───────────────────────────────────────────────────────
  "tags.label": "Etiquetas",
  "tags.clear": "quitar",
  "tags.match.hint": "Alternar entre Y y O",
  "tags.match.all": "Y",
  "tags.match.any": "O",
  "tags.search.placeholder": "Buscá etiquetas (p. ej. blues, ópera, jazz, cumbia)…",
  "tags.search.busy": "buscando…",

  // ── Search controls ────────────────────────────────────────────
  "search.placeholder": "Buscá discos, artistas, sellos…",
  "search.button": "Buscar",
  "year.from": "desde",
  "year.to": "hasta",
  "sort.downloads": "Más descargados",
  "sort.date_added": "Agregados recientemente",
  "sort.year_desc": "Año más reciente",
  "sort.year_asc": "Año más antiguo",
  "sort.title_asc": "Título A→Z",

  // ── Grid states ────────────────────────────────────────────────
  "state.loading": "cargando…",
  "empty.library":
    "Tu biblioteca está vacía. Buscá música y hacé clic en ⭐ para guardar discos acá.",
  "empty.search":
    "Sin resultados. Probá con otra búsqueda, otro tipo, otro rango de años u otra etiqueta.",
  "error.notracks": "Este ítem no tiene pistas que se puedan reproducir.",

  // ── Cards ──────────────────────────────────────────────────────
  "card.play": "Reproducir",
  "card.nowplaying": "Sonando",
  "kind.vinyl_78": "Vinilo 78",
  "kind.vinyl_lp": "Vinilo LP",
  "kind.netlabel": "Netlabel",
  "kind.live": "En vivo",
  "kind.radio": "Radio",
  "kind.audiobook": "Audiolibro",
  "kind.audio": "Audio",

  // ── Pager ──────────────────────────────────────────────────────
  "pager.prev": "anterior",
  "pager.next": "siguiente",
  "pager.info": "página {page} de {pages}",
};

export default es;
