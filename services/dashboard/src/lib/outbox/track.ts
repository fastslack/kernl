/**
 * Where a sent request is now: the issue it opened, matched with the development engine's tickets
 * (`devops.engineTickets`), as one line of steps. Only what the board says is claimed: with no board, or an old issue
 * it no longer lists, there is nothing to show but the link.
 */
export interface EngineTicket {
  id: string; title?: string; parent_id: string; state: string; external_url: string; pr_url: string; question: string; last_error: string; state_since?: string;
}
export type TrackTone = 'wait' | 'live' | 'stuck' | 'done' | 'closed';
export interface Track { step: number; tone: TrackTone; now: string; reason: string; parts: string; prs: string[]; since: string; /** The tickets it is worked as: its own and its parts'. */ ids: string[] }

export const STEPS = ['Issue creado', 'Lo tomó la oficina', 'Programando', 'En revisión', 'Integrando', 'Terminado'];

const STEP_OF: Record<string, number> = {
  triage: 1, ready: 1, needs_input: 1, blocked: 1, split: 2, coding: 2, proving: 2,
  pr_open: 3, checking: 3, verifying: 3, reviewing: 3, awaiting_approval: 3, queued_merge: 3,
  merging: 4, ci_watch: 4, post_merge: 4, post_merge_red: 4, commenting: 4, done: 5, failed: 2,
};
const NOW_OF: Record<string, string> = {
  triage: 'La oficina lo está leyendo', ready: 'En cola para programar', coding: 'Un agente lo está programando', proving: 'Corriendo la prueba del cambio',
  pr_open: 'Abriendo el MR', checking: 'Corriendo los chequeos', verifying: 'Verificando el cambio', reviewing: 'Un agente lo está revisando',
  awaiting_approval: 'Espera una aprobación', queued_merge: 'En cola para integrarse', merging: 'Integrando el cambio', ci_watch: 'Esperando el CI',
  post_merge: 'Probando lo integrado', commenting: 'Escribiendo el cierre en el issue', done: 'Terminado',
  needs_input: 'Espera una respuesta', blocked: 'Trabado', post_merge_red: 'Falló después de integrarse', failed: 'Falló', discarded: 'Descartado', reverted: 'Se revirtió',
};
const STUCK = new Set(['needs_input', 'blocked', 'post_merge_red', 'failed']);
const CLOSED = new Set(['discarded', 'reverted']);
/** How long an issue the board does not list still reads as «waiting to be taken». */
const FRESH_MS = 24 * 3_600_000;

/** The issue a sent item opened (its `sent_ref`), as a link with a short name. */
export function issueOf(ref: string | null | undefined): { url: string; label: string } | null {
  const m = /^https?:\/\/[^/]+\/(?:.+?\/)?([^/]+?)(?:\/-)?\/(?:issues|work_items)\/(\d+)\/?$/.exec(ref ?? '');
  return m ? { url: ref!, label: `${m[1]}#${m[2]}` } : null;
}

const stepOf = (t: EngineTicket) => (STUCK.has(t.state) && t.pr_url ? Math.max(3, STEP_OF[t.state]) : STEP_OF[t.state] ?? 1);

/** The progress of a sent item; `tickets` is null when the board could not be read. */
export function trackOf(ref: string, sentAt: string | null | undefined, tickets: EngineTicket[] | null, now = Date.now()): Track | null {
  const issue = issueOf(ref);
  if (!issue || !tickets) return null;
  const t = tickets.find((x) => x.external_url === issue.url && !x.parent_id);
  if (!t) {
    const age = now - Date.parse(sentAt ?? '');
    return age < FRESH_MS ? { step: 0, tone: 'wait', now: 'Esperando que la oficina lo tome', reason: '', parts: '', prs: [], since: sentAt ?? '', ids: [] } : null;
  }
  const parts = tickets.filter((x) => x.parent_id === t.id);
  const prs = [...new Set([t, ...parts].map((x) => x.pr_url).filter(Boolean))];
  const base = { reason: '', parts: '', prs, since: t.state_since ?? '', ids: [t.id, ...parts.map((x) => x.id)] };
  if (t.state === 'split' && parts.length) {
    const open = parts.filter((x) => x.state !== 'done' && !CLOSED.has(x.state));
    const label = `${parts.length - open.length} de ${parts.length} partes listas`;
    if (!open.length) return { ...base, step: 4, tone: 'live', now: 'Cerrando el issue', parts: label };
    const stuck = open.find((x) => STUCK.has(x.state));
    const slow = stuck ?? open.reduce((a, b) => (stepOf(b) < stepOf(a) ? b : a));
    return { ...base, step: stepOf(slow), tone: stuck ? 'stuck' : 'live', now: NOW_OF[slow.state] ?? slow.state,
      reason: stuck ? stuck.question || stuck.last_error : '', parts: label, since: slow.state_since ?? base.since };
  }
  const tone: TrackTone = t.state === 'done' ? 'done' : CLOSED.has(t.state) ? 'closed' : STUCK.has(t.state) ? 'stuck' : 'live';
  return { ...base, step: CLOSED.has(t.state) ? (t.pr_url ? 3 : 1) : stepOf(t), tone, now: NOW_OF[t.state] ?? 'En curso', reason: tone === 'stuck' ? t.question || t.last_error : tone === 'closed' ? t.last_error : '' };
}
