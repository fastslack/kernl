/**
 * Where an item can be sent, the same way in every page: an office of LifeKernl (its lead gets a letter, or it takes the
 * work from issues), a repo of the project (an issue opens there) or nowhere («I'll apply it myself»). The pages build
 * their list with these functions and show it with SendTo.svelte, so who can receive something, which one is offered
 * first and why one cannot be picked are decided once.
 */

export interface SendOffice { id: string; name: string; kind?: string; hue?: string; paused?: number | boolean;
  /** The repo the office works: it develops that code. */
  home_repo_path?: string | null;
  /** Absent on a kernel that does not report it: the letter is tried. */ has_lead?: boolean }
/** `home_flow_id`: the main office the operator set for the project. */
export interface SendProject { id: string; name: string; home_flow_id?: string | null; offices?: Array<{ flow_id: string; name: string; active?: number | boolean }> }

/** How the item gets there: a letter to the office's lead, an issue its agents take, an issue in a repo, or by hand. */
export type SendVia = 'lead' | 'issue' | 'repo' | 'manual';
export interface SendTarget {
  id: string; name: string; via: SendVia;
  /** The office behind it, when the target's id is not the office's own. */
  office?: string;
  /** An office that works for the chosen project: listed first. */
  own?: boolean;
  /** The project's main office. */
  home?: boolean;
  /** A development office: 2 when it has its own repo, 1 when it works any. */
  dev?: number;
  ready: boolean;
  /** Why it cannot be picked (`ready: false`). */
  why?: string;
  /** No lead: SendTo says it in the page's language. */
  noLead?: boolean;
  /** It can be picked, with a warning: a repo no agent watches. */
  unattended?: boolean;
  paused?: boolean;
  /** What sending there does, when the page knows it better than the generic sentence. */
  hint?: string;
  hue?: string;
  /** The repos an office works, when it has to be told which one. */
  repos?: string[];
  /** The one of `repos` to start on. */
  repo?: string;
}

const isOn = (v: number | boolean | undefined) => v !== 0 && v !== false;

/** Whether an office works for a project (and is not paused there). */
export const serves = (projects: SendProject[], projectId: string, officeId: string): boolean =>
  !!projectId && !!projects.find((p) => p.id === projectId)?.offices?.some((o) => o.flow_id === officeId && isOn(o.active));

/** The main office the operator set for the project. */
export const isHome = (projects: SendProject[], projectId: string, officeId: string): boolean =>
  !!projectId && !!officeId && projects.find((p) => p.id === projectId)?.home_flow_id === officeId;

/** Every office as a target for a project. One without a lead stays in the list, disabled: it exists, it cannot receive. */
export const officeTargets = (offices: SendOffice[], projects: SendProject[], projectId: string): SendTarget[] =>
  offices.map((o) => ({
    id: o.id, office: o.id, name: o.name, via: 'lead' as const, own: serves(projects, projectId, o.id) || isHome(projects, projectId, o.id), ready: o.has_lead !== false,
    ...(o.home_repo_path ? { dev: 2 } : o.kind === 'devops' ? { dev: 1 } : {}),
    ...(isHome(projects, projectId, o.id) ? { home: true } : {}), ...(o.has_lead === false ? { noLead: true } : {}), ...(o.paused ? { paused: true } : {}), ...(o.hue ? { hue: o.hue } : {}),
  }));

export interface TargetGroups { own: SendTarget[]; other: SendTarget[]; rest: SendTarget[] }
const isOffice = (t: SendTarget) => t.via === 'lead' || t.via === 'issue';
const readyFirst = (ts: SendTarget[]) => [...ts.filter((t) => t.ready), ...ts.filter((t) => !t.ready)];
const homeFirst = (ts: SendTarget[]) => [...ts.filter((t) => t.home), ...ts.filter((t) => !t.home)];

/** As the form lists them: the project's offices, its main one first, the other offices, and what is not an office (repos, by hand). */
export const groupTargets = (targets: SendTarget[]): TargetGroups => ({
  own: readyFirst(homeFirst(targets.filter((t) => isOffice(t) && t.own))),
  other: readyFirst(targets.filter((t) => isOffice(t) && !t.own)),
  rest: readyFirst(targets.filter((t) => !isOffice(t))),
});
export const orderTargets = (targets: SendTarget[]): SendTarget[] => { const g = groupTargets(targets); return [...g.own, ...g.rest, ...g.other]; };

/**
 * The target to start on: the current one while it can still be picked and works for the project, else the main office
 * the operator set for the project, whatever the item is. `prefer` comes before it only when it is not an office (the
 * item's own way out), and decides when the project has no main office or that one cannot receive. Then its development
 * office; Growth, Sales and the like serve every project, so they come after, by name; then a repo of the project.
 * Past that nothing says who should get it, so the operator picks: ''. `avoid` is the office that asked: handing the
 * item back to it is rarely the point.
 */
export function pickTarget(targets: SendTarget[], opts: { current?: string; prefer?: string; avoid?: string } = {}): string {
  const can = targets.filter((t) => t.ready);
  const asked = (t: SendTarget) => !!opts.avoid && (t.office ?? t.id) === opts.avoid;
  const cur = can.find((t) => t.id === opts.current && !asked(t));
  if (cur && (cur.own || !isOffice(cur))) return cur.id;
  const preferred = can.find((t) => t.id === opts.prefer);
  const home = can.find((t) => t.home && !asked(t));
  if (home && preferred?.via !== 'manual') return home.id;
  if (preferred) return preferred.id;
  const g = groupTargets(can);
  const open = g.own.filter((t) => !asked(t));
  const dev = open.find((t) => t.dev === 2) ?? open.find((t) => t.dev);
  const own = dev ?? open[0] ?? g.own[0];
  if (own) return own.id;
  return (cur ?? g.rest.find((t) => t.via === 'repo') ?? (can.length === 1 ? can[0] : undefined))?.id ?? '';
}

/** A channel's decision on a draft (`preview.choice`): written to payload[field] before approving. */
export interface DraftChoice { field: string; label: string; value: string; options: Array<{ value: string; label: string; hint?: string; ready?: boolean }> }

const NOT_READY = /\s*\(no disponible\)\s*$/i;
/** A channel option the server says it cannot take now (`ready: false`, or the older «(no disponible)» label). */
export const optionReady = (o: { label: string; ready?: boolean }) => o.ready !== false && !NOT_READY.test(o.label);
export const optionName = (o: { value: string; label: string }) => {
  const label = o.label.replace(NOT_READY, '');
  return o.value.startsWith('office:') ? label.replace(/^Oficina\s+/i, '') : label;
};

/**
 * The option a draft starts on. A channel that was not told where to send it answers «by hand»; when it also offers a
 * development office of the project, that is where the request goes unless the operator says otherwise. What is saved
 * in the draft always wins.
 */
export function startValue(c: DraftChoice, payload: Record<string, unknown> = {}): string {
  if (c.value !== 'manual' || payload[c.field]) return c.value;
  return c.options.find((o) => o.value.startsWith('office:') && optionReady(o))?.value ?? c.value;
}

/** The destinations a draft's channel offers, as targets. Their ids are the option values. */
export const choiceTargets = (c: DraftChoice | undefined): SendTarget[] => (c?.options ?? []).map((o) => {
  const ready = optionReady(o);
  const via: SendVia = o.value.startsWith('office:') ? 'lead' : o.value === 'issue' ? 'repo' : 'manual';
  return { id: o.value, name: optionName(o), via, own: via === 'lead', ready, ...(ready ? { hint: o.hint } : { why: o.hint }) };
});
