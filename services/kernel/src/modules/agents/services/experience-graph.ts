/**
 * Shared experience graph — what every agent has learned, reachable by all.
 *
 * Learnings live per agent in `agent_learnings`, and the prompt only ever
 * reads the running agent's own rows, so whatever one agent figured out (an
 * `avoid` about a tool that misbehaves, an `insight` about a project) never
 * reaches the next agent that walks into the same situation. This service
 * projects runs, the tools they used and the learnings derived from them into
 * the active graph driver, and answers one question for the prompt: which
 * learnings of OTHER agents fit this goal — by meaning (vector index) or by
 * words (full-text index) — weighted by how much they share with the running
 * agent (the same tools, the same office).
 *
 * SQLite stays the source of truth; the graph is a projection, rebuilt from
 * scratch on a new store and kept current incrementally:
 *
 *   (:Agent {id, name, flow_id})-[:RAN]->(:AgentRun {id, status, goal, …})
 *   (:AgentRun)-[:USED {calls, errors}]->(:AgentTool {name})
 *   (:Agent)-[:LEARNED]->(:AgentLearning {id, type, content, confidence,
 *                                         active, project_id, embedding})
 *   (:AgentLearning)-[:DERIVED_FROM]->(:AgentRun)
 *   (:AgentRun)-[:RECALLED {shared}]->(:AgentLearning)   what the run's prompt carried
 *
 * Watermarks live in the graph itself (`:AgentXpSync`), so they follow the
 * store: switch to a fresh store and the next sync backfills it.
 *
 * Every method is best-effort. Without a ready graph it does nothing and
 * returns nothing — agents run exactly as they did before.
 */

import type { SqliteDb } from "../../../core/db/sqlite.js";
import type { GraphDriver } from "../../../core/db-drivers/graph-driver.js";
import { log } from "../../../core/logger.js";
import { blobToVector } from "../../../core/ranking/relevance.js";
import { type GraphRunner, inGraphTransaction } from "../../../sdk/graph-batch.js";
import { asVector, ensureVectorIndex, fulltextSearchClause, runVectorSearch } from "../../../sdk/graph-vectors.js";
import { buildConstellation, type Constellation } from "./learning-constellation.js";
import { runOutcomes, sideOf, weeklySides } from "./learning-stats.js";
import { subjectKeyOf, subjectRootOf } from "../subject-key.js";

export const LEARNING_VECTOR_INDEX = "agent-learning-embeddings";
export const LEARNING_TEXT_INDEX = "agent-learning-text";
/** The vector size when the embeddings client does not say its own (the local default model's). */
const DEFAULT_EMBEDDING_DIM = 384;
const BATCH = 500;
/**
 * Bump when syncRuns writes something new for runs already synced.
 * 2: USED.errors counts failed tool results (they are tool_result steps
 * flagged is_error, not error steps).
 * 3: RECALLED edges, from agent_run_learnings.
 * 4: ON edges to the work item a run's goal names (app#2653, app#2653:a-b).
 */
const RUNS_SYNC_VERSION = 4;
/** 2: learnings carry created_at (when they were learned), for the time machine. */
const LEARNINGS_SYNC_VERSION = 2;
/** Below this final score a shared learning is noise in the prompt, not help. */
const MIN_SCORE = 0.4;

export interface SharedLearning {
  id: string;
  type: "pattern" | "avoid" | "prefer" | "insight";
  content: string;
  confidence: number;
  agentId: string;
  agentName: string;
  /** Relevance to the goal, 0–1. */
  relevance: number;
  /** How many of the running agent's tools the source runs used. */
  toolOverlap: number;
  sameOffice: boolean;
  score: number;
}

export interface SharedLearningQuery {
  agentId: string;
  flowId: string;
  projectId: string | null;
  goal: string;
  /** Goal embedding; null falls back to full-text search. */
  goalVector: number[] | null;
  /** Embedding model of `goalVector`; vectors of another model are not comparable. */
  embeddingModel: string | null;
  /** The running agent's allowed tools — overlap with a learning's runs raises its score. */
  tools: string[];
  limit?: number;
}

export interface SyncResult {
  agents: number;
  runs: number;
  learnings: number;
}

interface RunRow {
  id: string;
  agent_id: string;
  status: string;
  goal: string;
  steps_count: number;
  tokens_used: number;
  project_id: string | null;
  created_at: string;
  done_at: string;
}

interface LearningRow {
  id: string;
  agent_id: string;
  type: string;
  content: string;
  confidence: number;
  source_runs: string;
  active: number;
  project_id: string | null;
  created_at: string;
  updated_at: string;
  embedding: Uint8Array | null;
  embedding_model: string | null;
}

const num = (v: unknown): number => (v == null ? 0 : Number(v));
const str = (v: unknown): string => (v == null ? "" : String(v));

/** Lucene special characters, so a goal is searched as words, not as a query. */
export function luceneTerms(text: string, max = 12): string {
  const words = text
    .toLowerCase()
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3);
  return [...new Set(words)].slice(0, max).join(" ");
}

/**
 * Final score of a candidate. Relevance carries most of the weight; a
 * learning that held up (confidence), came from runs with the same tools, or
 * from a colleague in the same office, ranks above an equally similar one
 * that did not.
 */
