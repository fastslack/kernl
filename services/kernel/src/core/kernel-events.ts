/**
 * Centralized type definitions for all kernel events.
 *
 * This file serves as the single source of truth for event names and payloads.
 * Modules should import event types from here for type-safe event handling.
 *
 * @example
 * ```typescript
 * // In a listener
 * events.on("events:confirmed", (payload) => {
 *   // payload is automatically typed as KernelEvents["events:confirmed"]
 *   console.log(payload.event.title, payload.attendeeCount);
 * });
 *
 * // In an emitter
 * events.emit("events:confirmed", {
 *   event: eventRecord,
 *   attendeeCount: 5,
 * });
 * ```
 */

// ── Generic Data Change Event ─────────────────────────────────

export interface DataChangedPayload {
  module: string;
  tool?: string;
  action?: string;
  reason?: string;
  count?: number;
}

// ── Events Module ─────────────────────────────────────────────
// Event lifecycle types (`events:created` / `events:opened` / etc.) now live
// in the `events` extension's own module map and the kernel-facing
// `KernelEventsModuleEvents` contract under
// `src/core/types/extensions/events.ts`. The kernel no longer enumerates
// them here — listeners use the structural `KernelEventsModuleEvents` shape
// and the EventBus' string overload.

// ── Reminders Module ──────────────────────────────────────────

export interface ReminderRecord {
  id: string;
  title: string;
  body: string;
  trigger_at: string;
}

// ── Agents Module ─────────────────────────────────────────────

export interface AgentRunPayload {
  agentId: string;
  agentName: string;
  runId: string;
  trigger: string;
}

export interface AgentAlertPayload {
  agentId: string;
  agentName: string;
  type: "offline" | "error" | "warning";
  message: string;
}

// ── Agent Flow Events (real-time execution tracking) ─────────

export interface AgentFlowRunStartedPayload {
  agent_id: string;
  agent_name: string;
  run_id: string;
  goal: string;
  trigger_type: string;
}

export interface AgentFlowStepPayload {
  agent_id: string;
  agent_name: string;
  run_id: string;
  step_number: number;
  type: "thought" | "tool_call" | "tool_result" | "error" | "final";
  tool_name?: string;
  content_preview: string;
}

export interface AgentFlowChainTriggeredPayload {
  source_agent_id: string;
  source_agent_name: string;
  target_agent_id: string;
  target_agent_name: string;
  chain_id: string;
  chain_label: string;
  run_id: string;
}

export interface AgentFlowRunCompletedPayload {
  agent_id: string;
  agent_name: string;
  run_id: string;
  /** "cancelled" only from agents.stop — the operator stopped it. */
  status: "completed" | "failed" | "cancelled";
  steps_count: number;
  tokens_used: number;
  result_preview: string;
  error?: string;
}

/** Emitted once, when the circuit breaker pauses an agent (see AgentService.recordRunOutcome). */
export interface AgentAutoPausedPayload {
  agent_id: string;
  agent_name: string;
  /** '' for LLM agents. */
  builtin_handler: string;
  consecutive_failures: number;
  /** Last error line that tripped the breaker. */
  reason: string;
  /** Run that produced the final failure. '' when unknown. */
  run_id: string;
  paused_at: string;
}

/**
 * Emitted when an agent asks the operator something and blocks on the answer
 * (see AgentService.createQuestion). A question is addressed to a human by
 * definition, so unlike agent-to-agent chatter it always deserves the bell.
 */
export interface AgentQuestionAskedPayload {
  question_id: string;
  agent_id: string;
  agent_name: string;
  question: string;
  /** Free-text context the agent attached. '' when none. */
  context: string;
  /** Multiple-choice options, [] for an open question. */
  options: string[];
  run_id: string;
  asked_at: string;
}

/** A question entered the chief's triage queue (not yet addressed to the human). */
export interface AgentQuestionTriagePayload {
  question_id: string;
  agent_id: string;
}

/** A task option was chosen: the question stays open as 'owed' until "Listo". */
export interface AgentQuestionOwedPayload {
  question_id: string;
}

/** A question has waited on the operator for 24 h: send a reminder. */
export interface AgentQuestionRemindPayload {
  question_id: string;
}

/** A question left the operator's queue for good. */
export interface AgentQuestionResolvedPayload {
  question_id: string;
  status: "answered" | "dismissed";
}

export interface AgentFlowResultPayload {
  agent_id: string;
  agent_name: string;
  run_id: string;
  flow_id: string;
  result: string;
  trigger_type: string;
}

// ── Chat Module ───────────────────────────────────────────────

export interface ChatMessagePayload {
  episodeId: string;
  role: "user" | "assistant";
  content: string;
}

