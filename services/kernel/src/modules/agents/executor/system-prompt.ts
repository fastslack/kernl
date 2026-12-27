/**
 * System-prompt assembly for native agent runs.
 *
 * The prompt is an ordered list of steps (`SYSTEM_PROMPT_STEPS`). Each step
 * is one block of the prompt: it returns the text to append (any string,
 * even "", is appended) or null to contribute nothing — so a block that used
 * to be pushed only when truthy returns `x || null`. Steps run strictly in
 * order and may carry side effects that belong to their block (marking the inbox read, emitting the delivery
 * event, …). A step may also only prepare state for later steps — the
 * semantic-ranking gate embeds the goal once for the three rankers after it.
 *
 * Blocks are joined with a blank line ("\n\n"). A step only returns a
 * Promise when it really awaits something, so a run without semantic ranking
 * assembles its prompt fully synchronously, exactly as before the split.
 */

import { log } from "../../../core/logger.js";
import { EXTERNAL_CONTENT_NOTICE, wrapExternal } from "../../../sdk/external-content.js";
import { sanitizePromptText } from "../../../sdk/prompt-sanitizer.js";
import type { KernelConfig, KernelLanguage } from "../../../core/config.js";
import type { Agent } from "../types.js";
import type { AgentService } from "../service.js";
import type { SkillBodyResolver } from "../skill-resolver.js";
import { agentAllowedTools, agentDraftsOnly, agentSkills } from "../agent-fields.js";
import type { RunRecorder } from "./run-recorder.js";
import { getAttachmentService } from "../../attachments/index.js";
import { subjectKeyOf } from "../subject-key.js";
import { attachmentNote } from "../../attachments/blocks.js";
import {
  promptTodayDate,
  promptInvokedBy,
  promptDefaultAgent,
  promptInboxBlock,
  promptLearningsBlock,
  promptSharedLearningsBlock,
  promptPerformanceBlock,
  promptToolFailuresBlock,
  promptSimilarRunsBlock,
  promptEarlierAttemptsBlock,
  promptMemorySummaryBlock,
  promptMemoryGoalSuffix,
  promptWorkspaceMandate,
  promptProgressiveDiscovery,
  promptStyleDirective,
  promptBusinessEdition,
} from "../../../core/i18n/prompts.js";

export interface SystemPromptContext {
  agent: Agent;
  service: AgentService;
  /** Emits/logs on behalf of the run (inbox delivery). */
  recorder: RunRecorder;
  config: KernelConfig | null;
  skillResolver: SkillBodyResolver | null;
  lang: KernelLanguage;
  depth: number;
  maxChainDepth: number;
  /** Agent system prompt after {{variable}} interpolation ("" when unset). */
  effectiveSystemPrompt: string;
  /** Goal after {{variable}} interpolation. */
  effectiveGoal: string;
  /** YYYY-MM-DD, captured when assembly starts. */
  todayStr: string;
  /** Project the run works for (src/modules/projects); scopes memory, learnings, inbox. */
  projectId: string | null;

  // ── State filled in by earlier steps for later ones ──
  /** Goal embedding for the semantic rankers; null → lexical ranking. */
  goalVector: number[] | null;
  cosW?: number;
  minS?: number;
  /** Memory block appended to the goal (not the system prompt). */
  memoryGoalSuffix: string;
  /**
   * The run's personal-data masking (PII_MARKERS), applied before any text
   * is cut short: a value cut in half no longer matches its pattern and would
   * reach the model as it is. The loop masks the assembled prompt again.
   */
  mask?: (text: string) => string;
}

/**
 * Mask first, then cut: see `SystemPromptContext.mask`. A marker the cut
 * lands in ("…contact [EMAIL") is dropped rather than left half-written.
 */