export interface LearningImpact {
  learning_id: string;
  owner: { id: string; name: string };
  type: string;
  content: string;
  confidence: number;
  active: boolean;
  created_at: string;
  /** Runs whose prompt carried it, how many completed, and the grader's mean score (1–5) over the graded ones. */
  with: ImpactSide;
  /** Runs by the same agents since the lesson exists, without it. */
  without: ImpactSide;
  /** Week by week (Monday, UTC), oldest first: the same two sides. */
  weekly: Array<{ week: string; with: ImpactSide; without: ImpactSide }>;
  agents: Array<{ id: string; name: string; runs: number; ok: number; shared: boolean }>;
  query_ms: number | null;
  cypher: string;
}

/**
 * One side of a lesson's comparison. `completed` alone says little where nearly
 * every run completes; the grader's score separates good work from closed work.
 */
export interface ImpactSide { runs: number; ok: number; graded: number; score: number | null }

/** One teacher → learner pair (LEARNING_TEACHING_CYPHER). */
export interface TeachingPair {
  from: { id: string; name: string }; to: { id: string; name: string };
  runs: number; ok: number; lessons: number;
}

/** One finished run on an issue, for the "earlier attempts" block. */
export interface EarlierAttempt {
  id: string; agent: string; status: string; at: string; key: string; outcome: string;
}

/** Finished runs on an issue or its parts (ON → WorkItem, keyed `app#2653` or `app#2653:…`), newest first. */
export const EARLIER_ATTEMPTS_CYPHER = `
MATCH (w:WorkItem) WHERE w.key = $root OR w.key STARTS WITH $prefix
MATCH (a:Agent)-[:RAN]->(r:AgentRun)-[:ON]->(w)
WHERE r.id <> $exclude
RETURN r.id AS id, a.name AS agent, r.status AS status, r.done_at AS at, w.key AS key
ORDER BY r.done_at DESC
LIMIT toInteger($limit)`;

/**
 * Where a lesson came from and where it went: who learned it, from which run;
 * every run that carried it since (newest first, with its outcome); and the
 * lessons those runs produced in turn. When a lesson turns out wrong, this is
 * the list of what it may have touched.
 */
export const LEARNING_AUDIT_CYPHER = `
MATCH (l:AgentLearning {id: $id})
OPTIONAL MATCH (owner:Agent)-[:LEARNED]->(l)
OPTIONAL MATCH (l)-[:DERIVED_FROM]->(src:AgentRun)
WITH l, owner, src
OPTIONAL MATCH (ra:Agent)-[:RAN]->(r:AgentRun)-[c:RECALLED]->(l)
WITH l, owner, src, r, ra, c ORDER BY r.done_at DESC
WITH l, owner, src,
     collect(CASE WHEN r IS NULL THEN null ELSE {run: r.id, agent: ra.name, status: r.status, at: r.done_at, shared: c.shared} END) AS readers
OPTIONAL MATCH (child:AgentLearning)-[:DERIVED_FROM]->(:AgentRun)-[:RECALLED]->(l)
RETURN l.content AS content, l.type AS type, l.confidence AS confidence, l.active AS active,
       toString(l.created_at) AS created, owner.name AS owner,
       src.id AS srcRun, src.status AS srcStatus, src.goal AS srcGoal, readers,
       collect(DISTINCT CASE WHEN child IS NULL THEN null ELSE {id: child.id, content: child.content, active: child.active} END) AS children`;

export interface LearningAudit {
  learning_id: string; type: string; content: string; confidence: number; active: boolean; created: string;
  owner: string; source: { run: string; status: string; goal: string } | null;
  readers: Array<{ run: string; agent: string; status: string; at: string; shared: boolean }>;
  children: Array<{ id: string; content: string; active: boolean }>;
}

/**
 * The runs that carried a lesson, and the runs the same agents made without it
 * since the lesson exists. Completed counts as ok; failed does not.
 */
export const LEARNING_IMPACT_CYPHER = `
MATCH (l:AgentLearning {id: $id})
OPTIONAL MATCH (owner:Agent)-[:LEARNED]->(l)
OPTIONAL MATCH (a:Agent)-[:RAN]->(w:AgentRun)-[:RECALLED]->(l)
WITH l, owner, collect(DISTINCT a) AS users, collect(DISTINCT w) AS carriedRuns,
     collect(CASE WHEN w IS NULL THEN null ELSE {run: w.id, ok: w.status = 'completed', aid: a.id, name: a.name} END) AS carried
OPTIONAL MATCH (u:Agent)-[:RAN]->(o:AgentRun)
WHERE u IN users AND NOT o IN carriedRuns AND datetime(o.created_at) >= l.created_at
WITH l, owner, carried, collect(DISTINCT o) AS others
RETURN l.type AS type, l.content AS content, l.confidence AS confidence, l.active AS active,
       toString(l.created_at) AS created, owner.id AS ownerId, owner.name AS ownerName, carried,
       size(others) AS withoutN, size([x IN others WHERE x.status = 'completed']) AS withoutOk,
       [x IN others | x.id] AS withoutIds`;

/**
 * Who teaches whom: a lesson one agent learned, carried by another agent's
 * run (RECALLED marked shared). One row per teacher → learner pair, with how
 * many runs it reached and how many of them completed.
 */
export const LEARNING_TEACHING_CYPHER = `
MATCH (t:Agent)-[:LEARNED]->(l:AgentLearning)<-[c:RECALLED]-(r:AgentRun)<-[:RAN]-(s:Agent)
WHERE c.shared = true AND t.id <> s.id AND ($flow = '' OR t.flow_id = $flow OR s.flow_id = $flow)
WITH t, s, collect(DISTINCT r) AS rs, count(DISTINCT l) AS lessons
RETURN t.id AS fromId, t.name AS fromName, s.id AS toId, s.name AS toName,
       size(rs) AS runs, lessons, size([x IN rs WHERE x.status = 'completed']) AS ok
ORDER BY runs DESC
LIMIT 40`;

