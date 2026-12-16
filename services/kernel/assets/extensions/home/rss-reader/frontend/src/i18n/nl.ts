import type { Dict } from "$shared/i18n";

const nl: Dict = {
  // Sidebar
  "sidebar.showall": "Alles tonen",
  "cat.uncategorized": "Zonder categorie",
  "cat.drag.folder": "Sleep om de map te verplaatsen",
  "cat.drag": "Sleep om te verplaatsen",
  "cat.subfolders.one": "{n} submap",
  "cat.subfolders.other": "{n} submappen",
  "cat.save": "Opslaan",
  "cat.cancel": "Annuleren",
  "cat.rename": "Naam wijzigen",
  "cat.delete": "Map verwijderen",
  "cat.create": "Aanmaken",
  "cat.new": "+ Nieuwe map",
  "cat.new.placeholder": "Mapnaam…",
  "feed.move.title": "Verplaatsen naar map…",
  "feed.move.head": "Verplaatsen naar…",

  // Inbox list
  "filter.unread": "Ongelezen",
  "filter.today": "Vandaag",
  "filter.all": "Alles",
  "list.markall.short": "✓ Alles",
  "list.markall.title": "Alles wat zichtbaar is als gelezen markeren",
  "list.fetch.title": "Nieuwe artikelen ophalen (Cmd+R)",
  "list.loading": "Je inbox wordt samengesteld…",
  "list.refreshfeed": "Feed vernieuwen",
  "list.scope.feed": "feed",
  "list.scope.category": "categorie",
  "list.scope.all": "Alle bronnen",
  "empty.unread.title": "Inbox leeg",
  "empty.unread.sub": "Netjes gedaan.",
  "empty.starred.title": "Niets met een ster",
  "empty.starred.sub": "Geef artikelen een ster om ze hier later terug te vinden.",
  "empty.today.title": "Rustig vandaag",
  "empty.today.sub": "Nog geen nieuwe artikelen.",
  "empty.all.title": "Geen resultaten",
  "empty.all.sub": "Probeer je filters aan te passen.",
  "empty.fetch": "Feeds nu ophalen",
  "item.untitled": "(zonder titel)",

  // Article
  "article.close": "Sluiten (Esc)",
  "article.star": "Ster geven",
  "article.unstar": "Ster verwijderen",
  "article.markread": "Als gelezen markeren",
  "article.markunread": "Als ongelezen markeren",
  "article.open": "Origineel openen",
  "article.by": "Door {author}",
  "article.continue": "Verder lezen op {feed}",

  // Relative time
  "time.seconds": "{n} s",
  "time.minutes": "{n} min",
  "time.hours": "{n} u",
  "time.days": "{n} d",

  // Dialogs
  "confirm.markall.title": "Alle zichtbare artikelen als gelezen markeren?",
  "confirm.markall.body": "Elk artikel in de huidige weergave wordt als gelezen gemarkeerd.",
  "confirm.markall.ok": "Als gelezen markeren",
  "confirm.delete.title": "Map \"{name}\" verwijderen?",
  "confirm.delete.body.one": "De {n} feed in deze map gaat naar Zonder categorie.",
  "confirm.delete.body.other": "De {n} feeds in deze map gaan naar Zonder categorie.",
  "confirm.delete.body.empty": "De map is leeg.",
  "confirm.delete.ok": "Verwijderen",

  // Toasts
  "toast.refresh.failed": "Vernieuwen mislukt: {error}",
  "toast.rename.failed": "Naam wijzigen mislukt: {error}",
  "toast.create.failed": "Aanmaken mislukt: {error}",
  "toast.delete.failed": "Verwijderen mislukt: {error}",
};

export default nl;
