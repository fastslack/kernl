/**
 * What an expanded row of the LIVE activity feed shows.
 *
 * Tool steps (call, result, thought, final, error) already open into their
 * payload — liveEventSummary renders that. Everything else in the feed (the
 * run lifecycle, self-grading, lessons learned or retired, handoffs) used to
 * be a single truncated line with nothing behind it. This turns each of those
 * events into labelled sections a person can actually read: the full text,
 * the numbers with their meaning spelled out, and the ids to chase.
 *
 * Pure — no Svelte, no DOM — so every event type is pinned by a test.
 */

import type { AgentFlowEvent } from './stores.js';
import { goalParts } from './goal-parts.js';

export type DetailTone = 'neutral' | 'good' | 'warn' | 'bad';

export interface DetailField {
  label: string;
  value: string;
  tone?: DetailTone;
  /** Render in monospace (ids, counts). */
  mono?: boolean;
  /** One-line explanation shown under the value. */
  hint?: string;
  /** Makes the value a link. */
  href?: string;
  /** The full value, when the shown one is shortened. */
  title?: string;
}

export type DetailSection =
  | { kind: 'fields'; fields: DetailField[] }
  | { kind: 'text'; label: string; body: string; tone?: DetailTone; markdown?: boolean }
  | { kind: 'list'; label: string; items: Array<{ text: string; meta?: string }>; empty?: string }
  | { kind: 'meter'; label: string; value: number; max: number; caption: string; tone: DetailTone }
  | { kind: 'note'; body: string }
  | { kind: 'lessons'; mode: string; items: LessonPick[] }
  | { kind: 'headline'; label: string; text: string }
  | { kind: 'texts'; items: Array<{ label: string; body: string }> }
  | { kind: 'table'; label: string; columns: string[]; rows: string[][] }
  | { kind: 'chips'; label: string; items: string[] }
  | { kind: 'diff'; label: string; body: string; files: number; adds: number; dels: number };

/**
 * A lesson another agent learned, picked for this run's prompt, with the four
 * parts of the score that picked it (experience-graph scoreSharedLearning):
 * 60% how close it is to the goal, 25% its confidence, 10% the tools shared
 * with the run that taught it, 5% being in the same office.
 */
export interface LessonPick {
  id: string;
  agentId: string;
  agentName: string;
  type: string;
  /** Empty when the event predates carrying it: the view looks it up. */
  content: string;
  score: number;
  relevance: number;
  confidence: number;
  toolOverlap: number;
  sameOffice: boolean;
  /** Each part's share of the score, 0..1 of the whole scale. */
  parts: { relevance: number; confidence: number; tools: number; office: number };
}

/** The weights of scoreSharedLearning, kept in step with the kernel. */
export const SHARE_WEIGHTS = { relevance: 0.6, confidence: 0.25, tools: 0.1, office: 0.05 } as const;

/**
 * Both shapes of the event — live (`learning_id`, `source_agent_*`,
 * `learning_type`) and as logged (`id`, `agent_id`, `type`) — as picks. An
 * older log row carries no confidence: the score gives it back exactly.
 */
export function lessonPicks(items: Array<Record<string, unknown>>): LessonPick[] {
  return items.map((i) => {
    const relevance = num(i.relevance) ?? 0;
    const toolOverlap = Math.max(0, Math.round(num(i.tool_overlap) ?? 0));
    const sameOffice = i.same_office === true;
    const score = num(i.score) ?? 0;
    const tools = (SHARE_WEIGHTS.tools * Math.min(toolOverlap, 3)) / 3;
    const office = sameOffice ? SHARE_WEIGHTS.office : 0;
    const given = num(i.confidence);
    const confidence = given ?? Math.max(0, Math.min(1, (score - SHARE_WEIGHTS.relevance * relevance - tools - office) / SHARE_WEIGHTS.confidence));
    return {
      id: str(i.learning_id ?? i.id),
      agentId: str(i.source_agent_id ?? i.agent_id),
      agentName: str(i.source_agent_name ?? i.agent_name),
      type: str(i.learning_type ?? i.type).toLowerCase(),
      content: str(i.content).replace(/^\[auto\]\s*/, ''),
      score, relevance, confidence, toolOverlap, sameOffice,
      parts: { relevance: SHARE_WEIGHTS.relevance * relevance, confidence: SHARE_WEIGHTS.confidence * confidence, tools, office },
    };
  }).filter((p) => p.id);
}

