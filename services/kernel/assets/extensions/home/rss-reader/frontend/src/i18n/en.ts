import type { Dict } from "$shared/i18n";

const en: Dict = {
  // Sidebar
  "sidebar.showall": "Show all",
  "cat.uncategorized": "Uncategorized",
  "cat.drag.folder": "Drag to reorder folder",
  "cat.drag": "Drag to reorder",
  "cat.subfolders.one": "{n} sub-folder",
  "cat.subfolders.other": "{n} sub-folders",
  "cat.save": "Save",
  "cat.cancel": "Cancel",
  "cat.rename": "Rename",
  "cat.delete": "Delete folder",
  "cat.create": "Create",
  "cat.new": "+ New folder",
  "cat.new.placeholder": "Folder name…",
  "feed.move.title": "Move to folder…",
  "feed.move.head": "Move to…",

  // Inbox list
  "filter.unread": "Unread",
  "filter.today": "Today",
  "filter.all": "All",
  "list.markall.short": "✓ All",
  "list.markall.title": "Mark all visible as read",
  "list.fetch.title": "Fetch new items (Cmd+R)",
  "list.loading": "Composing your inbox…",
  "list.refreshfeed": "Refresh feed",
  "list.scope.feed": "feed",
  "list.scope.category": "category",
  "list.scope.all": "All sources",
  "empty.unread.title": "Inbox zero",
  "empty.unread.sub": "Nicely done.",
  "empty.starred.title": "Nothing starred",
  "empty.starred.sub": "Star items to find them here later.",
  "empty.today.title": "Quiet today",
  "empty.today.sub": "No new pieces yet.",
  "empty.all.title": "No matches",
  "empty.all.sub": "Try adjusting your filters.",
  "empty.fetch": "Fetch feeds now",
  "item.untitled": "(untitled)",

  // Article
  "article.close": "Close (Esc)",
  "article.star": "Star",
  "article.unstar": "Unstar",
  "article.markread": "Mark read",
  "article.markunread": "Mark unread",
  "article.open": "Open original",
  "article.by": "By {author}",
  "article.continue": "Continue reading on {feed}",

  // Relative time
  "time.seconds": "{n}s",
  "time.minutes": "{n}m",
  "time.hours": "{n}h",
  "time.days": "{n}d",

  // Dialogs
  "confirm.markall.title": "Mark all visible items as read?",
  "confirm.markall.body": "Every item in the current view will be marked as read.",
  "confirm.markall.ok": "Mark as read",
  "confirm.delete.title": "Delete folder \"{name}\"?",
  "confirm.delete.body.one": "The {n} feed inside will move to Uncategorized.",
  "confirm.delete.body.other": "The {n} feeds inside will move to Uncategorized.",
  "confirm.delete.body.empty": "The folder is empty.",
  "confirm.delete.ok": "Delete",

  // Toasts
  "toast.refresh.failed": "Refresh failed: {error}",
  "toast.rename.failed": "Rename failed: {error}",
  "toast.create.failed": "Create failed: {error}",
  "toast.delete.failed": "Delete failed: {error}",
};

export default en;
