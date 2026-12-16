/**
 * Copy for /health, in the three locales the page ships.
 *
 * Flat keys on purpose — `createI18n` does one map lookup, no path walking.
 * Same style as wellness-i18n.ts; the two pages keep separate dictionaries so
 * neither has to care about the other's keys.
 */
import type { Dict, Translate } from "$shared/i18n";

export const en: Dict = {
  // Header
  "title": "Health",
  "sub": "Vitals & tracking",
  "unavailable": "Health module not available. Use MCP tools to log metrics and medications.",

  // KPIs
  "kpi.meds": "Active Meds",
  "kpi.meds.sub": "medications",
  "kpi.appointments": "Appointments",
  "kpi.appointments.sub": "upcoming",
  "kpi.metrics": "Metrics (30d)",
  "kpi.metrics.sub": "logged",
  "kpi.weight": "Weight",
  "kpi.weight.none": "no data",

  // Panels
  "panel.latest": "Latest Metrics",
  "panel.appointments": "Upcoming Appointments",
  "panel.medications": "Active Medications",
  "panel.recent": "Recent Metrics Log",

  // Recent metrics table
  "col.date": "Date",
  "col.type": "Type",
  "col.value": "Value",

  // Metric types
  "mt.weight": "weight",
  "mt.blood_pressure": "blood pressure",
  "mt.heart_rate": "heart rate",
  "mt.temperature": "temperature",
  "mt.blood_sugar": "blood sugar",
  "mt.sleep_hours": "sleep hours",
  "mt.steps": "steps",
  "mt.oxygen": "oxygen",
  "mt.custom": "custom",

  // Medication frequency
  "freq.as_needed": "as needed",
  "freq.daily": "daily",
  "freq.twice_daily": "twice daily",
  "freq.weekly": "weekly",
  "freq.monthly": "monthly",
};

export const es: Dict = {
  // Header
  "title": "Salud",
  "sub": "Signos vitales y seguimiento",
  "unavailable": "El módulo de salud no está disponible. Usá las herramientas MCP para registrar mediciones y medicamentos.",

  // KPIs
  "kpi.meds": "Medicación activa",
  "kpi.meds.sub": "medicamentos",
  "kpi.appointments": "Turnos",
  "kpi.appointments.sub": "próximos",
  "kpi.metrics": "Mediciones (30 d)",
  "kpi.metrics.sub": "registradas",
  "kpi.weight": "Peso",
  "kpi.weight.none": "sin datos",

  // Panels
  "panel.latest": "Últimas mediciones",
  "panel.appointments": "Próximos turnos",
  "panel.medications": "Medicamentos activos",
  "panel.recent": "Registro de mediciones recientes",

  // Recent metrics table
  "col.date": "Fecha",
  "col.type": "Tipo",
  "col.value": "Valor",

  // Metric types
  "mt.weight": "peso",
  "mt.blood_pressure": "presión arterial",
  "mt.heart_rate": "frecuencia cardíaca",
  "mt.temperature": "temperatura",
  "mt.blood_sugar": "glucemia",
  "mt.sleep_hours": "horas de sueño",
  "mt.steps": "pasos",
  "mt.oxygen": "oxígeno",
  "mt.custom": "personalizada",

  // Medication frequency
  "freq.as_needed": "según necesidad",
  "freq.daily": "una vez al día",
  "freq.twice_daily": "dos veces al día",
  "freq.weekly": "una vez por semana",
  "freq.monthly": "una vez por mes",
};

export const nl: Dict = {
  // Header
  "title": "Gezondheid",
  "sub": "Vitale waarden en bijhouden",
  "unavailable": "De module Gezondheid is niet beschikbaar. Gebruik de MCP-tools om metingen en medicijnen vast te leggen.",

  // KPIs
  "kpi.meds": "Actieve medicatie",
  "kpi.meds.sub": "medicijnen",
  "kpi.appointments": "Afspraken",
  "kpi.appointments.sub": "gepland",
  "kpi.metrics": "Metingen (30 d)",
  "kpi.metrics.sub": "vastgelegd",
  "kpi.weight": "Gewicht",
  "kpi.weight.none": "geen gegevens",

  // Panels
  "panel.latest": "Laatste metingen",
  "panel.appointments": "Komende afspraken",
  "panel.medications": "Actieve medicijnen",
  "panel.recent": "Recente metingen",

  // Recent metrics table
  "col.date": "Datum",
  "col.type": "Type",
  "col.value": "Waarde",

  // Metric types
  "mt.weight": "gewicht",
  "mt.blood_pressure": "bloeddruk",
  "mt.heart_rate": "hartslag",
  "mt.temperature": "temperatuur",
  "mt.blood_sugar": "bloedsuiker",
  "mt.sleep_hours": "uren slaap",
  "mt.steps": "stappen",
  "mt.oxygen": "zuurstof",
  "mt.custom": "aangepast",

  // Medication frequency
  "freq.as_needed": "indien nodig",
  "freq.daily": "dagelijks",
  "freq.twice_daily": "twee keer per dag",
  "freq.weekly": "wekelijks",
  "freq.monthly": "maandelijks",
};

/**
 * Display label for a code coming from the API (metric type, frequency):
 * `t(prefix + code)` when the dictionary knows it, otherwise the code with its
 * underscores turned into spaces, so custom values still render.
 */
export function codeLabel(t: Translate, prefix: string, code: unknown): string {
  const raw = code == null ? "" : String(code);
  if (!raw) return "";
  const key = prefix + raw;
  const label = t(key);
  return label === key ? raw.replace(/_/g, " ") : label;
}

/**
 * Format the `YYYY-MM-DD` head of an API date in the given BCP 47 locale.
 * Parsed as a local calendar day (no timezone shift). Returns null when the
 * value does not start with a date, so the caller keeps its own fallback.
 */
export function fmtDay(value: unknown, locale: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value == null ? "" : String(value));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime())) return null;
  try {
    return d.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return null;
  }
}
