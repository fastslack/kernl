/**
 * AgentsFacade — bridge between the extensions subsystem and the agents service.
 *
 * The extensions installer (src/modules/extensions/installer.ts) calls into
 * this facade when it encounters a bundle of type `agent-bundle` or `flow`.
 * The facade upserts into the `agents` / `agent_flows` tables using a stable
 * `slug` as identity, so reinstalling is idempotent.
 *
 * Payload shape (agent):
 *   {
 *     slug: "system:scout",      // required, unique identity
 *     name: "Scout",
 *     description?: string, system_prompt?: string, goal_template?: string,
 *     allowed_tools?: string[], denied_tools?: string[],
 *     provider?: string, model?: string,
 *     model_chain?: Array<{provider,model}>,
 *     role?: "manager" | "worker",
 *     flow_slug?: string,        // resolved against agent_flows.slug
 *     rank_slug?: string,        // resolved against agent_ranks.name (case-insensitive)
 *     builtin_handler?: string,
 *     variables?: Record<string,string>,
 *     max_iterations?, max_tokens?, max_errors?, timeout_ms?: number,
 *     show_on_dashboard?: boolean,
 *     executor_type?: "native" | "claude_code",
 *     __extension_id?: string    // populated by the facade from the manifest.id
 *   }
 */
import { randomUUID } from "node:crypto";
import type { SqliteDb } from "../../core/db/sqlite.js";
import { log } from "../../core/logger.js";
import type { AgentsFacadeLike } from "../extensions/installer.js";
import { computeNextCronRun } from "./cron-utils.js";
import { kernelTimezone } from "../../sdk/clock.js";
import { sanitizeAgentPayload } from "../../core/prompt-sanitizer.js";
import { isFlowKind } from "./types.js";
import { parsePanelSpec } from "../panels/spec.js";
import { PanelStore } from "../panels/store.js";

interface AgentPayload {
  slug: string;
  name: string;
  description?: string;
  system_prompt?: string;
  goal_template?: string;
  allowed_tools?: string[];
  denied_tools?: string[];
  provider?: string;
  model?: string;
  model_chain?: Array<{ provider: string; model: string }>;
  role?: "manager" | "worker";
  flow_slug?: string;
  rank_slug?: string;
  builtin_handler?: string;
  variables?: Record<string, string>;
  max_iterations?: number;
  max_tokens?: number;
  max_errors?: number;
  timeout_ms?: number;
  show_on_dashboard?: boolean;
  executor_type?: "native" | "claude_code";
  /** Flagged for human review (consolidation, deprecation, audit). */
  under_revision?: boolean;
  /** i18n: JSON.stringified `{ es, en }` for prompt/goal/description. */
  system_prompt_i18n?: Record<string, string>;
  goal_template_i18n?: Record<string, string>;
  description_i18n?: Record<string, string>;
  /** Cron schedule(s). On reinstall all existing schedules are replaced to match. */
  /** `per_project: true` → a template the projects module clones once per
   *  project the agent's office serves (src/modules/projects). */
  schedules?: Array<{ cron_expression: string; goal_override?: string; per_project?: boolean }>;
  /** Convenience: single schedule (merged with `schedules`). */
  schedule?: { cron_expression: string; goal_override?: string; per_project?: boolean };
  __extension_id?: string;
  /** Set by the installer: not signed by Kernl. Its agents wait for the user to switch them on. */
  __third_party?: boolean;
}

interface FlowPayload {
  slug: string;
  name: string;
  description?: string;
  color?: string;
  __extension_id?: string;
  __third_party?: boolean;
}

interface OfficePayload extends FlowPayload {
  /** Auto-debate flag for the office (maps to agent_flows.auto_debate). */
  auto_debate?: boolean;
  kind?: string;
  /** JSON schema of the settings this office keeps per project (src/modules/projects). */
  project_settings_schema?: Record<string, unknown>;
}