export interface LiveEventDetail {
  sections: DetailSection[];
  /** Lessons this event is about: the view shows whether each one helped. */
  lessonIds?: string[];
  /** Plain-text version of everything shown, for the copy button. */
  copyText: string;
}

/** Steps whose payload the feed already renders (see liveEventSummary). */
const PAYLOAD_STEPS = new Set(['tool_call', 'tool_result', 'thought', 'final', 'error']);

/** Keys that identify the event rather than describe it — never shown by the fallback. */
const ID_KEYS = new Set(['agent_id', 'agent_name', 'source_agent_id', 'target_agent_id', 'ts']);

const LEARNING_KINDS: Record<string, { label: string; hint: string }> = {
  insight: { label: 'Insight', hint: 'Something that worked — the agent will lean on it next time.' },
  avoid: { label: 'Avoid', hint: 'Something not to do again — the agent will steer clear of it.' },
  prefer: { label: 'Prefer', hint: 'A preferred way of doing things when there is a choice.' },
  pattern: { label: 'Pattern', hint: 'A recurring situation and how to handle it.' },
};

const TRIGGERS: Record<string, string> = {
  manual: 'Manual', schedule: 'Scheduled', event: 'Event', chain: 'Handoff from another agent',
};

const OUTCOMES: Record<string, string> = { success: 'Success', partial: 'Partial', failure: 'Failure' };

