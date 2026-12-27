/**
 * Meeting Executor — structured multi-agent conversations.
 *
 * A meeting is a 2–3 round moderated discussion:
 *   Round 1: Moderator presents topic → each attendee gives input (1 LLM call each)
 *   Round 2: Moderator synthesizes round 1 → attendees refine / raise concerns
 *   Round 3: Moderator produces final summary with decisions + action items
 *
 * Each "turn" is an independent LLM call using the agent's own system prompt
 * plus the shared meeting transcript. No tools are invoked during meetings —
 * the goal is deliberation, not execution — so every participant brings the
 * result of their last run instead of guessing.
 *
 * A meeting always ends in time: a turn that stalls is skipped, and once the
 * budget is spent the moderator closes with what was said.
 *
 * Produces:
 *   - A note with the meeting minutes (kernel_notes)
 *   - Steps logged to a dedicated meeting run
 *   - Events for the 3D office visualization
 */

import {
  log,
  isoNow,
  newId,
  sleep,
  jsonObject,
  byLang,
  type EventBus,
  type KernelConfig,
  type KernelLanguage,
  EXTERNAL_CONTENT_NOTICE,
} from "@lifekernl/extension-sdk";
import type { ChatLlmProvider } from "../../../../../src/modules/chat/llm-adapter.js";
import type { AgentService } from "../../../../../src/modules/agents/service.js";
import type { Agent } from "../../../../../src/modules/agents/types.js";
import { buildAgentChain, runWithChain } from "./chain-runner.js";
import { resolveAgentSystemPrompt, resolveAgentLanguage } from "../../../../../src/modules/agents/i18n.js";
import {
  promptMeetingTurnSystem,
  promptMeetingTranscriptBlock,
  promptModeratorOpen,
  promptModeratorSynthesize,
  promptModeratorClose,
  promptMeetingAttendee,
  promptMeetingBrief,
  promptDebateOpen,
  promptDebateSynthesize,
  promptDebateClose,
  promptDebateAttendee,
  promptStyleDirective,
} from "../../../../../src/core/i18n/prompts.js";

/** Default walker grace period — see `MeetingRequest.travel_ms`. */
const DEFAULT_TRAVEL_MS = 4000;

/** A turn normally takes 10–25 s. One provider retrying in silence once held a room for 15 minutes. */
const DEFAULT_TURN_TIMEOUT_MS = 90_000;

/** How much of a participant's last run they bring along. */
const BRIEF_MAX = 1500;

export interface MeetingRequest {
  topic: string;
  /** The agent who called the meeting (moderator). */
  moderator_id: string;
  /** Invited agent IDs (excluding moderator). */
  attendee_ids: string[];
  /** Optional context/document to discuss. */
  context?: string;
  /** Number of discussion rounds (default: 2). */
  rounds?: number;
  /** "normal" | "urgent" — affects 3D animation color. */
  urgency?: string;
  /** Project of the run that called the meeting; the meeting's run inherits it. */
  project_id?: string | null;
  /**
   * Grace period between `meeting_requested` and `meeting_started`, in ms —
   * the time the 3D walkers get to reach the table before the first turn is
   * spoken. Defaults to DEFAULT_TRAVEL_MS, which suits attendees from the
   * same corner of the floor; a meeting that pulls delegates in from the far
   * offices should raise it or the discussion opens to an empty room.
   */
  travel_ms?: number;
  /** Longest a single turn may take before it is skipped. */
  turn_timeout_ms?: number;
  /** Once this much time has passed, the remaining turns are skipped and the moderator closes. */
  budget_ms?: number;
  /** Called before each turn, so a caller waiting on the meeting knows it is alive. */
  on_progress?: (message: string) => void;
  /**
   * 'meeting' = synthetic group discussion (default).
   * 'debate'  = adversarial: every attendee defends their stated position,
   *             rebuts the others, and the moderator decides.
   */
  mode?: "meeting" | "debate";
  /**
   * Debate-only. Ordered map of agent_id → declared position (quoted snippet
   * of their earlier message that triggered the debate). Used to seed each
   * attendee's prompt so they defend a specific claim instead of the generic
   * "give your input".
   */
  positions?: Record<string, string>;
  /**
   * Debate-only. Conversation id the debate is rooted in — we post the final
   * verdict back into this thread as role='vote' so the original asker sees
   * it in their next run.
   */
  source_conversation_id?: string;
  /**
   * Debate-only. Message id of the asker's original question (what the
   * debated counters reply to). Used for the in_reply_to linkage on the
   * verdict message.
   */
  source_question_message_id?: string;
  /**
   * Debate-only. Agent id of the asker. Excluded from moderator selection
   * (conflict of interest) unless they are the only ranked participant.
   */
  asker_agent_id?: string;
}

