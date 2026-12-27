/**
 * The model lists of the connected providers, shared by Settings → AI and the
 * "live models" popover so a refresh in one shows in the other.
 *
 * The kernel lists models on its own every 6 h (the `llm:model-discovery`
 * cron); `refreshModels()` runs that pass now, with every provider's cache
 * dropped first, and says how each provider answered.
 */
import { writable, get } from "svelte/store";

export interface ProviderModels {
  slug: string;
  /** Chat models listed (after the blocklist). */
  count: number;
  ok: boolean;
  error?: string;
  /** Claude Code only: "api", "cli-catalog" (the CLI's own cache) or "fallback" (the list built into LifeKernl). */
  source?: string;
}

export interface ModelsStatus {
  /** Epoch ms of the last pass (this process's, or the newest catalog row). */
  at: number | null;
  providers: ProviderModels[];
  added: Array<{ slug: string; model: string }>;
  removed: Array<{ slug: string; model: string }>;
  /** Models the catalog holds as available, per provider. */
  catalog: Record<string, { available: number; lastSeen: number }>;
}

export const modelsStatus = writable<ModelsStatus | null>(null);
export const modelsRefreshing = writable(false);
export const modelsError = writable("");
/** False on a kernel without the routes (404): the refresh controls hide. */
export const modelsSupported = writable(true);

async function readJson(r: Response): Promise<ModelsStatus> {
  if (r.status === 404) { modelsSupported.set(false); throw new Error("HTTP 404"); }
  const body = (await r.json().catch(() => ({}))) as ModelsStatus & { error?: string };
  if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
  modelsSupported.set(true);
  return body;
}

/** The last pass, without asking any provider. */
export async function loadModelsStatus(): Promise<void> {
  try {
    modelsStatus.set(await readJson(await fetch("/api/llm/models/status")));
    modelsError.set("");
  } catch (e) {
    if (get(modelsSupported)) modelsError.set(e instanceof Error ? e.message : String(e));
  }
}

let inFlight: Promise<void> | null = null;
/** Ask every connected provider for its models now. Concurrent calls share one pass. */
export function refreshModels(): Promise<void> {
  inFlight ??= (async () => {
    modelsRefreshing.set(true);
    try {
      const r = await fetch("/api/llm/models/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      modelsStatus.set(await readJson(r));
      modelsError.set("");
    } catch (e) {
      if (get(modelsSupported)) modelsError.set(e instanceof Error ? e.message : String(e));
    } finally {
      modelsRefreshing.set(false);
      inFlight = null;
    }
  })();
  return inFlight;
}

/** "18:50" today, "lun 18:50" another day. */
export function fmtModelsAt(at: number | null, locale?: string): string {
  if (!at) return "";
  const d = new Date(at);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(locale, today
    ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
    : { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}
