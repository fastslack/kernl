import { saveRunResult } from "./run-result.js";
import { log } from "../../core/logger.js";
import { isoNow } from "../../core/helpers.js";
import { computeNextCronRun } from "./cron-utils.js";
import type { EventBus } from "../../core/event-bus.js";
import type { SystemRegistry } from "../../core/system-registry.js";
import type { AgentService } from "./service.js";
import type { AgentExecutor } from "./executor.js";
import type { BuiltinHandler } from "./builtin-handlers.js";
import { normalizeDriverResult, driverThrewOutcome } from "./driver-result.js";
import { resolveGoal } from "./executor.js";
import { resumeRun } from "./run-resume.js";
import { getClaudeModelLimit, isClaudeUsageLimitStop } from "../../sdk/claude-limits.js";

/**
 * How long after start() the interrupted runs resume. Sandbox-agent tools are
 * injected into the executor right after the scheduler starts; a resumed run
 * resolves its tools when it begins, so it waits for them.
 */
const RESUME_DELAY_MS = 5_000;

/** Scheduled LLM runs allowed in flight at once. */
const MAX_SCHEDULED_RUNS = 4;
const MAX_BUILTIN_RUNS = 4;

export class AgentScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  /** Agents with a scheduled LLM run in flight: runs go out without blocking the tick. */
  private inFlight = new Set<string>();
  // Handlers of one extension may share cursors and remote rate limits.
  private builtinGroups = new Set<string>();
  private builtinAgents = new Set<string>();
  private waitingForBuiltin = false;
  private waitingForLlm = false;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private registryId: string | null = null;
  private cleanupRegistryId: string | null = null;
  private builtinHandlers = new Map<string, BuiltinHandler>();
  private pendingResumes: string[] = [];
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private service: AgentService,
    private executor: AgentExecutor,
    private events: EventBus,
    private pollIntervalMs: number,
    private timezone: string,
    private systemRegistry?: SystemRegistry,
    private learningCleanupIntervalMs: number = 3_600_000,
    private learningMinConfidence: number = 0.15,
  ) {}

  /** Runs left in flight by the last process, to continue once start() runs. */
  setPendingResumes(runIds: string[]): void {
    this.pendingResumes = [...runIds];
  }

  /** Register builtin handlers (called from bootstrap) */
  setBuiltinHandlers(handlers: Map<string, BuiltinHandler>): void {
    this.builtinHandlers = handlers;
  }

  start(): void {
    if (this.timer) return;

    // A demo or test kernel that should only do what it is asked: no scheduled
    // runs (the extensions' pollers, digests, watchers). Manual runs, chains
    // and triggers still work.
    if (process.env.AGENTS_SCHEDULER?.trim().toLowerCase() === "off") {
      log.info("Agent scheduler off (AGENTS_SCHEDULER=off): scheduled runs will not fire");
      return;
    }

    log.info(`Agent scheduler started (poll every ${this.pollIntervalMs}ms)`);

    if (this.systemRegistry) {
      this.registryId = this.systemRegistry.register({
        name: "Agent Polling",
        type: "interval",
        module: "agents",
        description: `Polls for due agent schedules every ${this.pollIntervalMs}ms`,
        intervalMs: this.pollIntervalMs,
      });
    }

    this.timer = setInterval(() => this.tick(), this.pollIntervalMs);
    this.timer.unref();

    if (this.pendingResumes.length > 0) {
      this.resumeTimer = setTimeout(() => this.resumeInterrupted(), RESUME_DELAY_MS);
    }

    // Periodic cleanup of low-confidence learnings (dead knowledge hygiene)
    if (this.learningCleanupIntervalMs > 0) {
      if (this.systemRegistry) {
        this.cleanupRegistryId = this.systemRegistry.register({
          name: "Agent Learning Cleanup",
          type: "interval",
          module: "agents",
          description: `Deactivates learnings with confidence < ${this.learningMinConfidence} every ${Math.round(this.learningCleanupIntervalMs / 60000)}min`,
          intervalMs: this.learningCleanupIntervalMs,
        });
      }
      this.cleanupTimer = setInterval(() => this.cleanupLearningsTick(), this.learningCleanupIntervalMs);
      this.cleanupTimer.unref();
    }
  }

  /**
   * Continue the runs recovered at startup. One that can't be resumed (agent
   * deactivated meanwhile, unreadable checkpoint) would otherwise sit in
   * `running` forever, so it is failed with the reason.
   */
  private resumeInterrupted(): void {
    this.resumeTimer = null;
    const ids = this.pendingResumes;
    this.pendingResumes = [];
    for (const runId of ids) {
      const outcome = resumeRun({ service: this.service, executor: this.executor, events: this.events }, runId, "automatic");
      if (!outcome.ok) {
        log.warn(`Agent scheduler: could not resume run ${runId}: ${outcome.error}`);
        this.service.updateRun(runId, {
          status: "failed",
          error: `Interrupted by a kernel restart and not resumable: ${outcome.error}`,
          completed_at: isoNow(),
        });
      }
    }
  }

  stop(): void {
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.drainTimer = null;
    this.waitingForBuiltin = this.waitingForLlm = false;
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      if (this.registryId) {
        this.systemRegistry?.updateStatus(this.registryId, "stopped");
      }
      log.info("Agent scheduler stopped");
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
      if (this.cleanupRegistryId) {
        this.systemRegistry?.updateStatus(this.cleanupRegistryId, "stopped");
      }
    }
  }

  private cleanupLearningsTick(): void {
    try {
      if (this.cleanupRegistryId) this.systemRegistry?.recordRun(this.cleanupRegistryId);
      const agents = this.service.listAgents();
      let totalDeactivated = 0;
      for (const a of agents) {
        totalDeactivated += this.service.cleanupLowConfidenceLearnings(a.id, this.learningMinConfidence);
      }
      if (totalDeactivated > 0) {
        log.info(`Agent learning cleanup: deactivated ${totalDeactivated} low-confidence learnings`);
      }
    } catch (err) {
      log.warn(`Agent learning cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Re-read due rows when capacity returns. Never retain a stale queue across edits or stop(). */
  private drainDue(): void {
    if (!this.timer || this.drainTimer) return;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      void this.tick();
    }, 0);
    this.drainTimer.unref();
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.waitingForBuiltin = this.waitingForLlm = false;

    try {
      if (this.registryId) this.systemRegistry?.recordRun(this.registryId);

      const due = this.service.getDueSchedules();

      for (const schedule of due) {
        try {
          if (this.builtinAgents.has(schedule.agent_id)) {
            this.waitingForBuiltin = true;
            continue;
          }
          const agent = this.service.getAgent(schedule.agent_id);
          if (!agent || !agent.active || this.service.isAgentOfficePaused(agent.id)) {
            // Advance next_run_at even if agent is inactive or its office is
            // paused, so resuming doesn't fire a backlog of missed slots.
            const nextRun = this.computeNextRun(schedule.cron_expression, schedule.interval_ms);
            this.service.updateScheduleNextRun(schedule.id, nextRun, isoNow());
            continue;
          }

          // The circuit breaker lives in AgentService.recordRunOutcome(): once
          // it trips, the agent row itself is `active = 0` and the guard above
          // already skipped it. The schedule row stays active on purpose, so
          // reactivating the agent resumes it on the next slot.

          // A project schedule only runs while its project is active and still
          // served by the agent's office; otherwise skip this slot quietly.
          if (schedule.project_id) {
            const gate = this.service.getProjectGate();
            const verdict = gate
              ? gate.check(agent.flow_id ?? "", schedule.project_id)
              : { ok: false as const, error: "projects module unavailable" };
            if (!verdict.ok) {
              log.debug(`Agent scheduler: skipping schedule ${schedule.id} — ${verdict.error}`);
              const nextRun = this.computeNextRun(schedule.cron_expression, schedule.interval_ms);
              this.service.updateScheduleNextRun(schedule.id, nextRun, isoNow());
              continue;
            }
          }

          const builtin = agent.builtin_handler && this.builtinHandlers.has(agent.builtin_handler);
          const group = builtin ? agent.builtin_handler.split(":", 1)[0] : "";
          if (builtin && (this.builtinGroups.has(group) || this.builtinGroups.size >= MAX_BUILTIN_RUNS)) {
            this.waitingForBuiltin = true;
            continue;
          }
          if (builtin && this.inFlight.has(agent.id)) {
            this.waitingForLlm = true;
            continue;
          }

          // The office may say this slot has nothing to work on (no data yet, a
          // blocker only the operator clears): skip it, it comes back by itself.
          const precheck = this.service.checkScheduledSlot(agent, schedule.project_id ?? null);
          if (precheck) {
            log.info(`Agent scheduler: "${agent.name}" skipped — ${precheck.reason}`);
            const nextRun = this.computeNextRun(schedule.cron_expression, schedule.interval_ms);
            this.service.updateScheduleNextRun(schedule.id, nextRun, isoNow());
            this.events.emit("agent.schedule.skipped", {
              agent_id: agent.id, schedule_id: schedule.id, project_id: schedule.project_id ?? null, reason: precheck.reason,
            });
            continue;
          }

          if (builtin) {
            void this.runBuiltinSlot(agent, schedule, group);
            continue;
          } else {
            // An LLM run can take an hour. Awaiting it here held every other due
            // schedule (other offices included) until it finished, so runs go out
            // in parallel — at most MAX_SCHEDULED_RUNS at once, never two of the
            // same agent. A schedule that finds no free slot stays due and goes
            // out on a later tick; one whose agent is still running skips the slot.
            if (this.inFlight.has(agent.id)) {
              const skipTo = this.computeNextRun(schedule.cron_expression, schedule.interval_ms);
              this.service.updateScheduleNextRun(schedule.id, skipTo, isoNow());
              continue;
            }
            if (this.inFlight.size >= MAX_SCHEDULED_RUNS) {
              this.waitingForLlm = true;
              continue;
            }
            // Over its usage limit: the slot stays due and goes out once the limit lifts,
            // instead of failing now and waiting for the next slot.
            if (agent.executor_type === "claude_code" && getClaudeModelLimit(agent.model || "claude-opus-4-6") !== null) continue;
            this.inFlight.add(agent.id);
            this.executeLlm(agent, schedule)
              .catch((err) => {
                const msg = err instanceof Error ? err.message : String(err);
                log.error(`Agent scheduler: schedule ${schedule.id} (agent "${schedule.agent_name ?? schedule.agent_id}") failed: ${msg}`);
              })
              .finally(() => {
                this.inFlight.delete(agent.id);
                if (this.waitingForLlm) this.drainDue();
              });
          }

          // Advance next_run_at
          const nextRun = this.computeNextRun(schedule.cron_expression, schedule.interval_ms);
          this.service.updateScheduleNextRun(schedule.id, nextRun, isoNow());

          this.events.emit("data.changed", { module: "agents", action: "schedule_run" });
        } catch (err) {
          // Error objects don't always have enumerable props — pull the
          // message explicitly so the log is actually useful.
          const msg = err instanceof Error ? err.message : String(err);
          log.error(`Agent scheduler: schedule ${schedule.id} (agent "${schedule.agent_name ?? schedule.agent_id}") failed: ${msg}`);

          // Still advance next_run_at to avoid stuck loop
          const nextRun = this.computeNextRun(schedule.cron_expression, schedule.interval_ms);
          this.service.updateScheduleNextRun(schedule.id, nextRun, isoNow());
        }
      }
    } catch (err) {
      log.error("Agent scheduler tick failed", err);
    } finally {
      this.running = false;
    }
  }

  /** Pollers keep their completion-based cadence, even when the handler fails. */
  private async runBuiltinSlot(
    agent: import("./types.js").Agent,
    schedule: import("./types.js").AgentSchedule & { agent_name: string },
    group: string,
  ): Promise<void> {
    this.builtinGroups.add(group);
    this.builtinAgents.add(agent.id);
    try {
      try {
        await this.executeBuiltin(agent, schedule);
      } catch (err) {
        log.error(`Agent scheduler: builtin schedule ${schedule.id} failed`, err);
      }
      const next = this.computeNextRun(schedule.cron_expression, schedule.interval_ms);
      this.service.updateScheduleNextRun(schedule.id, next, isoNow());
      this.events.emit("data.changed", { module: "agents", action: "schedule_run" });
    } catch (err) {
      log.error(`Agent scheduler: could not advance ${schedule.id}`, err);
    } finally {
      this.builtinAgents.delete(agent.id);
      this.builtinGroups.delete(group);
      if (this.waitingForBuiltin) this.drainDue();
    }
  }

  /** Execute a builtin handler (no LLM, no tokens) */
  private async executeBuiltin(
    agent: import("./types.js").Agent,
    schedule: import("./types.js").AgentSchedule & { agent_name: string },
  ): Promise<void> {
    const handler = this.builtinHandlers.get(agent.builtin_handler)!;
    const startedAt = isoNow();

    // Create run record
    const runGoal = schedule.goal_override || agent.description || `Scheduled run — ${agent.name}`;
    const run = this.service.createRun({
      agent_id: agent.id,
      trigger_type: "schedule",
      goal: runGoal,
      project_id: schedule.project_id ?? null,
    });

    this.service.updateRun(run.id, { status: "running", started_at: startedAt });

    this.events.emit("agent:flow:run_started", {
      run_id: run.id,
      agent_id: agent.id,
      agent_name: agent.name,
      trigger_type: "schedule",
      goal: runGoal,
      builtin: true,
    });

    // A handler signals failure by throwing OR by returning { ok: false }.
    // Both land in the same outcome shape, so a dead upstream is recorded as a
    // failed run instead of a "completed" one carrying an error message in its
    // body — which is what let broken pollers report 100% success forever.
    const outcome = await handler()
      .then((raw) => normalizeDriverResult(raw))
      .catch((err) => {
        log.error(`Agent scheduler (builtin): "${agent.name}" threw`, err);
        return driverThrewOutcome(err);
      });

    this.service.updateRun(run.id, {
      status: outcome.ok ? "completed" : "failed",
      result: outcome.text,
      error: outcome.error,
      steps_count: 1,
      tokens_used: 0,
      completed_at: isoNow(),
    });

    // Mirror the LLM path so the Error Auditor + UI see builtin failures too.
    this.events.emit("agent:flow:run_completed", {
      run_id: run.id,
      agent_id: agent.id,
      agent_name: agent.name,
      status: outcome.ok ? "completed" : "failed",
      steps_count: 1,
      tokens_used: 0,
      result_preview: outcome.text.slice(0, 200),
      error: outcome.error,
      builtin: true,
    });

    this.service.recordRunOutcome(agent.id, {
      ok: outcome.ok,
      error: outcome.error,
      run_id: run.id,
    });

    if (outcome.ok) {
      log.debug(`Agent scheduler (builtin): "${agent.name}" completed`);
    } else {
      log.error(`Agent scheduler (builtin): "${agent.name}" failed — ${outcome.error}`);
    }
  }

  /** Execute via LLM (standard executor) */
  private async executeLlm(
    agent: import("./types.js").Agent,
    schedule: import("./types.js").AgentSchedule & { agent_name: string },
  ): Promise<void> {
    // Resolve goal
    const goal = schedule.goal_override || resolveGoal(agent.goal_template, {}) || `Scheduled execution of agent "${agent.name}"`;

    // Create run
    const run = this.service.createRun({
      agent_id: agent.id,
      trigger_type: "schedule",
      goal,
      project_id: schedule.project_id ?? null,
    });

    this.service.updateRun(run.id, { status: "running", started_at: isoNow() });

    this.events.emit("agent.run.started", {
      run_id: run.id,
      agent_id: agent.id,
      agent_name: agent.name,
      trigger_type: "schedule",
    });

    // Execute
    const result = await this.executor.execute({
      agent,
      goal,
      run,
      service: this.service,
      events: this.events,
    });

    saveRunResult(this.service, run.id, result);

    this.events.emit("agent.run.completed", {
      run_id: run.id,
      agent_id: agent.id,
      status: result.status,
      steps_count: result.steps_count,
      tokens_used: result.tokens_used,
    });

    // Cut by the Claude usage limit: due again now, so it goes out as soon as the limit lifts
    // (the tick holds it while the model is limited) rather than a whole slot later.
    if (result.status === "failed" && isClaudeUsageLimitStop(result.error)) {
      this.service.updateScheduleNextRun(schedule.id, isoNow(), isoNow());
      log.info(`Agent scheduler: "${agent.name}" cut by the Claude usage limit — runs again when it lifts`);
    }

    // Circuit breaker tracking (persistent — see AgentService.recordRunOutcome)
    this.service.recordRunOutcome(agent.id, {
      ok: result.status !== "failed",
      error: result.error,
      run_id: run.id,
    });

    log.info(`Agent scheduler: "${agent.name}" completed (${result.steps_count} steps, ${result.tokens_used}tk)`);
  }

  /** Compute next run time from cron expression or interval */
  private computeNextRun(cronExpression: string, intervalMs: number): string {
    if (cronExpression) {
      return computeNextCronRun(cronExpression, this.timezone);
    }
    return new Date(Date.now() + intervalMs).toISOString();
  }
}

// Re-export for backward compatibility
export { computeNextCronRun } from "./cron-utils.js";