export interface MeetingResult {
  meeting_id: string;
  summary: string;
  decisions: string[];
  action_items: string[];
  transcript: string;
  total_tokens: number;
  rounds_completed: number;
}

interface Turn {
  agent_id: string;
  agent_name: string;
  role: "moderator" | "attendee";
  round: number;
  content: string;
  tokens: number;
}

export class MeetingExecutor {
  private providers: Map<string, ChatLlmProvider> = new Map();
  private defaultProvider = "";
  private configRef: KernelConfig | null = null;

  setProviders(providers: Map<string, ChatLlmProvider>, defaultProvider: string): void {
    this.providers = providers;
    this.defaultProvider = defaultProvider;
  }

  setConfig(config: KernelConfig): void {
    this.configRef = config;
  }

  async run(
    request: MeetingRequest,
    service: AgentService,
    events: EventBus,
  ): Promise<MeetingResult> {
    // Defer the meetingId assignment until we know the moderator + attendees
    // — we now use a real `agent_conversations` row id so the meeting is
    // persisted from minute zero. That row is what the dashboard hydrates
    // when the user refreshes the page mid-meeting.
    // Cap kept high (20) so the dashboard AUTOMEETING selector (1..20) is
    // honored end-to-end. A higher ceiling protects against an LLM-generated
    // rounds=9999 runaway; 20 still costs minutes of LLM calls so callers
    // who want more must lift this knowingly.
    const rounds = Math.min(Math.max(request.rounds ?? 2, 1), 20);
    const allIds = [request.moderator_id, ...request.attendee_ids];

    // Resolve all agents
    const agents: Agent[] = [];
    for (const id of allIds) {
      const a = service.getAgent(id);
      if (a) agents.push(a);
      else log.warn(`Meeting (pending id): agent ${id} not found, skipping`);
    }
    if (agents.length < 2) {
      return {
        meeting_id: "",
        summary: "Meeting cancelled: not enough participants",
        decisions: [],
        action_items: [],
        transcript: "",
        total_tokens: 0,
        rounds_completed: 0,
      };
    }

    // Auto-reorder: the highest-ranked participant is the natural moderator.
    // Keeps the request intent (whoever called the meeting is still included),
    // but elevates the senior officer to chair. On a tie the caller keeps the chair.
    // Debate mode: exclude the asker from the moderator slot when possible —
    // the asker raised the question, so they shouldn't also be the judge.
    const mode = request.mode ?? "meeting";
    const ranked = agents
      .map(a => ({ agent: a, rank: service.getRank(a.rank_id) }))
      .sort((a, b) => {
        const la = a.rank?.level ?? -1;
        const lb = b.rank?.level ?? -1;
        // A tie keeps the request's order: whoever called the meeting chairs it.
        return lb - la;
      });
    let moderator = ranked[0].agent;
    if (mode === "debate" && request.asker_agent_id && moderator.id === request.asker_agent_id && ranked.length > 1) {
      moderator = ranked[1].agent;
      log.info(`Meeting (asker excluded): ${request.asker_agent_id} excluded from moderation — ${moderator.name} takes over`);
    }
    const attendees = agents.filter(a => a.id !== moderator.id);
    const attendeeNames = attendees.map(a => a.name).join(", ");
    const originalModeratorId = agents[0].id;
    if (moderator.id !== originalModeratorId) {
      log.info(`Meeting (rank promotion): moderator promoted by rank (${moderator.name} over ${agents[0].name})`);
    }

    // ── Persist the meeting as an `agent_conversations` row ─────────────
    // This is the canonical record the dashboard hydrates from when the
    // browser refreshes mid-meeting. The conversation id doubles as the
    // meeting_id in every WS event so the live state and the persisted
    // state share a single key.
    const conversation = service.createConversation({
      kind: "meeting",
      topic: request.topic,
      participants: agents.map(a => a.id),
      initiator_agent_id: moderator.id,
      meta: {
        moderator_id: moderator.id,
        attendee_ids: attendees.map(a => a.id),
        rounds,
        mode,
        urgency: request.urgency ?? "normal",
      },
    });
    const meetingId = conversation.id;

    // Create a run for the meeting
    const run = service.createRun({
      agent_id: moderator.id,
      trigger_type: "manual",
      trigger_payload: {
        type: "meeting",
        meeting_id: meetingId,
        attendees: attendees.map(a => a.id),
      },
      goal: `Meeting: ${request.topic}`,
      project_id: request.project_id ?? null,
    });
    service.updateRun(run.id, { status: "running", started_at: isoNow() });

    // Emit: meeting requested (walkers start moving)
    // How long the meeting is, so the panel can say "round 2 of 3 · turn 7
    // of 17": each round is the moderator plus every attendee, and a
    // single-round meeting adds the explicit closing turn below.
    const expectedTurns = rounds * (1 + attendees.length) + (rounds === 1 ? 1 : 0);
    events.emit("agent:flow:meeting_requested", {
      meeting_id: meetingId,
      rounds,
      expected_turns: expectedTurns,
      moderator_id: moderator.id,
      moderator_name: moderator.name,
      attendee_ids: attendees.map(a => a.id),
      attendee_names: attendees.map(a => a.name),
      topic: request.topic,
      urgency: request.urgency ?? "normal",
    });

    // Wait for walkers to arrive before starting discussion
    await sleep(Math.max(0, request.travel_ms ?? DEFAULT_TRAVEL_MS));

    events.emit("agent:flow:meeting_started", {
      meeting_id: meetingId,
      rounds,
      expected_turns: expectedTurns,
      topic: request.topic,
      participants: agents.map(a => ({ id: a.id, name: a.name })),
    });

    const transcript: Turn[] = [];
    let totalTokens = 0;
    let stepNumber = 0;

    // Sanity check: the moderator must have at least one usable provider in
    // its chain (or a fallback). Per-turn calls below will walk the chain on
    // their own so this is purely a fail-fast for unrecoverable misconfig.
    const moderatorChain = buildAgentChain(
      moderator,
      service,
      this.providers,
      { provider: moderator.provider || this.defaultProvider, model: moderator.model },
      this.configRef?.agents?.defaultModelChain,
    );
    if (moderatorChain.length === 0) {
      service.updateRun(run.id, {
        status: "failed",
        error: `No LLM provider available for moderator ${moderator.name} (chain + fallback empty)`,
        completed_at: isoNow(),
      });
      // Left open, it would keep everyone invited "in a meeting" until a restart.
      events.emit("agent:flow:meeting_ended", { meeting_id: meetingId, status: "failed", error: "No LLM provider available" });
      service.closeConversation(meetingId);
      return {
        meeting_id: meetingId,
        summary: "Meeting failed: no LLM provider",
        decisions: [],
        action_items: [],
        transcript: "",
        total_tokens: 0,
        rounds_completed: 0,
      };
    }

    const isDebate = mode === "debate";
    const moderatorLang = resolveAgentLanguage(moderator, this.configRef);

    const startedAt = Date.now();
    const outOfTime = (): boolean => request.budget_ms !== undefined && Date.now() - startedAt > request.budget_ms;
    const briefs = new Map(agents.map(a => [a.id, this.briefFor(a, service, request.project_id ?? null)]));

    /** Ask one participant for their turn. Throws when they cannot take it. */
    const speak = async (agent: Agent, role: Turn["role"], round: number, prompt: string) => {
      // Announce the turn BEFORE the call. Every turn is a fresh single-shot
      // through the provider and the median is ~25 seconds, so without this
      // the room simply sits still between turns and the operator cannot
      // tell a thinking agent from a stuck one. `meeting_turn` still lands
      // when the text is ready and replaces the indicator.
      emitThinking(events, meetingId, agent, role, round);
      request.on_progress?.(`round ${round} of ${rounds}: ${agent.name}`);
      return withTimeout(
        this.callAgent(
          agent, service, prompt, transcript, isDebate,
          service.buildHierarchyBlock(agent.id), briefs.get(agent.id),
        ),
        request.turn_timeout_ms ?? DEFAULT_TURN_TIMEOUT_MS,
        agent.name,
      );
    };

    /** Write a turn down everywhere it is read: transcript, run steps, live view, thread. */
    const record = (
      agent: Agent, role: Turn["role"], round: number,
      turn: { content: string; tokens: number }, closing = false,
    ): void => {
      transcript.push({
        agent_id: agent.id, agent_name: agent.name, role, round, content: turn.content, tokens: turn.tokens,
      });
      totalTokens += turn.tokens;
      stepNumber++;
      const who = role === "moderator" ? `${agent.name} (moderator)` : agent.name;
      service.addStep({
        run_id: run.id,
        step_number: stepNumber,
        type: "thought",
        content: `[${closing ? "Close" : `Round ${round}`} - ${who}] ${turn.content}`,
        tokens: turn.tokens,
      });
      events.emit("agent:flow:meeting_turn", {
        meeting_id: meetingId,
        agent_id: agent.id,
        agent_name: agent.name,
        round,
        role,
        content_preview: turn.content.slice(0, 120),
        // Full body so the live-meeting modal can render the real transcript.
        body: turn.content,
        tokens: turn.tokens,
      });
      // Persist the turn so a page refresh can rebuild the transcript.
      service.postMessage({
        conversation_id: meetingId,
        from_agent_id: agent.id,
        role: "stmt",
        body: turn.content,
        tokens: turn.tokens,
        run_id: run.id,
        meta: { meeting_role: role, round, ...(closing ? { closing: true } : {}) },
      });
    };

    /** The closing turn is the meeting's result: if the moderator cannot give it, someone who spoke does. */
    const close = async (round: number): Promise<void> => {
      const spoke = attendees.filter(a => transcript.some(t => t.agent_id === a.id && t.tokens > 0));
      let lastErr: unknown;
      // Two attempts at most: each may take a whole turn timeout.
      for (const agent of [moderator, ...spoke].slice(0, 2)) {
        const lang = resolveAgentLanguage(agent, this.configRef);
        try {
          record(agent, "moderator", round, await speak(agent, "moderator", round, isDebate
            ? this.buildDebateClosePrompt(request, lang)
            : this.buildModeratorClosePrompt(request, transcript, lang)), true);
          return;
        } catch (err) {
          lastErr = err;
          log.warn(`Meeting ${meetingId}: ${agent.name} could not close it — ${String(err)}`);
        }
      }
      throw lastErr;
    };

    try {
      let closed = false;
      for (let round = 1; round <= rounds && !outOfTime(); round++) {
        // ── Moderator opens the round; from round 2 the last one closes ──
        if (round > 1 && round === rounds) {
          await close(round);
          closed = true;
        } else {
          const prompt = isDebate
            ? (round === 1
                ? this.buildDebateOpenPrompt(request, attendees, moderatorLang)
                : this.buildDebateSynthesizePrompt(request, round, moderatorLang))
            : (round === 1
                ? this.buildModeratorOpenPrompt(request, attendeeNames, moderatorLang)
                : this.buildModeratorSynthesizePrompt(request, transcript, round, moderatorLang));
          // The attendees can start from the topic and the caller's context, so
          // a moderator who misses an opening does not cost the meeting.
          const turn = await speak(moderator, "moderator", round, prompt).catch((err: unknown) => {
            log.warn(`Meeting ${meetingId}: ${moderator.name} could not open round ${round} — ${String(err)}`);
            return { content: request.topic, tokens: 0 };
          });
          record(moderator, "moderator", round, turn);
        }

        // ── Each attendee responds ──
        for (const attendee of attendees) {
          if (outOfTime()) break;
          const attendeeLang = resolveAgentLanguage(attendee, this.configRef);
          const attPrompt = isDebate
            ? this.buildDebateAttendeePrompt(request, transcript, round, attendee, attendeeLang)
            : this.buildAttendeePrompt(request, transcript, round, attendee, attendeeLang);

          // One attendee whose provider chain fails must not take the whole
          // meeting down with it. Without this the throw reached the outer
          // catch: the meeting ended `failed`, `meeting_ended` went out with
          // no participants list, and the 3D — which falls back to
          // "dismiss every meeting walker" in exactly that case — emptied
          // the room and stamped a failure tag on everyone who was sitting
          // in it. A 10-person, 2-round meeting is 22 sequential LLM calls;
          // demanding that all 22 succeed to see any of them was the single
          // most likely way for a long meeting to end with nothing on screen.
          let attTurn: { content: string; tokens: number };
          try {
            attTurn = await speak(attendee, "attendee", round, attPrompt);
          } catch (err) {
            const why = err instanceof Error ? err.message : String(err);
            log.warn(
              `Meeting ${meetingId}: ${attendee.name} could not take their turn — ${why}`,
            );
            attTurn = {
              content: byLang(attendeeLang, {
                es: "(sin respuesta — este asistente no pudo intervenir en esta ronda)",
                en: "(no reply — this attendee could not take their turn this round)",
                nl: "(geen antwoord — deze deelnemer kon deze ronde niet aan de beurt komen)",
              }),
              tokens: 0,
            };
          }
          record(attendee, "attendee", round, attTurn);
        }
      }

      // Rounds >= 2 close at the start of the last one, before the attendees'
      // final word. A single-round meeting, or one that ran out of time, has
      // only an opening so far: without a closing turn it would "end" by
      // restating its own agenda, with no decisions and no action items.
      if (!closed) await close(rounds);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Log the message text directly so the operator sees WHY it failed
      // (Error objects JSON.stringify to "{}" which hides the cause).
      log.error(`Meeting ${meetingId} error: ${msg}`);
      service.updateRun(run.id, {
        status: "failed",
        error: msg,
        steps_count: stepNumber,
        tokens_used: totalTokens,
        completed_at: isoNow(),
      });
      events.emit("agent:flow:meeting_ended", {
        meeting_id: meetingId,
        status: "failed",
        error: msg,
      });
      // Mark the persisted conversation closed so the dashboard's
      // "open meetings" hydration query stops surfacing it.
      service.closeConversation(meetingId);
      return {
        meeting_id: meetingId,
        summary: `Meeting failed: ${msg}`,
        decisions: [],
        action_items: [],
        transcript: this.formatTranscript(transcript),
        total_tokens: totalTokens,
        rounds_completed: transcript.filter(t => t.role === "moderator").length,
      };
    }

    // Extract the last moderator turn as the summary (final round close)
    const lastModTurn = [...transcript].reverse().find(t => t.role === "moderator");
    const summary = lastModTurn?.content ?? "No summary produced";

    // Parse decisions and action items from the summary
    const decisions = extractMeetingBullets(summary, "decision");
    const actionItems = extractMeetingBullets(summary, "action");

    const fullTranscript = this.formatTranscript(transcript);

    // Persist meeting result
    service.updateRun(run.id, {
      status: "completed",
      result: summary,
      steps_count: stepNumber,
      tokens_used: totalTokens,
      completed_at: isoNow(),
    });

    // Save to all participants' memory
    // Each one keeps what was decided and what they owe, not the summary's
    // first lines: that is all their next run knows about the meeting.
    for (const a of agents) {
      const memory = meetingMemory(a.name, `${isDebate ? "Debate" : "Meeting"}: "${request.topic}"`, summary, decisions, actionItems);
      service.addMemory(a.id, "assistant", memory, run.id, run.project_id ?? null);
    }

    // Debate mode: post the verdict back into the source conversation so the
    // asker sees the resolution on their next run. Role='vote' marks it as
    // the moderator's decision — no one should counter a vote (anti-loop).
    if (mode === "debate" && request.source_conversation_id) {
      try {
        service.postMessage({
          conversation_id: request.source_conversation_id,
          from_agent_id: moderator.id,
          to_agent_id: request.asker_agent_id ?? "",
          role: "vote",
          in_reply_to: request.source_question_message_id ?? "",
          body: summary,
          tokens: totalTokens,
          run_id: run.id,
          meta: {
            debate_meeting_id: meetingId,
            decisions,
            action_items: actionItems,
          },
        });
      } catch (err) {
        log.warn(`Debate ${meetingId}: failed to post verdict to source conversation: ${String(err)}`);
      }
    }

    // Stamp the closing summary as a final message on the conversation so
    // the persisted record carries decisions + action items, then close it.
    try {
      service.postMessage({
        conversation_id: meetingId,
        from_agent_id: moderator.id,
        role: "summary",
        body: summary,
        tokens: 0,
        run_id: run.id,
        meta: { decisions, action_items: actionItems },
      });
    } catch (err) {
      log.warn(`Meeting ${meetingId}: failed to post summary message: ${String(err)}`);
    }
    service.closeConversation(meetingId);

    events.emit("agent:flow:meeting_ended", {
      meeting_id: meetingId,
      mode,
      status: "completed",
      // The whole closing turn: the panel shows it as the meeting's result.
      summary: summary.slice(0, 8000),
      participants: agents.map(a => a.id),
      decisions,
      action_items: actionItems,
      total_tokens: totalTokens,
    });

    log.info(
      `Meeting ${meetingId} completed: ${agents.length} participants, ${transcript.length} turns, ${totalTokens} tokens`,
    );

    return {
      meeting_id: meetingId,
      summary,
      decisions,
      action_items: actionItems,
      transcript: fullTranscript,
      total_tokens: totalTokens,
      rounds_completed: Math.min(rounds, transcript.filter(t => t.role === "moderator").length),
    };
  }