function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v).trim();
}
function num(v: unknown): number | null {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n;
}
function pct(v: unknown): string {
  const n = num(v);
  return n === null ? '' : `${Math.round(n * 100)}%`;
}
function int(v: unknown): string {
  const n = num(v);
  return n === null ? '' : Math.round(n).toLocaleString('en-US');
}
function titleCase(key: string): string {
  const words = key.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function learningKind(type: unknown) {
  const t = str(type).toLowerCase();
  return LEARNING_KINDS[t] ?? { label: titleCase(t || 'lesson'), hint: '' };
}

/** "- a\n- b", "1. a\n2. b", "a; b" → ["a", "b"]. */
export function splitIssues(raw: unknown): string[] {
  const text = str(raw);
  if (!text) return [];
  const lines = text.includes('\n') ? text.split('\n') : text.split(/;\s+/);
  return lines
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}

function scoreTone(score: number, max: number): DetailTone {
  const r = score / max;
  return r >= 0.8 ? 'good' : r >= 0.6 ? 'warn' : 'bad';
}

/** Drop fields with an empty value so nothing reads "Steps: ". */
function fields(list: Array<DetailField | false | null | undefined>): DetailSection | null {
  const kept = list.filter((f): f is DetailField => !!f && f.value !== '');
  return kept.length ? { kind: 'fields', fields: kept } : null;
}

function runIdField(data: Record<string, unknown>): DetailField | null {
  const id = str(data.run_id);
  return id ? { label: 'Run ID', value: id, mono: true } : null;
}

function build(e: AgentFlowEvent, type: string): DetailSection[] | null {
  const d = e.data ?? {};
  switch (type) {
    case 'run_started': {
      const goal = str(d.goal);
      const builtin = Boolean(d.builtin);
      const parts = goal ? goalParts(goal) : null;
      // A goal that carries a JSON input reads as that input laid out field by
      // field, then the instructions around it — not as one escaped string.
      const goalSecs: DetailSection[] = !goal
        ? [{ kind: 'note', body: builtin ? 'Built-in run: native code, no prompt.' : 'Scheduled run with no explicit goal.' }]
        : parts?.data
          ? [
              ...inputSections(parts.data),
              ...(parts.prose ? [{ kind: 'text', label: 'Instructions', body: parts.prose, markdown: true } as DetailSection] : []),
            ]
          : [{ kind: 'text', label: 'Goal', body: goal, markdown: true }];
      return [
        ...goalSecs,
        fields([
          { label: 'Trigger', value: TRIGGERS[str(d.trigger_type)] ?? titleCase(str(d.trigger_type)) },
          runIdField(d),
        ]),
      ].filter(Boolean) as DetailSection[];
    }

    case 'run_completed': {
      const ok = str(d.status || 'completed') === 'completed';
      const sections: Array<DetailSection | null> = [
        fields([
          { label: 'Status', value: ok ? 'Completed' : 'Failed', tone: ok ? 'good' : 'bad' },
          { label: 'Steps', value: int(d.steps_count), mono: true },
          { label: 'Tokens', value: int(d.tokens_used), mono: true },
          runIdField(d),
        ]),
      ];
      const err = str(d.error);
      if (err) sections.push({ kind: 'text', label: 'Error', body: err, tone: 'bad' });
      const result = str(d.result_preview);
      if (result) sections.push({ kind: 'text', label: 'Result', body: result, markdown: true });
      return sections.filter(Boolean) as DetailSection[];
    }

    case 'auto_eval_started':
      return [
        { kind: 'note', body: 'The agent is grading its own run against the goal. The score and any lesson it draws from it show up next.' },
        fields([runIdField(d)]),
      ].filter(Boolean) as DetailSection[];

    case 'auto_eval_skipped':
      return [
        { kind: 'note', body: 'Self-grading was skipped for this run (nothing to grade, or grading is off for this agent).' },
        fields([runIdField(d)]),
      ].filter(Boolean) as DetailSection[];

    case 'auto_eval': {
      const score = num(d.score) ?? 0;
      const outcome = OUTCOMES[str(d.outcome).toLowerCase()] ?? titleCase(str(d.outcome) || 'Graded');
      return [
        { kind: 'meter', label: 'Self-assessed score', value: score, max: 5, caption: `${score} / 5 · ${outcome}`, tone: scoreTone(score, 5) },
        {
          kind: 'list', label: 'Issues found', items: splitIssues(d.issues).map((text) => ({ text })),
          empty: 'No issues reported — the agent judged the goal met.',
        },
        fields([
          { label: 'Grader confidence', value: pct(d.confidence), mono: true, hint: 'How sure the grader is of this score.' },
          runIdField(d),
        ]),
      ].filter(Boolean) as DetailSection[];
    }

    case 'learning_created': {
      const kind = learningKind(d.learning_type);
      return [
        { kind: 'text', label: 'Lesson', body: str(d.content) },
        fields([
          { label: 'Kind', value: kind.label, hint: kind.hint },
          { label: 'Confidence', value: pct(d.confidence), mono: true, hint: 'Lessons below the confidence floor are retired automatically.' },
          { label: 'Lesson ID', value: str(d.learning_id), mono: true },
          runIdField(d),
        ]),
      ].filter(Boolean) as DetailSection[];
    }

    case 'shared_learnings_injected':
    case 'learning_recalled': {
      const items = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
      // The agent's own lessons (own: true) come ranked by the goal; the others from the experience graph.
      const own = items.length > 0 && items.every((i) => i.own === true);
      if (!own && items.length) {
        return [
          { kind: 'lessons', mode: str(d.mode) || 'vector', items: lessonPicks(items) },
          fields([runIdField(d)]),
        ].filter(Boolean) as DetailSection[];
      }
      return [
        {
          kind: 'list', label: own ? 'Its own lessons, in the prompt' : 'Lessons from other agents',
          items: items.map((i) => ({
            text: str(i.content).replace(/^\[auto\]\s*/, ''),
            meta: (i.own === true ? [
              learningKind(i.learning_type).label,
              i.confidence !== undefined ? `confidence ${pct(i.confidence)}` : '',
            ] : [
              str(i.source_agent_name) && `from ${str(i.source_agent_name)}`,
              learningKind(i.learning_type).label,
              `score ${pct(i.score)}`,
              `relevance ${pct(i.relevance)}`,
              num(i.tool_overlap) ? `${int(i.tool_overlap)} shared tools` : '',
              i.same_office ? 'same office' : '',
            ]).filter(Boolean).join(' · '),
          })),
        },
        {
          kind: 'note',
          body: own
            ? `Ranked by ${str(d.mode) === 'vector' ? 'meaning and keywords' : 'keywords'} against this run's goal; grading credits or blames these, not every lesson the agent has.`
            : `Found by ${str(d.mode) === 'fulltext' ? 'full-text search' : 'vector search with filters inside the index'} in the agents' experience graph, weighted by the tools and office this agent shares with the one that learned it.`,
        },
        fields([runIdField(d)]),
      ].filter(Boolean) as DetailSection[];
    }

    case 'learning_reinforced': {
      const items = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
      const outcome = OUTCOMES[str(d.outcome)] ?? str(d.outcome);
      return [
        {
          kind: 'list', label: `After a ${outcome.toLowerCase() || 'graded'} run`,
          items: items.map((i) => {
            const delta = num(i.delta) ?? 0;
            return {
              text: `${pct(i.before)} → ${pct(i.after)} (${delta >= 0 ? '+' : '−'}${Math.round(Math.abs(delta) * 100)})${i.deactivated ? ' · retired' : ''}`,
              meta: [learningKind(i.learning_type).label, i.shared ? `${str(i.owner_agent_name) || 'another agent'}'s lesson` : 'own lesson'].join(' · '),
            };
          }),
        },
        { kind: 'note', body: 'A lesson the run carried gains confidence when the run succeeds and loses it when it fails; below the floor it is retired. An avoid lesson is never weakened by a failure: that is what it warned about.' },
        fields([runIdField(d)]),
      ].filter(Boolean) as DetailSection[];
    }

    case 'learning_deactivated': {
      const retired = Array.isArray(d.learnings) ? (d.learnings as Array<Record<string, unknown>>) : [];
      const note: DetailSection = {
        kind: 'note',
        body: 'Lessons are retired when their confidence drops below the floor after repeated runs that did not back them up. Retired lessons stop being added to the agent\'s prompt.',
      };
      if (retired.length === 0) {
        return [
          fields([{ label: 'Lessons retired', value: int(d.count), mono: true }, runIdField(d)]),
          note,
        ].filter(Boolean) as DetailSection[];
      }
      return [
        {
          kind: 'list', label: 'Retired lessons',
          items: retired.map((l) => ({
            text: str(l.content),
            meta: [learningKind(l.type).label, pct(l.confidence)].filter(Boolean).join(' · '),
          })),
        },
        note,
        fields([runIdField(d)]),
      ].filter(Boolean) as DetailSection[];
    }

    case 'chain_triggered':
      return [
        { kind: 'note', body: 'This run finished and handed its output to the next agent in the chain.' },
        fields([
          { label: 'From', value: str(d.source_agent_name) },
          { label: 'To', value: str(d.target_agent_name) },
          { label: 'Chain', value: str(d.chain_label) },
          { label: 'Chain ID', value: str(d.chain_id), mono: true },
          runIdField(d),
        ]),
      ].filter(Boolean) as DetailSection[];

    default:
      return fallback(d);
  }
}

/** A link's short name: a forge issue or merge request as `repo#n` / `repo!n`, anything else as host + last part. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    const at = (seg: string) => parts.indexOf(seg);
    const repo = (i: number) => parts[i - 1] === '-' ? parts[i - 2] : parts[i - 1];
    for (const [seg, mark] of [['merge_requests', '!'], ['pull', '#'], ['issues', '#'], ['work_items', '#']] as const) {
      const i = at(seg);
      if (i > 0 && parts[i + 1] && /^\d+$/.test(parts[i + 1])) return `${repo(i)}${mark}${parts[i + 1]}`;
    }
    const last = parts[parts.length - 1];
    return last ? `${u.host}/…/${last}` : u.host;
  } catch {
    return url;
  }
}

const URL_RE = /^https?:\/\/\S+$/;
const ISO_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const HEADLINE_KEYS = new Set(['title', 'subject', 'name', 'summary']);
/** Text short enough to sit beside another one in a two-column grid. */
const PAIRABLE = 700;

/** Counts of a unified diff: files touched, lines added and removed. */
export function diffStats(diff: string): { files: number; adds: number; dels: number } {
  let files = 0, adds = 0, dels = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) files++;
    else if (line.startsWith('+') && !line.startsWith('+++')) adds++;
    else if (line.startsWith('-') && !line.startsWith('---')) dels++;
  }
  return { files, adds, dels };
}
const isDiff = (s: string) => /^diff --git /m.test(s) || /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/m.test(s);

