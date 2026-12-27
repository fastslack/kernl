/**
 * InboxWaker — turns the inbox from "lazy mailbox" into a wake-up signal.
 *
 * Subscribes to agent:inbox:posted. When a message lands and the recipient is
 * idle (no running/pending run) and not about to fire from a schedule within
 * the configured quiet window, it spawns a "process inbox" run so the agent
 * actually reads the message instead of waiting for an unrelated trigger.
 *
 * Guardrails:
 *   1. Recipient agent must have wake_on_inbox=1 and be active.
 *   2. Recipient must NOT have a run already in 'running' or 'pending'.
 *   3. No schedule of the recipient may fire within `quietMs` from now.
 *   4. Per-agent in-memory cooldown — same agent isn't woken twice within
 *      `quietMs` even if multiple messages arrive in quick succession.
 *   5. Kill switch: env AGENTS_INBOX_WAKE=0 disables entirely;
 *      AGENTS_SCHEDULER=off disables the periodic sweep.
 *   6. A claude_code agent whose model is over its usage limit stays asleep
 *      (no wake, no attempt spent) until the limit lifts: otherwise it runs on
 *      the fallback model all through the quota.
 *
 * Failure mode: any error is caught and logged. A broken waker must not
 * break the caller's postToColleague.
 */

import { log, isoNow, getClaudeModelLimit, isClaudeUsageLimitStop, type EventBus } from "@lifekernl/extension-sdk";
import type { AgentService } from "../../../../../src/modules/agents/service.js";
import type { AgentExecutor } from "../../../../../src/modules/agents/executor.js";
import type { Agent, AgentOfficeInboxMessage } from "../../../../../src/modules/agents/types.js";

/** The letters a wake handed to its run. */
function letterIds(payload: Record<string, unknown>): string[] {
  return Array.isArray(payload.inbox_message_ids)
    ? payload.inbox_message_ids.filter((id): id is string => typeof id === "string")
    : typeof payload.inbox_message_id === "string" ? [payload.inbox_message_id] : [];
}

interface WakerConfig {
  quietMs: number;
}

export class InboxWaker {
  private killSwitch: boolean;
  private lastWakeAt = new Map<string, number>();
  private inFlight = new Set<string>();

  constructor(
    private service: AgentService,
    private executor: AgentExecutor,
    private events: EventBus,
    private cfg: WakerConfig,
  ) {
    this.killSwitch = process.env.AGENTS_INBOX_WAKE === "0";
    if (this.killSwitch) {
      log.info("InboxWaker: kill switch is ON (AGENTS_INBOX_WAKE=0) — auto-wake disabled.");
    }
  }

  start(): void {
    if (this.killSwitch) return;
    this.events.on("agent:inbox:posted", (payload) => {
      try {
        const p = payload as {
          message_id: string;
          to_agent_id: string;
          from_agent_id: string;
          subject: string;
          conversation_id?: string;
          project_id?: string | null;
        };
        if (!p?.to_agent_id) return;
        void this.onInboxPost(p);
      } catch (err) {
        log.warn(`InboxWaker listener error: ${String(err)}`);
      }
    });
    log.info(`InboxWaker: started (quiet window ${this.cfg.quietMs}ms).`);
  }

  private async onInboxPost(p: {
    message_id: string;
    to_agent_id: string;
    from_agent_id: string;
    subject: string;
    conversation_id?: string;
    project_id?: string | null;
  }): Promise<void> {
    const agentId = p.to_agent_id;
    if (this.inFlight.has(agentId)) return; // already evaluating
    this.inFlight.add(agentId);
    try {
      const agent = this.service.getAgent(agentId);
      if (!agent || !agent.active) return;
      if (agent.wake_on_inbox === 0) return;
      // An office switched off keeps its letters until it is switched back on.
      if (this.service.isAgentOfficePaused(agentId)) return;
      if (this.usageLimited(agent)) return;

      // Per-agent cooldown — collapse a burst of messages into one wake-up.
      const last = this.lastWakeAt.get(agentId) ?? 0;
      if (Date.now() - last < this.cfg.quietMs) return;

      // Already busy? Let the current run pick up the inbox naturally.
      const active = this.service.listRuns({ agent_id: agentId, status: "running", limit: 1 });
      if (active.length > 0) return;
      const pending = this.service.listRuns({ agent_id: agentId, status: "pending", limit: 1 });
      if (pending.length > 0) return;

      // About to fire from a schedule? Skip — the schedule will handle it.
      if (this.scheduleFiresSoon(agentId)) return;

      const sender = this.service.getAgent(p.from_agent_id);
      const senderName = sender?.name ?? p.from_agent_id;
      const subject = (p.subject || "(no subject)").slice(0, 200);
      const goal =
        `Inbox wake-up: ${senderName} just sent you "${subject}" (id ${p.message_id}). ` +
        `It is already in your context, in the inbox block; kernel_agents_inbox with no agent_id shows it too. ` +
        `Decide if a reply is needed, ` +
        `and respond via kernel_agents_post_to_colleague (or take whatever action the message asks for). ` +
        `When done, acknowledge the letter with kernel_agents_inbox_ack.`;

      this.service.bumpInboxWakeAttempts([p.message_id]);
      if (!this.wake(agent, goal, {
        via: "inbox_waker",
        inbox_message_id: p.message_id,
        conversation_id: p.conversation_id ?? "",
        from_agent_id: p.from_agent_id,
        project_id: p.project_id ?? null,
      })) this.service.restoreFailedInboxDelivery(agentId, [p.message_id]);
    } catch (err) {
      log.warn(`InboxWaker.onInboxPost failed: ${String(err)}`);
    } finally {
      this.inFlight.delete(agentId);
    }
  }