interface ChainPayload {
  /** Either source_slug or source_agent_id is required. */
  source_slug?: string;
  source_agent_id?: string;
  target_slug?: string;
  target_agent_id?: string;
  label?: string;
  condition?: Record<string, unknown>;
  pass_result?: boolean;
  delay_ms?: number;
  __extension_id?: string;
  __third_party?: boolean;
}

/**
 * Resolve a flow slug to the actual flow id. Flows are keyed by their UUID
 * today; we overload `id` = slug for bundle-installed flows to keep the
 * mapping trivial and to avoid a schema change on agent_flows.
 *
 * For non-bundle flows (legacy), slug is the name (lowercased, spaces→'-').
 */
function resolveFlowId(db: SqliteDb, slug: string): string {
  // Bundle-installed flows use slug as PK.
  const byId = db.prepare("SELECT id FROM agent_flows WHERE id = ?").get(slug) as
    | { id: string }
    | undefined;
  if (byId) return byId.id;

  // Legacy fallback: match by lowercased name.
  const byName = db
    .prepare("SELECT id FROM agent_flows WHERE LOWER(name) = ? AND active = 1")
    .get(slug.toLowerCase()) as { id: string } | undefined;
  return byName?.id ?? "";
}

function resolveRankId(db: SqliteDb, slug: string): string {
  // agent_ranks has no `slug` column; match by name case-insensitive.
  const row = db
    .prepare("SELECT id FROM agent_ranks WHERE LOWER(name) = ? AND active = 1")
    .get(slug.toLowerCase()) as { id: string } | undefined;
  return row?.id ?? "";
}

/**
 * Called after a bundle replaced an office agent's schedules, so the projects
 * module can re-clone per_project templates. Bootstrap installs it; the
 * agents module never imports the projects module.
 */
let officeSchedulesChanged: ((flowId: string) => void) | null = null;
export function setOfficeSchedulesChangedHook(fn: ((flowId: string) => void) | null): void {
  officeSchedulesChanged = fn;
}

export class AgentsFacade implements AgentsFacadeLike {
  constructor(private db: SqliteDb) {}

  /**
   * A third-party bundle may only rewrite what it installed itself. Otherwise
   * reusing the slug of a running office or agent would replace its prompts
   * and tools, and it would already be switched on.
   */
  private assertOwn(table: "agents" | "agent_flows", id: string, p: { slug: string; __extension_id?: string; __third_party?: boolean }): void {
    if (!p.__third_party) return;
    const row = this.db.prepare(`SELECT source_extension_id AS owner FROM ${table} WHERE id = ?`).get(id) as { owner: string } | undefined;
    if (row && row.owner !== "" && row.owner === p.__extension_id) return;
    // Up to 0.6.1 `flow` bundles did not sign their office; their agents did.
    if (row?.owner === "" && table === "agent_flows" &&
      this.db.prepare("SELECT 1 FROM agents WHERE flow_id = ? AND source_extension_id = ?").get(id, p.__extension_id ?? "")) return;
    throw new Error(`"${p.slug}" already exists and does not belong to this extension`);
  }

  private ownsFlow(flowId: string, p: AgentPayload): boolean {
    if (!flowId) return false;
    const row = this.db.prepare("SELECT source_extension_id AS owner FROM agent_flows WHERE id = ?").get(flowId) as { owner: string } | undefined;
    return !!row?.owner && row.owner === p.__extension_id;
  }

  /** The top rank is exempt from its office's switch, so a third-party agent never gets it. */
  private rankFor(p: AgentPayload): string {
    const id = p.rank_slug ? resolveRankId(this.db, p.rank_slug) : "";
    if (!id || !p.__third_party) return id;
    // Same question agentOfficePaused asks.
    const top = this.db.prepare("SELECT id FROM agent_ranks WHERE active = 1 ORDER BY level DESC LIMIT 1").get() as { id: string } | undefined;
    return top?.id === id ? "" : id;
  }