export interface ChatExtractionPayload {
  episodeId: string;
  type: "task" | "reminder" | "contact" | "event";
  data: Record<string, unknown>;
}

/** Lifecycle hook payloads (aiden-inspired pre_compact / session_stop / after_tool_call). */

export interface ChatToolCallCompletePayload {
  episodeId: string;
  /** Message id this tool call was attached to. May be empty when fired from llm-loop. */
  messageId: string;
  toolName: string;
  /** True when the tool returned an error (`is_error: true`). */
  isError: boolean;
  /** First ~200 chars of the tool result, for graph-intel ingestion. */
  resultPreview: string;
  /** Wall-clock duration of the tool call in ms. */
  durationMs: number;
}

export interface ChatPreCompactPayload {
  episodeId: string;
  /** Number of messages currently in conversation history before compaction. */
  messageCount: number;
  /** Approx. token count of the conversation about to be compacted. */
  approxTokens: number;
}

export interface ChatSessionStopPayload {
  episodeId: string;
  /** Total messages exchanged in this session. */
  messageCount: number;
  /** Concatenated user+assistant text from the session, capped at ~10KB. */
  transcript: string;
  /** Reason the session ended. `idle` = autocompact-only event, not a real close. */
  reason: "idle" | "explicit-close" | "shutdown";
}

// ── Config Module ─────────────────────────────────────────────

export interface ConfigChangedPayload {
  key: string;
  value: unknown;
  updatedBy: string;
}

// ── Contact Module ────────────────────────────────────────────

export interface ContactInteractionPayload {
  contactId: string;
  contactName: string;
  type: string;
  summary?: string;
}

// ── Email Module ──────────────────────────────────────────────

export interface EmailSuggestionsPayload {
  count: number;
  suggestions: Array<{ subject: string; from: string }>;
}

// ── Skills Module ─────────────────────────────────────────────

export interface SkillEventPayload {
  type: "skill:installed" | "skill:enabled" | "skill:disabled" | "skill:uninstalled";
  skillId: string;
  skillName: string;
}

// ── Memory Nudge Module ───────────────────────────────────────

export interface MemoryNudgePayload {
  nudge: {
    id: string;
    type: string;
    message: string;
  };
  userId: string;
}

export interface MemoryNudgeAckPayload {
  nudgeId: string;
}

// ── Agents away from their desk ──────────────────────────────

/** What to call the place an agent went to: one text, or one per language. */
export type AwayPlace = string | { en: string; es?: string; nl?: string };

/**
 * A question, not news: the kernel asks who is away from their office, and an
 * extension that takes agents elsewhere answers with `add` before its handler
 * returns. Nothing is stored, so an extension that stops leaves nobody away.
 */
export interface AgentsAwayQuery {
  add(agentId: string, place: AwayPlace): void;
}

// ── Architecture 3D beams ────────────────────────────────────

/**
 * Generic "cross-module" beam payload emitted by any module that wants
 * the ARCH 3D visor to render a beam between two modules. Bootstrap
 * forwards every `arch.cross_module` event to the publisher's
 * "agents.flow" channel as an `archEvent` with the same shape.
 *
 * Source modules emit this themselves instead of bootstrap translating
 * domain-specific events — keeps the kernel decoupled from any one
 * module's vocabulary.
 */
export interface ArchCrossModulePayload {
  source: string;
  target: string;
  label?: string;
  [extra: string]: unknown;
}

// ── Kernel Events Map ─────────────────────────────────────────

/**
 * Complete map of all kernel events and their payload types.
 *
 * Use this interface with TypedEventBus for compile-time safety.
 */
export interface KernelEvents {
  // Generic
  "data.changed": DataChangedPayload;

  // Events module: see `src/core/types/extensions/events.ts` for the
  // kernel-facing payload contract. Concrete typings live in the
  // `events` extension.

  // Reminders module
  "reminder.fired": { reminder: ReminderRecord };

  /** A provider was connected, reconfigured or removed, or a Claude account
   *  changed. Anyone holding its own provider map rebuilds it now: one built
   *  at boot keeps a provider connected later as unavailable. */
  "llm.providers.changed": { reason: string };

  // Agents module
  "agent.run.started": AgentRunPayload;
  "agent.run.completed": AgentRunPayload & { durationMs: number; success: boolean };
  "agent.run.failed": AgentRunPayload & { error: string };
  "agent.alert": AgentAlertPayload;
  /** A scheduled slot the agent's office said had nothing to work on (SchedulePrecheck). */
  "agent.schedule.skipped": { agent_id: string; schedule_id: string; project_id: string | null; reason: string };
  "agent:auto_paused": AgentAutoPausedPayload;
  "agent:question_asked": AgentQuestionAskedPayload;
  "agent:question_triage": AgentQuestionTriagePayload;
  "agent:question_owed": AgentQuestionOwedPayload;
  "agent:question_remind": AgentQuestionRemindPayload;
  "agent:question_resolved": AgentQuestionResolvedPayload;