/**
 * Everything that came out of one lesson, in one traversal: a quantified path
 * pattern walks lesson → run that recalled it → lesson that run produced, up to
 * three hops; each lesson found then brings who learned it, the run it came
 * from and every run that carried it (agent, outcome, the lesson it gave rise to).
 */
export const LEARNING_LINEAGE_CYPHER = `
MATCH p = (root:AgentLearning {id: $id})(()<-[:RECALLED]-(:AgentRun)<-[:DERIVED_FROM]-(:AgentLearning)){0,3}
WITH last(nodes(p)) AS l, min(length(p)) / 2 AS depth
OPTIONAL MATCH (owner:Agent)-[:LEARNED]->(l)
OPTIONAL MATCH (l)-[:DERIVED_FROM]->(src:AgentRun)
OPTIONAL MATCH (ra:Agent)-[:RAN]->(r:AgentRun)-[:RECALLED]->(l)
OPTIONAL MATCH (child:AgentLearning)-[:DERIVED_FROM]->(r)
WITH l, depth, owner, collect(DISTINCT src.id) AS fromRuns,
     collect(DISTINCT CASE WHEN r IS NULL THEN null ELSE {run: r.id, agent: ra.id, name: ra.name, status: r.status, at: r.created_at, child: child.id} END) AS uses
RETURN l.id AS id, depth, l.type AS type, l.content AS content, l.confidence AS confidence, l.active AS active,
       toString(l.created_at) AS createdAt, owner.id AS ownerId, owner.name AS ownerName, fromRuns, uses
ORDER BY depth, createdAt`;

/**
 * The library: every lesson of every agent (of one office, or all), with how
 * often runs carried it — COUNT {} subqueries over RECALLED — and when last.
 */
export const LEARNING_LIBRARY_CYPHER = `
MATCH (a:Agent)-[:LEARNED]->(l:AgentLearning)
WHERE $flow = '' OR a.flow_id = $flow
OPTIONAL MATCH (r:AgentRun)-[:RECALLED]->(l)
WITH a, l, max(r.created_at) AS lastUsed
RETURN a.id AS agentId, a.name AS agentName, a.flow_id AS flowId,
       l.id AS id, l.type AS type, l.content AS content, l.confidence AS confidence, l.active AS active,
       toString(l.created_at) AS createdAt, lastUsed,
       COUNT { (:AgentRun)-[:RECALLED]->(l) } AS uses,
       COUNT { (:AgentRun)-[:RECALLED {shared: true}]->(l) } AS sharedUses
ORDER BY agentName, confidence DESC
LIMIT 3000`;

export interface LineageNode {
  id: string; depth: number; type: string; content: string; confidence: number; active: boolean;
  created_at: string; owner: { id: string; name: string }; from_runs: string[];
  uses: Array<{ run: string; agent: string; name: string; status: string; at: string; child: string | null }>;
}

export interface LibraryBook {
  id: string; type: string; content: string; confidence: number; active: boolean;
  created_at: string; last_used: string | null; uses: number; shared_uses: number;
}

export function scoreSharedLearning(c: {
  relevance: number;
  confidence: number;
  toolOverlap: number;
  sameOffice: boolean;
}): number {
  return (
    0.6 * c.relevance +
    0.25 * c.confidence +
    0.1 * Math.min(c.toolOverlap, 3) / 3 +
    (c.sameOffice ? 0.05 : 0)
  );
}

export class AgentExperienceGraph {
  private schemaFor: GraphDriver | null = null;
  private syncing: Promise<SyncResult> | null = null;
  private syncingOn: GraphDriver | null = null;

  constructor(
    private readonly db: SqliteDb,
    private readonly getGraph: () => GraphDriver | null,
    /** The embedding model the stored vectors were made with (from the embeddings client). */
    private readonly getEmbeddingModel: () => string | null = () => null,
    /**
     * The size of those vectors. The graph used to take only 384 (the local model's): an office embedding with a
     * 1536-dimension model synced 3581 lessons with no vector, found the shared ones by their words only, and sent
     * every one of them again on each pass, as still waiting for its vector.
     */
    private readonly getEmbeddingDim: () => number | null = () => null,
  ) {}

  private dim(): number {
    const d = this.getEmbeddingDim();
    return d && d > 0 ? Math.trunc(d) : DEFAULT_EMBEDDING_DIM;
  }
  private schemaDim = 0;

  private ready(): GraphDriver | null {
    const g = this.getGraph();
    return g?.capabilities.cypher ? g : null;
  }

  get available(): boolean {
    return this.ready() !== null;
  }

  /** A3 · every lesson as a star placed by meaning (learning-constellation.ts); null without a graph. */
  async learningConstellation(): Promise<Constellation | null> {
    const g = this.ready();
    return g ? buildConstellation(this.db, g) : null;
  }

  // ── Schema ─────────────────────────────────────────

