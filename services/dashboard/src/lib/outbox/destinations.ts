/**
 * Where a draft can go, as one list the detail shows as cards: its channel's own destinations (the draft's `choice`,
 * e.g. an issue, an office, by hand), or its plain send, and always «another office or project» — the hand-off. One
 * control decides where it goes; the main button does what the chosen card says.
 */
import type { Translate } from '../i18n/index.js';
import type { OutboxItem, OutboxProject } from './view.js';
import { isHome, officeTargets, optionName, optionReady, serves, type SendTarget, startValue } from '$shared/send-to/targets.js';

export type DestKind = 'option' | 'send' | 'retry' | 'handoff';
export interface Dest { id: string; kind: DestKind; value?: string; label: string; hint: string; ready: boolean; /** The office this destination reaches, by name. */ office?: string; /** A letter straight to this office. */ flowId?: string }

/** Confidential, whether the agent sent the flag as a boolean or as the string "true". */
export const isConfidential = (p: Record<string, unknown>) =>
  p.confidential === true || (typeof p.confidential === 'string' && p.confidential.trim().toLowerCase() === 'true');

export const HANDOFF_ID = 'handoff';
export const handoffDest = (t: Translate): Dest => ({
  id: HANDOFF_ID, kind: 'handoff', ready: true, label: t('inbox.dest.handoff.label'), hint: t('inbox.dest.handoff.hint'),
});

/**
 * The office that takes a draft's issue: the one development office of its project that works from the board. The
 * operator picks the office; the issue is how it gets there. Undefined when there is none, or more than one.
 */
export function issueOffice(it: OutboxItem, flows: OfficeFlow[], projects: OutboxProject[]): OfficeFlow | undefined {
  const by = flows.filter((f) => officeRoute(f, projects, it.project_id, it) === 'issue');
  return by.length === 1 ? by[0] : undefined;
}

/** What sending to that office does, in one line: «acme/web» comes from the channel's own hint. */
export function issueHint(it: OutboxItem, t: Translate): string {
  const o = issueOption(it);
  const path = /^[\w.-]+(?:\/[\w.-]+)+(?=[,:]|$)/.exec(o?.hint ?? '')?.[0] ?? '';
  return t('inbox.dest.issue_hint', { what: `${(o?.label ?? 'issue').replace(/^Issue/, 'issue')}${path ? ` (${path})` : ''}` });
}

/** Every destination of a draft (or a failed send), in the order the cards show them. */
export function destinationsOf(it: OutboxItem, intent: string, kind: 'post' | 'mail' | 'chat', t: Translate, viaIssue?: OfficeFlow, flows: OfficeFlow[] = []): Dest[] {
  const out: Dest[] = [];
  if (it.status === 'failed') {
    out.push({ id: 'retry', kind: 'retry', ready: true, label: t('inbox.dest.retry'), hint: intent });
  } else {
    const c = it.preview?.choice;
    if (c?.options.length) {
      for (const o of c.options) {
        if (viaIssue && o.value === 'issue') {
          out.push({ id: 'opt:issue', kind: 'option', value: o.value, label: viaIssue.name, hint: issueHint(it, t), ready: true, office: viaIssue.name });
          continue;
        }
        if (o.value.startsWith('office:')) {
          const label = optionName(o);
          out.push({ id: `opt:${o.value}`, kind: 'option', value: o.value, label, hint: o.hint ?? '', ready: optionReady(o), office: label });
          continue;
        }
        out.push({ id: `opt:${o.value}`, kind: 'option', value: o.value, label: optionName(o), hint: o.hint ?? '', ready: optionReady(o) });
      }
    } else {
      const label = it.channel === 'site_publish' ? t('inbox.dest.send.publish') : kind === 'post' && it.channel === 'web_change' ? t('inbox.dest.send.manual') : t(`inbox.dest.send.${kind}`);
      out.push({ id: 'send', kind: 'send', ready: it.payload.rehearsal !== true, label, hint: it.payload.rehearsal === true ? t('inbox.dest.rehearsal_hint') : intent });
    }
  }
  if (it.channel === 'web_change') {
    // A request for work can go to any office with a lead, one click each; not back to the one that asked.
    const listed = new Set(out.map((d) => d.value ?? ''));
    const offices: Dest[] = flows.filter((f) => f.has_lead && f.id !== it.flow_id && !listed.has(`office:${f.id}`))
      .map((f) => ({ id: `hand:${f.id}`, kind: 'handoff', ready: true, label: f.name, office: f.name, flowId: f.id,
        hint: f.paused ? t('inbox.dest.office.paused') : t('inbox.dest.office.now') }));
    const manual = out.findIndex((d) => d.value === 'manual');
    out.splice(manual < 0 ? out.length : manual, 0, ...offices);
  }
  // Handing a publish over does not publish it, and its card says so.
  out.push(it.channel === 'site_publish' ? { ...handoffDest(t), label: t('inbox.dest.publish_back.label'), hint: t('inbox.dest.publish_back.hint') } : handoffDest(t));
  return out;
}

/**
 * Where a draft starts: what the operator saved in it, else the main office set for its project, by whatever way that
 * office takes work (`value`: one of the channel's options; `flowId`: a letter to its lead), else what the channel says.
 * The list, the detail and the batch all read it here, so what the row says is what approving does.
 */
