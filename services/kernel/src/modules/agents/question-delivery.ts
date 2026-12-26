/**
 * Getting an answered question back to the agent that asked it — the same
 * path whether the chief or the human answered.
 *
 * The asker is relaunched with the answer in its goal when it is idle. When it
 * is already running (or inactive, or the relaunch fails) the answer goes to
 * its inbox instead. Never both: the asker would see the same answer twice.
 *
 * Inbox answers are a queue, not a mailbox. Answering three questions ten
 * seconds apart relaunched the asker on the first and filed the other two;
 * nothing woke it again, and a Claude Code agent never reads its inbox on
 * its own — the answers sat unread. `AnswerQueue` relaunches the asker once
 * whenever one of its runs ends, with every answer still waiting.
 *
 * A relaunch that dies (timeout, crash, a failed model chain) gives its answers
 * back: the letters go unread again and are delivered once more, at most
 * `MAX_REDELIVERIES` times each. A cancelled run keeps them read: stopping the
 * agent is the operator's call.
 */

import type { AgentService } from "./service.js";
import type { AgentExecutor } from "./executor.js";
import type { EventBus } from "../../core/event-bus.js";
import { log } from "../../core/logger.js";
import type { AgentOfficeInboxMessage } from "./types.js";

/** Who the answer letters come from (`postAnswerToInbox`). */
const HEADQUARTERS = "__top_agent__";

/** Times a letter may come back after the run that carried it died. */
export const MAX_REDELIVERIES = 2;
/** Letter id → times it was given back. In memory: a restart resumes the run itself. */
const redelivered = new Map<string, number>();

/** Answers filed in the asker's inbox that no run has read yet, oldest first. */
export function pendingAnswers(service: AgentService, agentId: string): AgentOfficeInboxMessage[] {
  return service
    .getUnreadInbox(agentId, 20)
    .filter((m) => m.from_agent_id === HEADQUARTERS && m.subject.startsWith("ANSWER:"));
}

/** The goal for a relaunch that carries every waiting answer. */
export function answersGoal(letters: Array<{ body: string }>, retry = false): string {
  const n = letters.length;
  return (
    (retry
      ? "A previous run that carried some of these answers stopped before finishing. " +
        "Check the current state before acting on each one: what that run already did must not be done twice.\n\n"
      : "") +
    (n === 1
      ? "An answer to one of your earlier questions arrived while you were busy.\n\n"
      : `Answers to ${n} of your earlier questions arrived while you were busy.\n\n`) +
    letters.map((l) => l.body).join("\n\n---\n\n") +
    "\n\nResume from where you stopped: act on each final answer (and on each DESCARTADA one) using your tools. " +
    "A letter marked \"a cargo del operador\" is NOT a final answer: the operator is still handling it, " +
    "so keep waiting and take no action for it. " +
    "Do not re-ask questions that are answered here."
  );
}

/**
 * Relaunch `agentId` with its waiting answers, if it is active, idle and has
 * any. Returns the new run id, or null when there was nothing to do.
 * `requeue` is called when the run died and its answers went back to the inbox.
 */