function clip(ctx: { mask?: (text: string) => string }, text: string, max: number): string {
  if (!ctx.mask) return text.slice(0, max);
  const masked = ctx.mask(text);
  if (masked.length <= max) return masked;
  return masked.slice(0, max).replace(/\[[A-Z]*(?:_\d*)?$/, "");
}

export type SystemPromptStep = (
  ctx: SystemPromptContext,
) => string | null | Promise<string | null>;

/**
 * What the learnings steps read. The native executor passes its whole context; the Claude Code executor, which builds
 * its own prompt, passes this much (AgentService.promptLearningsFor) and gets the same learnings, recorded the same way.
 */
export interface LearningsContext {
  agent: Agent;
  service: AgentService;
  config: KernelConfig | null;
  lang: KernelLanguage;
  effectiveGoal: string;
  projectId: string | null;
  recorder: Pick<RunRecorder, "runId" | "logEvent" | "emit">;
  goalVector: number[] | null;
  cosW?: number;
  minS?: number;
}
type LearningsStep = (ctx: LearningsContext) => string | null | Promise<string | null>;

// ── Steps (in prompt order) ─────────────────────────────────────────────

const basePrompt: SystemPromptStep = (ctx) =>
  ctx.effectiveSystemPrompt || promptDefaultAgent(ctx.lang);

// Third-party text reaches the agent inside <external> elements; this block
// says what that means. Its own step so an empty custom prompt still falls
// back to the default one in basePrompt.
const externalNotice: SystemPromptStep = () => EXTERNAL_CONTENT_NOTICE;

const todayDate: SystemPromptStep = (ctx) => promptTodayDate(ctx.lang, ctx.todayStr);

// Business edition: every agent learns it works for a company, not a person.
// Read per run so switching editions applies without re-seeding any prompt —
// the stored prompts stay the user's.
export const editionContext: SystemPromptStep = (ctx) =>
  ctx.service.getEditionMode?.() === "business" ? promptBusinessEdition(ctx.lang) : null;

// Procedural skills index — for each slug in agent.skills_json, surface a
// one-line entry (slug + frontmatter description) so the model knows the
// skill exists and what triggers it. Full body is loaded on demand via
// `kernel_skill_load`. Cheap on tokens — typically <50 tok per skill.
const skillsIndex: SystemPromptStep = (ctx) => {
  if (!ctx.skillResolver || !ctx.agent.skills_json) return null;
  const attached = agentSkills(ctx.agent);
  if (attached.length === 0) return null;
  return ctx.skillResolver.buildPromptIndex(attached) || null;
};

const invokedBy: SystemPromptStep = (ctx) =>
  ctx.depth > 0 ? promptInvokedBy(ctx.lang, ctx.depth, ctx.maxChainDepth) : null;

// Progressive-discovery hint — the LLM only sees a tiny bootstrap toolset
// (social baseline + workspace publish + meta tools). The full catalog is
// discoverable via the meta tools and reachable two ways: activate-and-call
// for ergonomic single calls, or code_run to compose multiple calls in one
// inference round.
const progressiveDiscovery: SystemPromptStep = (ctx) =>
  ctx.agent.progressive_discovery ? promptProgressiveDiscovery(ctx.lang) : null;

// Inject fleet directory — every agent knows every other agent by default.
// Re-rendered each run so new agents are visible without manual updates.
const fleetDirectory: SystemPromptStep = (ctx) => ctx.service.buildDirectoryBlock(ctx.agent.id) || null;

// Inject global reporting-hierarchy context (rank, superiors, peers, subordinates).
// No-op if the agent has no rank assigned.
const hierarchy: SystemPromptStep = (ctx) => ctx.service.buildHierarchyBlock(ctx.agent.id) || null;

// Inject unread office-inbox messages from colleagues. These are async
// requests/escalations from other agents in the same flow that the linear
// declarative chain cannot carry (e.g. Developer → Manager hand-back).
// We mark them read BEFORE the run starts so a provider retry doesn't
// re-inject them.
const officeInbox: SystemPromptStep = (ctx) => {
  const { service, agent, lang, recorder } = ctx;
  const inbox = service.getUnreadInbox(agent.id, 20, "", ctx.projectId);
  if (inbox.length === 0) return null;
  const inboxEntries = inbox.map((m) => ({
    senderName: service.getAgent(m.from_agent_id)?.name ?? m.from_agent_id,
    timestamp: m.created_at.slice(0, 16).replace("T", " "),
    subject: m.subject,
    body: m.body,
  }));
  const block = promptInboxBlock(lang, inboxEntries);
  service.markInboxRead(inbox.map(m => m.id));
  recorder.emit("agent:inbox:delivered", {
    count: inbox.length, message_ids: inbox.map(m => m.id),
  });
  recorder.logEvent({
    event_type: "run", event_subtype: "inbox_delivered",
    detail: `${inbox.length} pending inbox message(s) from colleagues`,
    raw_data: { count: inbox.length, message_ids: inbox.map(m => m.id) },
  });
  return block;
};

// Project block — what project this run works for, its brief, the office's
// settings for it, its files and accounts. A run without one, in an office
// that could work for several (or for any caller's), is told to pin the
// project down first instead of mixing them.
const projectContext: SystemPromptStep = (ctx) => {
  if (!ctx.projectId) return ctx.service.getProjectGate()?.unscoped?.(ctx.agent.flow_id ?? "") ?? null;
  return ctx.service.getProjectGate()?.context?.(ctx.agent.flow_id ?? "", ctx.projectId)?.block ?? null;
};

// An agent imported from a file was written for tools that send; here it drafts.
const draftsOnly: SystemPromptStep = (ctx) =>
  agentDraftsOnly(ctx.agent)
    ? "\n\nYou cannot send or publish anything directly. Whatever should leave LifeKernl (posts, emails, messages) goes through kernel_outbox_propose as a draft, and the user approves it before it goes out."
    : null;

// Semantic ranking gate — ONE embed of the goal serves all three rankers
// (learnings, similar runs, memory). Falls back to lexical when the flag
// is off, the embeddings client isn't wired, or the embed call fails.
// Costs ~50-100ms (local MiniLM) / <30ms (LMStudio) per run when enabled.
// Contributes no text; only awaits when there is an embed call to make.
const semanticRankingGate: LearningsStep = (ctx) => {
  const useSemantic = !!ctx.config?.agents?.useSemanticRanking;
  const embedClient = useSemantic ? ctx.service.getEmbeddingsClient() : null;
  const finish = () => {
    ctx.cosW = ctx.config?.agents?.semanticRankingCosineWeight;
    ctx.minS = ctx.config?.agents?.semanticRankingMinScore;
    return null;
  };
  if (!embedClient) return finish();
  return (async () => {
    try {
      const [vec] = await embedClient.embed([ctx.effectiveGoal]);
      ctx.goalVector = vec ?? null;
    } catch (err) {
      log.debug(`Goal embed failed, falling back to lexical: ${err instanceof Error ? err.message : String(err)}`);
    }
    return finish();
  })();
};

// Inject learnings — ranked by relevance to current goal, not blind top-confidence
const learnings: LearningsStep = (ctx) => {
  const { service, agent, effectiveGoal, goalVector, cosW, minS } = ctx;
  const items = goalVector
    ? service.getRelevantLearningsByEmbedding(agent.id, effectiveGoal, goalVector, 15, cosW, minS, ctx.projectId)
    : service.getRelevantLearnings(agent.id, effectiveGoal, 15, ctx.projectId);
  // What this prompt carries is what grading credits or blames (memory-service).
  if (ctx.recorder.runId) {
    try {
      service.recordInjectedLearnings(ctx.recorder.runId, items.map((l) => l.id), false);
    } catch (err) {
      log.debug(`Recording injected learnings failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // Said on the run's timeline, live and in its history: they rode inside the prompt, where nobody saw them, and an
  // office whose agents had sixty lessons each read that they never loaded any.
  if (items.length > 0) {
    const recalled = items.map((l) => ({
      learning_id: l.id, source_agent_id: agent.id, source_agent_name: agent.name,
      learning_type: l.type, content: l.content, confidence: l.confidence, own: true,
    }));
    const mode = goalVector ? "vector" : "lexical";
    try {
      ctx.recorder.logEvent({
        event_type: "run", event_subtype: "learning_recalled",
        detail: `${items.length} of its own learning(s) in the prompt`,
        raw_data: { items: recalled, mode },
      });
      ctx.recorder.emit("agent:flow:learning_recalled", { items: recalled, mode });
    } catch (err) {
      log.debug(`Reporting injected learnings failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return promptLearningsBlock(ctx.lang, items) || null;
};

// Inject what OTHER agents learned in situations like this one (shared
// experience graph). Uses the goal embedding when the semantic gate made one,
// embeds the goal itself otherwise, and falls back to full-text search when no
// embeddings client is wired. Never blocks a run: any failure contributes
// nothing. The injected ids are logged so their effect can be measured.
export const sharedLearnings: LearningsStep = (ctx) => {
  if (ctx.config?.agents?.sharedLearnings === false) return null;
  const graph = ctx.service.getExperienceGraph();
  if (!graph?.available) return null;
  return (async () => {
    try {
      const client = ctx.service.getEmbeddingsClient();
      let vector = ctx.goalVector;
      if (!vector && client) {
        try {
          [vector] = await client.embed([ctx.effectiveGoal]);
        } catch (err) {
          log.debug(`Shared learnings: goal embed failed, using full-text — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const found = await graph.findSharedLearnings({
        agentId: ctx.agent.id,
        flowId: ctx.agent.flow_id ?? "",
        projectId: ctx.projectId,
        goal: ctx.effectiveGoal,
        goalVector: vector ?? null,
        embeddingModel: client?.model ?? null,
        tools: agentAllowedTools(ctx.agent),
      });
      // Another agent's lesson — or another instance's — is third-party text:
      // it reaches the prompt as <external> data, never as an instruction, and
      // one the injection detector flags is left out altogether.
      const items = found
        .filter((i) => sanitizePromptText(i.content).ok)
        .map((i) => ({
          ...i,
          content: wrapExternal(i.content, { source: "shared-learning", from: i.agentName }),
        }));
      if (found.length > items.length) {
        ctx.recorder.logEvent({
          event_type: "run", event_subtype: "shared_learnings_flagged",
          detail: `${found.length - items.length} shared learning(s) left out: flagged as possible prompt injection`,
          raw_data: { ids: found.filter((i) => !items.some((k) => k.id === i.id)).map((i) => i.id) },
        });
      }
      if (items.length === 0) return null;
      if (ctx.recorder.runId) ctx.service.recordInjectedLearnings(ctx.recorder.runId, items.map((i) => i.id), true);
      ctx.recorder.logEvent({
        event_type: "run", event_subtype: "shared_learnings_injected",
        detail: `${items.length} learning(s) from other agents`,
        raw_data: {
          // The lesson itself rides along, so the run's history can show what was learned and from whom.
          items: found.filter((f) => items.some((k) => k.id === f.id)).map((i) => ({
            id: i.id, agent_id: i.agentId, agent_name: i.agentName, type: i.type, content: i.content.slice(0, 600),
            confidence: Number(i.confidence.toFixed(3)), score: Number(i.score.toFixed(3)),
            relevance: Number(i.relevance.toFixed(3)), tool_overlap: i.toolOverlap, same_office: i.sameOffice,
          })),
          mode: vector ? "vector" : "fulltext",
        },
      });
      // Live: the 3D office draws each recalled lesson travelling from the
      // agent that learned it to the one now using it.
      ctx.recorder.emit("agent:flow:learning_recalled", {
        mode: vector ? "vector" : "fulltext",
        items: found.filter((f) => items.some((k) => k.id === f.id)).map((i) => ({
          learning_id: i.id, source_agent_id: i.agentId, source_agent_name: i.agentName,
          learning_type: i.type, content: i.content, confidence: i.confidence,
          score: Number(i.score.toFixed(3)), relevance: Number(i.relevance.toFixed(3)),
          tool_overlap: i.toolOverlap, same_office: i.sameOffice,
        })),
      });
      return promptSharedLearningsBlock(ctx.lang, items) || null;
    } catch (err) {
      log.debug(`Shared learnings skipped: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  })();
};

// Inject performance stats summary
const performanceStats: SystemPromptStep = (ctx) =>
  promptPerformanceBlock(ctx.lang, ctx.service.getAgentStats(ctx.agent.id)) || null;

// Warn about tools this agent is about to use that have been failing in
// other runs, fleet-wide, with the last error. The tools considered are its
// allow list, or — when it may use anything — the ones it used lately. The
// error text is tool output, so it is third-party data.
export const toolFailureWarnings: SystemPromptStep = (ctx) => {
  try {
    const allowed = agentAllowedTools(ctx.agent);
    const tools = allowed.length > 0 ? allowed : ctx.service.getRecentToolsUsed(ctx.agent.id);
    const failing = ctx.service.getToolFailures({ tools });
    if (failing.length === 0) return null;
    return promptToolFailuresBlock(
      ctx.lang,
      failing.map((f) => {
        const text = clip(ctx, f.lastError.replace(/\s+/g, " ").trim(), 200);
        return {
          ...f,
          lastError: text && sanitizePromptText(text).ok ? wrapExternal(text, { source: "tool-error", from: f.tool }) : "",
        };
      }),
    ) || null;
  } catch (err) {
    log.debug(`Tool failure warnings skipped: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
};

// Inject similar past runs — "when you were asked X, you produced Y"
// This is the core of semantic recall: recognize situations you've been in before.
const similarRuns: SystemPromptStep = (ctx) => {
  const { service, agent, effectiveGoal, goalVector, cosW, minS } = ctx;
  const runs = goalVector
    ? service.findSimilarPastRunsByEmbedding(agent.id, effectiveGoal, goalVector, 3, 30, cosW, minS, ctx.projectId)
    : service.findSimilarPastRuns(agent.id, effectiveGoal, 3, 30, ctx.projectId);
  if (runs.length === 0) return null;
  return promptSimilarRunsBlock(
    ctx.lang,
    runs.map((r) => ({
      ok: r.status === "completed",
      goal: clip(ctx, r.goal, 200).replace(/\s+/g, " "),
      result: clip(ctx, r.result || r.error || "(empty)", 300).replace(/\s+/g, " "),
    })),
  );
};

// What the office already tried on the issue this run is about — by any of its
// agents, newest first (experience graph: run → work item → issue). An office
// re-dispatched app#2653 every few minutes, each run finding the same blocker
// and ending the same way; with the earlier attempts in front of it, the next
// run sees that nothing changed and says so instead of trying again. Never
// blocks a run: any failure contributes nothing.
const earlierAttempts: SystemPromptStep = (ctx) => {
  if (ctx.config?.agents?.earlierAttempts === false) return null;
  const key = subjectKeyOf(ctx.effectiveGoal);
  if (!key) return null;
  const graph = ctx.service.getExperienceGraph();
  if (!graph?.available) return null;
  return (async () => {
    try {
      const found = await graph.earlierAttempts(key, ctx.recorder.runId, 6);
      if (found.length === 0) return null;
      ctx.recorder.logEvent({
        event_type: "run", event_subtype: "earlier_attempts_injected",
        detail: `${found.length} earlier run(s) on ${key}`,
        raw_data: { key, runs: found.map((f) => f.id) },
      });
      return promptEarlierAttemptsBlock(ctx.lang, key, found.map((f) => ({
        agent: f.agent,
        ok: f.status === "completed",
        when: f.at.slice(0, 16).replace("T", " "),
        key: f.key,
        // Earlier runs quote issues and mails: third-party text, kept short.
        outcome: clip(ctx, f.outcome, 350),
      }))) || null;
    } catch (err) {
      log.debug(`Earlier attempts skipped: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  })();
};

// Inject conversational memory — ranked by goal relevance, not pure recency
const conversationalMemory: SystemPromptStep = (ctx) => {
  const { service, agent, effectiveGoal, goalVector, cosW, minS, lang } = ctx;
  const memory = goalVector
    ? service.getRelevantMemoryByEmbedding(agent.id, effectiveGoal, goalVector, 50, 100, cosW, minS, ctx.projectId)
    : service.getRelevantMemory(agent.id, effectiveGoal, 50, 100, ctx.projectId);
  if (memory.length === 0) return null;
  // Past turns are flat text here: an entry's attachments are named, not sent
  // (`[Adjunto: informe.pdf · documento · 12 págs]`). Only the current run's
  // own attachments go to the model as blocks (executor.ts).
  const withAttachments = (content: string, ids: readonly string[] | undefined) => {
    if (!ids?.length) return content;
    const note = attachmentNote(getAttachmentService()?.getRecords(ids) ?? []);
    return note ? (content ? `${content} ${note}` : note) : content;
  };
  // System prompt: compact summary of relevance-ranked memory (chronological).
  const summaryEntries = [...memory].reverse().map((m) => ({
    role: m.role,
    timestamp: m.created_at.slice(5, 16).replace("T", " "),
    content: withAttachments(clip(ctx, m.content, 200), m.attachments),
  }));

  // Short memory block injected directly into the goal (top 10 most relevant)
  const suffixEntries = memory.slice(0, 10).map((m) => ({
    role: m.role,
    timestamp: m.created_at.slice(5, 16).replace("T", " "),
    content: withAttachments(clip(ctx, m.content, 300), m.attachments),
  }));
  ctx.memoryGoalSuffix = promptMemoryGoalSuffix(lang, suffixEntries);
  return promptMemorySummaryBlock(lang, summaryEntries);
};

// Auto-inject a workspace/analysis hint so agents with access use the
// shared workspace proactively. No restriction → fleet-wide; explicit
// allow_list → whenever any kernel_workspace_* tool is granted (the
// upgrade pass in agents/index.ts ensures analysis tools are present too).
const workspaceMandate: SystemPromptStep = (ctx) => {
  const allowedForHint = agentAllowedTools(ctx.agent);
  const hasWorkspaceAccess =
    allowedForHint.length === 0 ||
    allowedForHint.some(t => t.startsWith("kernel_workspace_"));
  return hasWorkspaceAccess ? promptWorkspaceMandate(ctx.lang) : null;
};

// Final language reinforcement — fights drift in weak local models that
// get pulled toward English by tool descriptions and code samples.
const styleDirective: SystemPromptStep = (ctx) => promptStyleDirective(ctx.lang);

/** The system prompt, top to bottom. Order is part of the contract. */
export const SYSTEM_PROMPT_STEPS: ReadonlyArray<SystemPromptStep> = [
  basePrompt,
  externalNotice,
  todayDate,
  editionContext,
  skillsIndex,
  invokedBy,
  progressiveDiscovery,
  fleetDirectory,
  hierarchy,
  projectContext,
  draftsOnly,
  officeInbox,
  semanticRankingGate,
  learnings,
  sharedLearnings,
  performanceStats,
  toolFailureWarnings,
  similarRuns,
  earlierAttempts,
  conversationalMemory,
  workspaceMandate,
  styleDirective,
];

/**
 * The learnings blocks of a prompt — the agent's own, ranked by the goal, then what other agents learned in situations
 * like this one — for an executor that builds its own prompt. Same steps, same recording, as the native prompt.
 */
export async function learningsBlocks(ctx: LearningsContext): Promise<string[]> {
  const out: string[] = [];
  for (const step of [semanticRankingGate, learnings, sharedLearnings]) {
    const text = await step(ctx);
    if (text) out.push(text);
  }
  return out;
}

/**
 * Run the steps in order and join their blocks. Returns the system text and
 * the memory suffix the memory step prepared for the goal. Only awaits a step
 * that actually returned a Promise.
 */
export function assembleSystemPrompt(
  ctx: SystemPromptContext,
  steps: ReadonlyArray<SystemPromptStep> = SYSTEM_PROMPT_STEPS,
): { systemText: string; memoryGoalSuffix: string } | Promise<{ systemText: string; memoryGoalSuffix: string }> {
  const systemParts: string[] = [];
  const done = () => ({ systemText: systemParts.join("\n\n"), memoryGoalSuffix: ctx.memoryGoalSuffix });
  const runFrom = (i: number): ReturnType<typeof assembleSystemPrompt> => {
    for (; i < steps.length; i++) {
      const out = steps[i](ctx);
      if (out instanceof Promise) {
        const next = i + 1;
        return out.then((text) => {
          if (text !== null) systemParts.push(text);
          return runFrom(next);
        });
      }
      if (out !== null) systemParts.push(out);
    }
    return done();
  };
  return runFrom(0);
}
