/**
 * One office, one answer: who is working, what waits for the operator, where
 * the work stands and what is missing. Every office's control panel is drawn
 * from this, so all of them read the same.
 *
 * Pure SQL over tables the kernel already keeps, plus the office's own board
 * (office-board.ts). Reads only.
 */
import type { Database } from "bun:sqlite";
import type { OfficeBoard, OfficeBoardRegistry, OfficeNeed, OfficeResult, OfficeStage } from "./office-board.js";

export type AgentState = "question" | "blocked" | "running" | "ready" | "off";

export interface OfficeAgent {
  id: string;
  name: string;
  role: string;
  state: AgentState;
  /** Why it stopped by itself, when it did. */
  pause_reason: string;
  last_run: { status: string; at: string; error: string } | null;
  next_run_at: string | null;
  runs_7d: number;
  failed_7d: number;
  tokens_7d: number;
  /** null: the model calls of this agent carry no price. */
  cost_7d: number | null;
}

export interface OfficeSummary {
  office: { id: string; name: string; description: string; kind: string; color: string; paused: boolean; source_extension_id: string };
  project_id: string | null;
  /** `blocked`: cannot work. `attention`: something waits for the operator. */
  health: { state: "ok" | "attention" | "blocked"; needs: OfficeNeed[] };
  /**
   * How many things wait for the operator: open questions plus whichever is larger, the office's drafts in the
   * inbox or what its own stages hold for them (a piece reviewed on the office's page has no draft).
   */
  waiting: number;
  /** null: the office has not described its work. */
  flow: { stages: OfficeStage[]; side: OfficeStage[] } | null;
  team: OfficeAgent[];
  inbox: {
    drafts: number;
    failed: number;
    questions: number;
    letters: number;
    /** The oldest drafts first: they have waited longest. */
    items: Array<{ id: string; channel: string; title: string; created_at: string; project_id: string | null }>;
  };
  activity: { running: number; runs_24h: number; failed_24h: number; runs_7d: number; failed_7d: number; tokens_7d: number; cost_7d: number | null };
  results: OfficeResult[];
  /** The office's own page, when it has one. */
  page: string | null;
  projects: number;
  generated_at: string;
}

export interface OfficeSummaryDeps {
  boards: OfficeBoardRegistry;
  /** A draft's title as its channel shows it; may throw when the channel is gone. */
  previewTitle?: (itemId: string) => string;
}

type Lang = "es" | "en";
const T = {
  officePaused: { es: "La oficina está en pausa: ningún agente corre hasta que la reanudes", en: "The office is paused: no agent runs until you resume it" },
  agentPaused: { es: (n: string, why: string) => `${n} se pausó solo${why ? `: ${why}` : ""}`, en: (n: string, why: string) => `${n} paused itself${why ? `: ${why}` : ""}` },
  failedSends: { es: (n: number) => `${n} ${n === 1 ? "envío falló" : "envíos fallaron"}: revisalos en la Bandeja`, en: (n: number) => `${n} ${n === 1 ? "send failed" : "sends failed"}: check them in the inbox` },
  noTeam: { es: "La oficina no tiene agentes activos", en: "The office has no active agents" },
  boardError: { es: (e: string) => `La oficina no pudo describir su trabajo: ${e}`, en: (e: string) => `The office could not describe its work: ${e}` },
};

const all = <R>(db: Database, sql: string, ...params: unknown[]): R[] => {
  try { return db.prepare(sql).all(...(params as never[])) as R[]; } catch { return []; }
};

