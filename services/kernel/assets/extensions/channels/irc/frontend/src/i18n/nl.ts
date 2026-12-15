import type { Dict } from "$shared/i18n";

const nl: Dict = {
  "header.eyebrow": "Sociaal · IRC",
  "header.title": "In welk kanaal zit je?",

  "status.disconnected": "niet verbonden",
  "status.online": "online als {nick}",
  "status.neednick": "vul eerst een nick in",
  "status.connecting": "verbinden met {url}…",
  "status.badurl": "Ongeldige URL: {error}",
  "status.noresponse": "geen antwoord van /ws/irc — is de IRC-extensie actief en is de kernel opnieuw geladen?",
  "status.registering": "registreren…",
  "status.connerror": "verbindingsfout — controleer de URL en of /ws/irc is gekoppeld",

  "kpi.session": "sessie",
  "kpi.session.on": "online",
  "kpi.session.off": "offline",
  "kpi.nets": "netwerken verbonden",
  "kpi.chans": "open kanalen",
  "kpi.mirrored": "kanalen op netwerken",
  "kpi.lines": "regels",

  "action.connect": "Verbinden",
  "action.disconnect": "Verbinding verbreken",
  "action.save": "Opslaan",
  "action.add": "Toevoegen",
  "action.cancel": "Annuleren",
  "action.remove": "Verwijderen",

  "conn.profiles.title": "Opgeslagen profielen (zonder wachtwoorden)",
  "conn.profile.none": "— profiel —",
  "conn.account.placeholder": "SASL-account (optioneel)",
  "conn.account.aria": "SASL-account",
  "conn.password.placeholder": "SASL-wachtwoord",
  "conn.save.title": "Opslaan als profiel; het wachtwoord wordt nooit opgeslagen",
  "conn.profile.delete": "Profiel verwijderen",

  "profile.ask.title": "Verbinding opslaan",
  "profile.ask.label": "Deze verbinding opslaan als:",
  "profile.ask.required": "Naam is verplicht",

  "nets.title": "Netwerken",
  "nets.add": "+ Netwerk",
  "nets.hint.nonick": "Vul hierboven een nick in om de netwerken te beheren waarmee deze kernel voor jou verbonden blijft.",
  "nets.empty": "Nog geen netwerken. Voeg Libera, DALnet, QuakeNet of een andere host toe.",
  "nets.required": "Een nick, een netwerk en een nick op dat netwerk zijn verplicht",
  "nets.form.network": "— netwerk —",
  "nets.form.port": "poort",
  "nets.form.nick": "nick op dat netwerk",
  "nets.form.account": "account (optioneel)",
  "nets.form.password": "wachtwoord (optioneel)",

  "state.idle": "inactief",
  "state.connecting": "verbinden",
  "state.registering": "registreren",
  "state.connected": "verbonden",
  "state.reconnecting": "opnieuw verbinden",
  "state.error": "fout",

  "confirm.remove.title": "{name} verwijderen?",
  "confirm.remove.body": "De geschiedenis blijft, de verbinding verdwijnt.",
  "confirm.remove.ok": "Verwijderen",

  "chans.title": "Kanalen",
  "chans.server": "server",

  "conv.server": "Server",
  "conv.lines.one": "{n} regel",
  "conv.lines.other": "{n} regels",
  "conv.empty": "Nog niets in dit kanaal.",
  "conv.empty.offline": "Verbind om te beginnen: /join #kanaal, /msg nick tekst, /list, /history #kanaal 50.",
  "conv.placeholder": "Bericht — /join #kanaal, /msg nick tekst, /list, /history #kanaal 50",

  "log.sasl.ok": "SASL OK",
  "log.sasl.failed": "SASL mislukt: {reason}",
  "log.joined": "{nick} is binnengekomen",
  "log.left": "{nick} is vertrokken",
  "log.quit": "{nick} heeft de verbinding verbroken",
  "log.topic": "Onderwerp: {topic}",
  "log.users": "Gebruikers: {users}",
};

export default nl;