  // Agent flow (real-time execution)
  "agent:flow:run_started": AgentFlowRunStartedPayload;
  "agent:flow:step": AgentFlowStepPayload;
  "agent:flow:chain_triggered": AgentFlowChainTriggeredPayload;
  "agent:flow:run_completed": AgentFlowRunCompletedPayload;
  "agents:away": AgentsAwayQuery;

  // Agent flow result (consumable by other modules/extensions)
  "agent:flow:result": AgentFlowResultPayload;

  // Agent autonomy loop — self-grading & learning hygiene (payloads typed loosely)
  "agent:flow:auto_eval_started": { agent_id: string; agent_name: string; run_id: string };
  "agent:flow:auto_eval": {
    agent_id: string; agent_name: string; run_id: string;
    score: number; outcome: string; confidence: number; issues: string;
  };
  "agent:flow:auto_eval_skipped": { agent_id: string; agent_name: string; run_id: string };
  "agent:flow:learning_created": {
    agent_id: string; agent_name: string; run_id: string;
    learning_id: string; learning_type: string; content: string; confidence: number;
    /** auto (grading), feedback, tool, outbox, manual. Packs and installs are not announced. */
    source?: string;
  };
  "agent:flow:learning_deactivated": {
    agent_id: string; agent_name: string; run_id: string; count: number;
    /** The lessons retired: by this run's grading, by another agent's run, or by the scheduled sweep. */
    learnings: Array<{ id: string; type: string; content: string; confidence: number }>;
    /** run (default), shared (another agent's run retired it), sweep. */
    cause?: "run" | "shared" | "sweep";
    /** For cause=shared: the agent whose run retired it. */
    by_agent_id?: string;
  };
  /** Lessons from other agents put into this run's prompt (shared experience). */
  "agent:flow:learning_recalled": {
    agent_id: string; agent_name: string; run_id: string; mode: "vector" | "fulltext";
    items: Array<{
      learning_id: string; source_agent_id: string; source_agent_name: string;
      learning_type: string; content: string; confidence: number;
      score: number; relevance: number; tool_overlap: number; same_office: boolean;
    }>;
  };
  /** A finished run moved the confidence of the lessons it was given. */
  "agent:flow:learning_reinforced": {
    agent_id: string; agent_name: string; run_id: string; outcome: string;
    items: Array<{
      learning_id: string; owner_agent_id: string; owner_agent_name: string; shared: boolean;
      learning_type: string; before: number; after: number; delta: number; deactivated: boolean;
    }>;
  };

  // Chat module
  "chat.message": ChatMessagePayload;
  "chat.extraction": ChatExtractionPayload;
  "chat.tool_call_complete": ChatToolCallCompletePayload;
  "chat.pre_compact": ChatPreCompactPayload;
  "chat.session_stop": ChatSessionStopPayload;

  // Config module
  "config:changed": ConfigChangedPayload;

  // Embeddings — rows re-embedded under the active model (core/embeddings/reembed.ts)
  "embeddings:reembedded": { table: string; ids: string[]; model: string };

  // Contact module
  "contact.interaction": ContactInteractionPayload;

  // Email module
  "email.suggestions.new": EmailSuggestionsPayload;

  // Skills module
  "skill:installed": SkillEventPayload;
  "skill:enabled": SkillEventPayload;
  "skill:disabled": SkillEventPayload;
  "skill:uninstalled": SkillEventPayload;

  // Memory nudge module
  "memory:nudge": MemoryNudgePayload;
  "memory:nudge:ack": MemoryNudgeAckPayload;

  // Architecture 3D beams (generic, emitted by any module)
  "arch.cross_module": ArchCrossModulePayload;

  // Projects (src/modules/projects): outbox drafts awaiting human approval
  "outbox:changed": OutboxChangedPayload;
  "outbox:rejected": OutboxRejectedPayload;
}

/** An outbox item changed state (proposed, edited, approved, sent, failed…). */
export interface OutboxChangedPayload {
  id: string;
  project_id: string | null;
  status: string;
}

/** The user rejected a draft — the note (may be empty) becomes a project learning, and the agent gets a letter. */
export interface OutboxRejectedPayload {
  item_id: string;
  agent_id: string;
  project_id: string | null;
  note: string;
}

/**
 * Union type of all event names
 */
export type KernelEventName = keyof KernelEvents;

