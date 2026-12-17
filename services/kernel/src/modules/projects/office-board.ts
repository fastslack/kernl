/**
 * What an office tells its control panel about its own work. Everything else
 * on that panel (team, approvals, activity) the kernel already knows; only the
 * office knows its pipeline, what it is missing and which numbers matter.
 *
 * An extension registers one provider per office (`offices.registerBoard`).
 * It is called on every summary read, so it must be cheap: SQL, no network.
 */
export type StageTone = "idle" | "work" | "wait" | "done" | "bad";

export interface OfficeStage {
  id: string;
  /** Already in the language the provider was asked for. */
  label: string;
  count: number;
  /** One short line under the count ("3 due this week"). */
  hint?: string;
  /** `wait` is the operator's turn: the panel points at the inbox from it. */
  tone?: StageTone;
  /** Where a `wait` stage is resolved when it is not the inbox (the office's own page). A dashboard path. */
  href?: string;
}

export interface OfficeNeed {
  id: string;
  label: string;
  /** `block`: the office cannot work without it. `warn`: it works worse. */
  severity?: "block" | "warn";
  /** Dashboard path where the operator fixes it. */
  href?: string;
}

export interface OfficeResult {
  id: string;
  label: string;
  /** null = no data. Never 0 for "unknown". */
  value: number | string | null;
  unit?: string;
  hint?: string;
}

export interface OfficeBoard {
  /** The office's work, left to right. */
  stages: OfficeStage[];
  /** Out of the line: blocked, failed, discarded. */
  side?: OfficeStage[];
  needs?: OfficeNeed[];
  results?: OfficeResult[];
  /** The office's own page in the dashboard ("/marketing"). */
  page?: string;
}

export interface OfficeBoardContext {
  /** Set when the panel looks at one project; otherwise all of the office's. */
  projectId?: string;
  language: string;
  now: number;
}

export type OfficeBoardProvider = (ctx: OfficeBoardContext) => OfficeBoard | null | undefined;

/**
 * How to recognise the office when it was not created with the id the extension seeds: an office a person built by
 * hand around the extension's tools. `toolPrefix`: most of its agents are allowed a tool that starts with it.
 */
export interface OfficeBoardMatch { toolPrefix?: string }

export class OfficeBoardRegistry {
  private providers = new Map<string, OfficeBoardProvider>();
  private matches = new Map<string, OfficeBoardMatch>();

  register(flowId: string, provider: OfficeBoardProvider, match?: OfficeBoardMatch): void {
    this.providers.set(flowId, provider);
    if (match?.toolPrefix) this.matches.set(flowId, match); else this.matches.delete(flowId);
  }

  unregister(flowId: string): void {
    this.providers.delete(flowId);
    this.matches.delete(flowId);
  }

  /**
   * The registered id that answers for an office: its own, or the one board whose tools most of its agents carry.
   * `agentTools`: the allowed tools of each agent of the office. Two boards that fit = none (never guess).
   */
  resolve(flowId: string, agentTools: () => string[][]): string | null {
    if (this.providers.has(flowId)) return flowId;
    if (!this.matches.size) return null;
    const team = agentTools();
    if (!team.length) return null;
    const fits: string[] = [];
    for (const [id, m] of this.matches) {
      const prefix = m.toolPrefix!;
      const using = team.filter((tools) => tools.some((t) => t.startsWith(prefix))).length;
      if (using * 2 > team.length) fits.push(id);
    }
    return fits.length === 1 ? fits[0] : null;
  }

  has(flowId: string): boolean {
    return this.providers.has(flowId);
  }

  /** The office's board, cleaned. A provider that throws costs the office its board, not the panel. */
  read(flowId: string, ctx: OfficeBoardContext): { board: OfficeBoard | null; error?: string } {
    const provider = this.providers.get(flowId);
    if (!provider) return { board: null };
    try {
      const b = provider(ctx);
      if (!b) return { board: null };
      return { board: clean(b) };
    } catch (err) {
      return { board: null, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

const TONES: StageTone[] = ["idle", "work", "wait", "done", "bad"];

function stage(s: OfficeStage): OfficeStage | null {
  if (!s || typeof s.id !== "string" || !s.id) return null;
  const count = Number.isFinite(s.count) && s.count > 0 ? Math.floor(s.count) : 0;
  return {
    id: s.id,
    label: String(s.label ?? s.id).slice(0, 60),
    count,
    ...(s.hint ? { hint: String(s.hint).slice(0, 120) } : {}),
    ...(s.tone && TONES.includes(s.tone) ? { tone: s.tone } : {}),
    ...(path(s.href) ? { href: path(s.href) } : {}),
  };
}

/** Dashboard paths only: a provider cannot send the operator to another site. */
const path = (href: unknown): string | undefined =>
  typeof href === "string" && /^\/(?!\/)[\w\-./?=&%:#]*$/.test(href) ? href : undefined;

function clean(b: OfficeBoard): OfficeBoard {
  const stages = (Array.isArray(b.stages) ? b.stages : []).map(stage).filter((s): s is OfficeStage => !!s).slice(0, 12);
  const side = (Array.isArray(b.side) ? b.side : []).map(stage).filter((s): s is OfficeStage => !!s).slice(0, 6);
  const needs = (Array.isArray(b.needs) ? b.needs : [])
    .filter((n) => n && typeof n.id === "string" && typeof n.label === "string")
    .slice(0, 12)
    .map((n) => {
      const href = path(n.href);
      return { id: n.id, label: n.label.slice(0, 240), severity: n.severity === "block" ? "block" as const : "warn" as const, ...(href ? { href } : {}) };
    });
  const results = (Array.isArray(b.results) ? b.results : [])
    .filter((r) => r && typeof r.id === "string" && typeof r.label === "string")
    .slice(0, 6)
    .map((r) => ({
      id: r.id,
      label: r.label.slice(0, 60),
      value: typeof r.value === "number" ? (Number.isFinite(r.value) ? r.value : null) : typeof r.value === "string" ? r.value.slice(0, 40) : null,
      ...(r.unit ? { unit: String(r.unit).slice(0, 12) } : {}),
      ...(r.hint ? { hint: String(r.hint).slice(0, 120) } : {}),
    }));
  const page = path(b.page);
  return { stages, ...(side.length ? { side } : {}), needs, results, ...(page ? { page } : {}) };
}
