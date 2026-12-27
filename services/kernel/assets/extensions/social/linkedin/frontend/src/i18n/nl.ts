import type { Dict } from "$shared/i18n";

const nl: Dict = {
  "header.sub": "Plaats tekst, afbeeldingen en video vanaf je profiel",

  "warn.reconnect": "Klik op <em>Opnieuw verbinden</em> en keur het opnieuw goed op LinkedIn.",

  "expiry.unknown": "vervaldatum onbekend — verbind opnieuw om die te volgen",
  "expiry.expired": "token verlopen — er wordt niets geplaatst tot je opnieuw verbindt",
  "expiry.today": "token verloopt vandaag",
  "expiry.days.one": "token verloopt over {n} dag",
  "expiry.days.other": "token verloopt over {n} dagen",

  "connect.title": "LinkedIn verbinden",
  "connect.step1":
    "Op <strong>linkedin.com/developers</strong> → <em>Create app</em> (LinkedIn vraagt om een bedrijfspagina om de app aan te koppelen).",
  "connect.step2":
    "Voeg op het tabblad <strong>Products</strong> van de app <em>Sign In with LinkedIn using OpenID Connect</em> en <em>Share on LinkedIn</em> toe.",
  "connect.step3":
    "Voeg op het tabblad <strong>Auth</strong> de redirect-URL hieronder toe onder <em>Authorized redirect URLs</em> en kopieer de Client ID en het Primary Client Secret hierheen.",
  "connect.redirect": "Redirect-URL",
  "connect.copy": "Kopiëren",
  "connect.copied": "Gekopieerd",
  "connect.clientid": "Client ID",
  "connect.clientid.placeholder": "Tabblad Auth → Client ID",
  "connect.secret": "Primary Client Secret",
  "connect.secret.placeholder": "Tabblad Auth → Primary Client Secret",
  "connect.https":
    "LinkedIn wil https-redirect-URL's; http werkt alleen voor localhost. Is deze LifeKernl niet bereikbaar op de URL hierboven, verbind dan toch en plak het adres waar LinkedIn je achterlaat.",
  "connect.saveapp": "App opslaan",
  "connect.saving": "Opslaan…",
  "connect.consent":
    "LinkedIn toont de toestemmingspagina voor je app en stuurt je hierheen terug. LifeKernl vraagt om <code>openid</code>, <code>profile</code> en <code>w_member_social</code>: wie je bent en plaatsen namens jou. Er wordt niets geplaatst zonder jouw goedkeuring in de outbox of Promo Studio.",
  "connect.app": "App: {id}",
  "connect.oauth": "Verbinden met LinkedIn",
  "connect.opening": "Openen…",
  "connect.noreturn": "LinkedIn kon me niet hierheen terugsturen",
  "connect.paste":
    "Plak het volledige adres waar je na het goedkeuren uitkwam (er staat <code>?code=</code> in). Het werkt 30 minuten.",
  "connect.connect": "Verbinden",
  "connect.token.summary": "In plaats daarvan een toegangstoken plakken",
  "connect.token.hint":
    "Uit <strong>OAuth Token Tools</strong> in het ontwikkelaarsportaal, met de scopes <code>openid</code>, <code>profile</code>, <code>w_member_social</code>.",
  "connect.token.label": "Toegangstoken",
  "connect.token.placeholder": "OAuth Token Tools → Access token",
  "connect.token.days": "Verloopt over (dagen)",
  "connect.token.submit": "Verbinden met dit token",
  "connect.checking": "Controleren…",

  "action.cancel": "Annuleren",
  "action.reconnect": "Opnieuw verbinden / account toevoegen",
  "action.disconnect": "Verbinding verbreken",

  "accounts.title": "Accounts",

  "posts.title": "Recente posts",
  "posts.empty": "Nog niets geplaatst. Promo Studio stuurt video's hierheen zodra je ze goedkeurt.",
  "posts.empty.noaccount": "Verbind een account om te beginnen met plaatsen.",
  "posts.open": "openen ↗",
  "posts.promo": "promo",

  "kind.text": "tekst",
  "kind.article": "artikel",
  "kind.image": "afbeelding",
  "kind.video": "video",

  "status.draft": "concept",
  "status.scheduled": "gepland",
  "status.published": "geplaatst",
  "status.failed": "mislukt",

  "toast.connected": "LinkedIn verbonden",
  "toast.notconnected": "LinkedIn is niet verbonden",
  "toast.appsaved": "LinkedIn-app opgeslagen",
  "toast.nourl": "LinkedIn gaf geen adres om naartoe te gaan",
  "toast.connected.named": "{name} verbonden",
  "toast.connected.account": "Account verbonden",

  "error.load": "laden mislukt",
  "error.saveapp": "app opslaan mislukt",
  "error.start": "verbinding starten mislukt",
  "error.connect": "verbinden mislukt",
  "error.disconnect": "verbinding verbreken mislukt",

  "confirm.disconnect.title.named": "Verbinding met {name} verbreken?",
  "confirm.disconnect.title.account": "Verbinding met dit account verbreken?",
  "confirm.disconnect.body":
    "Het token en de postgeschiedenis hier worden verwijderd. Posts die al op LinkedIn staan, blijven daar.",
  "confirm.disconnect.ok": "Verbinding verbreken",
};

export default nl;
