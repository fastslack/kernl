/**
 * A lesson's text, kind and who learned it, by id — for events that only kept
 * the id (a run logged before its lessons rode along in the event). One read of
 * the experience library serves every lookup for a few minutes.
 */
import { apiFetch } from './api.js';
import type { Library } from './learning-library.js';

export interface LessonBrief { id: string; content: string; type: string; confidence: number; owner: { id: string; name: string } }

const TTL_MS = 5 * 60_000;
let cache: { at: number; map: Promise<Map<string, LessonBrief>> } | null = null;

function load(): Promise<Map<string, LessonBrief>> {
  return (apiFetch('/api/agents/learnings/library') as Promise<Library>)
    .then((lib) => {
      const map = new Map<string, LessonBrief>();
      for (const a of lib.agents ?? []) {
        for (const b of a.books) {
          map.set(b.id, { id: b.id, content: b.content.replace(/^\[auto\]\s*/, ''), type: b.type, confidence: b.confidence, owner: { id: a.id, name: a.name } });
        }
      }
      return map;
    })
    .catch(() => new Map<string, LessonBrief>());
}

/** The lessons found for these ids (missing ones are left out). */
export async function lookupLessons(ids: string[]): Promise<Map<string, LessonBrief>> {
  if (!cache || Date.now() - cache.at > TTL_MS) cache = { at: Date.now(), map: load() };
  const all = await cache.map;
  return new Map(ids.filter((id) => all.has(id)).map((id) => [id, all.get(id)!]));
}
