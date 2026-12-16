import type { Dict } from "$shared/i18n";

const es: Dict = {
  "header.title": "Comms",
  "header.sub": "Comunicaciones multicanal",
  "action.compose": "+ Redactar",
  "loading.comms": "Cargando comunicaciones...",

  "kpi.drafts": "Borradores",
  "kpi.sent30": "Enviados (30d)",
  "kpi.archived": "Archivados",
  "kpi.failed": "Fallidos",
  "kpi.status": "Estado",
  "kpi.contact": "Contacto",
  "kpi.task": "Tarea",

  "tab.drafts": "Borradores",
  "tab.sent": "Enviados",
  "tab.search": "Buscar",
  "tab.accounts": "Cuentas",

  "empty.drafts": "No hay borradores",
  "empty.sent": "No hay mensajes enviados",
  "empty.search": "Buscá en tu bandeja de Gmail",
  "empty.accounts": "No hay cuentas configuradas",

  "common.nosubject": "(sin asunto)",
  "common.norecipient": "Sin destinatario",
  "common.to": "Para: {to}",
  "common.from": "De: {from}",
  "common.unknown": "desconocido",
  "common.cancel": "Cancelar",
  "common.error": "Error: {message}",

  "search.placeholder": "Buscar en la bandeja de Gmail...",
  "search.button": "Buscar",

  "account.connected": "conectada",
  "account.disconnected": "sin conectar",

  "status.draft": "borrador",
  "status.ready": "listo",
  "status.sending": "enviando",
  "status.sent": "enviado",
  "status.failed": "fallido",
  "status.archived": "archivado",
  "status.pending": "pendiente",

  "direction.inbound": "entrante",
  "direction.outbound": "saliente",

  "channel.email": "email",

  "nav.backcomms": "← Volver a Comms",
  "nav.back": "← Volver",

  "field.channel": "Canal",
  "field.to": "Para",
  "field.cc": "CC",
  "field.bcc": "CCO",
  "field.subject": "Asunto",
  "field.body": "Mensaje",

  "compose.title": "Redactar",
  "compose.sub": "Nueva comunicación",
  "compose.body.placeholder": "Escribí tu mensaje...",
  "compose.error.body": "El mensaje es obligatorio",
  "compose.creating": "Creando...",
  "compose.save": "Guardar como borrador",

  "edit.title": "Editar borrador",
  "edit.loading": "Cargando borrador...",
  "edit.tab.edit": "Editar",
  "edit.tab.preview": "Vista previa",
  "edit.viewthread": "Ver hilo →",
  "edit.save": "Guardar borrador",
  "edit.markready": "Marcar como listo",
  "edit.backtodraft": "Volver a borrador",
  "edit.send": "Enviar",
  "edit.saving": "Guardando...",
  "edit.saved": "Guardado",
  "edit.updating": "Actualizando...",
  "edit.updated": "Pasó a {status}",
  "edit.sending": "Enviando...",
  "edit.sent": "¡Enviado!",
  "edit.attachments": "Adjuntos ({n})",
  "edit.timestamps": "Creado: {created} · Actualizado: {updated}",

  "thread.title": "Hilo",
  "thread.count.one": "{n} mensaje",
  "thread.count.other": "{n} mensajes",
  "thread.loading": "Cargando hilo...",
  "thread.notfound": "No se encontró el hilo",

  "campaign.title": "Campaña",
  "campaign.loading": "Cargando campaña...",
  "campaign.notfound": "No encontrado",
  "campaign.kpi.total": "Total",
  "campaign.kpi.sent": "Enviados",
  "campaign.kpi.failed": "Fallidos",
  "campaign.kpi.pending": "Pendientes",
  "campaign.empty": "La campaña no tiene destinatarios",
};

export default es;