  // ── LLM call for a single meeting turn ──

  private async callAgent(
    agent: Agent,
    service: AgentService,
    prompt: string,
    priorTranscript: Turn[],
    isDebate: boolean,
    hierarchyBlock?: string,
    brief?: { result: string; date: string } | null,
  ): Promise<{ content: string; tokens: number }> {
    const lang = resolveAgentLanguage(agent, this.configRef);
    const systemParts: string[] = [];
    const resolvedPrompt = resolveAgentSystemPrompt(agent, lang);
    if (resolvedPrompt) {
      systemParts.push(resolvedPrompt);
    }
    systemParts.push(EXTERNAL_CONTENT_NOTICE);
    systemParts.push(promptMeetingTurnSystem(lang, isDebate));
    if (hierarchyBlock) {
      systemParts.push(hierarchyBlock);
    }
    if (brief) {
      systemParts.push(promptMeetingBrief(lang, brief.result, brief.date));
    }

    // Build context from prior turns
    if (priorTranscript.length > 0) {
      systemParts.push(promptMeetingTranscriptBlock(lang, priorTranscript));
    }

    // Final language reinforcement so the model doesn't drift back to English
    // mid-debate just because the transcript is mixed-language.
    systemParts.push(promptStyleDirective(lang));

    const candidates = buildAgentChain(
      agent,
      service,
      this.providers,
      { provider: agent.provider || this.defaultProvider, model: agent.model },
      this.configRef?.agents?.defaultModelChain,
    );
    const system = systemParts.join("\n\n");

    const completion = await runWithChain(
      candidates,
      `MeetingExecutor[${agent.name}]`,
      (cand) => cand.provider.chatCompletion(
        [{ role: "user", content: prompt }],
        { system, model: cand.model || undefined, caller: `meeting:${agent.name}` },
      ),
    );

    return {
      content: completion.content,
      tokens: completion.tokens_used,
    };
  }

