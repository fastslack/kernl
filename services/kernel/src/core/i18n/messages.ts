/**
 * i18n backend — diccionario de mensajes recurrentes del sistema
 * (errores, títulos de notificación, estados, etc.).
 *
 * Uso:
 *   import { tr } from "../../core/i18n/messages.js";
 *   tr("errors.agents.name_required", {}, config.language);
 *
 * Claves nuevas: agregalas a TODOS los diccionarios (`es`, `en`, `nl`). If a
 * key is missing in the requested language, the helper falls back to English,
 * then Spanish; if it's missing everywhere
 * devuelve la clave cruda (ayuda a detectar huecos en desarrollo).
 */

import type { KernelLanguage } from "../config.js";
import { KERNEL_LANGUAGES } from "../../sdk/lang.js";

type Messages = Record<string, string>;

const ES: Messages = {
  // ── Errores genéricos ─────────────────────────────────────────────────
  "errors.not_found": "No encontrado",
  "errors.unauthorized": "No autorizado",
  "errors.invalid_input": "Entrada inválida",
  "errors.db_unavailable": "Base de datos no disponible",
  "errors.llm_provider_missing": "No hay proveedor LLM disponible",

  // ── Errores de agentes ────────────────────────────────────────────────
  "errors.agents.name_required": "El nombre es requerido",
  "errors.agents.not_found": "Agente no encontrado",
  "errors.agents.create_failed": "No se pudo crear el agente",
  "errors.agents.update_failed": "No se pudo actualizar el agente",
  "errors.agents.delete_failed": "No se pudo eliminar el agente",

  // ── Títulos de notificación ───────────────────────────────────────────
  "notify.tasks.overdue": "Tareas vencidas",
  "notify.billing.alert": "Alerta de facturación",
  "notify.vehicle.maintenance": "Mantenimiento vehicular",
  "notify.security.critical": "Alerta crítica de seguridad",
  "notify.agents.run_failed": "Ejecución de agente fallida",
  "notify.agents.run_completed": "Ejecución de agente completada",

  // ── Estados ────────────────────────────────────────────────────────────
  "status.pending": "pendiente",
  "status.running": "ejecutando",
  "status.completed": "completado",
  "status.failed": "fallido",
  "status.cancelled": "cancelado",
};

const EN: Messages = {
  "errors.not_found": "Not found",
  "errors.unauthorized": "Unauthorized",
  "errors.invalid_input": "Invalid input",
  "errors.db_unavailable": "Database not available",
  "errors.llm_provider_missing": "No LLM provider available",

  "errors.agents.name_required": "Name is required",
  "errors.agents.not_found": "Agent not found",
  "errors.agents.create_failed": "Failed to create agent",
  "errors.agents.update_failed": "Failed to update agent",
  "errors.agents.delete_failed": "Failed to delete agent",

  "notify.tasks.overdue": "Overdue tasks",
  "notify.billing.alert": "Billing alert",
  "notify.vehicle.maintenance": "Vehicle maintenance",
  "notify.security.critical": "Critical security alert",
  "notify.agents.run_failed": "Agent run failed",
  "notify.agents.run_completed": "Agent run completed",

  "status.pending": "pending",
  "status.running": "running",
  "status.completed": "completed",
  "status.failed": "failed",
  "status.cancelled": "cancelled",
};

const NL: Messages = {
  "errors.not_found": "Niet gevonden",
  "errors.unauthorized": "Niet geautoriseerd",
  "errors.invalid_input": "Ongeldige invoer",
  "errors.db_unavailable": "Database niet beschikbaar",
  "errors.llm_provider_missing": "Geen LLM-provider beschikbaar",

  "errors.agents.name_required": "Naam is verplicht",
  "errors.agents.not_found": "Agent niet gevonden",
  "errors.agents.create_failed": "Agent aanmaken mislukt",
  "errors.agents.update_failed": "Agent bijwerken mislukt",
  "errors.agents.delete_failed": "Agent verwijderen mislukt",

  "notify.tasks.overdue": "Verlopen taken",
  "notify.billing.alert": "Factureringsmelding",
  "notify.vehicle.maintenance": "Voertuigonderhoud",
  "notify.security.critical": "Kritieke beveiligingsmelding",
  "notify.agents.run_failed": "Run van agent mislukt",
  "notify.agents.run_completed": "Run van agent voltooid",

  "status.pending": "in afwachting",
  "status.running": "wordt uitgevoerd",
  "status.completed": "voltooid",
  "status.failed": "mislukt",
  "status.cancelled": "geannuleerd",
};

const DICTIONARIES: Record<KernelLanguage, Messages> = { es: ES, en: EN, nl: NL };

/**
 * Test-only — snapshot of each language's keys. Used from the demo / lint
 * to guarantee parity across languages and catch drift when someone
 * agrega una clave en un solo dict.
 */
export function _listKeysForTests(): Record<KernelLanguage, string[]> {
  const out = {} as Record<KernelLanguage, string[]>;
  for (const lang of KERNEL_LANGUAGES) out[lang] = Object.keys(DICTIONARIES[lang]).sort();
  return out;
}

/**
 * Translate a key into the requested language. Interpolates `{var}` when params are given.
 * Fallback order: requested language → English → Spanish → raw key.
 */
export function tr(
  key: string,
  params: Record<string, string | number> = {},
  lang: KernelLanguage = "es",
): string {
  let text = DICTIONARIES[lang]?.[key] ?? DICTIONARIES.en[key] ?? DICTIONARIES.es[key] ?? key;
  for (const [k, v] of Object.entries(params)) {
    text = text.replace(`{${k}}`, String(v));
  }
  return text;
}