export function officeSummary(
  db: Database, flowId: string, deps: OfficeSummaryDeps,
  opts: { projectId?: string; language?: string; now?: number } = {},
): OfficeSummary | null {
  const flow = db.prepare(
    "SELECT id, name, description, kind, color, paused, source_extension_id FROM agent_flows WHERE id = ?",
  ).get(flowId) as { id: string; name: string; description: string | null; kind: string | null; color: string | null; paused: number | null; source_extension_id: string | null } | null;
  if (!flow) return null;

  const now = opts.now ?? Date.now();
  const lang: Lang = opts.language === "es" ? "es" : "en";
  const pid = opts.projectId || undefined;
  const iso = (ms: number) => new Date(ms).toISOString();
  const d1 = iso(now - 86_400_000);
  const d7 = iso(now - 7 * 86_400_000);
  // A run belongs to the project filter when it ran for that project.
  const runProject = pid ? " AND r.project_id = ?" : "";
  const withPid = (...p: unknown[]) => (pid ? [...p, pid] : p);

  const agents = all<{ id: string; name: string; role: string | null; active: number; auto_paused_at: string | null; auto_pause_reason: string | null }>(
    db, "SELECT id, name, role, active, auto_paused_at, auto_pause_reason FROM agents WHERE flow_id = ? ORDER BY (role = 'manager') DESC, name", flowId,
  );

  const stats = new Map(all<{ agent_id: string; runs: number; failed: number; tokens: number; running: number }>(
    db,
    `SELECT r.agent_id, COUNT(*) AS runs, SUM(r.status = 'failed') AS failed, COALESCE(SUM(r.tokens_used), 0) AS tokens,
            SUM(r.status IN ('running','pending')) AS running
       FROM agent_runs r JOIN agents a ON a.id = r.agent_id
      WHERE a.flow_id = ? AND r.created_at >= ?${runProject} GROUP BY r.agent_id`,
    ...withPid(flowId, d7),
  ).map((r) => [r.agent_id, r]));

  const last = new Map(all<{ agent_id: string; status: string; at: string; error: string | null }>(
    db,
    `SELECT r.agent_id, r.status, COALESCE(r.completed_at, r.started_at, r.created_at) AS at, r.error
       FROM agent_runs r JOIN agents a ON a.id = r.agent_id
      WHERE a.flow_id = ?${runProject}
        AND r.created_at = (SELECT MAX(r2.created_at) FROM agent_runs r2 WHERE r2.agent_id = r.agent_id${pid ? " AND r2.project_id = ?" : ""})`,
    ...(pid ? [flowId, pid, pid] : [flowId]),
  ).map((r) => [r.agent_id, r]));

  const running = new Set(all<{ agent_id: string }>(
    db, `SELECT DISTINCT r.agent_id FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.flow_id = ? AND r.status = 'running'${runProject}`, ...withPid(flowId),
  ).map((r) => r.agent_id));

  const next = new Map(all<{ agent_id: string; at: string }>(
    db,
    `SELECT s.agent_id, MIN(s.next_run_at) AS at FROM agent_schedules s JOIN agents a ON a.id = s.agent_id
      WHERE a.flow_id = ? AND s.active = 1 AND COALESCE(s.per_project, 0) = 0${pid ? " AND (s.project_id = ? OR s.project_id IS NULL OR s.project_id = '')" : ""}
      GROUP BY s.agent_id`,
    ...withPid(flowId),
  ).map((r) => [r.agent_id, r.at]));

  const asking = new Set(all<{ from_agent_id: string }>(
    db, "SELECT DISTINCT from_agent_id FROM agent_questions WHERE flow_id = ? AND status IN ('pending','owed')", flowId,
  ).map((r) => r.from_agent_id));

  // Model calls are logged by agent name, in epoch milliseconds.
  const cost = new Map(all<{ caller: string; cost: number | null }>(
    db, "SELECT caller, SUM(cost_usd) AS cost FROM llm_call_log WHERE started_at >= ? AND caller LIKE 'agent:%' GROUP BY caller", now - 7 * 86_400_000,
  ).map((r) => [r.caller.slice(6), r.cost]));

  const shared = new Set(all<{ name: string }>(db, "SELECT name FROM agents GROUP BY name HAVING COUNT(*) > 1").map((r) => r.name));

  const team: OfficeAgent[] = agents.map((a) => {
    const st = stats.get(a.id);
    const lr = last.get(a.id);
    // The kernel pauses an agent by switching it off and stamping why; a stamp left on an agent
    // the operator switched back on is history.
    const paused = !a.active && !!a.auto_paused_at;
    const state: AgentState = paused ? "blocked"
      : !a.active ? "off"
      : asking.has(a.id) ? "question"
      : running.has(a.id) ? "running"
      : "ready";
    // The log knows callers by name only: a name two agents share cannot be billed to either.
    const c = shared.has(a.name) ? undefined : cost.get(a.name);
    return {
      id: a.id, name: a.name, role: a.role ?? "", state,
      pause_reason: paused ? (a.auto_pause_reason ?? "") : "",
      last_run: lr ? { status: lr.status, at: lr.at, error: (lr.error ?? "").slice(0, 300) } : null,
      next_run_at: a.active ? next.get(a.id) ?? null : null,
      runs_7d: st?.runs ?? 0, failed_7d: st?.failed ?? 0, tokens_7d: st?.tokens ?? 0,
      // A project filter cannot split an agent's bill: the log has no project.
      cost_7d: pid || c == null ? null : Math.round(c * 1000) / 1000,
    };
  });

  const day = all<{ runs: number; failed: number }>(
    db, `SELECT COUNT(*) AS runs, COALESCE(SUM(r.status = 'failed'), 0) AS failed FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.flow_id = ? AND r.created_at >= ?${runProject}`,
    ...withPid(flowId, d1),
  )[0] ?? { runs: 0, failed: 0 };

  const obProject = pid ? " AND project_id = ?" : "";
  const counts = new Map(all<{ status: string; c: number }>(
    db, `SELECT status, COUNT(*) AS c FROM outbox_items WHERE flow_id = ?${obProject} AND status IN ('draft','failed') GROUP BY status`, ...withPid(flowId),
  ).map((r) => [r.status, r.c]));
  const drafts = all<{ id: string; channel: string; created_at: string; project_id: string | null; payload: string }>(
    db, `SELECT id, channel, created_at, project_id, payload FROM outbox_items WHERE flow_id = ?${obProject} AND status = 'draft' ORDER BY created_at ASC LIMIT 5`, ...withPid(flowId),
  );
  const questions = all<{ c: number }>(db, "SELECT COUNT(*) AS c FROM agent_questions WHERE flow_id = ? AND status IN ('pending','owed')", flowId)[0]?.c ?? 0;
  const letters = all<{ c: number }>(db, `SELECT COUNT(*) AS c FROM agent_office_inbox WHERE flow_id = ? AND status = 'unread'${obProject}`, ...withPid(flowId))[0]?.c ?? 0;

  const title = (d: { id: string; channel: string; payload: string }): string => {
    try { const t = deps.previewTitle?.(d.id); if (t) return t.slice(0, 140); } catch { /* channel off: fall back to the draft's own text */ }
    try {
      const p = JSON.parse(d.payload) as Record<string, unknown>;
      const s = [p.subject, p.title, p.text, p.body].find((v) => typeof v === "string" && v.trim()) as string | undefined;
      if (s) return s.trim().split("\n")[0].slice(0, 140);
    } catch { /* not JSON */ }
    return d.channel;
  };

  // An office built by hand around an extension's tools has its own id: it is recognised by what its agents use.
  const boardId = deps.boards.resolve(flowId, () =>
    all<{ allowed_tools: string | null }>(db, "SELECT allowed_tools FROM agents WHERE flow_id = ?", flowId).map((r) => {
      try { const t = JSON.parse(r.allowed_tools ?? "[]"); return Array.isArray(t) ? t.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
    }));
  const { board, error } = boardId ? deps.boards.read(boardId, { projectId: pid, language: lang, now }) : { board: null, error: undefined };
  const b: OfficeBoard | null = board;

  const needs: OfficeNeed[] = [];
  if (flow.paused) needs.push({ id: "office_paused", label: T.officePaused[lang], severity: "block" });
  if (!team.some((a) => a.state !== "off")) needs.push({ id: "no_team", label: T.noTeam[lang], severity: "block" });
  for (const a of team) {
    if (a.state === "blocked") needs.push({ id: `agent_paused:${a.id}`, label: T.agentPaused[lang](a.name, a.pause_reason.slice(0, 160)), severity: "warn" });
  }
  const failedSends = counts.get("failed") ?? 0;
  if (failedSends) needs.push({ id: "failed_sends", label: T.failedSends[lang](failedSends), severity: "warn", href: "/inbox?kind=approve" });
  if (error) needs.push({ id: "board_error", label: T.boardError[lang](error.slice(0, 160)), severity: "warn" });
  needs.push(...(b?.needs ?? []));

  const draftCount = counts.get("draft") ?? 0;
  const staged = (b?.stages ?? []).reduce((n, s) => n + (s.tone === "wait" ? s.count : 0), 0);
  const waiting = questions + Math.max(draftCount, staged);
  const state = needs.some((n) => n.severity === "block") ? "blocked"
    : needs.length || waiting ? "attention"
    : "ok";

  const sum = (f: (a: OfficeAgent) => number) => team.reduce((n, a) => n + f(a), 0);
  const priced = team.filter((a) => a.cost_7d != null);

  return {
    office: {
      id: flow.id, name: flow.name, description: flow.description ?? "", kind: flow.kind ?? "general", color: flow.color ?? "",
      paused: !!flow.paused, source_extension_id: flow.source_extension_id ?? "",
    },
    project_id: pid ?? null,
    health: { state, needs },
    waiting,
    flow: b && b.stages.length ? { stages: b.stages, side: b.side ?? [] } : null,
    team,
    inbox: {
      drafts: draftCount, failed: failedSends, questions, letters,
      items: drafts.map((d) => ({ id: d.id, channel: d.channel, title: title(d), created_at: d.created_at, project_id: d.project_id })),
    },
    activity: {
      running: team.filter((a) => a.state === "running").length,
      runs_24h: day.runs, failed_24h: day.failed,
      runs_7d: sum((a) => a.runs_7d), failed_7d: sum((a) => a.failed_7d), tokens_7d: sum((a) => a.tokens_7d),
      cost_7d: priced.length ? Math.round(priced.reduce((n, a) => n + (a.cost_7d ?? 0), 0) * 1000) / 1000 : null,
    },
    results: b?.results ?? [],
    page: b?.page ?? null,
    projects: all<{ c: number }>(db, "SELECT COUNT(*) AS c FROM office_projects WHERE flow_id = ? AND active = 1", flowId)[0]?.c ?? 0,
    generated_at: iso(now),
  };
}

export interface OfficeReport {
  id: string;
  agent_id: string;
  agent_name: string;
  status: "completed" | "failed";
  at: string;
  project_id: string | null;
  project_name: string | null;
  /** The agent's closing report; for a failed run with none, its error. */
  text: string;
  truncated: boolean;
}

export interface OfficeReports {
  reports: OfficeReport[];
  /** Agents of the office that have at least one report, to filter by. */
  agents: Array<{ id: string; name: string; count: number }>;
  /** Pass back as `before` for the older page; null when there is none. */
  next: string | null;
}

const REPORT_CAP = 20_000;
/** A finished run that left something to read. */
const HAS_REPORT = "r.status IN ('completed','failed') AND (TRIM(COALESCE(r.result, '')) <> '' OR TRIM(COALESCE(r.error, '')) <> '')";

/** What the office's agents wrote at the end of each run, newest first. Null for an unknown office. */
export function officeReports(
  db: Database, flowId: string,
  opts: { projectId?: string; agentId?: string; before?: string; limit?: number } = {},
): OfficeReports | null {
  if (!db.prepare("SELECT 1 FROM agent_flows WHERE id = ?").get(flowId)) return null;
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 20) || 20, 1), 100);
  const where = ["a.flow_id = ?", HAS_REPORT];
  const params: unknown[] = [flowId];
  if (opts.projectId) { where.push("r.project_id = ?"); params.push(opts.projectId); }

  const agents = all<{ id: string; name: string; count: number }>(
    db, `SELECT a.id, a.name, COUNT(*) AS count FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE ${where.join(" AND ")} GROUP BY a.id ORDER BY a.name`, ...params,
  );

  if (opts.agentId) { where.push("a.id = ?"); params.push(opts.agentId); }
  // The cursor carries the id too: runs started in the same millisecond must not be skipped.
  const [beforeAt, beforeId] = (opts.before ?? "").split("|");
  if (beforeAt && beforeId) { where.push("(r.created_at, r.id) < (?, ?)"); params.push(beforeAt, beforeId); }

  const rows = all<{ id: string; agent_id: string; agent_name: string; status: "completed" | "failed"; created_at: string; at: string; project_id: string | null; result: string | null; error: string | null }>(
    db,
    `SELECT r.id, r.agent_id, a.name AS agent_name, r.status, r.created_at, COALESCE(r.completed_at, r.created_at) AS at, r.project_id, r.result, r.error
       FROM agent_runs r JOIN agents a ON a.id = r.agent_id
      WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
    ...params, limit + 1,
  );
  const page = rows.slice(0, limit);
  const names = new Map(all<{ id: string; name: string }>(db, "SELECT id, name FROM projects").map((p) => [p.id, p.name]));
  const last = page[page.length - 1];

  return {
    reports: page.map((r) => {
      const text = (r.result?.trim() || r.error?.trim() || "");
      return {
        id: r.id, agent_id: r.agent_id, agent_name: r.agent_name, status: r.status, at: r.at,
        project_id: r.project_id || null, project_name: (r.project_id && names.get(r.project_id)) || null,
        text: text.slice(0, REPORT_CAP), truncated: text.length > REPORT_CAP,
      };
    }),
    agents,
    next: rows.length > limit && last ? `${last.created_at}|${last.id}` : null,
  };
}

/** Every office at a glance, for the directory: state, what waits, who runs. */
export function officesOverview(db: Database, deps: OfficeSummaryDeps, opts: { language?: string; now?: number } = {}) {
  const flows = all<{ id: string }>(db, "SELECT id FROM agent_flows WHERE COALESCE(active, 1) = 1 ORDER BY name");
  return flows.flatMap((f) => {
    const s = officeSummary(db, f.id, deps, opts);
    if (!s || !s.team.length) return [];
    return [{
      id: s.office.id, name: s.office.name, kind: s.office.kind, color: s.office.color, paused: s.office.paused,
      state: s.health.state, needs: s.health.needs.length,
      waiting: s.waiting, running: s.activity.running,
      agents: s.team.filter((a) => a.state !== "off").length,
      has_flow: !!s.flow, page: s.page,
    }];
  });
}
