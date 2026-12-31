import type { Migration } from "../../core/db/migrations.js";

/**
 * Consolidated initial schema for the `agents` extension.
 *
 * Previously this file held 23 incremental versions capturing schema evolution
 * during internal development. For fresh installs — and now that modules are
 * being distributed as installable extensions — only the final state is useful.
 *
 * Existing databases already have v1 recorded in `_migrations`, so this new v1
 * is skipped on them; their schema (already evolved via v1..v23) is preserved.
 *
 * Forward-only: any future schema change must be added as v2+, never edited in.
 */
export const agentsMigrations: Migration[] = [
  {
    version: 1,
    sql: `
      -- Single agent worker definition.
      CREATE TABLE IF NOT EXISTS agents (
        id                   TEXT PRIMARY KEY,
        name                 TEXT NOT NULL,
        description          TEXT NOT NULL DEFAULT '',
        system_prompt        TEXT NOT NULL DEFAULT '',
        goal_template        TEXT NOT NULL DEFAULT '',
        allowed_tools        TEXT NOT NULL DEFAULT '[]',
        denied_tools         TEXT NOT NULL DEFAULT '[]',
        provider             TEXT NOT NULL DEFAULT '',
        model                TEXT NOT NULL DEFAULT '',
        model_chain          TEXT NOT NULL DEFAULT '',
        max_iterations       INTEGER NOT NULL DEFAULT 15,
        max_tokens           INTEGER NOT NULL DEFAULT 50000,
        max_errors           INTEGER NOT NULL DEFAULT 3,
        timeout_ms           INTEGER NOT NULL DEFAULT 300000,
        variables            TEXT NOT NULL DEFAULT '{}',
        builtin_handler      TEXT NOT NULL DEFAULT '',
        role                 TEXT NOT NULL DEFAULT 'worker',
        rank_id              TEXT NOT NULL DEFAULT '',
        flow_id              TEXT NOT NULL DEFAULT '',
        show_on_dashboard    INTEGER NOT NULL DEFAULT 0,
        active               INTEGER NOT NULL DEFAULT 1,
        system_prompt_i18n   TEXT NOT NULL DEFAULT '',
        goal_template_i18n   TEXT NOT NULL DEFAULT '',
        description_i18n     TEXT NOT NULL DEFAULT '',
        created_at           TEXT NOT NULL,
        updated_at           TEXT NOT NULL
      );

      -- One execution of an agent (manual trigger, event, or schedule).
      CREATE TABLE IF NOT EXISTS agent_runs (
        id              TEXT PRIMARY KEY,
        agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        trigger_type    TEXT NOT NULL DEFAULT 'manual'
                        CHECK(trigger_type IN ('manual','event','schedule')),
        trigger_payload TEXT NOT NULL DEFAULT '{}',
        goal            TEXT NOT NULL DEFAULT '',
        status          TEXT NOT NULL DEFAULT 'pending'
                        CHECK(status IN ('pending','running','completed','failed','cancelled')),
        result          TEXT NOT NULL DEFAULT '',
        error           TEXT NOT NULL DEFAULT '',
        steps_count     INTEGER NOT NULL DEFAULT 0,
        tokens_used     INTEGER NOT NULL DEFAULT 0,
        started_at      TEXT,
        completed_at    TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_runs_agent  ON agent_runs(agent_id);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status);

      -- Individual step within a run (thought, tool call, tool result, error, final).
      CREATE TABLE IF NOT EXISTS agent_run_steps (
        id          TEXT PRIMARY KEY,
        run_id      TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        step_number INTEGER NOT NULL,
        type        TEXT NOT NULL CHECK(type IN ('thought','tool_call','tool_result','error','final')),
        content     TEXT NOT NULL DEFAULT '',
        tool_name   TEXT NOT NULL DEFAULT '',
        tool_input  TEXT NOT NULL DEFAULT '{}',
        tool_output TEXT NOT NULL DEFAULT '',
        tokens      INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_steps_run ON agent_run_steps(run_id);

      -- Event-driven triggers: fire an agent when a kernel event matches.
      CREATE TABLE IF NOT EXISTS agent_event_triggers (
        id          TEXT PRIMARY KEY,
        agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        event_name  TEXT NOT NULL,
        filter      TEXT NOT NULL DEFAULT '{}',
        cooldown_ms INTEGER NOT NULL DEFAULT 60000,
        last_fired  TEXT,
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_triggers_event ON agent_event_triggers(event_name);

      -- Periodic / cron-based schedules.
      CREATE TABLE IF NOT EXISTS agent_schedules (
        id              TEXT PRIMARY KEY,
        agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        interval_ms     INTEGER NOT NULL,
        goal_override   TEXT NOT NULL DEFAULT '',
        next_run_at     TEXT NOT NULL,
        last_run_at     TEXT,
        active          INTEGER NOT NULL DEFAULT 1,
        cron_expression TEXT NOT NULL DEFAULT '',
        created_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_schedules_next ON agent_schedules(next_run_at);

      -- Feedback on a specific run (1-5 rating + lesson).
      CREATE TABLE IF NOT EXISTS agent_feedback (
        id          TEXT PRIMARY KEY,
        agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        run_id      TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        rating      INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
        outcome     TEXT NOT NULL DEFAULT 'neutral'
                    CHECK(outcome IN ('success','partial','failure','neutral')),
        lesson      TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_feedback_agent ON agent_feedback(agent_id);

      -- Distilled lessons (patterns, avoids, preferences, insights).
      CREATE TABLE IF NOT EXISTS agent_learnings (
        id          TEXT PRIMARY KEY,
        agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        type        TEXT NOT NULL DEFAULT 'pattern'
                    CHECK(type IN ('pattern','avoid','prefer','insight')),
        content     TEXT NOT NULL,
        confidence  REAL NOT NULL DEFAULT 0.5,
        source_runs TEXT NOT NULL DEFAULT '[]',
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_learnings_agent ON agent_learnings(agent_id);

      -- Directed edges between agents: "when A finishes, optionally trigger B".
      CREATE TABLE IF NOT EXISTS agent_chains (
        id              TEXT PRIMARY KEY,
        source_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        target_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        label           TEXT NOT NULL DEFAULT '',
        condition       TEXT NOT NULL DEFAULT '{}',
        pass_result     INTEGER NOT NULL DEFAULT 1,
        delay_ms        INTEGER NOT NULL DEFAULT 0,
        active          INTEGER NOT NULL DEFAULT 1,
        created_at      TEXT NOT NULL,
        UNIQUE(source_agent_id, target_agent_id)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_chains_source ON agent_chains(source_agent_id);
      CREATE INDEX IF NOT EXISTS idx_agent_chains_target ON agent_chains(target_agent_id);

      -- A "flow" (a.k.a. office): a named group of agents that collaborate.
      CREATE TABLE IF NOT EXISTS agent_flows (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        color       TEXT NOT NULL DEFAULT '#6366f1',
        active      INTEGER NOT NULL DEFAULT 1,
        auto_debate INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      -- Structured event log for observability (per run, per agent).
      CREATE TABLE IF NOT EXISTS agent_event_log (
        id            TEXT PRIMARY KEY,
        run_id        TEXT NOT NULL DEFAULT '',
        agent_id      TEXT NOT NULL DEFAULT '',
        agent_name    TEXT NOT NULL DEFAULT '',
        event_type    TEXT NOT NULL,
        event_subtype TEXT NOT NULL DEFAULT '',
        detail        TEXT NOT NULL DEFAULT '',
        raw_data      TEXT NOT NULL DEFAULT '{}',
        tokens_used   INTEGER NOT NULL DEFAULT 0,
        duration_ms   INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_event_log_run     ON agent_event_log(run_id);
      CREATE INDEX IF NOT EXISTS idx_agent_event_log_agent   ON agent_event_log(agent_id);
      CREATE INDEX IF NOT EXISTS idx_agent_event_log_created ON agent_event_log(created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_event_log_type    ON agent_event_log(event_type);

      -- Long-term conversational memory (user↔agent chat turns).
      CREATE TABLE IF NOT EXISTS agent_memory (
        id         TEXT PRIMARY KEY,
        agent_id   TEXT NOT NULL,
        role       TEXT NOT NULL DEFAULT 'user',
        content    TEXT NOT NULL DEFAULT '',
        run_id     TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_memory_agent ON agent_memory(agent_id, created_at);

      -- Hierarchical ranks for agents (insignia + level).
      CREATE TABLE IF NOT EXISTS agent_ranks (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        level       INTEGER NOT NULL DEFAULT 0,
        insignia    TEXT NOT NULL DEFAULT '',
        color       TEXT NOT NULL DEFAULT '#888888',
        description TEXT NOT NULL DEFAULT '',
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_ranks_level ON agent_ranks(level);

      -- Shareable workspaces on disk (data/workspaces/{id}/*).
      CREATE TABLE IF NOT EXISTS workspaces (
        id            TEXT PRIMARY KEY,
        owner_flow_id TEXT NOT NULL,
        name          TEXT NOT NULL,
        description   TEXT NOT NULL DEFAULT '',
        shared        INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        deleted_at    TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_owner_name
        ON workspaces(owner_flow_id, name)
        WHERE deleted_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_workspaces_shared ON workspaces(shared);

      -- Async inbox between agents in the same office/flow.
      CREATE TABLE IF NOT EXISTS agent_office_inbox (
        id             TEXT PRIMARY KEY,
        flow_id        TEXT NOT NULL,
        from_agent_id  TEXT NOT NULL,
        to_agent_id    TEXT NOT NULL,
        subject        TEXT NOT NULL DEFAULT '',
        body           TEXT NOT NULL DEFAULT '',
        status         TEXT NOT NULL DEFAULT 'unread'
                       CHECK(status IN ('unread','read','archived')),
        related_run_id TEXT NOT NULL DEFAULT '',
        created_at     TEXT NOT NULL,
        read_at        TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_office_inbox_to_status
        ON agent_office_inbox(to_agent_id, status);
      CREATE INDEX IF NOT EXISTS idx_office_inbox_flow
        ON agent_office_inbox(flow_id);

      -- Prompt version lineage (Autogenesis): every change to system_prompt /
      -- goal_template is snapshotted here so it can be diffed and rolled back.
      CREATE TABLE IF NOT EXISTS agent_prompt_versions (
        id             TEXT PRIMARY KEY,
        agent_id       TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        version        INTEGER NOT NULL,
        system_prompt  TEXT NOT NULL DEFAULT '',
        goal_template  TEXT NOT NULL DEFAULT '',
        parent_version INTEGER NOT NULL DEFAULT 0,
        source         TEXT NOT NULL DEFAULT 'manual'
                       CHECK(source IN ('manual','reflection','restore','initial')),
        note           TEXT NOT NULL DEFAULT '',
        active         INTEGER NOT NULL DEFAULT 0,
        created_at     TEXT NOT NULL,
        UNIQUE(agent_id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_prompt_versions_agent
        ON agent_prompt_versions(agent_id, version DESC);

      -- Closed-loop evolution attempts: reflect → propose → evaluate → commit.
      CREATE TABLE IF NOT EXISTS agent_evolution_runs (
        id                TEXT PRIMARY KEY,
        agent_id          TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        base_version      INTEGER NOT NULL DEFAULT 0,
        candidate_version INTEGER NOT NULL DEFAULT 0,
        hypothesis        TEXT NOT NULL DEFAULT '',
        proposal          TEXT NOT NULL DEFAULT '',
        status            TEXT NOT NULL DEFAULT 'proposed'
                          CHECK(status IN ('proposed','accepted','rejected','rolled_back','failed')),
        baseline_score    REAL NOT NULL DEFAULT 0,
        candidate_score   REAL NOT NULL DEFAULT 0,
        trigger_run_ids   TEXT NOT NULL DEFAULT '[]',
        evaluation        TEXT NOT NULL DEFAULT '',
        error             TEXT NOT NULL DEFAULT '',
        created_at        TEXT NOT NULL,
        committed_at      TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_evolution_runs_agent
        ON agent_evolution_runs(agent_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_evolution_runs_status
        ON agent_evolution_runs(status);

      -- Fleet-wide conversation threads (chats, meetings, debates).
      CREATE TABLE IF NOT EXISTS agent_conversations (
        id                     TEXT PRIMARY KEY,
        kind                   TEXT NOT NULL DEFAULT 'chat'
                               CHECK(kind IN ('chat','meeting','debate')),
        topic                  TEXT NOT NULL DEFAULT '',
        topic_hash             TEXT NOT NULL DEFAULT '',
        participants           TEXT NOT NULL DEFAULT '[]',
        initiator_agent_id     TEXT NOT NULL DEFAULT '',
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        status                 TEXT NOT NULL DEFAULT 'open'
                               CHECK(status IN ('open','closed')),
        meta                   TEXT NOT NULL DEFAULT '{}',
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL,
        closed_at              TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_conv_kind       ON agent_conversations(kind, status);
      CREATE INDEX IF NOT EXISTS idx_agent_conv_topic_hash ON agent_conversations(topic_hash);
      CREATE INDEX IF NOT EXISTS idx_agent_conv_initiator  ON agent_conversations(initiator_agent_id);

      -- One turn in a conversation; role carries debate-structural semantics.
      CREATE TABLE IF NOT EXISTS agent_messages (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
        from_agent_id   TEXT NOT NULL,
        to_agent_id     TEXT NOT NULL DEFAULT '',
        role            TEXT NOT NULL DEFAULT 'stmt'
                        CHECK(role IN ('stmt','question','answer','counter','vote','summary')),
        in_reply_to     TEXT NOT NULL DEFAULT '',
        body            TEXT NOT NULL DEFAULT '',
        tokens          INTEGER NOT NULL DEFAULT 0,
        run_id          TEXT NOT NULL DEFAULT '',
        meta            TEXT NOT NULL DEFAULT '{}',
        created_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_msg_conv ON agent_messages(conversation_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_msg_from ON agent_messages(from_agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_msg_to   ON agent_messages(to_agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_msg_role ON agent_messages(conversation_id, role);

      -- Anti-loop cooldowns for auto-debate orchestration.
      CREATE TABLE IF NOT EXISTS agent_debate_cooldowns (
        topic_hash     TEXT PRIMARY KEY,
        debate_conv_id TEXT NOT NULL DEFAULT '',
        opened_at      TEXT NOT NULL,
        closed_at      TEXT
      );

      -- Human-in-the-loop: agents escalate multiple-choice questions to the user.
      CREATE TABLE IF NOT EXISTS agent_questions (
        id              TEXT PRIMARY KEY,
        from_agent_id   TEXT NOT NULL,
        flow_id         TEXT NOT NULL DEFAULT '',
        meeting_id      TEXT NOT NULL DEFAULT '',
        run_id          TEXT NOT NULL DEFAULT '',
        question        TEXT NOT NULL,
        context         TEXT NOT NULL DEFAULT '',
        options         TEXT NOT NULL DEFAULT '[]',
        status          TEXT NOT NULL DEFAULT 'pending'
                        CHECK(status IN ('pending','answered','dismissed')),
        selected_option TEXT NOT NULL DEFAULT '',
        selected_index  INTEGER NOT NULL DEFAULT -1,
        answered_note   TEXT NOT NULL DEFAULT '',
        answered_at     TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_questions_status ON agent_questions(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_questions_from   ON agent_questions(from_agent_id, created_at);

      -- Seed initial prompt_versions lineage for any agents that already exist
      -- at install time. Typically a no-op on fresh installs (no rows in agents).
      INSERT INTO agent_prompt_versions
        (id, agent_id, version, system_prompt, goal_template, parent_version,
         source, note, active, created_at)
      SELECT
        lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-' ||
        lower(hex(randomblob(2))) || '-' || lower(hex(randomblob(2))) || '-' ||
        lower(hex(randomblob(6))),
        a.id, 1, a.system_prompt, a.goal_template, 0,
        'initial', 'snapshot inicial', 1, a.created_at
      FROM agents a
      WHERE NOT EXISTS (
        SELECT 1 FROM agent_prompt_versions v WHERE v.agent_id = a.id
      );
    `,
  },
  {
    version: 2,
    sql: `
      -- Consolidate flows duplicated by name.
      -- Historical bug (mig v21 of the pre-consolidation schema): it used
      -- INSERT OR IGNORE by ID, not by name, so if a flow called "Web Scraping"
      -- already existed under a different ID a second one was created with the
      -- same name — showing up in the 3D view as two separate offices.
      --
      -- Strategy: for each duplicated name pick the canonical flow (the one
      -- with the most agents; ties broken by oldest created_at), move the
      -- duplicates' agents onto it, and deactivate the duplicates
      -- (soft-delete: active = 0 para conservar historial).

      -- 1) Temporary helper table: canonical flow per normalised name.
      CREATE TEMP TABLE _canonical_flows AS
      SELECT
        LOWER(TRIM(name)) AS key,
        (
          SELECT f.id FROM agent_flows f
          LEFT JOIN (SELECT flow_id, COUNT(*) AS n FROM agents WHERE flow_id <> '' GROUP BY flow_id) c
            ON c.flow_id = f.id
          WHERE LOWER(TRIM(f.name)) = LOWER(TRIM(af.name)) AND f.active = 1
          ORDER BY COALESCE(c.n, 0) DESC, f.created_at ASC
          LIMIT 1
        ) AS canonical_id
      FROM agent_flows af
      WHERE af.active = 1
      GROUP BY LOWER(TRIM(af.name))
      HAVING COUNT(*) > 1;

      -- 2) Reassign agents from the duplicates to the canonical flow.
      UPDATE agents
      SET flow_id = (
        SELECT cf.canonical_id FROM _canonical_flows cf
        INNER JOIN agent_flows af ON LOWER(TRIM(af.name)) = cf.key
        WHERE af.id = agents.flow_id
        LIMIT 1
      ),
      updated_at = datetime('now')
      WHERE flow_id IN (
        SELECT af.id FROM agent_flows af
        INNER JOIN _canonical_flows cf ON LOWER(TRIM(af.name)) = cf.key
        WHERE af.id <> cf.canonical_id
      );

      -- 3) Desactivar los flows duplicados (soft delete).
      UPDATE agent_flows
      SET active = 0, updated_at = datetime('now')
      WHERE id IN (
        SELECT af.id FROM agent_flows af
        INNER JOIN _canonical_flows cf ON LOWER(TRIM(af.name)) = cf.key
        WHERE af.id <> cf.canonical_id
      );

      DROP TABLE _canonical_flows;
    `,
  },
  {
    // v24 — existing DBs already have v1..v23 of the pre-consolidation schema applied.
    // New migrations must start at v24 so they don't collide.
    version: 24,
    sql: `
      -- Per-agent executor selector. 'native' keeps the runToolLoop
      -- current multi-provider loop. 'claude_code' delegates to the Claude Agent SDK
      -- (Anthropic-only, built-in tools Bash/Read/Edit/Write/Grep/Glob, MCPs
      -- optional) for heavy coding/ops work.
      ALTER TABLE agents ADD COLUMN executor_type TEXT NOT NULL DEFAULT 'native';
    `,
  },
  {
    // v25 — support for agents packaged as agent-bundle extensions.
    // `slug` da identidad estable cross-reinstall (unique); el INSERT…ON
    // CONFLICT(slug) DO UPDATE makes the seeders idempotent.
    // `source_extension_id` records which bundle created them — enables uninstall.
    version: 25,
    sql: `
      ALTER TABLE agents ADD COLUMN slug TEXT NOT NULL DEFAULT '';
      ALTER TABLE agents ADD COLUMN source_extension_id TEXT NOT NULL DEFAULT '';
      CREATE UNIQUE INDEX idx_agents_slug
        ON agents(slug) WHERE slug <> '';
      CREATE INDEX idx_agents_source_ext
        ON agents(source_extension_id) WHERE source_extension_id <> '';
    `,
  },
  {
    // v26 — inbox-wake: when ON, an idle agent that receives a
    // post_to_colleague gets a run automatically with the new message as
    // context. Default 1 (opt-out) so existing agents start participating
    // in real-time conversations without manual setup. Set to 0 to keep an
    // agent strictly cron/event/manual-driven.
    version: 26,
    sql: `
      ALTER TABLE agents ADD COLUMN wake_on_inbox INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    // v27 — conversation subscriptions. An agent can follow a conversation
    // and react to new turns without being explicitly invoked. mode='responder'
    // wakes the agent with a run for each matching message; mode='observer'
    // is a placeholder for future read-only awareness (no runs spawned).
    // filter_role limits which message roles trigger the subscription.
    version: 27,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_conversation_subscriptions (
        id              TEXT PRIMARY KEY,
        agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
        mode            TEXT NOT NULL DEFAULT 'responder'
                        CHECK(mode IN ('responder','observer')),
        filter_role     TEXT NOT NULL DEFAULT '',
        active          INTEGER NOT NULL DEFAULT 1,
        last_fired_at   TEXT,
        created_at      TEXT NOT NULL,
        UNIQUE(agent_id, conversation_id)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_subs_convo
        ON agent_conversation_subscriptions(conversation_id) WHERE active = 1;
      CREATE INDEX IF NOT EXISTS idx_agent_subs_agent
        ON agent_conversation_subscriptions(agent_id);
    `,
  },
  {
    // v28 — generalize agent_evolution_runs beyond prompt-only mutation.
    // `target` distinguishes which "genome" this cycle is operating on:
    //   - 'prompt'   → the original ReflectionOptimizer flow (system_prompt)
    //   - 'workspace'→ files inside data/workspaces/{id}/ (git-versioned)
    //   - 'compose'  → docker-compose stack of the workspace
    //   - 'mixed'    → multiple targets in one cycle
    // `artifact_ref` holds the opaque pointer to the candidate artifact:
    //   - prompt   → "" (lineage already captured by candidate_version)
    //   - workspace→ git sha of the candidate commit
    //   - compose  → image tag or compose digest
    // Existing rows default to 'prompt' / '' so legacy queries keep working.
    version: 28,
    sql: `
      ALTER TABLE agent_evolution_runs ADD COLUMN target TEXT NOT NULL DEFAULT 'prompt';
      ALTER TABLE agent_evolution_runs ADD COLUMN artifact_ref TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_evolution_runs ADD COLUMN workspace_id TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_evolution_runs_target
        ON agent_evolution_runs(target, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_evolution_runs_workspace
        ON agent_evolution_runs(workspace_id, created_at DESC) WHERE workspace_id <> '';
    `,
  },
  {
    // v29 — agent_runs lineage. Lets us:
    //   - Cap recursion depth so a chain of agent_invoke / agent_run can't
    //     spiral (a runaway-loop incident — 1 run/sec until OOM).
    //   - Reject self-invocation (parent_agent_id === agent_id) at the data
    //     layer, regardless of which entrypoint asked for the run.
    //   - Trace exfil paths by walking parent_run_id back to the root.
    // All three columns are nullable / default-zero so legacy code that calls
    // createRun() without a parent keeps working and counts as depth=0.
    version: 29,
    sql: `
      ALTER TABLE agent_runs ADD COLUMN parent_run_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_runs ADD COLUMN parent_agent_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_runs ADD COLUMN depth INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_agent_runs_parent
        ON agent_runs(parent_run_id) WHERE parent_run_id <> '';
      CREATE INDEX IF NOT EXISTS idx_agent_runs_depth
        ON agent_runs(agent_id, depth);
    `,
  },
  {
    // v30 — progressive tool discovery. When ON, the LLM only sees a small
    // bootstrap toolset (kernel_tool_search + social baseline + workspace
    // publish). The model calls kernel_tool_search to discover and activate
    // additional tools on demand, which mutates the live llmTools array
    // in place so subsequent turns see the new schemas.
    //
    // Mirrors the "progressive disclosure" pattern David Soria Parra calls
    // out as the #1 client-side improvement for 2026 agent harnesses
    // (Anthropic MCP keynote): keep the catalog out of the context window
    // until the model needs it. Default 0 to preserve current behavior for
    // existing fleets.
    version: 30,
    sql: `
      ALTER TABLE agents ADD COLUMN progressive_discovery INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // v31 — installable visual skins. Dashboard resolves `skin_id` via the
    // skin-registry (office-worker, ra-soldier, …) and falls back to the
    // registered default when the value is empty or unknown. Empty string
    // (not NULL) so callers can use the same `<> ''` pattern as other
    // optional string columns in this table.
    version: 31,
    sql: `
      ALTER TABLE agents ADD COLUMN skin_id TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // v32 — "under revision" flag. Orthogonal to active/inactive: an agent
    // can be active AND under revision (e.g., flagged for consolidation
    // review during fleet refactors). The 3D office + the /agents page
    // render an orange REVISION pill when this is 1. Default 0 so
    // existing fleets stay unflagged.
    version: 32,
    sql: `
      ALTER TABLE agents ADD COLUMN under_revision INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // v33 — per-agent language override. Empty string = inherit
    // KernelConfig.language. Valid values today: "es" | "en" | "nl". The executor
    // resolves the effective language via resolveAgentLanguage(agent, config)
    // so a single agent can be pinned to a language regardless of the global
    // default (e.g., an English-speaking client-facing agent in an es fleet).
    version: 33,
    sql: `
      ALTER TABLE agents ADD COLUMN language_override TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // v34 — pre-computed embedding columns to swap the lexical relevance
    // ranker (rankByRelevance) for cosine similarity over Xenova MiniLM
    // vectors at prompt-build time. Write-time embedding keeps the read
    // path cheap (one embed call per run for the goal). NULL is valid —
    // the reader degrades to lexical for rows whose embed() failed or
    // predates this column. `embedding_model` lets us detect a model
    // swap and trigger a backfill instead of mixing dimensions silently.
    //
    // Vectors are stored as raw little-endian Float32 BLOBs (mirrors the
    // existing tool-memory pattern in src/modules/tool-memory/service.ts —
    // floatArrayToBlob / blobToFloatArray). A 384-dim MiniLM vector is
    // 1.5 KB per row; 6932 memories ≈ 10 MB total, well within reason.
    version: 34,
    sql: `
      ALTER TABLE agent_memory    ADD COLUMN embedding BLOB;
      ALTER TABLE agent_memory    ADD COLUMN embedding_model TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_learnings ADD COLUMN embedding BLOB;
      ALTER TABLE agent_learnings ADD COLUMN embedding_model TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_runs      ADD COLUMN goal_embedding BLOB;
      ALTER TABLE agent_runs      ADD COLUMN goal_embedding_model TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_agent_memory_has_embed
        ON agent_memory(agent_id, created_at DESC) WHERE embedding IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_agent_learnings_has_embed
        ON agent_learnings(agent_id) WHERE embedding IS NOT NULL AND active = 1;
      CREATE INDEX IF NOT EXISTS idx_agent_runs_has_goal_embed
        ON agent_runs(agent_id, created_at DESC) WHERE goal_embedding IS NOT NULL;
    `,
  },
  {
    // v35 — procedural skills attached to an agent. JSON array of installed-
    // extension slugs (type='skill'). At run-time the executor reads each
    // slug, resolves its install_path, and:
    //   1. Injects a one-line "## Available skills" index into the system_prompt
    //      so the model knows what's available without paying full-body cost.
    //   2. Exposes `kernel_skill_load(slug)` which returns the SKILL.md body
    //      on demand — model decides when to load.
    //
    // Slugs are stored as the user-facing slug (e.g. "ab-testing"); the
    // resolver matches against installed_extensions.slug to find the body.
    version: 35,
    sql: `
      ALTER TABLE agents ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    // v36 — per-office "home". A flow (office) now points to a working
    // directory all its agents inherit as cwd unless they declare their own
    // override (__cwd_path__ / __workspace__ / trigger_payload.workspace).
    //
    //   - home_workspace_id → id of a row in `workspaces` (owner_flow_id =
    //     this flow, name = 'office-home', shared = 1). Auto-created with the
    //     office; on-disk at data/workspaces/{id}/. Empty until set.
    //   - home_repo_path    → absolute host path when the office was promoted
    //     to a git repo (e.g. ~/mtwProjects/LABS/<slug>). Empty = use the
    //     kernel workspace above. Set via kernel_agents_flows_set_repo.
    //
    // Both default to '' (not NULL) so callers use the same `<> ''` presence
    // check as the rest of this schema. Resolution priority lives in the
    // claude_code executor's resolveCwd(); see src/modules/agents/office-home.ts.
    version: 36,
    sql: `
      ALTER TABLE agent_flows ADD COLUMN home_workspace_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_flows ADD COLUMN home_repo_path    TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // v37 — kv_store: generic key/value persistence. Previously created via
    // an inline `db.exec(...)` in MemoryNudgeManager.saveState()
    // (memory-nudge.ts) on every save, outside the migration system.
    // Moved here verbatim (IF NOT EXISTS keeps existing deployments safe).
    version: 37,
    sql: `
      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    // v41 — persistent circuit breaker. The scheduler used to count consecutive
    // failures in an in-memory Map, so the count died on every restart and the
    // "paused" state was invisible to the UI (it only deactivated the schedule
    // row while the agent kept reading as active).
    //
    //   - consecutive_failures → advanced on every failed run, reset to 0 by
    //     any successful one. At >= threshold the agent is auto-paused (active = 0).
    //   - auto_paused_at       → ISO timestamp of the auto-pause; '' = not auto-paused.
    //     Distinguishes "the user hit Pause" from "the breaker tripped".
    //   - auto_pause_reason    → last error line, shown in the UI and in the
    //     alert sent to the top agent.
    //
    // Cleared when the agent is reactivated (see AgentService.updateAgent).
    version: 41,
    sql: `
      ALTER TABLE agents ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE agents ADD COLUMN auto_paused_at       TEXT    NOT NULL DEFAULT '';
      ALTER TABLE agents ADD COLUMN auto_pause_reason    TEXT    NOT NULL DEFAULT '';
    `,
  },
  {
    // Offices get an explicit kind (the room and buttons used to be chosen by
    // name prefix), the extension that seeded them (so uninstall can clean up),
    // and the repo isolation their agents run with.
    version: 42,
    sql: `
      ALTER TABLE agent_flows ADD COLUMN kind                TEXT NOT NULL DEFAULT 'general';
      ALTER TABLE agent_flows ADD COLUMN source_extension_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_flows ADD COLUMN repo_isolation      TEXT NOT NULL DEFAULT '';

      UPDATE agent_flows SET kind = 'devops'
        WHERE lower(name) LIKE 'devops%' OR lower(name) LIKE 'repos%';
      UPDATE agent_flows SET kind = 'communications'
        WHERE lower(name) LIKE 'communication%' OR lower(name) LIKE 'comunicacion%';
      UPDATE agent_flows SET kind = 'creative'
        WHERE lower(name) LIKE 'creativos%';

      UPDATE agent_flows SET source_extension_id = COALESCE((
          SELECT a.source_extension_id FROM agents a
           WHERE a.flow_id = agent_flows.id AND a.source_extension_id <> '' LIMIT 1), '')
        WHERE length(id) <> 36;

      UPDATE agent_flows SET repo_isolation = 'host'
        WHERE EXISTS (
          SELECT 1 FROM agents a
           WHERE a.flow_id = agent_flows.id AND a.variables LIKE '%"__sandbox__":false%');
    `,
  },
  {
    // The agents dashboard channel is re-queried every 15 seconds, and
    // agent_runs gains a row per scheduled poll, each with a goal embedding.
    // Without these, runs-today, recent runs, tokens, runs-by-trigger and
    // last-run-per-agent each read the whole table: 1.5s per refresh at 106K
    // rows, blocking every other request for that long.
    version: 43,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_agent_runs_created        ON agent_runs(created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_agent_created  ON agent_runs(agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_agent_tokens   ON agent_runs(agent_id, tokens_used);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_trigger        ON agent_runs(trigger_type);
    `,
  },
  {
    // Agents run by the claude_code executor never mark their inbox read, and
    // InboxWaker fires once per post: a letter that lands while its recipient
    // is busy was never looked at again. The sweeper re-wakes on unacked
    // letters and gives up after a few attempts; this counts them.
    version: 44,
    sql: `
      ALTER TABLE agent_office_inbox ADD COLUMN wake_attempts INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Questions go to the chief first: a new 'triage' state sits in front of
    // 'pending' (= waiting for the human). SQLite cannot alter a CHECK, so the
    // table is rebuilt.
    version: 45,
    sql: `
      CREATE TABLE agent_questions_new (
        id                TEXT PRIMARY KEY,
        from_agent_id     TEXT NOT NULL,
        flow_id           TEXT NOT NULL DEFAULT '',
        meeting_id        TEXT NOT NULL DEFAULT '',
        run_id            TEXT NOT NULL DEFAULT '',
        question          TEXT NOT NULL,
        context           TEXT NOT NULL DEFAULT '',
        options           TEXT NOT NULL DEFAULT '[]',
        status            TEXT NOT NULL DEFAULT 'pending'
                          CHECK(status IN ('triage','pending','answered','dismissed')),
        selected_option   TEXT NOT NULL DEFAULT '',
        selected_index    INTEGER NOT NULL DEFAULT -1,
        answered_note     TEXT NOT NULL DEFAULT '',
        answered_at       TEXT,
        answered_by       TEXT NOT NULL DEFAULT '',
        chief_note        TEXT NOT NULL DEFAULT '',
        triage_started_at TEXT,
        created_at        TEXT NOT NULL
      );
      INSERT INTO agent_questions_new
        (id, from_agent_id, flow_id, meeting_id, run_id, question, context, options, status,
         selected_option, selected_index, answered_note, answered_at, answered_by, created_at)
      SELECT id, from_agent_id, flow_id, meeting_id, run_id, question, context, options, status,
             selected_option, selected_index, answered_note, answered_at,
             CASE WHEN status = 'answered' THEN 'human' ELSE '' END, created_at
      FROM agent_questions;
      DROP TABLE agent_questions;
      ALTER TABLE agent_questions_new RENAME TO agent_questions;
      CREATE INDEX IF NOT EXISTS idx_agent_questions_status ON agent_questions(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_questions_from   ON agent_questions(from_agent_id, created_at);
    `,
  },
  {
    // Runs that survive a restart. A checkpoint is the native loop's
    // conversation and counters, rewritten after every tool result; it lives
    // in its own table because agent_runs is read with SELECT * by every
    // listing and a conversation can run to hundreds of KB.
    //
    // conditions: why a run is in the state it is in, as a JSON array of
    // { type, status, reason, message, last_transition_time }. `status` says
    // where the run is; a condition says what happened to get it there
    // (which model it settled on, that it was interrupted, why it aborted).
    version: 46,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_run_checkpoints (
        run_id     TEXT PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
        data       TEXT NOT NULL,
        resumes    INTEGER NOT NULL DEFAULT 0,
        saved_at   TEXT NOT NULL
      );
      ALTER TABLE agent_runs ADD COLUMN conditions TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    // Declarative workspaces. spec is a WorkspaceSpec (workspace-spec.ts):
    // repos to clone, files to seed, MCP servers and skills for every agent
    // that works in this workspace. The disk is the source of truth for what
    // is prepared; setup_* only records the last attempt, for display.
    version: 47,
    sql: `
      ALTER TABLE workspaces ADD COLUMN spec         TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE workspaces ADD COLUMN setup_status TEXT NOT NULL DEFAULT '';
      ALTER TABLE workspaces ADD COLUMN setup_error  TEXT NOT NULL DEFAULT '';
      ALTER TABLE workspaces ADD COLUMN setup_at     TEXT;
    `,
  },
  {
    // What the operator dismissed in the chief's office. The office rebuilds
    // its report list from agent_runs on every load, so without this a
    // dismissed failure came straight back. Keyed by run id; the run itself
    // is untouched.
    version: 48,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_office_dismissed (
        run_id       TEXT PRIMARY KEY,
        dismissed_at TEXT NOT NULL
      );
    `,
  },
  {
    // Kernl's own bugs, filed by the chief or the operator from a failed run,
    // published to GitHub only with the operator's OK. See kernl-bugs-service.ts.
    version: 49,
    sql: `
      CREATE TABLE IF NOT EXISTS kernl_bug_reports (
        id            TEXT PRIMARY KEY,
        fingerprint   TEXT NOT NULL UNIQUE,
        title         TEXT NOT NULL,
        area          TEXT NOT NULL DEFAULT '',
        diagnosis     TEXT NOT NULL DEFAULT '',
        repro         TEXT NOT NULL DEFAULT '',
        context_json  TEXT NOT NULL DEFAULT '{}',
        source        TEXT NOT NULL DEFAULT 'operator' CHECK(source IN ('chief','operator')),
        run_id        TEXT NOT NULL DEFAULT '',
        agent_id      TEXT NOT NULL DEFAULT '',
        occurrences   INTEGER NOT NULL DEFAULT 1,
        status        TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','published','fixed','dismissed')),
        issue_url     TEXT NOT NULL DEFAULT '',
        created_at    TEXT NOT NULL,
        last_seen_at  TEXT NOT NULL,
        published_at  TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_kernl_bugs_status ON kernl_bug_reports(status, last_seen_at);
      CREATE INDEX IF NOT EXISTS idx_kernl_bugs_run    ON kernl_bug_reports(run_id);
      -- Every run folded into a report, so a later diagnosis of any of them
      -- (the chief, after the operator reported it) lands on the same report.
      CREATE TABLE IF NOT EXISTS kernl_bug_runs (
        run_id TEXT PRIMARY KEY,
        bug_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kernl_bug_settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    // The fixed plot each office is built on in the 3D world ("col,row", see
    // assets/extensions/_shared/office-lots.ts). '' = no lot yet; the flows
    // service assigns and backfills it (syncLots).
    version: 50,
    sql: `
      ALTER TABLE agent_flows ADD COLUMN lot_id TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // Projects (src/modules/projects): an office can serve N projects, and a
    // run, its memory, learnings, inbox letters and schedules belong to at
    // most one. NULL = no project = behaviour before this migration.
    // per_project=1 with project_id NULL marks a schedule TEMPLATE that the
    // projects module clones once per project assigned to the office.
    version: 51,
    sql: `
      ALTER TABLE agent_runs         ADD COLUMN project_id TEXT;
      ALTER TABLE agent_memory       ADD COLUMN project_id TEXT;
      ALTER TABLE agent_learnings    ADD COLUMN project_id TEXT;
      ALTER TABLE agent_office_inbox ADD COLUMN project_id TEXT;
      ALTER TABLE agent_schedules    ADD COLUMN project_id TEXT;
      ALTER TABLE agent_schedules    ADD COLUMN per_project INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_agent_runs_project      ON agent_runs(project_id);
      CREATE INDEX IF NOT EXISTS idx_agent_memory_project    ON agent_memory(agent_id, project_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_learnings_project ON agent_learnings(agent_id, project_id);
      CREATE INDEX IF NOT EXISTS idx_agent_inbox_project     ON agent_office_inbox(to_agent_id, project_id, status);
    `,
  },
  {
    // Builtin agents stopped embedding their run goals (runs-service.ts): the
    // goal is a fixed string per agent and no similarity lookup reads them.
    // Drop the vectors already stored; the next VACUUM returns the space.
    version: 52,
    sql: `
      UPDATE agent_runs SET goal_embedding = NULL, goal_embedding_model = ''
       WHERE goal_embedding IS NOT NULL
         AND agent_id IN (SELECT id FROM agents WHERE builtin_handler IS NOT NULL AND builtin_handler <> '');
    `,
  },
  {
    // Office on/off switch. Separate from `active`, which deleteFlow and the
    // extension reinstall own and which means "deleted". A paused office keeps
    // its agents, schedules and lot; createRun refuses runs for its members.
    version: 53,
    sql: `
      ALTER TABLE agent_flows ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Chat attachments on a conversational memory entry: a JSON array of
    // attachment ids ('' = none), so the agent panel can show them and later
    // prompts can name them.
    version: 54,
    sql: `
      ALTER TABLE agent_memory ADD COLUMN attachments TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // A Kernl bug handed to the fixer agent (kernl-bugs-fix.ts): its own
    // worktree and branch, the run that worked on it, and what got committed.
    version: 55,
    sql: `
      CREATE TABLE IF NOT EXISTS kernl_bug_fixes (
        bug_id      TEXT PRIMARY KEY REFERENCES kernl_bug_reports(id) ON DELETE CASCADE,
        status      TEXT NOT NULL CHECK(status IN ('preparing','running','committing','ready','no_changes','failed','discarded')),
        branch      TEXT NOT NULL DEFAULT '',
        worktree    TEXT NOT NULL DEFAULT '',
        base_sha    TEXT NOT NULL DEFAULT '',
        run_id      TEXT NOT NULL DEFAULT '',
        commit_sha  TEXT NOT NULL DEFAULT '',
        files_json  TEXT NOT NULL DEFAULT '[]',
        summary     TEXT NOT NULL DEFAULT '',
        error       TEXT NOT NULL DEFAULT '',
        started_at  TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_kernl_bug_fixes_status ON kernl_bug_fixes(status);
    `,
  },
  {
    // The second opinion on an escalated question is a run of the read-only
    // investigator now (question-investigator.ts), not one chat call: it is
    // kept on the question so the card shows it again after a reload.
    // agent_system_agents: the kernel's own agents by role (the investigator).
    version: 56,
    sql: `
      ALTER TABLE agent_questions ADD COLUMN opinion_status TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN opinion_run_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN opinion_json TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN opinion_error TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN opinion_at TEXT;
      CREATE TABLE IF NOT EXISTS agent_system_agents (
        role     TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL
      );
    `,
  },
  {
    // Operator decisions (spec 2026-10-14): 'owed' = the operator chose an
    // option that leaves them a task; the question stays open until "Listo".
    // for_operator = asked straight to the operator (no chief triage).
    // reminded_at = last 24 h reminder. operator_messages = what the
    // operator-comms driver sent per channel, to update it and to map the
    // "Q<code> <n>" replies of text-only channels. Rebuilt for the CHECK.
    version: 57,
    sql: `
      CREATE TABLE agent_questions_new (
        id                TEXT PRIMARY KEY,
        from_agent_id     TEXT NOT NULL,
        flow_id           TEXT NOT NULL DEFAULT '',
        meeting_id        TEXT NOT NULL DEFAULT '',
        run_id            TEXT NOT NULL DEFAULT '',
        question          TEXT NOT NULL,
        context           TEXT NOT NULL DEFAULT '',
        options           TEXT NOT NULL DEFAULT '[]',
        status            TEXT NOT NULL DEFAULT 'pending'
                          CHECK(status IN ('triage','pending','owed','answered','dismissed')),
        selected_option   TEXT NOT NULL DEFAULT '',
        selected_index    INTEGER NOT NULL DEFAULT -1,
        answered_note     TEXT NOT NULL DEFAULT '',
        answered_at       TEXT,
        answered_by       TEXT NOT NULL DEFAULT '',
        chief_note        TEXT NOT NULL DEFAULT '',
        triage_started_at TEXT,
        created_at        TEXT NOT NULL,
        opinion_status    TEXT NOT NULL DEFAULT '',
        opinion_run_id    TEXT NOT NULL DEFAULT '',
        opinion_json      TEXT NOT NULL DEFAULT '',
        opinion_error     TEXT NOT NULL DEFAULT '',
        opinion_at        TEXT,
        owed_at           TEXT,
        reminded_at       TEXT,
        for_operator      INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO agent_questions_new
        (id, from_agent_id, flow_id, meeting_id, run_id, question, context, options, status,
         selected_option, selected_index, answered_note, answered_at, answered_by, chief_note,
         triage_started_at, created_at, opinion_status, opinion_run_id, opinion_json, opinion_error, opinion_at)
      SELECT id, from_agent_id, flow_id, meeting_id, run_id, question, context, options, status,
             selected_option, selected_index, answered_note, answered_at, answered_by, chief_note,
             triage_started_at, created_at, opinion_status, opinion_run_id, opinion_json, opinion_error, opinion_at
      FROM agent_questions;
      DROP TABLE agent_questions;
      ALTER TABLE agent_questions_new RENAME TO agent_questions;
      CREATE INDEX IF NOT EXISTS idx_agent_questions_status ON agent_questions(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_questions_from   ON agent_questions(from_agent_id, created_at);
      CREATE TABLE IF NOT EXISTS operator_messages (
        id          TEXT PRIMARY KEY,
        question_id TEXT NOT NULL,
        channel     TEXT NOT NULL,
        target      TEXT NOT NULL DEFAULT '',
        message_id  TEXT NOT NULL DEFAULT '',
        code        INTEGER NOT NULL,
        status      TEXT NOT NULL DEFAULT 'sent',
        created_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_operator_messages_q    ON operator_messages(question_id);
      CREATE INDEX IF NOT EXISTS idx_operator_messages_code ON operator_messages(code);
    `,
  },
  {
    // Embedding cache for the skill recommender (skill-vectors.ts): one
    // vector per skill and per agent, per embedding model, re-made only when
    // the hash of the embedded text changes.
    version: 58,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_skill_vectors (
        kind       TEXT NOT NULL,
        ref        TEXT NOT NULL,
        model      TEXT NOT NULL,
        text_hash  TEXT NOT NULL,
        vector     BLOB NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, ref, model)
      );
    `,
  },
  {
    // Per-agent trim of old tool results in the native loop (tool-loop.ts
    // compactOldToolResults): results stay whole for this many tool turns;
    // 0 never trims, for agents that keep citing what they read early.
    version: 59,
    sql: `ALTER TABLE agents ADD COLUMN keep_full_tool_turns INTEGER NOT NULL DEFAULT 3;`,
  },
  {
    // Which learnings a run's prompt actually carried (its own and other
    // agents' — shared = 1). Grading credits or blames exactly these instead
    // of every learning the agent had active. A row with learning_id = ''
    // marks a run whose prompt was recorded and carried none.
    version: 60,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_run_learnings (
        run_id      TEXT NOT NULL,
        learning_id TEXT NOT NULL,
        shared      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (run_id, learning_id)
      ) WITHOUT ROWID;
    `,
  },
  {
    // Every change in a learning's confidence, with the run that caused it:
    // the history behind "did this lesson help", and the time machine's view of
    // how an agent's knowledge firmed up or faded. `agent_id` is the agent whose
    // run moved it — another agent's, for a shared learning.
    version: 63,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_learning_confidence (
        learning_id TEXT NOT NULL,
        at          TEXT NOT NULL,
        before      REAL,
        after       REAL NOT NULL,
        delta       REAL NOT NULL DEFAULT 0,
        run_id      TEXT NOT NULL DEFAULT '',
        agent_id    TEXT NOT NULL DEFAULT '',
        cause       TEXT NOT NULL DEFAULT 'run'
      );
      CREATE INDEX IF NOT EXISTS idx_learning_confidence_learning ON agent_learning_confidence (learning_id, at);
      CREATE INDEX IF NOT EXISTS idx_learning_confidence_run ON agent_learning_confidence (run_id);
    `,
  },
  {
    // Who decided, and about what. answered_by only told chief from "human",
    // and an office orchestrator answering through the API counted as human:
    // answered_via/answered_actor keep the channel and the sender. subject_key
    // (`app#2653:a-b`) and category file every question under what it is about,
    // so a decision can be found again for the same subject or the same kind.
    version: 64,
    sql: `
      ALTER TABLE agent_questions ADD COLUMN subject_key    TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN category       TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN answered_via   TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN answered_actor TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_agent_questions_subject ON agent_questions (flow_id, subject_key, category, created_at);

      -- What past decisions of the same kind suggested for a question, and
      -- whether the operator then chose it: each category's measured precision.
      CREATE TABLE IF NOT EXISTS agent_question_suggestions (
        question_id   TEXT PRIMARY KEY,
        flow_id       TEXT NOT NULL DEFAULT '',
        category      TEXT NOT NULL DEFAULT '',
        label         TEXT NOT NULL,
        option_index  INTEGER NOT NULL DEFAULT -1,
        share         REAL NOT NULL DEFAULT 0,
        samples       INTEGER NOT NULL DEFAULT 0,
        precision     REAL,
        mode          TEXT NOT NULL DEFAULT 'suggest',
        outcome       TEXT NOT NULL DEFAULT '',
        created_at    TEXT NOT NULL,
        resolved_at   TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_question_suggestions_cat ON agent_question_suggestions (flow_id, category, resolved_at);

      -- Per office and category: off, suggest (default), or auto — answered
      -- by the precedent only while its measured precision holds.
      CREATE TABLE IF NOT EXISTS agent_decision_policies (
        flow_id        TEXT NOT NULL,
        category       TEXT NOT NULL,
        mode           TEXT NOT NULL DEFAULT 'suggest' CHECK (mode IN ('off','suggest','auto')),
        min_precision  REAL NOT NULL DEFAULT 0.97,
        min_samples    INTEGER NOT NULL DEFAULT 30,
        updated_at     TEXT NOT NULL,
        PRIMARY KEY (flow_id, category)
      );

      -- Something in the environment that blocks work (DEV down, a missing
      -- credential), open from valid_from until someone closes it. Agents that
      -- hit it join the open fact instead of asking again, and are woken when
      -- it closes.
      CREATE TABLE IF NOT EXISTS agent_env_facts (
        id          TEXT PRIMARY KEY,
        flow_id     TEXT NOT NULL DEFAULT '',
        key         TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        valid_from  TEXT NOT NULL,
        valid_to    TEXT,
        opened_by   TEXT NOT NULL DEFAULT '',
        closed_by   TEXT NOT NULL DEFAULT '',
        close_note  TEXT NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_env_facts_open ON agent_env_facts (flow_id, key) WHERE valid_to IS NULL;
      CREATE TABLE IF NOT EXISTS agent_env_blocks (
        fact_id     TEXT NOT NULL,
        agent_id    TEXT NOT NULL,
        subject_key TEXT NOT NULL DEFAULT '',
        run_id      TEXT NOT NULL DEFAULT '',
        note        TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL,
        woken_at    TEXT,
        PRIMARY KEY (fact_id, agent_id, subject_key)
      );
    `,
  },
  {
    // An office orchestrator reports the state of each work item it drives
    // (`app#42` → `merging`). A question remembers the state its item was in
    // when it was asked; once the item moves on, the question is stale: it is
    // dismissed by rule with the reason, and a late answer is refused instead
    // of acting on an item that is no longer where the question saw it.
    version: 65,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_subject_states (
        flow_id     TEXT NOT NULL DEFAULT '',
        subject_key TEXT NOT NULL,
        state       TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        updated_by  TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (flow_id, subject_key)
      );
      ALTER TABLE agent_questions ADD COLUMN subject_state     TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_questions ADD COLUMN superseded_reason TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // A work item an office keeps from moving: held until someone lifts it, or
    // snoozed until a time, with who placed it and why (an orchestrator's own
    // "keep waiting" snooze was invisible and could not be lifted). And the
    // letter types an office's orchestrator reads by code, with the fields each
    // must carry, so a malformed letter is refused when it is posted.
    version: 66,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_subject_holds (
        id              TEXT PRIMARY KEY,
        flow_id         TEXT NOT NULL DEFAULT '',
        subject_key     TEXT NOT NULL,
        kind            TEXT NOT NULL CHECK (kind IN ('hold','snooze')),
        until           TEXT,
        reason          TEXT NOT NULL DEFAULT '',
        owner           TEXT NOT NULL DEFAULT '',
        notify_agent_id TEXT NOT NULL DEFAULT '',
        created_at      TEXT NOT NULL,
        lifted_at       TEXT,
        lifted_by       TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_subject_holds_active ON agent_subject_holds (flow_id, subject_key, lifted_at);

      CREATE TABLE IF NOT EXISTS agent_letter_schemas (
        flow_id    TEXT NOT NULL,
        type       TEXT NOT NULL,
        schema     TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (flow_id, type)
      );
    `,
  },
  {
    // A user restricted to some offices sees the agents panel's totals over
    // their agents only (dashboard-queries.ts, `only`). Counting runs by
    // status and by trigger for a set of agents needs these to stay off the
    // table rows, which carry a goal embedding each.
    version: 67,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_agent_runs_agent_status  ON agent_runs(agent_id, status);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_agent_trigger ON agent_runs(agent_id, trigger_type);
    `,
  },
  {
    // Per-agent end-of-conversation compaction in the native loop
    // (tool-loop.ts handoffAtTokens): at this context size the model writes a
    // handoff and the conversation restarts from the task plus it. 0 = off.
    version: 68,
    sql: `ALTER TABLE agents ADD COLUMN handoff_at_tokens INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // What each extension last shipped for its agents, offices and chains
    // (shipped-defaults.ts): an update compares against it to keep the user's edits.
    version: 69,
    sql: `
      CREATE TABLE IF NOT EXISTS extension_shipped_defaults (
        kind         TEXT NOT NULL CHECK(kind IN ('agent','flow','chain')),
        item_key     TEXT NOT NULL,
        extension_id TEXT NOT NULL DEFAULT '',
        shipped      TEXT NOT NULL,
        updated_at   TEXT NOT NULL,
        PRIMARY KEY (kind, item_key)
      );
      CREATE INDEX IF NOT EXISTS idx_shipped_defaults_extension ON extension_shipped_defaults(extension_id);
    `,
  },
  {
    // Questions translated for the operator (services/question-texts.ts).
    // `source` is what was translated: a chief's note added later makes it stale.
    version: 70,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_question_texts (
        question_id TEXT NOT NULL REFERENCES agent_questions(id) ON DELETE CASCADE,
        lang        TEXT NOT NULL,
        source      TEXT NOT NULL,
        body        TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        PRIMARY KEY (question_id, lang)
      );
    `,
  },
  // NOTE: versions 38-40 were rename/back-compat migrations for the themed
  // Spanish naming scheme. They are gone — the neutral names are seeded
  // directly (ranks-seeder.ts, top-agent-seeder.ts), so a fresh install is
  // correct with no rewrite step. The version numbers stay burned so a dev
  // DB that already recorded them can never shadow a future migration.
  //
  // NOTE: versions 61 and 62 are burned too. They belonged to a learning
  // import from other instances that was removed before any release; a dev
  // DB may have recorded them. The next migration is 71.
];