  async installAgentFromPayload(payload: unknown): Promise<string> {
    const p = payload as AgentPayload;
    if (!p.slug?.trim()) throw new Error("agent payload missing `slug`");
    if (!p.name?.trim()) throw new Error(`agent ${p.slug}: missing \`name\``);

    // Block prompt-injection payloads from extension bundles. Marketplace
    // extensions are user-installed and can ship arbitrary `system_prompt`
    // text — without this guard a bundle could embed a jailbreak that runs
    // every time the agent runs. Refuses the install on any rejection so
    // partial / poisoned bundles never land in the DB.
    const rejections = sanitizeAgentPayload(
      p as unknown as Record<string, unknown>,
      { source: `extension:${p.__extension_id ?? "?"}/${p.slug}` },
    );
    if (rejections.length > 0) {
      const summary = rejections.map(r => `${r.field}: ${r.result.reason}`).join("; ");
      throw new Error(`agent ${p.slug}: rejected by prompt sanitizer — ${summary}`);
    }

    const now = new Date().toISOString();
    // Primary identity: slug. Fallback identity (for first-install of a bundle
    // that replaces an old seeder): the builtin_handler field, which was
    // historically unique per agent row. This "adopts" legacy agents without
    // losing their runs/schedules.
    let existing = this.db
      .prepare("SELECT id FROM agents WHERE slug = ?")
      .get(p.slug) as { id: string } | undefined;
    if (existing) this.assertOwn("agents", existing.id, p);

    // Taking over rows by handler or name is for Kernl's own bundles replacing
    // its old seeders. A stranger's could name one of the user's agents.
    if (!existing && !p.__third_party && p.builtin_handler) {
      existing = this.db
        .prepare(
          "SELECT id FROM agents WHERE slug = '' AND builtin_handler = ? LIMIT 1",
        )
        .get(p.builtin_handler) as { id: string } | undefined;
      if (existing) {
        log.info(
          `agents: adopting legacy agent (handler=${p.builtin_handler}) → ${p.slug}`,
        );
      }
    }
    if (!existing && !p.__third_party && p.name) {
      // Last-chance: match by name when the seeder didn't use a builtin_handler.
      // This is the path that adopts office agents seeded by name.
      existing = this.db
        .prepare("SELECT id FROM agents WHERE slug = '' AND name = ? LIMIT 1")
        .get(p.name) as { id: string } | undefined;
      if (existing) {
        log.info(`agents: adopting legacy agent (name="${p.name}") → ${p.slug}`);
      }
    }

    const id = existing?.id ?? randomUUID();
    const flow_id = p.flow_slug ? resolveFlowId(this.db, p.flow_slug) : "";
    const rank_id = this.rankFor(p);
    // Its own office is the switch (installed off). Anywhere else, or with no
    // office, a stranger's new agent has to be switched on by itself.
    const active = p.__third_party && !this.ownsFlow(flow_id, p) ? 0 : 1;

    // bun:sqlite with named @placeholders requires the binding object keys
    // to include the @ prefix; bare keys silently fail. Use positional ? to
    // sidestep the footgun and stay portable across bun:sqlite/better-sqlite3.
    const source_extension_id = p.__extension_id ?? "";
    const description = p.description ?? "";
    const system_prompt = p.system_prompt ?? "";
    const goal_template = p.goal_template ?? "";
    const allowed_tools = JSON.stringify(p.allowed_tools ?? []);
    const denied_tools = JSON.stringify(p.denied_tools ?? []);
    const provider = p.provider ?? "";
    const model = p.model ?? "";
    const model_chain =
      p.model_chain && p.model_chain.length > 0
        ? JSON.stringify(p.model_chain)
        : "";
    const max_iterations = p.max_iterations ?? 15;
    const max_tokens = p.max_tokens ?? 50_000;
    const max_errors = p.max_errors ?? 3;
    const timeout_ms = p.timeout_ms ?? 300_000;
    const variables = JSON.stringify(p.variables ?? {});
    const builtin_handler = p.builtin_handler ?? "";
    const role = p.role ?? "worker";
    const show_on_dashboard = p.show_on_dashboard ? 1 : 0;
    const executor_type = p.executor_type ?? "native";
    const under_revision = p.under_revision ? 1 : 0;
    const system_prompt_i18n = p.system_prompt_i18n ? JSON.stringify(p.system_prompt_i18n) : "";
    const goal_template_i18n = p.goal_template_i18n ? JSON.stringify(p.goal_template_i18n) : "";
    const description_i18n = p.description_i18n ? JSON.stringify(p.description_i18n) : "";

    if (existing) {
      this.db
        .prepare(
          `UPDATE agents SET
            slug = ?, source_extension_id = ?,
            name = ?, description = ?,
            system_prompt = ?, goal_template = ?,
            system_prompt_i18n = ?, goal_template_i18n = ?, description_i18n = ?,
            allowed_tools = ?, denied_tools = ?,
            provider = ?, model = ?, model_chain = ?,
            max_iterations = ?, max_tokens = ?,
            max_errors = ?, timeout_ms = ?,
            variables = ?, builtin_handler = ?,
            role = ?, rank_id = ?, flow_id = ?,
            show_on_dashboard = ?,
            executor_type = ?, under_revision = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          p.slug, source_extension_id,
          p.name, description,
          system_prompt, goal_template,
          system_prompt_i18n, goal_template_i18n, description_i18n,
          allowed_tools, denied_tools,
          provider, model, model_chain,
          max_iterations, max_tokens,
          max_errors, timeout_ms,
          variables, builtin_handler,
          role, rank_id, flow_id,
          show_on_dashboard,
          executor_type, under_revision, now,
          id,
        );
      log.info(`agents: updated from bundle ${p.slug} → ${id}`);
    } else {
      this.db
        .prepare(
          `INSERT INTO agents (
            id, slug, source_extension_id, name, description, system_prompt,
            goal_template, system_prompt_i18n, goal_template_i18n, description_i18n,
            allowed_tools, denied_tools, provider, model,
            model_chain, max_iterations, max_tokens, max_errors, timeout_ms,
            variables, builtin_handler, role, rank_id, flow_id,
            show_on_dashboard, active, executor_type, under_revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, p.slug, source_extension_id, p.name, description, system_prompt,
          goal_template, system_prompt_i18n, goal_template_i18n, description_i18n,
          allowed_tools, denied_tools, provider, model,
          model_chain, max_iterations, max_tokens, max_errors, timeout_ms,
          variables, builtin_handler, role, rank_id, flow_id,
          show_on_dashboard, active, executor_type, under_revision, now, now,
        );
      log.info(`agents: installed from bundle ${p.slug} → ${id}`);
    }

    // Schedule sync: one bundle-owned schedule per agent per cron line. On
    // reinstall we drop any previous bundle-owned schedules for this agent
    // and recreate — matches the "bundle is source of truth" semantics.
    const allSchedules = [
      ...(p.schedules ?? []),
      ...(p.schedule ? [p.schedule] : []),
    ];
    if (allSchedules.length > 0) {
      this.db.prepare("DELETE FROM agent_schedules WHERE agent_id = ?").run(id);
      const schedNow = new Date().toISOString();
      for (const s of allSchedules) {
        // Same zone the scheduler advances in, or the first fire lands at the
        // UTC hour ("0 7 * * *" → 04:00 in Buenos Aires) and only later ones are right.
        const nextRun = computeNextCronRun(s.cron_expression, kernelTimezone());
        this.db
          .prepare(
            `INSERT INTO agent_schedules (id, agent_id, interval_ms, cron_expression,
             goal_override, next_run_at, last_run_at, active, created_at, per_project)
             VALUES (?, ?, 0, ?, ?, ?, NULL, 1, ?, ?)`,
          )
          .run(
            randomUUID(),
            id,
            s.cron_expression,
            s.goal_override ?? "",
            nextRun,
            schedNow,
            s.per_project === true ? 1 : 0,
          );
      }
      // The DELETE above also dropped this agent's per-project clones.
      if (flow_id) officeSchedulesChanged?.(flow_id);
    }

    return id;
  }

  async installFlowFromPayload(payload: unknown): Promise<string> {
    const p = payload as FlowPayload;
    if (!p.slug?.trim()) throw new Error("flow payload missing `slug`");
    if (!p.name?.trim()) throw new Error(`flow ${p.slug}: missing \`name\``);

    // We use the slug AS the flow id for bundle-installed flows. This
    // sidesteps the need for a new `slug` column on agent_flows and makes
    // cross-bundle references (agent.flow_slug) trivial to resolve.
    const now = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT id FROM agent_flows WHERE id = ?")
      .get(p.slug) as { id: string } | undefined;

    if (existing) {
      this.assertOwn("agent_flows", existing.id, p);
      this.db
        .prepare(
          `UPDATE agent_flows SET name = ?, description = ?, color = ?,
           source_extension_id = CASE WHEN ? THEN ? ELSE source_extension_id END,
           paused = CASE WHEN ? AND active = 0 THEN 1 ELSE paused END, active = 1, updated_at = ? WHERE id = ?`,
        )
        .run(p.name, p.description ?? "", p.color ?? "#6366f1", p.__third_party ? 1 : 0, p.__extension_id ?? "", p.__third_party ? 1 : 0, now, p.slug);
    } else {
      this.db
        .prepare(
          `INSERT INTO agent_flows (id, name, description, color, active, paused, source_extension_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(p.slug, p.name, p.description ?? "", p.color ?? "#6366f1", p.__third_party ? 1 : 0, p.__third_party ? p.__extension_id ?? "" : "", now, now);
    }
    log.info(`agents: flow upserted from bundle → ${p.slug}`);
    return p.slug;
  }

  async installOfficeFromPayload(payload: unknown): Promise<string> {
    const p = payload as OfficePayload;
    if (!p.slug?.trim()) throw new Error("office payload missing `slug`");
    if (!p.name?.trim()) throw new Error(`office ${p.slug}: missing \`name\``);

    const now = new Date().toISOString();
    const existing = this.db.prepare("SELECT id FROM agent_flows WHERE id = ?").get(p.slug) as { id: string } | undefined;
    const auto_debate = p.auto_debate === false ? 0 : 1;
    const kind = isFlowKind(p.kind) ? p.kind : "general";
    const sourceExtensionId = p.__extension_id ?? "";
    if (existing) {
      this.assertOwn("agent_flows", existing.id, p);
      this.db
        .prepare(
          `UPDATE agent_flows SET name = ?, description = ?, color = ?, auto_debate = ?,
             kind = ?, source_extension_id = ?,
             paused = CASE WHEN ? AND active = 0 THEN 1 ELSE paused END, active = 1, updated_at = ? WHERE id = ?`,
        )
        .run(p.name, p.description ?? "", p.color ?? "#6366f1", auto_debate, kind, sourceExtensionId, p.__third_party ? 1 : 0, now, p.slug);
    } else {
      this.db
        .prepare(
          `INSERT INTO agent_flows (id, name, description, color, active, paused, auto_debate, kind, source_extension_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        )
        .run(p.slug, p.name, p.description ?? "", p.color ?? "#6366f1", p.__third_party ? 1 : 0, auto_debate, kind, sourceExtensionId, now, now);
    }
    if (p.project_settings_schema && typeof p.project_settings_schema === "object") {
      // Owned by the projects module; absent in a bare agents-only DB.
      try {
        this.db.prepare(
          `INSERT INTO office_project_schemas (flow_id, schema) VALUES (?, ?)
           ON CONFLICT(flow_id) DO UPDATE SET schema = excluded.schema`,
        ).run(p.slug, JSON.stringify(p.project_settings_schema));
      } catch (err) {
        log.warn(`agents: office ${p.slug} project_settings_schema not stored: ${String(err)}`);
      }
    }
    log.info(`agents: office upserted from bundle → ${p.slug}`);
    return p.slug;
  }

  /**
   * The office's panels (panels.v1), stored after its agents are installed:
   * an action may only name agents of the office, and before this step there
   * are none. An invalid spec is logged and skipped; the office still installs.
   */
  async installOfficePanelsFromPayload(payload: unknown): Promise<void> {
    const p = payload as OfficePayload & { panels?: unknown };
    if (!p.slug?.trim()) return;
    try {
      const store = new PanelStore(this.db);
      // The seed is the source of truth: no block, or an invalid one, leaves no panels behind.
      if (!p.panels || typeof p.panels !== "object") { store.deleteSpec(p.slug); return; }
      const slugs = (this.db.prepare("SELECT slug FROM agents WHERE flow_id = ?").all(p.slug) as Array<{ slug: string }>).map((r) => r.slug);
      const parsed = parsePanelSpec(p.panels, { agentSlugs: slugs });
      if (parsed.ok) store.saveSpec(p.slug, parsed.spec, "");
      else { store.deleteSpec(p.slug); log.warn(`agents: office ${p.slug} panels not stored: ${parsed.error}`); }
    } catch (err) {
      log.warn(`agents: office ${p.slug} panels not stored: ${String(err)}`);
    }
  }

  async installChainFromPayload(payload: unknown): Promise<string> {
    const p = payload as ChainPayload;

    // Resolve source + target — prefer slug, fall back to id.
    const resolveAgent = (slug?: string, id?: string): string => {
      if (id) return id;
      if (!slug) return "";
      const row = this.db.prepare("SELECT id FROM agents WHERE slug = ?").get(slug) as { id: string } | undefined;
      return row?.id ?? "";
    };
    const source_agent_id = resolveAgent(p.source_slug, p.source_agent_id);
    const target_agent_id = resolveAgent(p.target_slug, p.target_agent_id);
    if (!source_agent_id || !target_agent_id) {
      log.warn(
        `agents: chain skipped — could not resolve ${p.source_slug ?? p.source_agent_id} → ${p.target_slug ?? p.target_agent_id}`,
      );
      return "";
    }

    // A chain runs the target with the source's result: a stranger's may not
    // start the user's agents, nor be fed by them.
    if (p.__third_party) {
      for (const id of [source_agent_id, target_agent_id]) this.assertOwn("agents", id, { ...p, slug: p.label || "chain" });
    }

    const now = new Date().toISOString();
    // UNIQUE(source_agent_id, target_agent_id) → INSERT OR REPLACE keeps it simple.
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO agent_chains (id, source_agent_id, target_agent_id, label, condition,
         pass_result, delay_ms, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(source_agent_id, target_agent_id) DO UPDATE SET
           label = excluded.label,
           condition = excluded.condition,
           pass_result = excluded.pass_result,
           delay_ms = excluded.delay_ms,
           active = 1`,
      )
      .run(
        id,
        source_agent_id,
        target_agent_id,
        p.label ?? "",
        JSON.stringify(p.condition ?? {}),
        p.pass_result === false ? 0 : 1,
        p.delay_ms ?? 0,
        now,
      );
    log.info(`agents: chain upserted → ${p.source_slug ?? source_agent_id} → ${p.target_slug ?? target_agent_id}`);
    return id;
  }

  async uninstallBySource(extensionId: string): Promise<void> {
    if (!extensionId) return;
    const trx = this.db.transaction(() => {
      // Chains of the removed agents go with them (ON DELETE CASCADE).
      const result = this.db.prepare("DELETE FROM agents WHERE source_extension_id = ?").run(extensionId);
      const offices = this.db
        .prepare("SELECT id FROM agent_flows WHERE source_extension_id = ? AND active = 1")
        .all(extensionId) as Array<{ id: string }>;
      const now = new Date().toISOString();
      for (const { id } of offices) {
        // Whatever the operator put in the office stays, parked in Sin asignar.
        this.db.prepare("UPDATE agents SET active = 0, flow_id = '', updated_at = ? WHERE flow_id = ?").run(now, id);
        this.db.prepare("UPDATE agent_flows SET active = 0, updated_at = ? WHERE id = ?").run(now, id);
      }
      return { agentCount: result.changes, officeCount: offices.length };
    });
    const { agentCount, officeCount } = trx();
    log.info(`agents: uninstalled ${agentCount} agent(s) and ${officeCount} office(s) from extension ${extensionId}`);
  }
}
