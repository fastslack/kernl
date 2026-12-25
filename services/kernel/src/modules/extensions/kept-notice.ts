import type { KernelLanguage } from "../../core/config.js";
import type { KeptEdit } from "../agents/shipped-defaults.js";

/** Column → what the user calls it. The i18n columns read as the field they translate. */
const LABELS: Record<string, [en: string, es: string]> = {
  name: ["name", "nombre"],
  description: ["description", "descripción"],
  system_prompt: ["instructions", "instrucciones"],
  goal_template: ["goal", "objetivo"],
  allowed_tools: ["allowed tools", "herramientas permitidas"],
  denied_tools: ["denied tools", "herramientas prohibidas"],
  provider: ["model", "modelo"],
  model: ["model", "modelo"],
  model_chain: ["model", "modelo"],
  executor_type: ["model", "modelo"],
  max_iterations: ["limits", "límites"],
  max_tokens: ["limits", "límites"],
  max_errors: ["limits", "límites"],
  timeout_ms: ["limits", "límites"],
  variables: ["variables", "variables"],
  role: ["role", "rol"],
  rank_id: ["rank", "rango"],
  flow_id: ["office", "oficina"],
  schedules: ["schedules", "horarios"],
  color: ["color", "color"],
  condition: ["condition", "condición"],
};

export function keptFieldNames(fields: string[], language: KernelLanguage): string[] {
  return [...new Set(fields.map((f) => {
    const label = LABELS[f.replace(/_i18n$/, "")];
    return label ? label[language === "es" ? 1 : 0] : f;
  }))];
}

/** The notice after an update that brought something new where the user had their own value. */
export function keptNotice(extension: { name: string; version: string }, kept: KeptEdit[], language: KernelLanguage): { title: string; body: string } {
  const lines = kept.map((k) => `• ${k.name}: ${keptFieldNames(k.fields, language).join(", ")}`).join("\n");
  return language === "es"
    ? {
        title: `${extension.name} ${extension.version}: se conservaron tus cambios`,
        body: `Esta versión trae valores nuevos para ajustes que habías cambiado. Quedaron los tuyos:\n${lines}`,
      }
    : {
        title: `${extension.name} ${extension.version}: your changes were kept`,
        body: `This version brings new values for settings you had changed. Yours stay:\n${lines}`,
      };
}
