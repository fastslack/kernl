import type { Dict } from "$shared/i18n";

const es: Dict = {
  "header.eyebrow": "Social · IRC",
  "header.title": "¿En qué canal estás?",

  "status.disconnected": "desconectado",
  "status.online": "en línea como {nick}",
  "status.neednick": "primero poné un nick",
  "status.connecting": "conectando a {url}…",
  "status.badurl": "URL inválida: {error}",
  "status.noresponse": "sin respuesta de /ws/irc — ¿está activa la extensión IRC y se recargó el kernel?",
  "status.registering": "registrando…",
  "status.connerror": "error de conexión — revisá la URL y que /ws/irc esté montado",

  "kpi.session": "sesión",
  "kpi.session.on": "en línea",
  "kpi.session.off": "fuera",
  "kpi.nets": "redes conectadas",
  "kpi.chans": "canales abiertos",
  "kpi.mirrored": "canales en redes",
  "kpi.lines": "líneas",

  "action.connect": "Conectar",
  "action.disconnect": "Desconectar",
  "action.save": "Guardar",
  "action.add": "Agregar",
  "action.cancel": "Cancelar",
  "action.remove": "Quitar",

  "conn.profiles.title": "Perfiles guardados (sin contraseñas)",
  "conn.profile.none": "— perfil —",
  "conn.account.placeholder": "cuenta SASL (opcional)",
  "conn.account.aria": "cuenta SASL",
  "conn.password.placeholder": "contraseña SASL",
  "conn.save.title": "Guardar como perfil; la contraseña nunca se guarda",
  "conn.profile.delete": "Borrar el perfil",

  "profile.ask.title": "Guardar conexión",
  "profile.ask.label": "Guardar esta conexión como:",
  "profile.ask.required": "El nombre es obligatorio",

  "nets.title": "Redes",
  "nets.add": "+ Red",
  "nets.hint.nonick": "Poné un nick arriba para manejar las redes a las que este kernel queda conectado por vos.",
  "nets.empty": "Todavía no hay redes. Sumá Libera, DALnet, QuakeNet o cualquier otro host.",
  "nets.required": "Hacen falta un nick, una red y un nick en esa red",
  "nets.form.network": "— red —",
  "nets.form.port": "puerto",
  "nets.form.nick": "nick en esa red",
  "nets.form.account": "cuenta (opcional)",
  "nets.form.password": "contraseña (opcional)",

  "state.idle": "inactiva",
  "state.connecting": "conectando",
  "state.registering": "registrando",
  "state.connected": "conectada",
  "state.reconnecting": "reconectando",
  "state.error": "error",

  "confirm.remove.title": "¿Quitar {name}?",
  "confirm.remove.body": "El historial queda, la conexión se va.",
  "confirm.remove.ok": "Quitar",

  "chans.title": "Canales",
  "chans.server": "servidor",

  "conv.server": "Servidor",
  "conv.lines.one": "{n} línea",
  "conv.lines.other": "{n} líneas",
  "conv.empty": "Nada todavía en este canal.",
  "conv.empty.offline": "Conectate para empezar: /join #canal, /msg nick texto, /list, /history #canal 50.",
  "conv.placeholder": "Mensaje — /join #canal, /msg nick texto, /list, /history #canal 50",

  "log.sasl.ok": "SASL OK",
  "log.sasl.failed": "Falló SASL: {reason}",
  "log.joined": "{nick} entró",
  "log.left": "{nick} salió",
  "log.quit": "{nick} se desconectó",
  "log.topic": "Tema: {topic}",
  "log.users": "Usuarios: {users}",
};

export default es;