  // ── Prompt builders — all take `lang` (the recipient's resolved language) ──

  private buildModeratorOpenPrompt(req: MeetingRequest, attendeeNames: string, lang: KernelLanguage): string {
    return promptModeratorOpen(lang, req, attendeeNames);
  }

  private buildModeratorSynthesizePrompt(req: MeetingRequest, _transcript: Turn[], round: number, lang: KernelLanguage): string {
    return promptModeratorSynthesize(lang, req, round);
  }

  private buildModeratorClosePrompt(req: MeetingRequest, _transcript: Turn[], lang: KernelLanguage): string {
    return promptModeratorClose(lang, req);
  }

  private buildAttendeePrompt(req: MeetingRequest, transcript: Turn[], round: number, _agent: Agent, lang: KernelLanguage): string {
    const lastMod = [...transcript].reverse().find(t => t.role === "moderator");
    return promptMeetingAttendee(lang, req, round, lastMod?.content ?? null);
  }

  // ── Debate prompt builders ────────────────────────────────────
  // A debate is an adversarial meeting: every attendee has a declared position
  // (quoted from their earlier message), they defend it, rebut the others, and
  // the moderator issues a verdict. No tools, structured output mandatory.

  private buildDebateOpenPrompt(req: MeetingRequest, attendees: Agent[], lang: KernelLanguage): string {
    return promptDebateOpen(
      lang,
      req,
      attendees.map(a => ({ id: a.id, name: a.name })),
      req.positions ?? {},
    );
  }