  private async ensureSchema(g: GraphDriver): Promise<void> {
    if (this.schemaFor === g && this.schemaDim === this.dim()) return;
    const statements = [
      "CREATE CONSTRAINT agent_id IF NOT EXISTS FOR (a:Agent) REQUIRE a.id IS UNIQUE",
      "CREATE CONSTRAINT agent_run_id IF NOT EXISTS FOR (r:AgentRun) REQUIRE r.id IS UNIQUE",
      "CREATE CONSTRAINT agent_tool_name IF NOT EXISTS FOR (t:AgentTool) REQUIRE t.name IS UNIQUE",
      "CREATE CONSTRAINT agent_learning_id IF NOT EXISTS FOR (l:AgentLearning) REQUIRE l.id IS UNIQUE",
      `CREATE FULLTEXT INDEX \`${LEARNING_TEXT_INDEX}\` IF NOT EXISTS FOR (l:AgentLearning) ON EACH [l.content]`,
    ];
    for (const s of statements) {
      await g.run(s).catch((err) => log.warn(`Agent experience graph: schema statement skipped — ${err}`));
    }
    // Searches filter on these inside the index where the engine can (SEARCH).
    await ensureVectorIndex(g, {
      name: LEARNING_VECTOR_INDEX,
      label: "AgentLearning",
      dimensions: this.dim(),
      filters: ["active", "embedding_model"],
    }).catch((err) => log.warn(`Agent experience graph: vector index skipped — ${err}`));
    this.schemaFor = g;
    this.schemaDim = this.dim();
  }

  // ── Sync (SQLite → graph) ──────────────────────────

  /**
   * Bring the graph up to date with SQLite. Concurrent calls share one pass.
   * The first pass on an empty store is the backfill.
   */
  sync(): Promise<SyncResult> {
    const g = this.ready();
    // A pass still running on another store (the driver was switched under it,
    // and a stopped driver may never answer it) is not shared: this store gets its own.
    if (!this.syncing || g !== this.syncingOn) {
      const pass: Promise<SyncResult> = this.doSync(g).finally(() => {
        if (this.syncing === pass) {
          this.syncing = null;
          this.syncingOn = null;
        }
      });
      this.syncing = pass;
      this.syncingOn = g;
    }
    return this.syncing;
  }

  private async doSync(g: GraphDriver | null): Promise<SyncResult> {
    if (!g) return { agents: 0, runs: 0, learnings: 0 };
    const t0 = Date.now();
    await this.ensureSchema(g);
    const marks = await this.readWatermarks(g);
    const agents = await this.syncAgents(g);
    const runs = await this.syncRuns(g, marks.runs);
    const learnings = await this.syncLearnings(g, marks.learnings);
    if (runs + learnings > 0) {
      log.info(
        `Agent experience graph: synced ${runs} run(s), ${learnings} learning(s) for ${agents} agent(s) in ${Date.now() - t0}ms`,
      );
    }
    return { agents, runs, learnings };
  }

  private async readWatermarks(g: GraphDriver): Promise<{ runs: string; learnings: string }> {
    const r = await g.run(
      `MERGE (s:AgentXpSync {id: 'agents'})
       RETURN s.runs AS runs, s.learnings AS learnings, coalesce(s.runs_version, 1) AS runsVersion,
              coalesce(s.learnings_version, 1) AS learningsVersion`,
    );
    const rec = r.records[0];
    // A store synced by an older version of a sync is synced again from the start.
    let runs = str(rec?.get("runs"));
    let learnings = str(rec?.get("learnings"));
    if (num(rec?.get("runsVersion")) < RUNS_SYNC_VERSION) {
      await g.run("MATCH (s:AgentXpSync {id: 'agents'}) SET s.runs = '', s.runs_version = $v", { v: RUNS_SYNC_VERSION });
      runs = "";
    }
    if (num(rec?.get("learningsVersion")) < LEARNINGS_SYNC_VERSION) {
      await g.run("MATCH (s:AgentXpSync {id: 'agents'}) SET s.learnings = '', s.learnings_version = $v", { v: LEARNINGS_SYNC_VERSION });
      learnings = "";
    }
    return { runs, learnings };
  }

  private async setWatermark(g: GraphRunner, key: "runs" | "learnings", value: string): Promise<void> {
    await g.run(`MATCH (s:AgentXpSync {id: 'agents'}) SET s.${key} = $value`, { value });
  }

  private async syncAgents(g: GraphDriver): Promise<number> {
    const rows = this.db
      .prepare("SELECT id, name, flow_id FROM agents")
      .all() as Array<{ id: string; name: string; flow_id: string | null }>;
    for (let i = 0; i < rows.length; i += BATCH) {
      await g.run(
        `UNWIND $rows AS row
         MERGE (a:Agent {id: row.id})
         SET a.name = row.name, a.flow_id = row.flow_id`,
        { rows: rows.slice(i, i + BATCH).map((r) => ({ ...r, flow_id: r.flow_id ?? "" })) },
      );
    }
    return rows.length;
  }

