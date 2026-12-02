/**
 * Everything the agents learned, on one screen (/api/agents/learnings/overview):
 * how much they know week by week, how good their work was those same weeks,
 * which lessons travel, who teaches whom, and what each agent holds.
 *
 * Pure — no Svelte — so it is pinned by tests.
 */
import type { LibraryShelf, LibraryBook, Timeline } from './learning-library.js';

export interface TeachingPair {
  from: { id: string; name: string }; to: { id: string; name: string };
  runs: number; ok: number; lessons: number;
}
export interface QualityWeek { week: string; runs: number; ok: number; graded: number; score: number | null }

export interface OverviewData {
  graph: boolean;
  agents: LibraryShelf[];
  timelines: Record<string, Timeline>;
  teaching: TeachingPair[];
  quality: QualityWeek[];
  since: string;
  query_ms: { library: number | null; teaching: number | null };
  cypher: { library: string; teaching: string };
}

/** The four kinds of lesson, in the order they stack. Colors validated as a set on the dark surface. */
export const LESSON_TYPES = ['pattern', 'avoid', 'prefer', 'insight'] as const;
export type LessonType = (typeof LESSON_TYPES)[number];
export const TYPE_COLOR: Record<LessonType, string> = {
  pattern: '#338ced', avoid: '#e76624', prefer: '#00a888', insight: '#d28e05',
};
export const typeOf = (t: string): LessonType => (LESSON_TYPES as readonly string[]).includes(t) ? t as LessonType : 'insight';

const DAY = 86_400_000;
const ms = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : NaN; };

/** Monday 00:00 UTC of the week `t` falls in, as YYYY-MM-DD (the kernel buckets the same way). */
export function weekKey(t: number): string {
  const d = new Date(t);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (d.getUTCDay() + 6) % 7)).toISOString().slice(0, 10);
}

/** The `n` week keys ending with the week of `now`, oldest first. */
export function lastWeeks(now: number, n: number): string[] {
  const out: string[] = [];
  const end = Date.parse(weekKey(now));
  for (let i = n - 1; i >= 0; i--) out.push(new Date(end - i * 7 * DAY).toISOString().slice(0, 10));
  return out;
}

export interface KnowledgeWeek {
  week: string;
  /** Lessons learned that week. */
  learned: number;
  /** Lessons retired that week. */
  retired: number;
  /** Lessons in force at the end of the week. */
  active: number;
  /** Learned that week, by kind. */
  byType: Record<LessonType, number>;
}

/** The stock of knowledge week by week: what came in, what went out, what stood at the end. */
export function knowledgeByWeek(agents: LibraryShelf[], timelines: Record<string, Timeline>, weeks: string[]): KnowledgeWeek[] {
  const zero = () => ({ pattern: 0, avoid: 0, prefer: 0, insight: 0 });
  const rows = weeks.map((week) => ({ week, learned: 0, retired: 0, active: 0, byType: zero() }));
  const idx = new Map(weeks.map((w, i) => [w, i]));
  const ends = weeks.map((w) => Date.parse(w) + 7 * DAY);
  for (const a of agents) for (const b of a.books) {
    const born = ms(b.created_at);
    const tl = timelines[b.id];
    const gone = !b.active ? (Number.isFinite(ms(tl?.retired_at)) ? ms(tl?.retired_at) : Infinity) : Infinity;
    if (Number.isFinite(born)) {
      const i = idx.get(weekKey(born));
      if (i !== undefined) { rows[i].learned++; rows[i].byType[typeOf(b.type)]++; }
    }
    if (Number.isFinite(gone)) {
      const i = idx.get(weekKey(gone));
      if (i !== undefined) rows[i].retired++;
    }
    for (let i = 0; i < rows.length; i++) {
      if ((!Number.isFinite(born) || born < ends[i]) && gone >= ends[i]) rows[i].active++;
    }
  }
  return rows;
}

/** Quality series aligned on `weeks`: a week without finished runs has no score. */
export function qualityOn(quality: QualityWeek[], weeks: string[]): QualityWeek[] {
  const by = new Map(quality.map((q) => [q.week, q]));
  return weeks.map((week) => by.get(week) ?? { week, runs: 0, ok: 0, graded: 0, score: null });
}

export interface LessonRow extends LibraryBook { owner: { id: string; name: string } }

/** Every lesson with who learned it. */
export function allLessons(agents: LibraryShelf[]): LessonRow[] {
  return agents.flatMap((a) => a.books.map((b) => ({ ...b, owner: { id: a.id, name: a.name } })));
}

export interface OverviewKpis {
  active: number;
  retired: number;
  learned4w: number;
  avgConfidence: number;
  /** Share of uses that were another agent's run, 0..1. */
  sharedShare: number;
  uses: number;
  score4w: number | null;
  scorePrev4w: number | null;
  okRate4w: number | null;
}

function scoreOver(q: QualityWeek[]): number | null {
  let graded = 0, sum = 0;
  for (const w of q) if (w.score != null) { graded += w.graded; sum += w.score * w.graded; }
  return graded ? sum / graded : null;
}

export function overviewKpis(lessons: LessonRow[], knowledge: KnowledgeWeek[], quality: QualityWeek[]): OverviewKpis {
  const active = lessons.filter((l) => l.active);
  const uses = lessons.reduce((s, l) => s + l.uses, 0);
  const shared = lessons.reduce((s, l) => s + l.shared_uses, 0);
  const last4 = quality.slice(-4), prev4 = quality.slice(-8, -4);
  const runs4 = last4.reduce((s, w) => s + w.runs, 0);
  return {
    active: active.length,
    retired: lessons.length - active.length,
    learned4w: knowledge.slice(-4).reduce((s, w) => s + w.learned, 0),
    avgConfidence: active.length ? active.reduce((s, l) => s + l.confidence, 0) / active.length : 0,
    sharedShare: uses ? shared / uses : 0,
    uses,
    score4w: scoreOver(last4),
    scorePrev4w: scoreOver(prev4),
    okRate4w: runs4 ? last4.reduce((s, w) => s + w.ok, 0) / runs4 : null,
  };
}

export interface AgentKnowledge {
  id: string; name: string; active: number; retired: number;
  byType: Record<LessonType, number>; uses: number; taught: number;
}

/** What each agent holds (by kind), how often its lessons rode in runs, and how many of those were someone else's. */
export function knowledgeByAgent(agents: LibraryShelf[]): AgentKnowledge[] {
  return agents.map((a) => {
    const byType = { pattern: 0, avoid: 0, prefer: 0, insight: 0 };
    let active = 0, retired = 0, uses = 0, taught = 0;
    for (const b of a.books) {
      if (b.active) { active++; byType[typeOf(b.type)]++; } else retired++;
      uses += b.uses;
      taught += b.shared_uses;
    }
    return { id: a.id, name: a.name, active, retired, byType, uses, taught };
  }).sort((x, y) => y.active - x.active || y.uses - x.uses);
}

/** The lessons that travel most: active ones by use, then confidence. */
export function topLessons(lessons: LessonRow[], n: number): LessonRow[] {
  return lessons.filter((l) => l.active).sort((a, b) => b.uses - a.uses || b.confidence - a.confidence).slice(0, n);
}

export const cleanLesson = (s: string) => s.replace(/^\[auto\]\s*/, '');