  /** True when an active schedule of the agent fires within the quiet window. */
  private scheduleFiresSoon(agentId: string): boolean {
    const horizon = new Date(Date.now() + this.cfg.quietMs).toISOString();
    return this.service.listSchedules(agentId)
      .some(s => s.active && s.next_run_at && s.next_run_at <= horizon);
  }

  /** Create + fire a run that hands `goal`/`payload` to `agent`. Shared by the
   *  per-post wake-up (onInboxPost) and the periodic sweep. */
  private wake(agent: Agent, goal: string, payload: Record<string, unknown>): boolean {
    const agentId = agent.id;
    this.lastWakeAt.set(agentId, Date.now());

    // A letter about a project wakes the agent for that project; the gate in
    // createRun refuses it when the office no longer serves the project.
    let run;
    try {
      run = this.service.createRun({
        agent_id: agentId,
        trigger_type: "event",
        trigger_payload: payload,
        goal,
        project_id: typeof payload.project_id === "string" ? payload.project_id : null,
      });
    } catch (err) {
      log.debug(`InboxWaker: not waking ${agent.name} — ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    this.service.updateRun(run.id, { status: "running", started_at: isoNow() });
    this.events.emit("agent.run.started", {
      run_id: run.id, agent_id: agentId, agent_name: agent.name,
      trigger_type: "event",
    });

    log.info(`InboxWaker: waking "${agent.name}" (${agentId})`);

    // Fire-and-forget — the waker does not await; the executor manages
    // its own lifecycle (timeouts, errors, completion events).
    this.executor.execute({ agent, goal, run, service: this.service, events: this.events })
      .then((result) => {
        const ids = letterIds(payload);
        if (result.status === "failed" && result.steps_count === 0 && result.tokens_used === 0) {
          this.service.restoreFailedInboxDelivery(agentId, ids, payload.via === "inbox_sweeper");
        } else if (result.status === "failed" && isClaudeUsageLimitStop(result.error)) {
          // Cut by the usage limit mid-work: the letter waits for the reset and is handed again,
          // without the cut counting as one of its MAX_WAKE_ATTEMPTS (06/11: a ticket was finished
          // on its third and last wake after the limit cut it; a third cut would have archived it).
          this.service.refundInboxWakeAttempt(agentId, ids);
        }
        this.service.updateRun(run.id, {
          status: result.status,
          result: result.result,
          error: result.error,
          steps_count: result.steps_count,
          tokens_used: result.tokens_used,
          completed_at: isoNow(),
        });
        this.events.emit("agent.run.completed", {
          run_id: run.id, agent_id: agentId,
          status: result.status, steps_count: result.steps_count, tokens_used: result.tokens_used,
        });
      })
      .catch((err) => {
        if (isClaudeUsageLimitStop(err instanceof Error ? err.message : String(err))) {
          this.service.refundInboxWakeAttempt(agentId, letterIds(payload));
        }
        this.service.updateRun(run.id, {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
          completed_at: isoNow(),
        });
        log.error(`InboxWaker: run ${run.id} failed`, err);
      });
    return true;
  }

  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  static readonly MAX_WAKE_ATTEMPTS = 3;
  /** Only letters created within this many days wake an agent from the sweep;
   *  older unread letters are left as they are (never archived or bumped). */
  static readonly SWEEP_MAX_AGE_DAYS = 7;

  startSweep(intervalMs: number, onExhausted?: (letters: AgentOfficeInboxMessage[]) => void): void {
    if (this.killSwitch || this.sweepTimer) return;
    // The sweep is scheduled work: a kernel told to run nothing on its own
    // (AGENTS_SCHEDULER=off — a demo, a rehearsal on a copy of real data) does
    // not wake agents for letters already waiting. A letter posted now still does.
    if (process.env.AGENTS_SCHEDULER?.trim().toLowerCase() === "off") {
      log.info("InboxWaker: sweep off (AGENTS_SCHEDULER=off) — waiting letters do not wake their agents");
      return;
    }
    this.sweepTimer = setInterval(() => {
      // Archive FIRST, then sweep: a letter that just got bumped to
      // MAX_WAKE_ATTEMPTS by this same tick's sweep() must not be archived
      // before the run it just spawned gets a chance to process/ack it —
      // archiveExhaustedInbox already skips agents with a running/pending
      // run, but running archive before sweep means the 3rd wake's own run
      // (started in a PREVIOUS tick) has had a full interval to finish.
      const gone = this.service.archiveExhaustedInbox(InboxWaker.MAX_WAKE_ATTEMPTS);
      if (gone.length > 0) {
        log.warn(`InboxWaker: archived ${gone.length} unacked letter(s) after ${InboxWaker.MAX_WAKE_ATTEMPTS} wakes`);
        onExhausted?.(gone);
      }
      void this.sweep();
    }, intervalMs);
    this.sweepTimer.unref?.();
  }

  /**
   * Every letter was already handed to a run that has since finished without acking it — typically it launched
   * a job and waits for the job's letter. Waking it again for the same letters only re-reads them (the same
   * letter used to wake QA three times in four minutes), so it waits for news: a letter no run got yet. After
   * STALE_REWAKE_MS of silence it is reminded all the same, in case it simply forgot to ack.
   */
  private waitingForNews(agentId: string, letters: AgentOfficeInboxMessage[]): boolean {
    if (letters.some((m) => Number((m as { wake_attempts?: number }).wake_attempts ?? 0) === 0)) return false;
    const last = this.service.listRuns({ agent_id: agentId, limit: 1 })[0];
    const ended = last?.completed_at ?? last?.created_at;
    if (!ended) return false;
    return Date.now() - Date.parse(ended) < InboxWaker.STALE_REWAKE_MS;
  }

  /** How long letters already handed to a finished run wait for news before a reminder. */
  static readonly STALE_REWAKE_MS = Number(process.env.AGENTS_INBOX_STALE_REWAKE_MS) || 30 * 60_000;

  /** The model a claude_code agent runs on is over its usage limit. */
  private usageLimited(agent: Agent): boolean {
    if (agent.executor_type !== "claude_code") return false;
    return getClaudeModelLimit(agent.model || "claude-opus-4-6") !== null;
  }

  /** Stop the periodic sweep started by startSweep(). Safe to call even if
   *  never started. */
  stopSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  /** Wake every idle agent that still holds letters older than the quiet
   *  window but younger than SWEEP_MAX_AGE_DAYS. */
  async sweep(): Promise<number> {
    const cutoff = new Date(Date.now() - this.cfg.quietMs).toISOString();
    const since = new Date(Date.now() - InboxWaker.SWEEP_MAX_AGE_DAYS * 86_400_000).toISOString();
    let woke = 0;
    for (const agentId of this.service.listAgentsWithUnackedInbox(cutoff, since)) {
      if (this.inFlight.has(agentId)) continue;
      // Switched off: no wake and no attempt spent, so nothing is archived while it is off.
      if (this.service.isAgentOfficePaused(agentId)) continue;
      const last = this.lastWakeAt.get(agentId) ?? 0;
      if (Date.now() - last < this.cfg.quietMs) continue;
      if (this.service.listRuns({ agent_id: agentId, status: "running", limit: 1 }).length > 0) continue;
      if (this.service.listRuns({ agent_id: agentId, status: "pending", limit: 1 }).length > 0) continue;
      if (this.scheduleFiresSoon(agentId)) continue;
      const agent = this.service.getAgent(agentId);
      if (!agent) continue;
      // Over its usage limit: the letters wait, and no attempt is spent, so none is archived meanwhile.
      if (this.usageLimited(agent)) continue;
      // One project per wake: the oldest letter's. The run for that project
      // also sees letters without a project; the rest wait for the next sweep.
      const all = this.service.getUnreadInbox(agentId, 20, since);
      if (all.length === 0) continue;
      const projectId = all[0].project_id ?? null;
      const unread = all.filter((m) => (m.project_id ?? null) === projectId || (m.project_id ?? null) === null);
      if (this.waitingForNews(agentId, unread)) continue;
      const goal =
        `You have ${unread.length} unacknowledged letter(s) in your office inbox: ` +
        unread.map((m) => `"${(m.subject || "(no subject)").slice(0, 120)}" (id ${m.id})`).join("; ") + ". " +
        `They are already in your context, in the inbox block; kernel_agents_inbox with no agent_id shows them too. ` +
        `Handle each one, and acknowledge every letter you finished with kernel_agents_inbox_ack. ` +
        `Letters you do not acknowledge will be handed to you again.`;
      const ids = unread.map((m) => m.id);
      this.service.bumpInboxWakeAttempts(ids);
      if (!this.wake(agent, goal, { via: "inbox_sweeper", inbox_message_ids: ids, project_id: projectId })) {
        this.service.restoreFailedInboxDelivery(agentId, ids);
        continue;
      }
      woke++;
    }
    return woke;
  }
}
