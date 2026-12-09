/**
 * Where a draft can go, as one list the detail shows as cards: its channel's own destinations (the draft's `choice`,
 * e.g. an issue, an office, by hand), or its plain send, and always «another office or project» — the hand-off. One
 * control decides where it goes; the main button does what the chosen card says.
 */
import type { OutboxItem, OutboxProject } from './view.js';

export type DestKind = 'option' | 'send' | 'retry' | 'handoff';
export interface Dest { id: string; kind: DestKind; value?: string; label: string; hint: string; ready: boolean }

const NOT_READY = /\s*\(no disponible\)\s*$/i;

/** A channel option the server says it cannot take now (`ready: false`, or the older «(no disponible)» label). */
export const optionReady = (o: { label: string; ready?: boolean }) => o.ready !== false && !NOT_READY.test(o.label);

/** Confidential, whether the agent sent the flag as a boolean or as the string "true". */
export const isConfidential = (p: Record<string, unknown>) =>
  p.confidential === true || (typeof p.confidential === 'string' && p.confidential.trim().toLowerCase() === 'true');

export const HANDOFF: Dest = {
  id: 'handoff', kind: 'handoff', ready: true, label: 'Otra oficina o proyecto',
  hint: 'Elegís el proyecto y la oficina: su líder lo recibe con tu nota y el ítem sale de la Bandeja.',
};

/** Every destination of a draft (or a failed send), in the order the cards show them. */
export function destinationsOf(it: OutboxItem, intent: string, kind: 'post' | 'mail' | 'chat'): Dest[] {
  const out: Dest[] = [];
  if (it.status === 'failed') {
    out.push({ id: 'retry', kind: 'retry', ready: true, label: 'Reintentar el envío', hint: intent });
  } else {
    const c = it.preview?.choice;
    if (c?.options.length) {
      for (const o of c.options) {
        out.push({ id: `opt:${o.value}`, kind: 'option', value: o.value, label: o.label.replace(NOT_READY, ''), hint: o.hint ?? '', ready: optionReady(o) });
      }
    } else {
      const label = kind === 'mail' ? 'Enviar el mail' : kind === 'chat' ? 'Enviar el mensaje' : 'Sale como está';
      out.push({ id: 'send', kind: 'send', ready: it.payload.rehearsal !== true, label, hint: it.payload.rehearsal === true ? 'Es un ensayo: no sale, probalo en tu casilla.' : intent });
    }
  }
  out.push(HANDOFF);
  return out;
}

/** The card a draft opens on: the destination its choice holds, else its send. */
export function defaultDest(dests: Dest[], it: OutboxItem): string {
  const v = it.preview?.choice?.value;
  return (v !== undefined && dests.find((d) => d.kind === 'option' && d.value === v)?.id) || dests[0]?.id || HANDOFF.id;
}

/** What the main button says for the chosen card. */
export function primaryLabel(d: Dest | undefined, kind: 'post' | 'mail' | 'chat', office = ''): string {
  if (!d) return 'Aprobar';
  if (d.kind === 'handoff') return office ? `Pasar a ${office}` : 'Pasar a la oficina';
  if (d.kind === 'retry') return 'Reintentar';
  if (d.kind === 'option') return `Aprobar · ${d.label}`;
  return kind === 'mail' || kind === 'chat' ? 'Aprobar y enviar' : 'Aprobar';
}

/** The office choices for a project: its own active offices first, then every other one. */
export function officeChoices(projects: OutboxProject[], flows: Array<{ id: string; name: string }>, projectId: string) {
  const own = (projects.find((p) => p.id === projectId)?.offices ?? [])
    .filter((o) => o.active !== 0 && o.active !== false)
    .map((o) => ({ id: o.flow_id, name: flows.find((f) => f.id === o.flow_id)?.name ?? o.name }));
  return { own, rest: flows.filter((f) => !own.some((o) => o.id === f.id)) };
}

/**
 * The office to preselect when the project changes: keep the current one if it serves the project, else the project's
 * first office that is not `avoid` (the office that asked: handing it back to itself is rarely the point).
 */
export function officeFor(choices: { own: Array<{ id: string }>; rest: Array<{ id: string }> }, current: string, avoid = ''): string {
  if (current && current !== avoid && choices.own.some((o) => o.id === current)) return current;
  const own = choices.own.find((o) => o.id !== avoid) ?? choices.own[0];
  if (own) return own.id;
  return choices.rest.some((o) => o.id === current) ? current : (choices.rest.find((o) => o.id !== avoid) ?? choices.rest[0])?.id ?? '';
}
