import type { SqliteDb } from "../../core/db/sqlite.js";
import type { AgentRank } from "./types.js";

/** Seed helpers alongside the commander, even if that agent is inactive. */
export function commanderFlowId(db: SqliteDb, ranks: readonly Pick<AgentRank, "id" | "level" | "created_at">[]): string | null {
  const top = [...ranks].sort((a, b) =>
    b.level - a.level || (a.created_at ?? "").localeCompare(b.created_at ?? ""),
  )[0];
  if (top) {
    const agent = db.prepare("SELECT flow_id FROM agents WHERE rank_id = ? LIMIT 1")
      .get(top.id) as { flow_id: string | null } | undefined;
    if (agent?.flow_id) return agent.flow_id;
  }

  // Older installations may still use the original Executive Office.
  const flow = db.prepare(
    `SELECT id FROM agent_flows
     WHERE LOWER(name) IN ('management', 'executive office') AND active = 1
     ORDER BY (LOWER(name) = 'management') DESC LIMIT 1`,
  ).get() as { id: string } | undefined;
  return flow?.id ?? null;
}
