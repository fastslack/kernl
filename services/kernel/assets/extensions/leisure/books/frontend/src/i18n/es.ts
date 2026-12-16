/** Rioplatense Spanish copy for the /books page. */
import type { Dict } from "$shared/i18n";

const es: Dict = {
  // ── Header ─────────────────────────────────────────────────────
  "hero.title": "Libros",
  // {link} marks where the archive.org link is rendered.
  "hero.sub":
    "Explorá y leé libros de dominio público de {link}. Buscá por título, autor o tema. Hacé clic en una tapa para leer en el navegador.",
  "stat.results": "resultados",
  "stat.saved": "guardados",

  // ── Mode tabs ──────────────────────────────────────────────────
  "mode.search": "Buscar",
  "mode.watchlist": "Mi lista",

  // ── Search controls ────────────────────────────────────────────
  "search.placeholder": "Buscá libros, autores, temas…",
  "search.button": "Buscar",
  "filter.language.all": "Todos los idiomas",
  "sort.downloads": "Más descargados",
  "sort.date_added": "Agregados recientemente",
  "sort.year_desc": "Año más reciente",
  "sort.year_asc": "Año más antiguo",

  // ── Grid states ────────────────────────────────────────────────
  "state.loading": "cargando…",
  "empty.watchlist":
    "Tu lista está vacía. Buscá libros y hacé clic en ⭐ para guardarlos acá.",
  "empty.search": "Sin resultados. Probá con otra búsqueda.",

  // ── Cards ──────────────────────────────────────────────────────
  "card.read": "Leer",

  // ── Pager ──────────────────────────────────────────────────────
  "pager.prev": "anterior",
  "pager.next": "siguiente",
  "pager.info": "página {page} de {pages}",

  // ── Reader modal ───────────────────────────────────────────────
  "reader.loading": "cargando…",
  "reader.loading.meta": "cargando metadatos…",
  "reader.close": "cerrar",
  "reader.nopreview": "No hay vista previa en el navegador para {format}.",
  "reader.download": "Descargar {format}",
  "reader.nofile": "este ítem no tiene ningún archivo legible.",
};

export default es;