/**
 * A run's JSON input laid out to be read at a glance, with nothing left out:
 * a title-like field as the headline; short values as a grid of facts (links
 * clickable and named short — `web#12`, `api!7` —, timestamps readable);
 * medium texts two to a row; lists of records as a table; lists of short
 * values as chips; a diff coloured with its counts; nested objects one level
 * down with their parent's name in the label. Empty values are left out.
 */
export function inputSections(data: Record<string, unknown>, prefix = ''): DetailSection[] {
  const head: DetailSection[] = [];
  const flat: DetailField[] = [];
  const texts: Array<{ label: string; body: string }> = [];
  const blocks: DetailSection[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null || value === '' || key.startsWith('_')) continue;
    const label = !prefix ? titleCase(key) : titleCase(key) === prefix ? prefix : `${prefix} › ${titleCase(key)}`;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      const scalars = value.every((v) => typeof v !== 'object' || v === null);
      const records = !scalars && value.every((v) => v && typeof v === 'object' && !Array.isArray(v)
        && Object.values(v as Record<string, unknown>).every((x) => x === null || typeof x !== 'object'));
      if (scalars) {
        const items = value.map((v) => String(v));
        blocks.push(items.every((t) => t.length <= 60)
          ? { kind: 'chips', label, items }
          : { kind: 'list', label, items: items.map((text) => ({ text })) });
      } else if (records) {
        const rows = value as Array<Record<string, unknown>>;
        const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        blocks.push({ kind: 'table', label, columns: columns.map(titleCase), rows: rows.map((r) => columns.map((c) => (r[c] === undefined || r[c] === null ? '' : String(r[c])))) });
      } else {
        blocks.push({ kind: 'text', label, body: '```json\n' + JSON.stringify(value, null, 2) + '\n```', markdown: true });
      }
    } else if (typeof value === 'object') {
      if (prefix) blocks.push({ kind: 'text', label, body: '```json\n' + JSON.stringify(value, null, 2) + '\n```', markdown: true });
      else blocks.push(...inputSections(value as Record<string, unknown>, titleCase(key)));
    } else {
      const s = String(value).trim();
      const iso = typeof value === 'string' ? ISO_RE.exec(s) : null;
      if (!prefix && HEADLINE_KEYS.has(key.toLowerCase()) && typeof value === 'string' && !s.includes('\n') && s.length <= 300) {
        head.push({ kind: 'headline', text: s, label });
      } else if (URL_RE.test(s)) {
        flat.push({ label, value: shortUrl(s), href: s, title: s, mono: true });
      } else if (iso) {
        flat.push({ label, value: `${iso[1]} ${iso[2]}${iso[3] === 'Z' ? ' UTC' : ''}`, title: s, mono: true });
      } else if (typeof value === 'string' && isDiff(s)) {
        blocks.push({ kind: 'diff', label, body: s, ...diffStats(s) });
      } else if (s.length > 90 || s.includes('\n')) {
        if (s.length <= PAIRABLE) texts.push({ label, body: s });
        else blocks.push({ kind: 'text', label, body: s, markdown: true });
      } else {
        flat.push({ label, value: s, mono: typeof value === 'number' || /^[\w./:-]+$/.test(s) });
      }
    }
  }
  const out: DetailSection[] = [...head];
  if (flat.length) out.push({ kind: 'fields', fields: flat });
  if (texts.length === 1) out.push({ kind: 'text', label: texts[0].label, body: texts[0].body, markdown: true });
  else if (texts.length) out.push({ kind: 'texts', items: texts });
  return [...out, ...blocks];
}