  private buildDebateSynthesizePrompt(req: MeetingRequest, round: number, lang: KernelLanguage): string {
    return promptDebateSynthesize(lang, req, round);
  }

  private buildDebateClosePrompt(req: MeetingRequest, lang: KernelLanguage): string {
    return promptDebateClose(lang, req);
  }

  private buildDebateAttendeePrompt(req: MeetingRequest, transcript: Turn[], round: number, agent: Agent, lang: KernelLanguage): string {
    const lastMod = [...transcript].reverse().find(t => t.role === "moderator");
    const myPosition = (req.positions ?? {})[agent.id] ?? "";
    return promptDebateAttendee(lang, req, round, lastMod?.content ?? null, myPosition);
  }

  // ── Helpers ──

  private formatTranscript(turns: Turn[]): string {
    return turns
      .map(t => `## [Round ${t.round}] ${t.agent_name} (${t.role})\n${t.content}`)
      .join("\n\n---\n\n");
  }

  /** The participant's last finished work in the same project; meetings themselves do not count. */
  private briefFor(agent: Agent, service: AgentService, projectId: string | null): { result: string; date: string } | null {
    const last = service.listRuns({ agent_id: agent.id, status: "completed", limit: 10 })
      .find(r => r.result.trim() && (r.project_id ?? null) === projectId
        && jsonObject(r.trigger_payload).type !== "meeting");
    return last ? { result: last.result.slice(0, BRIEF_MAX), date: (last.completed_at ?? last.created_at).slice(0, 10) } : null;
  }
}