  private async syncRuns(g: GraphDriver, since: string): Promise<number> {
    let total = 0;
    // "<done_at>|<id>": runs finishing in the same millisecond must not fall
    // between two batches.
    let [markAt = "", markId = ""] = since.split("|");
    for (;;) {
      const rows = this.db
        .prepare(
          `SELECT id, agent_id, status, substr(goal, 1, 500) AS goal, steps_count, tokens_used,
                  project_id, created_at, COALESCE(completed_at, created_at) AS done_at
             FROM agent_runs
            WHERE status IN ('completed', 'failed')
              AND (COALESCE(completed_at, created_at) > ?
                   OR (COALESCE(completed_at, created_at) = ? AND id > ?))
            ORDER BY done_at, id
            LIMIT ${BATCH}`,
        )
        .all(markAt, markAt, markId) as RunRow[];
      if (rows.length === 0) break;

      const ids = rows.map((r) => r.id);
      const placeholders = ids.map(() => "?").join(",");
      const tools = this.db
        .prepare(
          `SELECT run_id, tool_name,
                  SUM(type = 'tool_call') AS calls,
                  SUM(type = 'error'
                      OR (type = 'tool_result' AND json_extract(tool_input, '$.is_error') = 1)) AS errors
             FROM agent_run_steps
            WHERE run_id IN (${placeholders}) AND tool_name <> ''
            GROUP BY run_id, tool_name`,
        )
        .all(...ids) as Array<{ run_id: string; tool_name: string; calls: number; errors: number }>;
      // The lessons each run was given: its own and, shared=1, other agents'.
      let recalled: Array<{ run_id: string; learning_id: string; shared: number }> = [];
      try {
        recalled = this.db
          .prepare(`SELECT run_id, learning_id, shared FROM agent_run_learnings WHERE run_id IN (${placeholders})`)
          .all(...ids) as typeof recalled;
      } catch { /* table arrives with agents migration 60 */ }
      const last = rows[rows.length - 1];

      // A batch's runs, the tools they used and the watermark past them land
      // together: a reader never sees a run without its tools.
      await inGraphTransaction(g, async (tx) => {
        await tx.run(
          `UNWIND $rows AS row
           MERGE (a:Agent {id: row.agent_id})
           MERGE (r:AgentRun {id: row.id})
           SET r.status = row.status, r.goal = row.goal, r.steps = row.steps_count,
               r.tokens = row.tokens_used, r.project_id = row.project_id,
               r.created_at = row.created_at, r.done_at = row.done_at
           MERGE (a)-[:RAN]->(r)`,
          { rows },
        );
        if (tools.length > 0) {
          await tx.run(
            `UNWIND $rows AS row
             MATCH (r:AgentRun {id: row.run_id})
             MERGE (t:AgentTool {name: row.tool_name})
             MERGE (r)-[u:USED]->(t)
             SET u.calls = row.calls, u.errors = row.errors`,
            { rows: tools },
          );
        }
        // The work item each run was about, as the decision graph files it:
        // (run)-[:ON]->(app#2653:a-b)-[:PART_OF]->(app#2653). What any agent
        // already tried on an issue is then one traversal (earlierAttempts).
        const subjects = rows
          .map((r) => ({ run_id: r.id, key: subjectKeyOf(r.goal ?? "") }))
          .filter((x) => x.key)
          .map((x) => ({ ...x, parent: x.key.includes(":") ? subjectRootOf(x.key) : null }));
        if (subjects.length > 0) {
          await tx.run(
            `UNWIND $rows AS row
             MATCH (r:AgentRun {id: row.run_id})
             MERGE (w:WorkItem {key: row.key})
             MERGE (r)-[:ON]->(w)`,
            { rows: subjects },
          );
          const parts = subjects.filter((x) => x.parent);
          if (parts.length > 0) {
            await tx.run(
              `UNWIND $rows AS row
               MATCH (w:WorkItem {key: row.key})
               MERGE (p:WorkItem {key: row.parent})
               MERGE (w)-[:PART_OF]->(p)`,
              { rows: parts },
            );
          }
        }
        if (recalled.length > 0) {
          // The learning may reach the graph later in this same pass (a first
          // sync writes runs before learnings): MERGE by id, its properties follow.
          await tx.run(
            `UNWIND $rows AS row
             MATCH (r:AgentRun {id: row.run_id})
             MERGE (l:AgentLearning {id: row.learning_id})
             MERGE (r)-[c:RECALLED]->(l)
             SET c.shared = row.shared = 1`,
            { rows: recalled },
          );
        }
        await this.setWatermark(tx, "runs", `${last.done_at}|${last.id}`);
      });

      total += rows.length;
      markAt = last.done_at;
      markId = last.id;
      if (rows.length < BATCH) break;
    }
    return total;
  }

