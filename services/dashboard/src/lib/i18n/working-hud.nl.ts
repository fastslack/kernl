import type { WorkingHudKey } from "./working-hud.en.js";

// Exactly the keys of working-hud.en.ts: a missing or extra key is a compile error.
const nl: Record<WorkingHudKey, string> = {
  "working.title": "Aan het werk",
  "working.office": "Kantoor",
  "working.model": "Model",
  "working.running": "Draait",
  "working.work": "Werk",
  "working.tools": "{n} tools",
  "working.tokens": "{n} tok",
  "working.ago": "{t} geleden",
  "working.open": "Agent openen",
  "working.step.tool_call": "roept tool aan",
  "working.step.tool_result": "toolresultaat",
  "working.step.thought": "denkt na",
  "working.step.final": "rondt af",
  "working.step.error": "fout",
  "working.step.rate_limit_wait": "gebruikslimiet",
  "working.step.run_started": "run gestart",
  "working.step.run_completed": "run voltooid",
  "working.step.claude_account": "Claude-account",
  "working.step.learning_recalled": "lessen opgehaald",
  "working.step.auto_eval_started": "zelfbeoordeling",
};

export default nl;