export function deliverPendingAnswers(
  service: AgentService,
  executor: Pick<AgentExecutor, "execute">,
  events: EventBus | undefined,
  agentId: string,
  requeue: (agentId: string) => void = () => {},
): string | null {
  const agent = service.getAgent(agentId);
  if (!agent || !agent.active || service.hasRunningRun(agentId)) return null;
  const letters = pendingAnswers(service, agentId);
  if (letters.length === 0) return null;
  const ids = letters.map((l) => l.id);
  service.markInboxRead(ids);
  const goal = answersGoal(letters, ids.some((id) => redelivered.has(id)));
  // The relaunch works for the project the questions were asked in, when they all share one and the office still
  // serves it (03/11: relaunched Growth runs had none and showed up in every project's panel).
  const projects = [...new Set(letters.map((l) => l.project_id || null))];
  const project = projects.length === 1 ? projects[0] : null;
  const gate = service.getProjectGate();
  const projectOk = !!project && !!gate && gate.check(agent.flow_id ?? "", project).ok;
  const run = service.createRun({
    agent_id: agentId,
    trigger_type: "manual",
    goal,
    trigger_payload: { resume_answer_letters: letters.map((l) => l.id) },
    ...(projectOk ? { project_id: project } : {}),
  });
  service.updateRun(run.id, { status: "running", started_at: new Date().toISOString() });
  executor
    .execute({ agent, goal, run, service, events })
    .then((r) => {
      service.updateRun(run.id, {
        status: r.status, result: r.result, error: r.error,
        steps_count: r.steps_count, tokens_used: r.tokens_used,
        completed_at: new Date().toISOString(),
      });
      settle(r.status);
    })
    .catch((err) => {
      service.updateRun(run.id, { status: "failed", error: String(err), completed_at: new Date().toISOString() });
      settle("failed");
    });
  function settle(status: string): void {
    if (status === "completed" || status === "cancelled") {
      for (const id of ids) redelivered.delete(id);
      return;
    }
    const back = ids.filter((id) => (redelivered.get(id) ?? 0) < MAX_REDELIVERIES);
    for (const id of ids) if (!back.includes(id)) redelivered.delete(id);
    if (back.length === 0) {
      log.warn(`answers: ${agent!.name}'s run ${run.id} ${status}; its answers were already given back ${MAX_REDELIVERIES} times`);
      return;
    }
    for (const id of back) redelivered.set(id, (redelivered.get(id) ?? 0) + 1);
    service.markInboxUnread(back);
    log.warn(`answers: ${agent!.name}'s run ${run.id} ${status}; ${back.length} answer(s) back in the inbox`);
    requeue(agentId);
  }
  log.info(`answers: relaunched ${agent.name} with ${letters.length} waiting answer(s)`);
  return run.id;
}

/**
 * Drains each agent's waiting answers when its run ends. `run_completed` is
 * emitted before the run row leaves 'running', so the check waits for the
 * agent to be idle (a few tries) instead of racing it.
 */
export class AnswerQueue {
  private pending = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;

  constructor(
    private service: AgentService,
    private executor: Pick<AgentExecutor, "execute">,
    private events: EventBus,
    private opts: { retryMs?: number; tries?: number } = {},
  ) {}

  start(): void {
    this.events.on("agent:flow:run_completed", (payload) => {
      const agentId = (payload as { agent_id?: unknown })?.agent_id;
      if (typeof agentId === "string" && agentId) this.schedule(agentId);
    });
  }

  /** Every agent with answers already waiting (boot, after a deploy). */
  sweep(): number {
    let n = 0;
    for (const id of this.service.agentsWithPendingAnswers()) {
      this.schedule(id);
      n++;
    }
    return n;
  }

  schedule(agentId: string, triesLeft = this.opts.tries ?? 20): void {
    if (this.stopped || this.pending.has(agentId)) return;
    const timer = setTimeout(() => {
      this.pending.delete(agentId);
      try {
        if (this.service.hasRunningRun(agentId)) {
          if (triesLeft > 1) this.schedule(agentId, triesLeft - 1);
          return;
        }
        deliverPendingAnswers(this.service, this.executor, this.events, agentId, (id) => this.schedule(id));
      } catch (err) {
        log.warn(`answers: delivery to ${agentId} failed — ${err instanceof Error ? err.message : String(err)}`);
      }
    }, this.opts.retryMs ?? 3000);
    this.pending.set(agentId, timer);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }
}

/** `__answer_resume__: false` in an agent's variables: answers to its questions do not relaunch it. */
export function answerResumeDisabled(agent: { variables?: string }): boolean {
  try {
    const v = JSON.parse(agent.variables || "{}").__answer_resume__;
    return v === false || v === "false";
  } catch { return false; }
}

/**
 * Where an answer came from. `answered_by` only says chief or human, and every
 * call to the answer API counted as "human" — an office's own orchestrator
 * included. In one office 1,157 of 1,844 "human" answers came 15–60 s after
 * the question, at any hour: nobody could tell who decided them.
 */