  private async syncLearnings(g: GraphDriver, since: string): Promise<number> {
    // Rows changed since the last pass, plus rows whose embedding arrived after
    // they were synced (scheduleEmbed writes it without touching updated_at),
    // plus rows re-embedded under the active model (core/embeddings/reembed.ts
    // does not touch updated_at either) while the graph still holds the old one.
    const model = this.getEmbeddingModel();
    const missing = await g.run(
      model
        ? "MATCH (l:AgentLearning) WHERE l.embedding IS NULL OR l.embedding_model IS NULL OR l.embedding_model <> $model RETURN l.id AS id"
        : "MATCH (l:AgentLearning) WHERE l.embedding IS NULL RETURN l.id AS id",
      model ? { model } : {},
    );
    const waiting = missing.records.map((r) => str(r.get("id")));
    const changed = this.db
      .prepare(
        `SELECT id, agent_id, type, content, confidence, source_runs, active, project_id, created_at,
                updated_at, embedding, embedding_model
           FROM agent_learnings WHERE updated_at > ? ORDER BY updated_at, id`,
      )
      .all(since) as LearningRow[];
    const late = waiting.length
      ? (this.db
          .prepare(
            `SELECT id, agent_id, type, content, confidence, source_runs, active, project_id, created_at,
                    updated_at, embedding, embedding_model
               FROM agent_learnings
              WHERE embedding IS NOT NULL AND id IN (${waiting.map(() => "?").join(",")})
                ${model ? "AND embedding_model = ?" : ""}`,
          )
          .all(...waiting, ...(model ? [model] : [])) as LearningRow[])
      : [];
    // Changed rows in watermark order, then the late ones (embedding arrived).
    const seen = new Set(changed.map((r) => r.id));
    const lateOnly = late.filter((r) => !seen.has(r.id));
    if (changed.length + lateOnly.length === 0) return 0;

    const dim = this.dim();
    const toPayload = (r: LearningRow) => {
      const vec = blobToVector(r.embedding);
      let sources: string[] = [];
      try {
        const parsed = JSON.parse(r.source_runs || "[]");
        if (Array.isArray(parsed)) sources = parsed.filter((x): x is string => typeof x === "string");
      } catch {
        /* a broken cell links to no run */
      }
      return {
        id: r.id,
        agent_id: r.agent_id,
        type: r.type,
        content: r.content,
        confidence: r.confidence,
        active: r.active === 1,
        project_id: r.project_id,
        created_at: r.created_at || null,
        embedding: vec && vec.length === dim ? vec : null,
        embedding_model: vec && vec.length === dim ? r.embedding_model : null,
        sources,
      };
    };
    const write = (tx: GraphRunner, rows: ReturnType<typeof toPayload>[]) =>
      tx.run(
        `UNWIND $rows AS row
         MERGE (a:Agent {id: row.agent_id})
         MERGE (l:AgentLearning {id: row.id})
         SET l.agent_id = row.agent_id, l.type = row.type, l.content = row.content,
             l.confidence = row.confidence, l.active = row.active,
             l.project_id = row.project_id, l.created_at = datetime(row.created_at),
             l.embedding = ${asVector(g, "row.embedding")},
             l.embedding_model = row.embedding_model
         MERGE (a)-[:LEARNED]->(l)
         WITH l, row
         UNWIND row.sources AS rid
         MERGE (r:AgentRun {id: rid})
         MERGE (l)-[:DERIVED_FROM]->(r)`,
        { rows },
      );

    // One transaction per batch, each carrying the watermark past its own
    // rows: a large backlog (a first sync, a version bump) commits in bounded
    // pieces and resumes where it stopped, instead of one commit that can
    // outgrow the store's limits and fail on every pass.
    for (let i = 0; i < changed.length; i += BATCH) {
      const slice = changed.slice(i, i + BATCH);
      const mark = slice[slice.length - 1].updated_at;
      await inGraphTransaction(g, async (tx) => {
        await write(tx, slice.map(toPayload));
        if (mark > since) await this.setWatermark(tx, "learnings", mark);
      });
    }
    for (let i = 0; i < lateOnly.length; i += BATCH) {
      const slice = lateOnly.slice(i, i + BATCH);
      await inGraphTransaction(g, (tx) => write(tx, slice.map(toPayload)));
    }
    return changed.length + lateOnly.length;
  }

  // ── Query (graph → prompt) ─────────────────────────

  /**
   * Learnings of other agents that fit this goal, best first. Empty when the
   * graph is unavailable, the query fails, or nothing clears the bar.
   */
  /**
   * What the office already tried on an issue: the latest finished runs on it
   * or any of its parts, by any agent, newest first. The runs come from the
   * graph (run → work item → issue); their outcome text from SQLite, which
   * keeps it. Before acting, an agent sees that the same step was taken twice
   * an hour ago and why it stopped — instead of taking it a third time.
   */
  async earlierAttempts(key: string, excludeRunId: string, limit = 6): Promise<EarlierAttempt[]> {
    const g = this.ready();
    if (!g || !key) return [];
    const root = subjectRootOf(key);
    const r = await g.run(EARLIER_ATTEMPTS_CYPHER, { root, prefix: `${root}:`, exclude: excludeRunId, limit });
    const found = r.records.map((rec) => ({
      id: str(rec.get("id")), agent: str(rec.get("agent")), status: str(rec.get("status")),
      at: str(rec.get("at")), key: str(rec.get("key")),
    }));
    if (found.length === 0) return [];
    const text = new Map(
      (this.db
        .prepare(`SELECT id, COALESCE(NULLIF(result, ''), error, '') AS out FROM agent_runs WHERE id IN (${found.map(() => "?").join(",")})`)
        .all(...found.map((f) => f.id)) as Array<{ id: string; out: string }>).map((x) => [x.id, x.out]),
    );
    return found.map((f) => ({ ...f, outcome: (text.get(f.id) ?? "").replace(/\s+/g, " ").trim() }));
  }

  /** A lesson's provenance and reach (LEARNING_AUDIT_CYPHER); null without a graph or when it is not in it. */
  async learningAudit(id: string): Promise<LearningAudit | null> {
    const g = this.ready();
    if (!g) return null;
    const rec = (await g.run(LEARNING_AUDIT_CYPHER, { id })).records[0];
    if (!rec) return null;
    const readers = ((rec.get("readers") as Array<Record<string, unknown>> | null) ?? [])
      .filter(Boolean)
      .map((x) => ({ run: str(x.run), agent: str(x.agent), status: str(x.status), at: str(x.at), shared: x.shared === true }));
    const children = ((rec.get("children") as Array<Record<string, unknown> | null> | null) ?? [])
      .filter((x): x is Record<string, unknown> => !!x)
      .map((x) => ({ id: str(x.id), content: str(x.content), active: x.active === true }));
    const srcRun = str(rec.get("srcRun"));
    return {
      learning_id: id, type: str(rec.get("type")), content: str(rec.get("content")),
      confidence: num(rec.get("confidence")), active: rec.get("active") === true, created: str(rec.get("created")),
      owner: str(rec.get("owner")),
      source: srcRun ? { run: srcRun, status: str(rec.get("srcStatus")), goal: str(rec.get("srcGoal")) } : null,
      readers, children,
    };
  }

