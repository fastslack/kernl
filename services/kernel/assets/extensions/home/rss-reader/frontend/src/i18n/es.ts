import type { Dict } from "$shared/i18n";

const es: Dict = {
  // Sidebar
  "sidebar.showall": "Ver todo",
  "cat.uncategorized": "Sin categoría",
  "cat.drag.folder": "Arrastrá para reordenar la carpeta",
  "cat.drag": "Arrastrá para reordenar",
  "cat.subfolders.one": "{n} subcarpeta",
  "cat.subfolders.other": "{n} subcarpetas",
  "cat.save": "Guardar",
  "cat.cancel": "Cancelar",
  "cat.rename": "Renombrar",
  "cat.delete": "Eliminar carpeta",
  "cat.create": "Crear",
  "cat.new": "+ Nueva carpeta",
  "cat.new.placeholder": "Nombre de la carpeta…",
  "feed.move.title": "Mover a una carpeta…",
  "feed.move.head": "Mover a…",

  // Inbox list
  "filter.unread": "Sin leer",
  "filter.today": "Hoy",
  "filter.all": "Todo",
  "list.markall.short": "✓ Todo",
  "list.markall.title": "Marcar todo lo visible como leído",
  "list.fetch.title": "Buscar artículos nuevos (Cmd+R)",
  "list.loading": "Armando tu bandeja…",
  "list.refreshfeed": "Actualizar feed",
  "list.scope.feed": "feed",
  "list.scope.category": "categoría",
  "list.scope.all": "Todas las fuentes",
  "empty.unread.title": "Bandeja en cero",
  "empty.unread.sub": "Bien hecho.",
  "empty.starred.title": "Nada destacado",
  "empty.starred.sub": "Destacá artículos para encontrarlos acá después.",
  "empty.today.title": "Día tranquilo",
  "empty.today.sub": "Todavía no hay nada nuevo.",
  "empty.all.title": "Sin resultados",
  "empty.all.sub": "Probá ajustando los filtros.",
  "empty.fetch": "Buscar feeds ahora",
  "item.untitled": "(sin título)",

  // Article
  "article.close": "Cerrar (Esc)",
  "article.star": "Destacar",
  "article.unstar": "Quitar destacado",
  "article.markread": "Marcar como leído",
  "article.markunread": "Marcar como no leído",
  "article.open": "Abrir original",
  "article.by": "Por {author}",
  "article.continue": "Seguir leyendo en {feed}",

  // Relative time
  "time.seconds": "{n} s",
  "time.minutes": "{n} min",
  "time.hours": "{n} h",
  "time.days": "{n} d",

  // Dialogs
  "confirm.markall.title": "¿Marcar todos los artículos visibles como leídos?",
  "confirm.markall.body": "Todos los artículos de la vista actual se van a marcar como leídos.",
  "confirm.markall.ok": "Marcar como leídos",
  "confirm.delete.title": "¿Eliminar la carpeta \"{name}\"?",
  "confirm.delete.body.one": "El feed que tiene adentro ({n}) pasa a Sin categoría.",
  "confirm.delete.body.other": "Los {n} feeds que tiene adentro pasan a Sin categoría.",
  "confirm.delete.body.empty": "La carpeta está vacía.",
  "confirm.delete.ok": "Eliminar",

  // Toasts
  "toast.refresh.failed": "No se pudo actualizar: {error}",
  "toast.rename.failed": "No se pudo renombrar: {error}",
  "toast.create.failed": "No se pudo crear: {error}",
  "toast.delete.failed": "No se pudo eliminar: {error}",
};

export default es;