export interface AnswerSource {
  /** dashboard, api, telegram, whatsapp, slack, mcp, rule… */
  via: string;
  /** Who, as far as the channel knows: `telegram:<user id>`, `agent:<id>`, `rule:precedent`, an API client's name. */
  actor?: string;
}

export interface AnswerInput {
  selected_index: number;
  selected_option: string;
  note?: string;
  answered_by: "chief" | "human" | "rule";
  source?: AnswerSource;
}

/**
 * Answer a question by its precedent (decisions-service.ts): the office put
 * this category on `auto` and the precedent's measured precision qualifies.
 */
export function answerByPrecedent(
  service: AgentService,
  executor: Pick<AgentExecutor, "execute">,
  events: EventBus | undefined,
  q: { id: string; options: Array<{ label: string }> },
  s: { option_index: number; precision: number | null; measured: number; share: number; samples: number },
): boolean {
  const opt = q.options[s.option_index];
  if (!opt) return false;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const note = `Precedent: chosen in ${pct(s.share)} of ${s.samples} earlier cases; right ${pct(s.precision ?? 0)} of the last ${s.measured} times it was suggested.`;
  return answerAndDeliver(service, executor, events, q.id, {
    selected_index: s.option_index, selected_option: opt.label, note, answered_by: "rule",
    source: { via: "rule", actor: "rule:precedent" },
  }) !== null;
}

export function answerAndDeliver(
  service: AgentService,
  executor: Pick<AgentExecutor, "execute">,
  events: EventBus | undefined,
  id: string,
  input: AnswerInput,
): { from_agent_id: string; question: string; resume_run_id: string | null } | null {
  const result = service.answerQuestion(id, input);
  if (!result) return null;
  events?.emit("agent:flow:question_answered", {
    question_id: id,
    from_agent_id: result.from_agent_id,
    question: result.question,
    selected_option: input.selected_option,
    selected_index: input.selected_index,
    answered_by: input.answered_by,
    via: input.source?.via ?? "",
    actor: input.source?.actor ?? "",
    ts: new Date().toISOString(),
  });

  const asker = service.getAgent(result.from_agent_id);
  // Its answers are read by something else (an office's own orchestrator that reads agent_questions itself): relaunching
  // the asker too ran it twice on every answer — 39 runs of the Integrador in two days, each able to act.
  if (asker && answerResumeDisabled(asker)) return { ...result, resume_run_id: null };
  if (!asker || !asker.active || service.hasRunningRun(asker.id)) {
    service.postAnswerToInbox(id);
    return { ...result, resume_run_id: null };
  }

  try {
    const who = input.answered_by === "chief" ? "The chief" : input.answered_by === "rule" ? "A standing decision (the office's precedent)" : "Your supervisor";
    const noteSuffix = input.note && input.note !== input.selected_option ? `\n\nAdditional note: ${input.note}` : "";
    const goal =
      `${who} answered your earlier question.\n\n` +
      `**Question:** ${result.question}\n\n` +
      `**Answer:** ${input.selected_option}${noteSuffix}\n\n` +
      `Resume from where you stopped: act on the answer using your tools. ` +
      `Do not re-ask the same question.`;
    // The resumed run works for the project the question was asked in; without
    // it the agent wakes up outside its project and its drafts lose the link.
    const askedIn = service.getQuestion(id)?.run_id;
    const run = service.createRun({
      agent_id: asker.id,
      trigger_type: "manual",
      goal,
      trigger_payload: { resume_question_id: id },
      project_id: askedIn ? (service.getRun(askedIn)?.project_id ?? null) : null,
    });
    service.updateRun(run.id, { status: "running", started_at: new Date().toISOString() });
    executor
      .execute({ agent: asker, goal, run, service, events })
      .then((r) => {
        service.updateRun(run.id, {
          status: r.status, result: r.result, error: r.error,
          steps_count: r.steps_count, tokens_used: r.tokens_used,
          completed_at: new Date().toISOString(),
        });
      })
      .catch((err) => {
        service.updateRun(run.id, { status: "failed", error: String(err), completed_at: new Date().toISOString() });
      });
    return { ...result, resume_run_id: run.id };
  } catch (err) {
    // Relaunch is best-effort; the inbox letter still reaches the asker.
    log.warn(`resume after answer failed: ${err instanceof Error ? err.message : String(err)}`);
    service.postAnswerToInbox(id);
    return { ...result, resume_run_id: null };
  }
}