/** Unknown event: show every descriptive field rather than nothing. */
function fallback(d: Record<string, unknown>): DetailSection[] | null {
  const flat: DetailField[] = [];
  const blocks: DetailSection[] = [];
  for (const [key, value] of Object.entries(d)) {
    if (ID_KEYS.has(key) || value === undefined || value === null || value === '') continue;
    if (typeof value === 'object') {
      blocks.push({ kind: 'text', label: titleCase(key), body: '```json\n' + JSON.stringify(value, null, 2) + '\n```', markdown: true });
    } else if (key === 'run_id' || key.endsWith('_id')) {
      flat.push({ label: titleCase(key).replace(/ id$/i, ' ID'), value: String(value), mono: true });
    } else {
      const s = String(value);
      if (s.length > 120 || s.includes('\n')) blocks.push({ kind: 'text', label: titleCase(key), body: s });
      else flat.push({ label: titleCase(key), value: s, mono: typeof value === 'number' });
    }
  }
  // Only ids left (run_id) means there is nothing to read here.
  if (blocks.length === 0 && flat.every((f) => f.label === 'Run ID')) return null;
  const head = fields(flat);
  return [...blocks, ...(head ? [head] : [])];
}

function toText(sections: DetailSection[]): string {
  const out: string[] = [];
  for (const s of sections) {
    if (s.kind === 'fields') for (const f of s.fields) out.push(`${f.label}: ${f.title ?? f.value}`);
    else if (s.kind === 'text') out.push(`${s.label}:\n${s.body}`);
    else if (s.kind === 'list') out.push(`${s.label}:\n${s.items.length ? s.items.map((i) => `- ${i.text}${i.meta ? ` (${i.meta})` : ''}`).join('\n') : (s.empty ?? '')}`);
    else if (s.kind === 'meter') out.push(`${s.label}: ${s.caption}`);
    else if (s.kind === 'headline') out.push(`${s.label}: ${s.text}`);
    else if (s.kind === 'texts') for (const t of s.items) out.push(`${t.label}:\n${t.body}`);
    else if (s.kind === 'table') out.push(`${s.label}:\n` + s.rows.map((r) => r.map((c, i) => `${s.columns[i]}: ${c}`).filter((x) => !x.endsWith(': ')).join(' · ')).join('\n'));
    else if (s.kind === 'chips') out.push(`${s.label}: ${s.items.join(', ')}`);
    else if (s.kind === 'diff') out.push(`${s.label}:\n${s.body}`);
    else if (s.kind === 'lessons') {
      out.push(`Lessons from other agents (${s.items.length}):\n` + s.items.map((p) =>
        `- ${p.content || p.id}${p.agentName ? ` — from ${p.agentName}` : ''} (affinity ${Math.round(p.score * 100)}%: ` +
        `goal ${Math.round(p.relevance * 100)}%, confidence ${Math.round(p.confidence * 100)}%, ${p.toolOverlap} shared tools${p.sameOffice ? ', same office' : ''})`,
      ).join('\n'));
    }
    else out.push(s.body);
  }
  return out.join('\n\n');
}

/** Structured detail for an activity row, or null when the row has a payload
 *  renderer of its own (tool steps) or nothing worth opening. */
export function liveEventDetail(e: AgentFlowEvent): LiveEventDetail | null {
  const t = e.event.split(':').pop() ?? '';
  const type = t === 'step' ? String(e.data?.type ?? 'step') : t;
  if (PAYLOAD_STEPS.has(type)) return null;
  const sections = build(e, type);
  if (!sections || sections.length === 0) return null;
  const lessonIds = lessonIdsOf(e.data ?? {}, type);
  return { sections, copyText: toText(sections), ...(lessonIds.length ? { lessonIds } : {}) };
}

/** The lessons an event is about, at most three. */
function lessonIdsOf(d: Record<string, unknown>, type: string): string[] {
  const items = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
  const ids =
    type === 'learning_created' ? [str(d.learning_id)]
    // Recalled lessons open their own "did it help?" from the lessons card, one at a time.
    : type === 'learning_recalled' && items.every((i) => i.own === true) ? items.map((i) => str(i.learning_id))
    : type === 'learning_reinforced' ? items.filter((i) => i.shared).map((i) => str(i.learning_id))
    : [];
  return [...new Set(ids.filter(Boolean))].slice(0, 3);
}