  /**
   * Did this lesson help? The runs that carried it (RECALLED) against the runs
   * the same agents made without it since it exists — one traversal, the
   * comparison that says whether learning pays. Null without a graph or when
   * the lesson is not in it yet.
   */
  async learningImpact(id: string): Promise<LearningImpact | null> {
    const g = this.ready();
    if (!g) return null;
    const r = await g.run(LEARNING_IMPACT_CYPHER, { id });
    const rec = r.records[0];
    if (!rec) return null;
    const runs = ((rec.get("carried") as Array<Record<string, unknown> | null> | null) ?? [])
      .filter((c): c is Record<string, unknown> => !!c);
    // Completed is nearly always true; the grader's score (SQLite) is what tells the two sides apart.
    const withRuns = runOutcomes(this.db, runs.map((c) => str(c.run)));
    const withoutRuns = runOutcomes(this.db, ((rec.get("withoutIds") as unknown[] | null) ?? []).map(str).filter(Boolean));
    const byAgent = new Map<string, { id: string; name: string; runs: number; ok: number }>();
    for (const c of runs) {
      const aid = str(c.aid);
      const a = byAgent.get(aid) ?? { id: aid, name: str(c.name), runs: 0, ok: 0 };
      a.runs++;
      if (c.ok === true) a.ok++;
      byAgent.set(aid, a);
    }
    const ownerId = str(rec.get("ownerId"));
    return {
      learning_id: id,
      owner: { id: ownerId, name: str(rec.get("ownerName")) },
      type: str(rec.get("type")),
      content: str(rec.get("content")),
      confidence: num(rec.get("confidence")),
      active: rec.get("active") === true,
      created_at: str(rec.get("created")),
      with: { ...sideOf(withRuns), runs: runs.length, ok: runs.filter((c) => c.ok === true).length },
      without: { ...sideOf(withoutRuns), runs: num(rec.get("withoutN")), ok: num(rec.get("withoutOk")) },
      weekly: weeklySides(withRuns, withoutRuns),
      agents: [...byAgent.values()].sort((a, b) => b.runs - a.runs).map((a) => ({ ...a, shared: a.id !== ownerId })),
      query_ms: r.summary?.resultAvailableAfterMs ?? null,
      cypher: LEARNING_IMPACT_CYPHER.trim(),
    };
  }

  /** A lesson's lineage (LEARNING_LINEAGE_CYPHER); null without a graph or when the lesson is not in it. */
  async learningLineage(id: string): Promise<{ nodes: LineageNode[]; query_ms: number | null; cypher: string } | null> {
    const g = this.ready();
    if (!g) return null;
    const r = await g.run(LEARNING_LINEAGE_CYPHER, { id });
    if (r.records.length === 0) return null;
    const nodes = r.records.map((rec) => ({
      id: str(rec.get("id")),
      depth: num(rec.get("depth")),
      type: str(rec.get("type")),
      content: str(rec.get("content")).slice(0, 400),
      confidence: num(rec.get("confidence")),
      active: rec.get("active") === true,
      created_at: str(rec.get("createdAt")),
      owner: { id: str(rec.get("ownerId")), name: str(rec.get("ownerName")) },
      from_runs: ((rec.get("fromRuns") as unknown[]) ?? []).map(str).filter(Boolean),
      uses: ((rec.get("uses") as Array<Record<string, unknown>>) ?? []).map((u) => ({
        run: str(u.run), agent: str(u.agent), name: str(u.name), status: str(u.status), at: str(u.at),
        child: u.child == null ? null : str(u.child),
      })),
    }));
    return { nodes, query_ms: r.summary?.resultAvailableAfterMs ?? null, cypher: LEARNING_LINEAGE_CYPHER.trim() };
  }

  /** Every agent's lessons with their use counts (LEARNING_LIBRARY_CYPHER), grouped by agent. */
  async learningLibrary(flowId = ""): Promise<{
    agents: Array<{ id: string; name: string; flow_id: string; books: LibraryBook[] }>;
    query_ms: number | null; cypher: string;
  } | null> {
    const g = this.ready();
    if (!g) return null;
    const r = await g.run(LEARNING_LIBRARY_CYPHER, { flow: flowId });
    const agents = new Map<string, { id: string; name: string; flow_id: string; books: LibraryBook[] }>();
    for (const rec of r.records) {
      const aid = str(rec.get("agentId"));
      const a = agents.get(aid) ?? { id: aid, name: str(rec.get("agentName")), flow_id: str(rec.get("flowId")), books: [] };
      a.books.push({
        id: str(rec.get("id")), type: str(rec.get("type")), content: str(rec.get("content")).slice(0, 300),
        confidence: num(rec.get("confidence")), active: rec.get("active") === true,
        created_at: str(rec.get("createdAt")), last_used: rec.get("lastUsed") == null ? null : str(rec.get("lastUsed")),
        uses: num(rec.get("uses")), shared_uses: num(rec.get("sharedUses")),
      });
      agents.set(aid, a);
    }
    return { agents: [...agents.values()], query_ms: r.summary?.resultAvailableAfterMs ?? null, cypher: LEARNING_LIBRARY_CYPHER.trim() };
  }

  /** Who teaches whom (LEARNING_TEACHING_CYPHER), most-travelled pairs first. */
  async learningTeaching(flowId = ""): Promise<{ pairs: TeachingPair[]; query_ms: number | null; cypher: string } | null> {
    const g = this.ready();
    if (!g) return null;
    const r = await g.run(LEARNING_TEACHING_CYPHER, { flow: flowId });
    const pairs = r.records.map((rec) => ({
      from: { id: str(rec.get("fromId")), name: str(rec.get("fromName")) },
      to: { id: str(rec.get("toId")), name: str(rec.get("toName")) },
      runs: num(rec.get("runs")), ok: num(rec.get("ok")), lessons: num(rec.get("lessons")),
    }));
    return { pairs, query_ms: r.summary?.resultAvailableAfterMs ?? null, cypher: LEARNING_TEACHING_CYPHER.trim() };
  }