const SECTION = {
  // The moderator writes in its configured language, so any of the three.
  decision: /^(?:decisions?|decisiones|decisión|beslissing(?:en)?|besluit(?:en)?)\b/i,
  action: /^(?:action\s*items?|acciones|acción|elementos\s+de\s+acci[oó]n|actiepunt(?:en)?|acties?)\b/i,
  other: /^(?:open\s+questions?|preguntas\s+abiertas|open\s+vragen|key\s+takeaways?|conclusiones|belangrijkste\s+conclusies|verdict|veredicto|oordeel|reasoning|razonamiento|onderbouwing)\b/i,
};

/**
 * The bullets under "Decisions" or "Action items" in a moderator's summary.
 * Sub-headings inside a section are skipped, not taken for its end.
 */
export function extractMeetingBullets(text: string, kind: "decision" | "action"): string[] {
  const out: string[] = [];
  let inside = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const isBullet = /^[-*•]\s/.test(line);
    // "## 1. Decisions", "2. **Action items** — …", "**Decisions:**", "Decisions"
    const title = isBullet ? "" : line.replace(/^#+\s*/, "").replace(/^\d+[.)]\s*/, "").replace(/^\*+/, "");
    if (title && SECTION[kind].test(title)) { inside = true; continue; }
    if (title && (SECTION.other.test(title) || SECTION[kind === "decision" ? "action" : "decision"].test(title))) { inside = false; continue; }
    if (!inside) continue;
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/)?.[1]?.trim();
    if (item && item.length > 3) out.push(item);
  }
  return out;
}

