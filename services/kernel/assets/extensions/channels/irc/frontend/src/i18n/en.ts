import type { Dict } from "$shared/i18n";

const en: Dict = {
  "header.eyebrow": "Social · IRC",
  "header.title": "Which channel are you in?",

  "status.disconnected": "disconnected",
  "status.online": "online as {nick}",
  "status.neednick": "set a nick first",
  "status.connecting": "connecting to {url}…",
  "status.badurl": "Invalid URL: {error}",
  "status.noresponse": "no response from /ws/irc — is the IRC extension active and was the kernel reloaded?",
  "status.registering": "registering…",
  "status.connerror": "connection error — check the URL and that /ws/irc is mounted",

  "kpi.session": "session",
  "kpi.session.on": "online",
  "kpi.session.off": "offline",
  "kpi.nets": "networks connected",
  "kpi.chans": "open channels",
  "kpi.mirrored": "channels on networks",
  "kpi.lines": "lines",

  "action.connect": "Connect",
  "action.disconnect": "Disconnect",
  "action.save": "Save",
  "action.add": "Add",
  "action.cancel": "Cancel",
  "action.remove": "Remove",

  "conn.profiles.title": "Saved profiles (no passwords)",
  "conn.profile.none": "— profile —",
  "conn.account.placeholder": "SASL account (optional)",
  "conn.account.aria": "SASL account",
  "conn.password.placeholder": "SASL password",
  "conn.save.title": "Save as a profile; the password is never stored",
  "conn.profile.delete": "Delete the profile",

  "profile.ask.title": "Save connection",
  "profile.ask.label": "Save this connection as:",
  "profile.ask.required": "Name required",

  "nets.title": "Networks",
  "nets.add": "+ Network",
  "nets.hint.nonick": "Set a nick above to manage the networks this kernel stays connected to for you.",
  "nets.empty": "No networks yet. Add Libera, DALnet, QuakeNet or any other host.",
  "nets.required": "A nick, a network and a nick on that network are required",
  "nets.form.network": "— network —",
  "nets.form.port": "port",
  "nets.form.nick": "nick on that network",
  "nets.form.account": "account (optional)",
  "nets.form.password": "password (optional)",

  "state.idle": "idle",
  "state.connecting": "connecting",
  "state.registering": "registering",
  "state.connected": "connected",
  "state.reconnecting": "reconnecting",
  "state.error": "error",

  "confirm.remove.title": "Remove {name}?",
  "confirm.remove.body": "Its scrollback stays, the connection goes.",
  "confirm.remove.ok": "Remove",

  "chans.title": "Channels",
  "chans.server": "server",

  "conv.server": "Server",
  "conv.lines.one": "{n} line",
  "conv.lines.other": "{n} lines",
  "conv.empty": "Nothing in this channel yet.",
  "conv.empty.offline": "Connect to get started: /join #channel, /msg nick text, /list, /history #channel 50.",
  "conv.placeholder": "Message — /join #channel, /msg nick text, /list, /history #channel 50",

  "log.sasl.ok": "SASL OK",
  "log.sasl.failed": "SASL failed: {reason}",
  "log.joined": "{nick} joined",
  "log.left": "{nick} left",
  "log.quit": "{nick} quit",
  "log.topic": "Topic: {topic}",
  "log.users": "Users: {users}",
};

export default en;