  async findSharedLearnings(q: SharedLearningQuery): Promise<SharedLearning[]> {
    const g = this.ready();
    if (!g) return [];
    const limit = q.limit ?? 5;
    try {
      await this.ensureSchema(g);
      const useVector =
        !!q.goalVector &&
        q.goalVector.length === this.dim() &&
        g.capabilities.vectorSimilarity &&
        (!q.embeddingModel || q.embeddingModel === (this.getEmbeddingModel() ?? q.embeddingModel));
      // Vectors only compare within one model, so learnings embedded with
      // another one (or not yet embedded) are reached by their words instead.
      // A learning found both ways keeps its better relevance.
      const merged = new Map<string, Omit<SharedLearning, "score">>();
      const found = [
        ...(useVector ? await this.byVector(g, q) : []),
        ...(await this.byText(g, q)),
      ];
      for (const c of found) {
        const prev = merged.get(c.id);
        if (!prev || c.relevance > prev.relevance) merged.set(c.id, c);
      }
      return [...merged.values()]
        .filter((c) => c.relevance >= 0.3)
        .map((c) => ({ ...c, score: scoreSharedLearning(c) }))
        .filter((c) => c.score >= MIN_SCORE)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    } catch (err) {
      log.debug(`Agent experience graph: shared-learning query failed — ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** Applies to every candidate; `active` and the model also filter the vector search inside its index. */
  private static readonly CANDIDATE_WHERE = `l.active = true AND l.agent_id <> $agentId AND l.confidence >= 0.3
      AND ($model IS NULL OR l.embedding_model = $model)
      AND (l.project_id IS NULL OR l.project_id = $projectId)`;

  /** The candidate rows found by `head`, which binds `l` and `score`. */
  private static candidates(head: string): string {
    return `${head}
    OPTIONAL MATCH (src:Agent)-[:LEARNED]->(l)
    OPTIONAL MATCH (l)-[:DERIVED_FROM]->(:AgentRun)-[:USED]->(t:AgentTool)
      WHERE t.name IN $tools
    RETURN l.id AS id, l.type AS type, l.content AS content, l.confidence AS confidence,
           l.agent_id AS agentId, src.name AS agentName, src.flow_id AS flowId,
           score, count(DISTINCT t) AS toolOverlap`;
  }

  private toCandidates(
    records: Array<{ get(k: string): unknown }>,
    q: SharedLearningQuery,
    relevance: (score: number) => number,
  ): Omit<SharedLearning, "score">[] {
    return records.map((r) => {
      const flowId = str(r.get("flowId"));
      return {
        id: str(r.get("id")),
        type: str(r.get("type")) as SharedLearning["type"],
        content: str(r.get("content")),
        confidence: num(r.get("confidence")),
        agentId: str(r.get("agentId")),
        agentName: str(r.get("agentName")) || str(r.get("agentId")),
        relevance: relevance(num(r.get("score"))),
        toolOverlap: num(r.get("toolOverlap")),
        sameOffice: !!q.flowId && flowId === q.flowId,
      };
    });
  }

  private async byVector(g: GraphDriver, q: SharedLearningQuery): Promise<Omit<SharedLearning, "score">[]> {
    const r = await runVectorSearch(
      g,
      {
        index: LEARNING_VECTOR_INDEX, label: "AgentLearning", alias: "l", k: "$k", vector: "$vector",
        filters: q.embeddingModel ? { active: "true", embedding_model: "$model" } : { active: "true" },
        where: AgentExperienceGraph.CANDIDATE_WHERE,
      },
      AgentExperienceGraph.candidates,
      {
        k: 40,
        vector: q.goalVector,
        model: q.embeddingModel,
        agentId: q.agentId,
        projectId: q.projectId,
        tools: q.tools,
      },
    );
    // queryNodes reports cosine on 0–1 with 0.5 for orthogonal vectors; spread
    // the useful half (similar, not opposed) back over 0–1.
    return this.toCandidates(r.records, q, (s) => Math.max(0, Math.min(1, (s - 0.5) * 2)));
  }

  private async byText(g: GraphDriver, q: SharedLearningQuery): Promise<Omit<SharedLearning, "score">[]> {
    const terms = luceneTerms(q.goal);
    if (!terms) return [];
    const r = await g.run(
      AgentExperienceGraph.candidates(
        // A generous k: the candidate filter (active, other agents, project) comes after the index.
        `${fulltextSearchClause(g, { alias: "l", index: LEARNING_TEXT_INDEX, label: "AgentLearning", query: "$terms", k: 200 })} WHERE ${AgentExperienceGraph.CANDIDATE_WHERE}`,
      ),
      { terms, model: null, agentId: q.agentId, projectId: q.projectId, tools: q.tools },
    );
    // Full-text scores are unbounded, so they are read relative to the best
    // hit — which would make the best hit a perfect match by definition.
    // Shared words are weaker evidence than shared meaning: cap at 0.7.
    const best = Math.max(0, ...r.records.map((x) => num(x.get("score"))));
    return this.toCandidates(r.records, q, (s) => (best > 0 ? 0.7 * (s / best) : 0));
  }
}