const MEMORY_MAX = 2500;

/** What a participant remembers: their own actions first, then the decisions. */
export function meetingMemory(name: string, title: string, summary: string, decisions: string[], actions: string[]): string {
  if (decisions.length === 0 && actions.length === 0) return `${title} — ${summary.slice(0, 1000)}`;
  const owner = (a: string) => a.replace(/^\*+/, "").toLowerCase();
  const mine = actions.filter(a => owner(a).startsWith(name.toLowerCase()));
  const block = (head: string, items: string[]) => (items.length ? `\n${head}\n${items.map(i => `- ${i}`).join("\n")}` : "");
  return (title + block("You owe:", mine) + block("Decided:", decisions)).slice(0, MEMORY_MAX);
}

/** Reject when `work` takes longer than `ms`. The provider call itself ends on its own timeout. */
async function withTimeout<T>(work: Promise<T>, ms: number, who: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${who} did not answer within ${Math.round(ms / 1000)}s`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * "This agent is composing its turn."
 *
 * The 3D office had no way to show it: the only per-turn signal was
 * `meeting_turn`, which fires when the answer is already written. Between two
 * turns — typically 25 seconds, and up to five minutes when a call stalls —
 * the scene was frozen and indistinguishable from a hung meeting.
 */
function emitThinking(
  events: EventBus,
  meetingId: string,
  agent: Agent,
  role: "moderator" | "attendee",
  round: number,
): void {
  events.emit("agent:flow:meeting_thinking", {
    meeting_id: meetingId,
    agent_id: agent.id,
    agent_name: agent.name,
    role,
    round,
    ts: new Date().toISOString(),
  });
}
