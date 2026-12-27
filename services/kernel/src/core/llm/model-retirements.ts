import type { SqliteDb } from "../db/sqlite.js";

type Schedule = { date: string; replacement?: string };
const published = new Map<string, Schedule>();
// Offline fallback for chat models, including IDs no longer returned by /models.
// https://developers.openai.com/api/docs/deprecations/
function publish(date: string, replacement: string, ids: string[]) {
  for (const id of ids) published.set(id, { date, replacement });
}
publish("2026-12-11", "gpt-6-luna", ["gpt-5-nano", "gpt-5-nano-2025-08-07"]);
publish("2026-12-11", "gpt-6.1-terra", ["gpt-5-mini", "gpt-5-mini-2025-08-07"]);
publish("2026-12-11", "gpt-6.2-sol", ["gpt-5", "gpt-5-2025-08-07"]);
publish("2027-01-14", "gpt-6-luna", [
  "gpt-4o", "gpt-4o-2024-08-06", "gpt-4o-2024-11-20", "gpt-4o-mini", "gpt-4o-mini-2024-07-18",
  "gpt-4.1", "gpt-4.1-2025-04-14", "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14",
]);
publish("2027-04-01", "gpt-6-luna", ["gpt-5.4-nano", "gpt-5.4-nano-2026-03-17"]);
publish("2027-04-01", "gpt-6.2-sol", ["gpt-5.1", "gpt-5.1-2025-11-13"]);

const announced = new Map<string, string>();
export function recordShutdown(slug: string, id: string, value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const day = Date.parse(value);
  if (Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value)
    announced.set(JSON.stringify([slug, id]), value);
}

export function retirement(slug: string, id: string, now = Date.now()) {
  const known = slug === "openai" ? published.get(id) : undefined;
  const date = announced.get(JSON.stringify([slug, id])) ?? known?.date;
  if (!date) return undefined;
  const days = Math.ceil((Date.parse(date) - now) / 86400000);
  return { date, replacement: known?.replacement, retired: days <= 0, days };
}

// Notify on first discovery and each escalation, even if a scheduled run was missed.
export async function notifyRetirements(
  db: SqliteDb, links: Array<{ provider: string; model: string }>,
  send: (note: { title: string; body: string }) => Promise<boolean>, now = Date.now(),
) {
  const due: Array<{ id: string; stage: number; text: string }> = [];
  const seen = new Set<string>();
  for (const { provider, model } of links) {
    const notice = retirement(provider, model, now);
    if (!notice) continue;
    if (!seen.size) db.exec("CREATE TABLE IF NOT EXISTS model_retirement_alerts (id TEXT PRIMARY KEY, stage INTEGER NOT NULL)");
    const id = JSON.stringify([provider, model, notice.date]);
    if (seen.has(id)) continue;
    seen.add(id);
    const stage = [30, 7, 1, 0].filter(d => notice.days <= d).length;
    const last = db.prepare("SELECT stage FROM model_retirement_alerts WHERE id = ?").get(id) as { stage: number } | null;
    if (last && last.stage >= stage) continue;
    const status = notice.retired ? "retirado" : "retiro previsto";
    const next = notice.replacement ? " → " + notice.replacement : "";
    due.push({ id, stage, text: provider + "/" + model + " · " + status + " " + notice.date + next });
  }
  if (!due.length) return;
  const ok = await send({
    title: "Revisá los modelos de LifeKernl",
    body: [...due.map(d => d.text), "Configuración → AI → Modelos → Cambiar modelo"].join("\n"),
  });
  if (ok) for (const d of due)
    db.prepare("INSERT OR REPLACE INTO model_retirement_alerts (id, stage) VALUES (?, ?)").run(d.id, d.stage);
}