export type HumanChoice =
  | { kind: "option"; index: number }
  | { kind: "task" }
  | { kind: "done"; note?: string }
  | { kind: "dismiss" }
  | { kind: "free"; text: string };

export type ChoiceResult =
  | { ok: true; status: "owed" | "answered" | "dismissed" }
  | { ok: false; reason: "not_open" | "bad_choice" }
  /** The question's work item moved on since it was asked: dismissed, nothing applied. `detail` says how. */
  | { ok: false; reason: "superseded"; detail: string };

/**
 * Every operator answer — dashboard, Telegram button, "Q<n> <k>" reply, an
 * API client — goes through here. `source` says which; without it the answer
 * is recorded as coming through an unnamed channel.
 */
export function resolveHumanChoice(
  service: AgentService,
  executor: Pick<AgentExecutor, "execute">,
  events: EventBus | undefined,
  id: string,
  choice: HumanChoice,
  source: AnswerSource = { via: "unknown" },
): ChoiceResult {
  const q = service.getQuestion(id);
  if (!q || (q.status !== "pending" && q.status !== "owed")) return { ok: false, reason: "not_open" };
  // A late "retry the approval" on a question about an MR that had merged since sent its item back to merging.
  // An answer to a question whose item moved on is refused, and the question leaves the panel.
  const stale = service.supersedeIfStale(id);
  if (stale) return { ok: false, reason: "superseded", detail: stale };
  const final =(selected_index: number, selected_option: string, note?: string): ChoiceResult => {
    // Before the answer is delivered: a stale "keep waiting" letter must not ride along with it.
    if (q.status === "owed") service.markOwedLettersRead(id);
    return answerAndDeliver(service, executor, events, id, { selected_index, selected_option, note, answered_by: "human", source })
      ? { ok: true, status: "answered" } : { ok: false, reason: "not_open" };
  };
  const owe = (selected_index: number, selected_option: string): ChoiceResult => {
    if (!service.markOwed(id, { selected_index, selected_option, source })) return { ok: false, reason: "not_open" };
    if (q.status === "owed") service.markOwedLettersRead(id); // the letter naming the option they left
    service.postLetterAboutQuestion(id, q.question,
      `**Question:** ${q.question}\n\n**Answer:** ${selected_option} — a cargo del operador. ` +
      `No actúes todavía: seguí esperando. Cuando termine vas a recibir la respuesta final (o DESCARTADA).`);
    return { ok: true, status: "owed" };
  };
  switch (choice.kind) {
    case "option": {
      const opt = q.options[choice.index];
      if (!opt) return { ok: false, reason: "bad_choice" };
      // Already on the operator: another task option changes what they are doing; the same one again says nothing.
      if (opt.task) return q.status === "owed" && q.selected_index === choice.index ? { ok: false, reason: "bad_choice" } : owe(choice.index, opt.label);
      return final(choice.index, opt.label);
    }
    case "task":
      return q.status === "pending" ? owe(-1, "Lo veo yo") : { ok: false, reason: "bad_choice" };
    case "done":
      return q.status === "owed" ? final(-1, `Listo: ${q.selected_option}`, choice.note) : { ok: false, reason: "bad_choice" };
    case "free":
      return choice.text.trim() ? final(-1, choice.text.trim(), choice.text.trim()) : { ok: false, reason: "bad_choice" };
    case "dismiss": {
      if (!service.dismissQuestion(id, source)) return { ok: false, reason: "not_open" };
      service.markOwedLettersRead(id);
      service.postLetterAboutQuestion(id, q.question,
        `**Question:** ${q.question}\n\n**Answer:** DESCARTADA por el operador. Seguí tu protocolo para una pregunta descartada (no la repitas igual).`);
      return { ok: true, status: "dismissed" };
    }
  }
}