export function startOf(it: OutboxItem, flows: OfficeFlow[], projects: OutboxProject[]): { value?: string; flowId?: string } {
  const c = it.preview?.choice;
  if (it.status !== 'draft') return { value: c?.value };
  if (c && it.payload[c.field]) return { value: c.value };
  const home = flows.find((f) => isHome(projects, it.project_id, f.id));
  // A request for work goes to an office; a post or a mail goes out by its own channel.
  if (home && it.channel === 'web_change' && home.id !== it.flow_id) {
    const direct = c?.options.find((o) => o.value === `office:${home.id}` && optionReady(o));
    if (direct) return { value: direct.value };
    if (issueOption(it) && issueOffice(it, flows, projects)?.id === home.id) return { value: 'issue' };
    if (home.has_lead) return { flowId: home.id };
  }
  return { value: c && startValue(c, it.payload) };
}

/** The card a draft opens on: where it starts, else its first one. */
export function defaultDest(dests: Dest[], it: OutboxItem, flows: OfficeFlow[] = [], projects: OutboxProject[] = []): string {
  const s = startOf(it, flows, projects);
  return dests.find((d) => (s.flowId ? d.flowId === s.flowId : d.kind === 'option' && s.value !== undefined && d.value === s.value))?.id || dests[0]?.id || HANDOFF_ID;
}

/** What the main button says for the chosen card. */
export function primaryLabel(d: Dest | undefined, kind: 'post' | 'mail' | 'chat', t: Translate, office = '', channel = ''): string {
  if (!d) return t('inbox.main.approve');
  if (channel === 'site_publish' && d.kind === 'send') return t('inbox.main.publish');
  if (channel === 'site_publish' && d.kind === 'handoff') return t('inbox.main.publish_back');
  if (d.office) return t('inbox.main.handoff_to', { office: d.office });
  if (d.kind === 'handoff') return office ? t('inbox.main.handoff_to', { office }) : t('inbox.main.handoff');
  if (d.kind === 'retry') return t('inbox.main.retry');
  if (d.kind === 'option') return t('inbox.main.approve_option', { label: d.label });
  return kind === 'mail' || kind === 'chat' ? t('inbox.main.approve_send') : t('inbox.main.approve');
}

/**
 * A draft's destinations as the shared form lists them (send-to/SendTo.svelte). For the draft's own project they are
 * the destinations above, with their ids; for another one, every office, as a hand-off (`hand:<office>`).
 */
export function draftTargets(dests: Dest[], it: OutboxItem, flows: OfficeFlow[], projects: OutboxProject[], projectId: string): SendTarget[] {
  if (projectId !== (it.project_id ?? '')) return officeTargets(flows, projects, projectId).map((x) => ({ ...x, id: `hand:${x.id}` }));
  return dests.filter((d) => d.id !== HANDOFF_ID).map((d) => {
    const flowId = d.flowId ?? (d.value?.startsWith('office:') ? d.value.slice(7) : '');
    const flow = flows.find((f) => (flowId ? f.id === flowId : f.name === d.office));
    const via = d.office ? (d.value === 'issue' ? 'issue' as const : 'lead' as const) : d.value === 'issue' ? 'repo' as const : 'manual' as const;
    return { id: d.id, name: d.label, via, ready: d.ready, ...(flow?.hue ? { hue: flow.hue } : {}), ...(flow?.paused ? { paused: true } : {}), ...(flow ? { office: flow.id } : {}), ...(flow?.home_repo_path ? { dev: 2 } : flow?.kind === 'devops' ? { dev: 1 } : {}),
      // What the channel itself offers is for this project, whatever the office list says.
      ...(d.office ? { own: d.kind === 'option' || serves(projects, projectId, flowId) || isHome(projects, projectId, flowId) } : {}),
      ...(flow && isHome(projects, projectId, flow.id) ? { home: true } : {}),
      ...(d.ready ? { hint: d.hint } : { why: d.hint }) };
  });
}

/** An office as the pickers need it. `has_lead` is absent on a kernel that does not report it. */
export interface OfficeFlow { id: string; name: string; kind?: string; home_repo_path?: string | null; has_lead?: boolean; paused?: number; hue?: string }

/** Keep only what the pickers use from GET /api/agents/flows, active offices only. */
export const officeFlows = (res: unknown): OfficeFlow[] =>
  ((Array.isArray(res) ? res : (res as { flows?: unknown[] } | null)?.flows) ?? [])
    .filter((f): f is OfficeFlow & { active?: number; color?: string } => (f as { active?: number }).active !== 0)
    .map((f) => ({ id: f.id, name: f.name, kind: f.kind, home_repo_path: f.home_repo_path, has_lead: f.has_lead, paused: f.paused, hue: f.color || undefined }));

/** The draft's own «open an issue» destination, when it can be used now. */
export const issueOption = (it: OutboxItem | undefined) =>
  it?.status === 'draft' ? it.preview?.choice?.options.find((o) => o.value === 'issue' && optionReady(o)) : undefined;

/**
 * How an item reaches an office: a letter to its lead, or, for a development office with no lead (its engine takes
 * work from the board), the draft's own issue, only when the office serves the draft's project. `none`: nobody there
 * would receive it, so it cannot be picked.
 */
export function officeRoute(f: OfficeFlow, projects: OutboxProject[], projectId: string, it?: OutboxItem): 'lead' | 'issue' | 'none' {
  if (f.has_lead !== false) return 'lead';
  const works = !!it && it.project_id === projectId && serves(projects, projectId, f.id);
  return f.kind === 'devops' && works && issueOption(it) ? 'issue' : 'none';
}

/** The payload with the operator's note at the end of its text: an issue has no other place for it. Added once, so a retry is safe. */
export function withNote(payload: Record<string, unknown>, note: string, t: Translate): Record<string, unknown> {
  const tail = `\n\n${t('inbox.handoff.msg.note', { note: note.trim() })}`;
  const body = String(payload.body ?? '');
  return note.trim() && !body.endsWith(tail) ? { ...payload, body: body + tail } : payload;
}
