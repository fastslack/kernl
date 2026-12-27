import type { Dict } from "$shared/i18n";

const es: Dict = {
  "header.sub": "Publicá texto, imágenes y video desde tu perfil",

  "warn.reconnect": "Hacé clic en <em>Reconectar</em> y volvé a aprobar en LinkedIn.",

  "expiry.unknown": "vencimiento desconocido — reconectá para seguirlo",
  "expiry.expired": "el token venció — no se publica nada hasta que reconectes",
  "expiry.today": "el token vence hoy",
  "expiry.days.one": "el token vence en {n} día",
  "expiry.days.other": "el token vence en {n} días",

  "connect.title": "Conectar LinkedIn",
  "connect.step1":
    "En <strong>linkedin.com/developers</strong> → <em>Create app</em> (LinkedIn pide una página de empresa para asociarla).",
  "connect.step2":
    "En la pestaña <strong>Products</strong> de la app, agregá <em>Sign In with LinkedIn using OpenID Connect</em> y <em>Share on LinkedIn</em>.",
  "connect.step3":
    "En la pestaña <strong>Auth</strong>, agregá la URL de redirección de abajo en <em>Authorized redirect URLs</em> y copiá acá el Client ID y el Primary Client Secret.",
  "connect.redirect": "URL de redirección",
  "connect.copy": "Copiar",
  "connect.copied": "Copiado",
  "connect.clientid": "Client ID",
  "connect.clientid.placeholder": "Pestaña Auth → Client ID",
  "connect.secret": "Primary Client Secret",
  "connect.secret.placeholder": "Pestaña Auth → Primary Client Secret",
  "connect.https":
    "LinkedIn pide URLs de redirección https; http solo funciona para localhost. Si este LifeKernl no es accesible en la URL de arriba, conectá igual y pegá la dirección en la que te deja LinkedIn.",
  "connect.saveapp": "Guardar app",
  "connect.saving": "Guardando…",
  "connect.consent":
    "LinkedIn muestra su página de consentimiento para tu app y te manda de vuelta acá. LifeKernl pide <code>openid</code>, <code>profile</code> y <code>w_member_social</code>: quién sos y publicar en tu nombre. No se publica nada sin tu aprobación en el outbox o en Promo Studio.",
  "connect.app": "App: {id}",
  "connect.oauth": "Conectar con LinkedIn",
  "connect.opening": "Abriendo…",
  "connect.noreturn": "LinkedIn no pudo mandarme de vuelta acá",
  "connect.paste":
    "Pegá la dirección completa en la que quedaste después de aprobar (tiene <code>?code=</code>). Sirve durante 30 minutos.",
  "connect.connect": "Conectar",
  "connect.token.summary": "Pegar un token de acceso en su lugar",
  "connect.token.hint":
    "Desde <strong>OAuth Token Tools</strong> en el portal de desarrolladores, con los scopes <code>openid</code>, <code>profile</code>, <code>w_member_social</code>.",
  "connect.token.label": "Token de acceso",
  "connect.token.placeholder": "OAuth Token Tools → Access token",
  "connect.token.days": "Vence en (días)",
  "connect.token.submit": "Conectar con este token",
  "connect.checking": "Verificando…",

  "action.cancel": "Cancelar",
  "action.reconnect": "Reconectar / agregar cuenta",
  "action.disconnect": "Desconectar",

  "accounts.title": "Cuentas",

  "posts.title": "Publicaciones recientes",
  "posts.empty": "Todavía no se publicó nada. Promo Studio manda videos acá cuando los aprobás.",
  "posts.empty.noaccount": "Conectá una cuenta para empezar a publicar.",
  "posts.open": "abrir ↗",
  "posts.promo": "promo",

  "kind.text": "texto",
  "kind.article": "artículo",
  "kind.image": "imagen",
  "kind.video": "video",

  "status.draft": "borrador",
  "status.scheduled": "programada",
  "status.published": "publicada",
  "status.failed": "fallida",

  "toast.connected": "LinkedIn conectado",
  "toast.notconnected": "LinkedIn no se conectó",
  "toast.appsaved": "App de LinkedIn guardada",
  "toast.nourl": "LinkedIn no devolvió una dirección a la que ir",
  "toast.connected.named": "Se conectó {name}",
  "toast.connected.account": "Se conectó la cuenta",

  "error.load": "no se pudo cargar",
  "error.saveapp": "no se pudo guardar la app",
  "error.start": "no se pudo iniciar la conexión",
  "error.connect": "no se pudo conectar",
  "error.disconnect": "no se pudo desconectar",

  "confirm.disconnect.title.named": "¿Desconectar {name}?",
  "confirm.disconnect.title.account": "¿Desconectar esta cuenta?",
  "confirm.disconnect.body":
    "Se borran su token y su historial de publicaciones acá. Las publicaciones que ya están en LinkedIn quedan ahí.",
  "confirm.disconnect.ok": "Desconectar",
};

export default es;
