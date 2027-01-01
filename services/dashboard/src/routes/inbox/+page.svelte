<!--
  Bandeja — everything that waits on the operator, in one compact list: the agents' questions, the drafts to approve
  (the whole Approvals review, DraftDetail), failed sends, the tasks the mail and the agents leave, and the reminders
  that are due; and, a toggle away, what was approved, sent or rejected. Each row says who asks, what, and what saying
  yes does. Counters filter by kind, chips by project (with their counts, so an empty project reads as empty).
  Drafts are picked for a batch by their mark (or ⌘/Ctrl-click, Shift-click for a range, X on the current one).
  Nothing is copied: each action goes to the source that owns the item (lib/inbox/inbox.ts sorts).
-->
<script lang="ts">
  import { snapshot, decideBatch } from '$lib/inbox/snapshot';
  import { onMount, onDestroy, tick } from 'svelte';
  import { apiFetchRaw, readApiError, fetchAllTasks, updateTaskStatus, updateTaskField, deleteTask, dismissReminder, snoozeReminder } from '$lib/api.js';
  import { data, agentFlowEvents } from '$lib/stores.js';
  import { goto } from '$app/navigation';
  import { liveStepSummary } from '$lib/live-steps.js';
  import type WorldSidePanelsT from '../agents-flow/WorldSidePanels.svelte';
  import { t, dateLocale, locale, settledLocale, type Translate } from '$lib/i18n/index.js';
  import { confirm as confirmDialog } from '$shared/feedback';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import SendTo from '$shared/send-to/SendTo.svelte';
  import { officeTargets } from '$shared/send-to/targets.js';
  import { officeFlows, issueOffice, startOf, type OfficeFlow } from '$lib/outbox/destinations.js';
  import TrackSteps from '$lib/outbox/TrackSteps.svelte';
  import { STEPS, issueOf, trackOf, type EngineTicket, type Track } from '$lib/outbox/track.js';
  import { holderOfLetter, holderOfTickets, intakeOf, knownRuns, leadOf, type AgentRow, type Holder, type RunRow } from '$lib/outbox/holder.js';
  import type { Follow, Opener, SentTo, Unsaved } from '$lib/outbox/open.js';
  import WhereTags from '$lib/inbox/Where.svelte';
  import { whereOfDraft, whereOfQuestion, whereOfTask, type Where } from '$lib/inbox/where.js';
  import { rpcOrCall } from '$lib/ws.js';
  import Tickets from '$lib/inbox/Tickets.svelte';
  import DraftDetail from '$lib/outbox/DraftDetail.svelte';
  import { questionTexts, textKey, wantText } from '$lib/office/question-texts.js';
  import OfficeQuestions from '$lib/components/office/OfficeQuestions.svelte';
  import { buildInbox, matches, nextKey, sortInbox, arrivedAt, dayBucket, shortAge, INBOX_SORTS, type InboxItem, type InboxSort, type DayBucket, fmtWhen } from '$lib/inbox/inbox';
  import { isRehearsal, facets, matchesFilter, batchSummary, valueCounts, type ReviewFilter } from '$lib/outbox/review.js';
  import Title from '$lib/inbox/Title.svelte';
  import { glance, channel, ago, initials, projectHue, rich, withProject, type OutboxItem, type OutboxProject } from '$lib/outbox/view.js';

  type Kind = 'answer' | 'approve' | 'failed' | 'task' | 'reminder';
  type View = 'open' | 'approved' | 'sent' | 'rejected' | 'progress' | 'resolved';
  // Labels: inbox.kind.<id> and inbox.view.<id>.
  const KINDS: Array<{ id: Kind; hue: string }> = [
    { id: 'answer', hue: '#FBBF24' },
    { id: 'approve', hue: '#22D3EE' },
    { id: 'failed', hue: '#F43F5E' },
    { id: 'task', hue: '#60A5FA' },
    { id: 'reminder', hue: '#E879F9' },
  ];
  const HUE = Object.fromEntries(KINDS.map((k) => [k.id, k.hue])) as Record<Kind, string>;
  const VIEWS: View[] = ['open', 'approved', 'sent', 'rejected'];
  /** The development engine's actions. */
  const engine = <T,>(action: string, args: Record<string, unknown>): Promise<T> =>
    rpcOrCall<T>(action, args, () => call(`/api/rpc/${action}`, { method: 'POST', body: JSON.stringify(args) }));
  /** The engine's own views, each offered only when the engine here answers it. */
  let hasView = { progress: false, resolved: false };
  $: views = [...VIEWS, ...(['progress', 'resolved'] as const).filter((v) => hasView[v])];
  $: ticketView = view === 'progress' || view === 'resolved' ? view : null;
  /** The open ticket of each. */
  const openTicket = { progress: '', resolved: '' };
  let agentSlugs: Record<string, string> = {};
  let mounted = false;
  // The open ticket stays in the address, to come back to it or pass it on. With no view named, it is a closed one.
  $: if (mounted) keepTicket(ticketView, ticketView ? openTicket[ticketView] : '');
  function keepTicket(v: typeof ticketView, id: string) {
    const u = new URL(window.location.href);
    if (v === 'progress') u.searchParams.set('view', v); else u.searchParams.delete('view');
    if (id) u.searchParams.set('ticket', id); else u.searchParams.delete('ticket');
    if (u.href !== window.location.href) history.replaceState(history.state, '', u.toString());
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let src: { outbox: OutboxItem[]; questions: any[]; tasks: any[] } = { outbox: [], questions: [], tasks: [] };
  let agentNames: Record<string, string> = {};
  let flows: OfficeFlow[] = [];
  let projects: OutboxProject[] = [];
  let loading = true;
  let request = 0;
  let filtersOpen = false;
  let reading = false;
  let last: Partial<Record<Kind, number>> = {};
  let stale: Kind[] = [];
  let pendingUpdate: (() => Promise<void>) | null = null;
  function backToList() {
    reading = false;
    void tick().then(() => document.querySelector<HTMLElement>('.bx-row.on [role="button"], .bx-row.on button:not(.mk)')?.focus());
  }
  let error = '';
  let notice = '';
  type Shipment = SentTo & { at: string };
  let shipments: Shipment[] = [];
  /** The one followed request that is open; the rest stay on one line. */
  let expanded = '';
  let shipmentList: HTMLUListElement | undefined;
  let trackFolded = false;
  try { trackFolded = (localStorage.getItem('inbox.trackFolded') ?? (matchMedia('(max-width: 900px)').matches ? '1' : '0')) === '1'; } catch { /* storage off */ }
  function foldTrack() {
    trackFolded = !trackFolded;
    try { localStorage.setItem('inbox.trackFolded', trackFolded ? '1' : '0'); } catch { /* storage off */ }
  }
  function toggleShipment(id: string) {
    expanded = expanded === id ? '' : id;
  }
  function dismissShipment(id: string) {
    shipments = shipments.filter(item => item.id !== id);
    if (expanded === id) expanded = '';
  }
  function pinShipment(item: Shipment) {
    shipments = [item, ...shipments.filter(x => x.id !== item.id)];
    trackFolded = false;
    void tick().then(() => shipmentList?.querySelector(`[data-id="${CSS.escape(item.id)}"]`)?.scrollIntoView({ block: 'nearest' }));
  }
  function shipmentOf(item: OutboxItem): Shipment {
    const office = issueOffice(item, flows, projects);
    return {
      id: item.id, office: office?.name ?? '', flowId: office?.id ?? '',
      title: glance(item, agentNames[item.agent_id ?? ''] ?? '', $t).title,
      ref: item.sent_ref, at: item.sent_at || item.created_at,
    };
  }
  // Reading an existing issue must never run the office intake again.
  async function restoreShipments() {
    const issues = src.outbox.filter(o => o.status === 'sent' && issueOf(o.sent_ref));
    if (!issues.length) return;
    await loadTickets(true);
    const active = issues.map(shipmentOf).filter(item => {
      const track = trackOf(item.ref, item.at, tickets, $t);
      return track && track.tone !== 'done' && track.tone !== 'closed' && !shipments.some(s => s.id === item.id);
    }).sort((a, b) => b.at.localeCompare(a.at));
    if (!active.length) return;
    shipments = [...shipments, ...active];
    void loadRuns();
  }
  /** The engine's tickets, what the progress of a sent request reads; null = not read, or no engine here. */
  let tickets: EngineTicket[] | null = null;
  let graphTimer: ReturnType<typeof setInterval> | undefined;
  let ticketTimer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let kind: Kind | '' = '';
  let view: View = 'open';
  let fProject = '';
  /** One office's items only (?office=<flow id>): where its control panel sends the operator. */
  let fOffice = '';
  /** The project filter's value for items that belong to none. */
  const NO_PROJECT = '-';
  /** Who asks, and the repo it is about: what tells items apart when they all belong to one project. */
  let fWho = '';
  let fRepo = '';
  let fChannel = '';
  let search = '';
  /** How the list is ordered; newest first unless the operator chose otherwise (kept between visits). */
  const SORT_KEY = 'kernl.inbox.sort';
  let sortBy: InboxSort = (() => { try { const v = localStorage.getItem(SORT_KEY) as InboxSort | null; return v && INBOX_SORTS.includes(v) ? v : 'new'; } catch { return 'new'; } })();
  function setSort(v: InboxSort) { sortBy = v; try { localStorage.setItem(SORT_KEY, v); } catch { /* private mode */ } void scrollToSelected(); }
  // The ages tick once a minute.
  let nowMin = Date.now();
  const minuteTimer = setInterval(() => (nowMin = Date.now()), 60_000);
  let filter: ReviewFilter = { paso: '', perfil: '', especialidad: '' };
  let selectedKey = '';
  let wantKey = '';
  // Drafts picked for a batch, by key; the anchor is where a Shift-click range starts.
  let picked = new Set<string>();
  let anchor = '';
  let batch: null | 'approve' | 'reject' = null;
  let batchNote = '';
  let testTo = '';
  try { testTo = localStorage.getItem('outbox.testTo') ?? ''; } catch { /* storage off */ }
  // Tasks: handing one to an office.
  let handing = false;
  let handFlow = '';
  let handNote = '';
  let handProject = '';
  let timer: ReturnType<typeof setInterval> | undefined;
  // The detail starts at its top with each item: its header is sticky, so a kept scroll hid the notice under it.
  let detailEl: HTMLElement | undefined;
  let shownKey = '';
  $: if (detailEl && (selected?.key ?? '') !== shownKey) { shownKey = selected?.key ?? ''; detailEl.scrollTop = 0; }

  async function call(path: string, init: RequestInit = {}): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await apiFetchRaw(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
    if (!r.ok) throw new Error((await readApiError(r)) ?? `HTTP ${r.status}`);
    return r.json();
  }

  async function load() {
    const current = ++request;
    try {
      const statuses = ['draft', 'failed', 'approved', 'sending', 'sent', 'rejected', 'sent&channel=web_change'];
      const [outbox, questions, tasks, ag, fl, pr] = await Promise.all([
        snapshot(async () => {
          const pages = await Promise.all(statuses.map(st =>
            call(`/api/outbox?status=${st}&limit=${st.startsWith('sent') || st === 'rejected' ? 150 : 500}`)));
          const items: OutboxItem[] = pages.flatMap(page => [...page.items]);
          return [...new Map(items.map(o => [o.id, withProject(o)])).values()].sort((a,b) => b.created_at.localeCompare(a.created_at));
        }, src.outbox, last.approve),
        snapshot(async () => {
          const pages = await Promise.all(['owed', 'pending'].map(st => call(`/api/agents/questions?status=${st}&limit=200&lang=${$settledLocale}`)));
          return pages.flatMap(page => [...page.questions]);
        }, src.questions, last.answer),
        snapshot(fetchAllTasks, src.tasks, last.task),
        Object.keys(agentNames).length ? null : call('/api/agents').catch(() => null),
        flows.length ? null : call('/api/agents/flows').catch(() => null),
        projects.length ? null : call('/api/projects').catch(() => null),
      ]);
      if (current !== request) return;
      src = { outbox: outbox.value, questions: questions.value, tasks: tasks.value };
      last = { approve: outbox.last, failed: outbox.last, answer: questions.last, task: tasks.last };
      const unavailable: Kind[] = [];
      if (outbox.stale) unavailable.push('approve', 'failed');
      if (questions.stale) unavailable.push('answer');
      if (tasks.stale) unavailable.push('task');
      stale = unavailable;
      if (ag) agentNames = Object.fromEntries((ag.agents ?? []).map((a: { id: string; name: string }) => [a.id, a.name]));
      if (ag) agentSlugs = Object.fromEntries((ag.agents ?? []).filter((a: { slug?: string }) => a.slug).map((a: { slug: string; name: string }) => [a.slug, a.name]));
      if (fl) flows = officeFlows(fl);
      if (pr) {
        projects = pr.projects ?? [];
        // ?project= may name the project by its slug.
        if (fProject && fProject !== NO_PROJECT && !projects.some((p) => p.id === fProject)) fProject = projects.find((p) => p.slug === fProject)?.id ?? '';
      }
      if (wantKey) {
        // ?item=<id> (a link from another screen): that draft, on its own view, whatever the filters; with kind=task, that task.
        const it = src.outbox.find((o) => `approve:${o.id}` === wantKey);
        if (it) {
          view = it.status === 'draft' || it.status === 'failed' ? 'open' : it.status === 'sending' ? 'approved' : (it.status as View);
          kind = ''; fProject = ''; fWho = ''; fRepo = ''; fChannel = ''; search = '';
          selectedKey = wantKey; reading = true;
        }
        if (wantKey.startsWith('task:') && src.tasks.some((o) => `task:${o.id}` === wantKey)) { selectedKey = wantKey; reading = true; }
        if (!(wantKey.startsWith('task:') ? tasks : outbox).stale) wantKey = '';
      }
      // Picks that left the list (approved elsewhere, sent) drop out of the batch.
      const live = new Set(src.outbox.filter((o) => o.status === 'draft').map((o) => `approve:${o.id}`));
      if ([...picked].some((k) => !live.has(k))) picked = new Set([...picked].filter((k) => live.has(k)));
    } catch (e) {
      if (current === request) error = e instanceof Error ? e.message : String(e);
    } finally {
      if (current === request) loading = false;
    }
  }

  /** Read the engine's board only while something on screen shows it: it is a big answer. */
  async function loadTickets(initial = false) {
    if (following) void loadRuns();
    if (!initial && !shipments.some(s => s.ref) && !(view === 'sent' && src.outbox.some((o) => o.status === 'sent' && issueOf(o.sent_ref)))) return;
    const r = await rpcOrCall<{ tickets?: EngineTicket[] }>('devops.engineTickets', {}, () => call('/api/rpc/devops.engineTickets', { method: 'POST', body: '{}' })).catch(() => null);
    if (r?.tickets) tickets = r.tickets.map(({ id, title, parent_id, state, external_url, pr_url, question, last_error, state_since }) => ({ id, title, parent_id, state, external_url, pr_url, question, last_error, state_since }));
  }

  // ── The side panels of IA → Resumen (agent, office), opened here from any name on the page ──
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let graph: any = null;
  let Panels: typeof WorldSidePanelsT | null = null;
  let panels: WorldSidePanelsT | null = null;
  let pendingOpen: ((p: WorldSidePanelsT) => void) | null = null;
  $: if (panels && pendingOpen) { const f = pendingOpen; pendingOpen = null; f(panels); }
  let graphBusy: Promise<void> | null = null;
  const loadGraph = () => (graphBusy ??= call('/api/agents/graph').then((g) => { graph = g; }).catch(() => {}).finally(() => { graphBusy = null; }));
  function openPanel(f: (p: WorldSidePanelsT) => void) {
    void loadGraph();
    if (panels) f(panels); else pendingOpen = f;
  }
  const open: Opener = {
    agent: (id) => { if (id) openPanel((p) => p.openAgent(id)); },
    office: (id) => { if (id) openPanel((p) => p.openOffice(id)); },
    // A project opens as the office that is its home, with its panels, issues, team and repo.
    project: (id) => {
      const p = projects.find((x) => x.id === id);
      if (!p) return;
      const office = p.home_flow_id || p.offices?.find((o) => o.active !== 0 && o.active !== false)?.flow_id;
      if (office) open.office(office); else void goto(`/projects?project=${encodeURIComponent(p.slug)}`);
    },
    busy: () => !!panels?.isOpen(),
  };

  // ── Who has each sent request, live ──
  let activeRuns: RunRow[] = [];
  async function loadRuns() {
    const r = await call('/api/agents/runs/active').catch(() => null);
    if (r?.runs) activeRuns = r.runs;
  }
  $: graphAgents = (graph?.agents ?? []) as AgentRow[];
  $: topRanks = (() => {
    const ranks = (graph?.ranks ?? []) as Array<{ id: string; level: number }>;
    const top = Math.max(...ranks.map((r) => r.level));
    return new Set(ranks.filter((r) => r.level === top).map((r) => r.id));
  })();
  // The feed is read only while a request is followed on screen.
  $: following = shipments.length > 0 || view === 'sent' || view === 'progress';
  $: runs = following ? knownRuns(activeRuns, (graph?.recentRuns ?? []) as RunRow[], $agentFlowEvents) : [];
  $: followOf = (o: { title: string; ref: string; at: string; flowId?: string }): Follow | null => {
    const track = trackOf(o.ref, o.at, tickets, $t);
    const holder = o.ref ? holderOfTickets(track?.ids ?? [], runs) : holderOfLetter(leadOf(o.flowId ?? '', graphAgents, topRanks), o.at, runs);
    if (!track && !holder) return null;
    const titles = track?.tone === 'stuck' ? (tickets ?? []).filter((x) => track.ids.includes(x.id)).map((x) => x.title ?? '') : [];
    return { track, ...holding(holder, titles) };
  };
  /** Who has it, what they are doing this second, and the way to its question. */
  $: holding = (holder: Holder | null, titles: string[]) => {
    const last = holder?.running ? $agentFlowEvents.find((e) => e.event === 'agent:flow:step' && e.data.run_id === holder.runId) : undefined;
    const q = questionOf(titles);
    return {
      step: last ? liveStepSummary(last) : '',
      holder: holder ? { name: agentNames[holder.agentId] ?? $t('inbox.requester.agent'), running: holder.running, since: holder.since } : null,
      onAgent: holder ? () => open.agent(holder.agentId) : null,
      onAnswer: q ? () => showItem('open', `answer:${q}`) : null,
    };
  };
  $: followTicket = (track: Track, titles: string[]) => holding(holderOfTickets(track.ids, runs), titles);
  /** The open question of a stuck ticket: it is asked under the ticket's number and title. */
  $: questionOf = (titles: string[]): string | null => {
    for (const title of titles.filter(Boolean)) {
      const q = src.questions.find((x) => String(x.question ?? '').includes(`: ${title}`));
      if (q) return q.id;
    }
    return null;
  };
  // What is stuck goes first: it is the part that may need the operator.
  const isStuck = (x: { follow: Follow | null }) => x.follow?.track?.tone === 'stuck';
  $: tracked = shipments.map(item => ({ item, follow: followOf(item) })).sort((a, b) => Number(isStuck(b)) - Number(isStuck(a)));
  $: stuckCount = tracked.filter(isStuck).length;
  // A run that starts or ends moves the board: read it then, not at the next poll.
  let seenEvent = '';
  let soon: ReturnType<typeof setTimeout> | undefined;
  /** Counts those moves, for the view of the open tickets. */
  let pulse = 0;
  $: if (following) onFeed($agentFlowEvents);
  function onFeed(events: typeof $agentFlowEvents) {
    const e = events.find((x) => x.event === 'agent:flow:run_started' || x.event === 'agent:flow:run_completed' || x.event === 'agent:flow:question_asked');
    const key = e ? `${e.event}:${e.data.run_id ?? e.data.question_id ?? ''}:${e.ts}` : '';
    if (!key || key === seenEvent) return;
    seenEvent = key;
    clearTimeout(soon);
    soon = setTimeout(() => { pulse++; void loadTickets(); if (e?.event === 'agent:flow:question_asked') void load(); }, 1200);
  }
  /** A request went to an office: show it on top, and wake the office's intake instead of waiting for its next round. */
  async function onSent(s: SentTo) {
    pinShipment({ ...s, at: new Date().toISOString() });
    await loadGraph();
    const intake = s.ref ? intakeOf(s.flowId, graphAgents) : '';
    if (intake) await call('/api/agents/run', { method: 'POST', body: JSON.stringify({ agent_id: intake }) }).catch(() => {}); // its schedule takes it anyway
    void loadTickets();
  }
  /** What was just passed to an office, on its own view. */
  const showSent = (id: string) => showItem('sent', `approve:${id}`);
  /** An item on its own view, whatever the filters were. */
  function showItem(v: View, key: string) {
    setView(v); showAll();
    pick(key);
    void scrollToSelected();
  }

  const flowName = (id: string) => flows.find((f) => f.id === id)?.name ?? '';
  const projectName = (id: string | null | undefined) => (id ? projects.find((p) => p.id === id)?.name ?? '' : '');
  const fmt = (iso: string) => fmtWhen(iso, $dateLocale);

  /** The kind a row counts under: a failed send is its own. */
  const kindOf = (i: InboxItem): Kind => (i.kind === 'approve' && i.raw.status === 'failed' ? 'failed' : i.kind);
  const projectOf = (i: InboxItem): string => (i.kind === 'approve' ? i.raw.project_id ?? '' : i.kind === 'answer' ? i.raw.project?.id ?? i.raw.project_id ?? '' : i.kind === 'task' ? whereOfTask(i.raw, projects).project?.id ?? '' : '');

  const repoOf = (i: InboxItem): string => (i.kind === 'approve' && typeof i.raw.payload?.repo === 'string' ? i.raw.payload.repo : '');

  // A question an agent wrote in another language reads in the operator's.
  $: for (const q of src.questions) wantText(q, $settledLocale);
  function inWords(q: any): string | null { // eslint-disable-line @typescript-eslint/no-explicit-any
    const x = $questionTexts[textKey(q, $settledLocale)];
    return x && x !== 'loading' ? x.question : null;
  }

  /** A row: its mark, who asks, what, and what saying yes does. */
  function rowOf(i: InboxItem, tr: Translate) {
    const r = i.raw;
    const k = kindOf(i);
    if (i.kind === 'approve') {
      const g = glance(r as OutboxItem, agentNames[r.agent_id] ?? '', tr);
      const where = whereOfDraft(r as OutboxItem, projects, flows);
      const issue = r.status === 'sent' ? issueOf(r.sent_ref) : null;
      const tk = issue ? trackOf(r.sent_ref, r.sent_at, tickets, tr) : null;
      const line = issue ? `${issue.label}${tk ? ` · ${tk.now}` : ''}`
        : where.office?.role === 'to' ? '' : g.intent; // where it goes is on its own line
      return { k, hue: projectHue(projects, r.project_id), mark: initials(g.who), who: g.who, agentId: r.agent_id ?? '', title: g.title, line, where, tone: tk?.tone ?? '',
        meta: [r.status === 'sent' && r.sent_at ? tr('inbox.row.sent_ago', { ago: ago(r.sent_at, tr) }) : ''],
        lock: r.payload?.confidential === true || r.payload?.confidential === 'true', ch: g.ch };
    }
    if (i.kind === 'answer') {
      const who = agentNames[r.from_agent_id] ?? tr('inbox.requester.agent');
      const n = Array.isArray(r.options) ? r.options.length : 0;
      return { k, hue: HUE.answer, mark: initials(who), who, agentId: r.from_agent_id ?? '', title: inWords(r) ?? i.title,
        line: r.status === 'owed' ? tr('inbox.row.answer.owed') : n ? tr('inbox.row.answer.options', { n }) : tr('inbox.row.answer.free'),
        where: whereOfQuestion(r, projects, flows), meta: [], lock: false, ch: null };
    }
    if (i.kind === 'task') {
      return { k, hue: HUE.task, mark: '✓', who: tr('inbox.row.task.who'), title: i.title,
        line: r.due_date ? tr(i.urgent ? 'inbox.row.overdue' : 'inbox.row.task.due', { date: fmt(r.due_date) }) : tr('inbox.row.task.no_date'),
        where: whereOfTask(r, projects), meta: [r.tags], lock: false, ch: null };
    }
    return { k, hue: HUE.reminder, mark: '◔', who: tr('inbox.row.reminder.who'), title: i.title, line: tr(i.urgent ? 'inbox.row.overdue' : 'inbox.row.reminder.rings', { date: fmt(r.trigger_at) }),
      where: null as Where | null, meta: [], lock: false, ch: null };
  }

  /** When it left the queue: the settled views read from the latest decision. */
  const when = (o: OutboxItem) => o.sent_at ?? (o as { decided_at?: string | null }).decided_at ?? o.created_at;

  // Open work, from every source; a settled view shows the drafts of that state alone.
  $: openItems = buildInbox({ ...src, reminders: $data?.reminders ?? null }).map((i) => ({ ...i, sub: '' }));
  $: settledItems = view === 'open' ? [] : src.outbox
    .filter((o) => (view === 'approved' ? o.status === 'approved' || o.status === 'sending' : o.status === view))
    .sort((a, b) => when(b).localeCompare(when(a)))
    .map((o) => ({ key: `approve:${o.id}`, kind: 'approve' as const, id: o.id, title: o.preview?.title || o.channel, sub: '', at: o.created_at, urgent: false, rank: 9, raw: o }));
  $: base = view === 'open' ? openItems : settledItems;
  // A row's meta never repeats who asks (an office named like its agent).
  // (tickets, flows, projects and the translations are read inside rowOf: named here so the rows follow them.)
  $: rows = ((..._deps: unknown[]) => new Map(base.map((i) => { const r = rowOf(i, $t); return [i.key, { tone: '', agentId: '', ...r, meta: (r.meta as string[]).filter((m) => typeof m === 'string' && m && m !== r.who) }]; })))(tickets, flows, projects, agentNames, $questionTexts, $t);
  $: scoped = base.filter((i) => {
    const r = rows.get(i.key);
    const text = `${r?.title ?? ''} ${r?.who ?? ''} ${r?.line ?? ''} ${i.kind === 'approve' ? String(i.raw.payload?.body ?? i.raw.payload?.text ?? '') : i.kind === 'answer' ? i.title : ''}`;
    return matches({ ...i, title: text }, search)
      && (!fChannel || (i.kind === 'approve' && i.raw.channel === fChannel))
      && (i.kind !== 'approve' || matchesFilter(i.raw, filter));
  });
  $: unchanneled = base.filter((i) => i.kind !== 'approve' && matches({ ...i, title: `${rows.get(i.key)?.title ?? ''} ${rows.get(i.key)?.who ?? ''} ${rows.get(i.key)?.line ?? ''}` }, search));
  $: whoOf = (i: InboxItem): string => (i.kind === 'approve' || i.kind === 'answer' ? rows.get(i.key)?.who ?? '' : '');
  $: inProject = (i: InboxItem) => !fProject || (projectOf(i) || NO_PROJECT) === fProject;
  $: ofKind = scoped.filter((i) => !kind || kindOf(i) === kind);
  // Each filter counts what the others leave, so a number is what choosing it shows.
  $: projectCounts = new Map(valueCounts(ofKind.filter((i) => (!fWho || whoOf(i) === fWho) && (!fRepo || repoOf(i) === fRepo)).map((i) => projectOf(i) || NO_PROJECT)).map((v) => [v.value, v.n]));
  $: whos = valueCounts(ofKind.filter((i) => inProject(i)).filter((i) => !fRepo || repoOf(i) === fRepo).map(whoOf), fWho);
  $: repos = valueCounts(ofKind.filter((i) => inProject(i)).filter((i) => !fWho || whoOf(i) === fWho).map(repoOf), fRepo);
  $: inFacets = (i: InboxItem) => inProject(i) && (!fOffice || (i.raw?.flow_id ?? '') === fOffice) && (!fWho || whoOf(i) === fWho) && (!fRepo || repoOf(i) === fRepo);
  $: counts = Object.fromEntries(KINDS.map((k) => [k.id, (fChannel ? [...scoped, ...unchanneled] : scoped).filter((i) => kindOf(i) === k.id && inFacets(i)).length])) as Record<Kind, number>;
  $: visible = sortInbox(ofKind.filter(inFacets), sortBy);
  /** Ordered by date, the list is split by day: a header where the stretch of time changes. */
  $: dayHead = ((n: number) => {
    const m = new Map<string, DayBucket>();
    if (sortBy === 'urgent') return m;
    let prev: DayBucket | null = null;
    for (const i of visible) { const b = dayBucket(arrivedAt(i), n); if (b !== prev) m.set(i.key, b); prev = b; }
    return m;
  })(nowMin);
  $: dayCount = ((n: number) => { const c = new Map<DayBucket, number>(); for (const i of visible) { const b = dayBucket(arrivedAt(i), n); c.set(b, (c.get(b) ?? 0) + 1); } return c; })(nowMin);
  $: lang = $dateLocale.startsWith('en') ? 'en' : $dateLocale.startsWith('nl') ? 'nl' : 'es';
  const ageTone = (t: number, n: number) => (n - t < 86_400_000 ? 'fresh' : n - t > 14 * 86_400_000 ? 'old' : '');
  $: selected = visible.find((i) => i.key === selectedKey) ?? (loading ? null : visible[0] ?? null);
  /** What hides part of the list, said in words on top of it. */
  $: hiding = [fOffice && (flowName(fOffice) || fOffice), fProject && (fProject === NO_PROJECT ? $t('inbox.handoff.no_project') : projectName(fProject)), fWho, fRepo, kind && $t(`inbox.kind.${kind}`), fChannel && channel(fChannel, $t).label, search.trim() && `«${search.trim()}»`,
    ...Object.values(filter)].filter(Boolean) as string[];
  function showAll() { kind = ''; fOffice = ''; fProject = ''; fWho = ''; fRepo = ''; fChannel = ''; search = ''; filter = { paso: '', perfil: '', especialidad: '' }; clearPicks(); }
  $: channelsPresent = [...new Set(src.outbox.map((o) => o.channel))].sort();
  $: seqFacets = facets(visible.filter((i) => i.kind === 'approve').map((i) => i.raw));
  $: pickedItems = visible.filter((i) => picked.has(i.key)).map((i) => i.raw as OutboxItem);
  $: summary = batchSummary(pickedItems);
  $: pickable = (i: InboxItem) => i.kind === 'approve' && i.raw.status === 'draft' && !settling.has(i.key);

  function pick(key: string) { reading = true; selectedKey = key; handing = false; handNote = ''; notice = ''; }
  /** Leave an item that was just settled. If the operator already moved to another one, they stay there. */
  function leave(key: string) { selectedKey = nextKey(visible.map((x) => x.key), key, selected?.key ?? '', new Set(settling.keys())); }

  // ── A decision in flight: the list moves on at once, and its row says what is happening until the server answers ──
  let settling = new Map<string, string>();
  /** What was written on a draft whose decision failed, by key. */
  let unsaved = new Map<string, Unsaved>();
  let failedDraft: { key: string; title: string; error: string } | null = null;
  function onDecision(e: CustomEvent<{ id: string; label: string }>) {
    const key = `approve:${e.detail.id}`;
    settling = new Map(settling).set(key, e.detail.label);
    unsaved.delete(key); unsaved = unsaved;
    if (failedDraft?.key === key) failedDraft = null;
    notice = '';
    picked.delete(key); picked = picked;
    leave(key);
    void scrollToSelected();
  }
  function endDecision(key: string) { settling.delete(key); settling = settling; }
  function onDecided(e: CustomEvent<{ id: string; notice: string; sent?: SentTo }>) {
    const key = `approve:${e.detail.id}`;
    leave(key);
    // Out of the list now; the load brings it back where it belongs.
    src = { ...src, outbox: src.outbox.filter((o) => o.id !== e.detail.id) };
    endDecision(key);
    notice = e.detail.notice;
    void load();
    if (e.detail.sent) void onSent(e.detail.sent);
  }
  async function onDecisionFailed(e: CustomEvent<{ id: string; title: string; unsaved: Unsaved }>) {
    const key = `approve:${e.detail.id}`;
    unsaved = new Map(unsaved).set(key, e.detail.unsaved);
    failedDraft = { key, title: e.detail.title, error: e.detail.unsaved.error };
    await load();
    endDecision(key);
  }
  /** Leaving the page could drop a decision the server has not taken yet. */
  function onLeavePage(e: BeforeUnloadEvent) { if (settling.size) { e.preventDefault(); e.returnValue = ''; } }
  async function scrollToSelected() { await tick(); document.querySelector('.bx-row.on')?.scrollIntoView({ block: 'nearest' }); }

  /** Pick or drop a draft for the batch; Shift extends from the last one picked. */
  function togglePick(i: InboxItem, range = false) {
    if (!pickable(i)) return;
    const next = new Set(picked);
    if (range && anchor) {
      const keys = visible.filter(pickable).map((x) => x.key);
      const [a, b] = [keys.indexOf(anchor), keys.indexOf(i.key)].sort((x, y) => x - y);
      if (a >= 0 && b >= 0) for (const k of keys.slice(a, b + 1)) next.add(k);
    } else if (next.has(i.key)) next.delete(i.key);
    else next.add(i.key);
    picked = next;
    anchor = i.key;
    batch = null;
  }
  function onRowClick(e: MouseEvent, i: InboxItem) {
    if ((e.metaKey || e.ctrlKey || e.shiftKey) && pickable(i)) { e.preventDefault(); togglePick(i, e.shiftKey); return; }
    pick(i.key);
  }
  const pickAll = () => { picked = new Set(visible.filter(pickable).map((i) => i.key)); batch = null; };
  const clearPicks = () => { picked = new Set(); batch = null; anchor = ''; };

  async function act(fn: () => Promise<void>, ok: string) {
    if (busy) return;
    const key = selected?.key ?? '';
    busy = true; error = ''; notice = '';
    try { await fn(); notice = ok; leave(key); } catch (e) { error = e instanceof Error ? e.message : String(e); } finally { await load(); busy = false; }
  }

  // ── Batch over the picked drafts, one by one as the single approve does, so the outbox's pacing is the same ──
  async function decide(action: 'approve' | 'reject') {
    const items = pickedItems.filter(x => action === 'reject' || !isRehearsal(x));
    const body = JSON.stringify(action === 'approve' ? {} : { note: batchNote.trim() });
    const result = await decideBatch(items, async it => {
      // The list says where each one goes: what the draft does not have saved yet is saved first.
      const c = it.preview?.choice;
      const start = startOf(it, flows, projects);
      const to = start.value;
      if (action === 'approve' && start.flowId) {
        const sent = await call(`/api/outbox/${it.id}/handoff`, { method: 'POST', body: JSON.stringify({ flow_id: start.flowId, note: '', project_id: it.project_id }) });
        if (!sent?.item?.status) throw Error($t('ux.unconfirmed'));
        return true;
      }
      if (action === 'approve' && it.status === 'draft' && c && to !== undefined && to !== c.value) await call(`/api/outbox/${it.id}`, { method: 'PUT', body: JSON.stringify({ payload: { ...it.payload, [c.field]: to } }) });
      const res = await call(`/api/outbox/${it.id}/${action}`, { method: 'POST', body });
      if (!res?.item?.status) throw Error($t('ux.unconfirmed'));
      return res.item.status !== 'failed';
    });
    clearPicks();
    picked = new Set(result.failed.map(it => `approve:${it.id}`));
    if (result.failed.length || result.unknown.length) {
      const names = [...result.failed, ...result.unknown].map(it => it.preview?.title || it.id);
      throw Error(`${$t('ux.done')}: ${result.completed} · ${$t('inbox.kind.failed')}: ${result.failed.length} · ${$t('ux.unconfirmed')}: ${result.unknown.length}. ${names.join(', ')}. ${$t('ux.check')}`);
    }
  }
  const approveBatch = () => act(() => decide('approve'), $t('inbox.notice.approved'));
  const rejectBatch = () => act(() => decide('reject'), $t('inbox.notice.rejected'));
  /** A test copy of every picked draft to the operator's inbox; the drafts keep waiting. */
  const testBatch = async () => {
    busy = true; error = '';
    try {
      const to = testTo.trim();
      try { localStorage.setItem('outbox.testTo', to); } catch { /* storage off */ }
      for (const it of pickedItems) await call(`/api/outbox/${it.id}/test-send`, { method: 'POST', body: JSON.stringify({ to }) });
      notice = $t(pickedItems.length === 1 ? 'inbox.notice.tests.one' : 'inbox.notice.tests.other', { n: pickedItems.length, to });
    } catch (e) { error = e instanceof Error ? e.message : String(e); } finally { busy = false; }
  };

  // ── Tasks and reminders ───────────────────────────────
  const handoffRequests = new Map<string, string>();
  function openHandoff() { handing = true; handNote = ''; handFlow = ''; handProject = selected ? projectOf(selected) : ''; }
  const handoffTask = () => {
    const i = selected;
    if (!i || i.kind !== 'task' || !handFlow || pendingUpdate) return;
    const flowId = handFlow;
    const office = flowName(flowId) || $t('inbox.handoff.the_office');
    const forProject = projectName(handProject);
    const task = i.raw;
    const where = forProject ? $t('inbox.handoff.where_project', { office, project: forProject }) : office;
    return act(async () => {
      // The letter to the office and the note left on the task, in the operator's language.
      const body = [
        $t('inbox.handoff.msg.intro'),
        ...(handNote.trim() ? ['', $t('inbox.handoff.msg.note', { note: handNote.trim() })] : []),
        ...(forProject ? ['', $t('inbox.handoff.msg.project', { project: forProject })] : []),
        '', `## ${task.title}`, '', task.description || $t('inbox.handoff.msg.no_description'),
        ...(task.due_date ? ['', $t('inbox.handoff.msg.due', { date: fmt(task.due_date) })] : []),
      ].join('\n');
      const letter = { subject: $t('inbox.handoff.msg.subject', { title: task.title }), body, ...(handProject ? { project_id: handProject } : {}) };
      const key = JSON.stringify([task.id, flowId, letter]);
      const requestId = handoffRequests.get(key) ?? crypto.randomUUID();
      handoffRequests.set(key, requestId);
      try {
        await call(`/api/agents/flows/${flowId}/handoff`, { method: 'POST', body: JSON.stringify({ ...letter, request_id: requestId }) });
      } catch (e) {
        throw Error(`${e instanceof Error ? e.message : String(e)} · ${$t('ux.check')}`);
      }
      handing = false;
      const left = handNote.trim() ? $t('inbox.handoff.task_note_with', { where, note: handNote.trim() }) : $t('inbox.handoff.task_note', { where });
      let marked = false;
      pendingUpdate = async () => {
        if (!marked) { await updateTaskStatus(task.id, 'in_progress'); marked = true; }
        const latest = (await fetchAllTasks()).find(t => t.id === task.id);
        if (!latest) throw Error($t('ux.sent'));
        const description = latest.description || '';
        if (!description.includes(left)) await updateTaskField(task.id, 'description', [description, left].filter(Boolean).join('\n\n'));
        handoffRequests.delete(key);
        pendingUpdate = null;
        void onSent({ id: task.id, office: where, flowId, title: task.title, ref: '' });
      };
      await pendingUpdate();
    }, '');
  };
  const taskDone = (i: InboxItem) => act(async () => { await updateTaskStatus(i.id, 'done'); }, $t('inbox.task.done'));
  const taskDrop = async (i: InboxItem) => {
    if (!(await confirmDialog({ title: $t('inbox.task.drop_title'), body: i.title, confirmLabel: $t('inbox.discard'), danger: true }))) return;
    await act(async () => { await deleteTask(i.id); }, $t('inbox.notice.discarded'));
  };
  const seen = (i: InboxItem) => act(async () => { await dismissReminder(i.id); }, $t('inbox.reminder.seen'));
  const snooze = (i: InboxItem) => act(async () => { await snoozeReminder(i.id, 30); }, $t('inbox.notice.snoozed'));

  function setKind(k: Kind | '') { notice = ''; kind = kind === k ? '' : k; if (kind && kind !== 'approve' && kind !== 'failed') { fChannel = ''; fRepo = ''; } if (k && view !== 'open' && k !== 'approve') view = 'open'; clearPicks(); }
  function setView(v: View) { notice = ''; view = v; if (v !== 'open') kind = ''; clearPicks(); if (v === 'sent') void loadTickets(); if (v === 'progress') void loadRuns(); }

  function onKey(e: KeyboardEvent) {
    if (open.busy()) return; // an open panel owns the keyboard
    const t = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable))) return;
    if (e.key === 'Escape' && matchMedia('(max-width: 900px)').matches && reading && !handing) { backToList(); return; }
    if (e.key === 'Escape' && picked.size) { clearPicks(); return; }
    if (e.key === 'j' || e.key === 'k') {
      const idx = visible.findIndex((x) => x.key === selected?.key);
      const n = visible[idx + (e.key === 'j' ? 1 : -1)];
      if (n) { pick(n.key); void scrollToSelected(); }
    } else if (e.key === 'x' && selected) togglePick(selected);
  }

  onMount(() => {
    const u = new URL(window.location.href);
    const k = u.searchParams.get('kind');
    if (k && KINDS.some((x) => x.id === k)) kind = k as Kind;
    fProject = u.searchParams.get('project') ?? '';
    fOffice = u.searchParams.get('office') ?? '';
    fChannel = u.searchParams.get('channel') ?? '';
    const item = u.searchParams.get('item');
    if (item) { wantKey = `${kind === 'task' ? 'task' : 'approve'}:${item}`; u.searchParams.delete('item'); history.replaceState(history.state, '', u.toString()); }
    const ticket = u.searchParams.get('ticket') ?? '';
    const asked = u.searchParams.get('view') === 'progress' ? 'progress' : u.searchParams.get('view') === 'resolved' || ticket ? 'resolved' : null;
    if (asked) { openTicket[asked] = ticket; view = asked; }
    mounted = true;
    for (const [v, action] of [['progress', 'devops.openTickets'], ['resolved', 'devops.resolvedTickets']] as const) {
      void engine(action, { limit: 1 }).then(() => { hasView = { ...hasView, [v]: true }; }, () => { if (view === v) view = 'open'; });
    }
    void load().then(restoreShipments);
    timer = setInterval(() => { if (!busy && !handing && !batch && !document.querySelector('.dd textarea, .dd form')) void load(); }, 30_000);
    ticketTimer = setInterval(() => { if (!document.hidden) void loadTickets(); }, 20_000);
    void import('../agents-flow/WorldSidePanels.svelte').then((m) => (Panels = m.default));
    void loadGraph();
    graphTimer = setInterval(() => { if (!document.hidden && (open.busy() || following)) void loadGraph(); }, 20_000);
  });
  onDestroy(() => { clearInterval(minuteTimer); clearInterval(timer); clearInterval(ticketTimer); clearInterval(graphTimer); clearTimeout(soon); });
</script>

<svelte:window on:keydown={onKey} on:beforeunload={onLeavePage} />

<div class="ol-page fill bx" class:reading={reading && !!selected}>
  <div class="ol-strip no-cta">
    <h1 class="ol-title">{$t('inbox.header.title')}</h1>
    {#if !ticketView}
    <div class="ol-kpis" role="tablist" aria-label={$t('inbox.filter.kind')}>
      {#each KINDS as k (k.id)}
        <button role="tab" aria-selected={kind === k.id} class="ol-kpi" class:on={kind === k.id} class:alert={k.id === 'failed' && counts[k.id] > 0} class:zero={!counts[k.id]}
          style="--c:{k.hue}" on:click={() => setKind(k.id)} disabled={view !== 'open' && k.id !== 'approve'}>
          <b>{loading || stale.includes(k.id) ? '—' : counts[k.id] ?? 0}</b><small>{$t(`inbox.kind.${k.id}`)}</small>
        </button>
      {/each}
    </div>
    {/if}
    <div class="ol-seg hist" role="radiogroup" aria-label={$t('inbox.filter.history')}>
      {#each views as v (v)}
        <button role="radio" aria-checked={view === v} class:on={view === v} on:click={() => setView(v)}>{$t(`inbox.view.${v}`)}</button>
      {/each}
    </div>
  </div>

  <button class="mobile-only ol-btn ghost" aria-expanded={filtersOpen} on:click={() => filtersOpen = !filtersOpen}>{$t('ux.filters')} · {$t(`inbox.view.${view}`)} ({hiding.length})</button>
  <div class="ol-tools" class:filtersOpen>
    <label class="ol-search"><span aria-hidden="true">⌕</span><input type="search" bind:value={search} placeholder={$t('inbox.search.placeholder')} aria-label={$t('inbox.search.label')} /></label>
    {#if projects.length}
      <select class="mini" class:set={fProject} bind:value={fProject} aria-label={$t('inbox.project')}>
        <option value="">{$t('inbox.filter.all_projects')}</option>
        {#each projects as p (p.id)}<option value={p.id}>{p.name}{ticketView ? '' : ` (${projectCounts.get(p.id) ?? 0})`}</option>{/each}
        {#if !ticketView}<option value={NO_PROJECT}>{$t('inbox.handoff.no_project')} ({projectCounts.get(NO_PROJECT) ?? 0})</option>{/if}
      </select>
    {/if}
    {#if !ticketView}
    {#if whos.length > 1 || fWho}
      <select class="mini" class:set={fWho} bind:value={fWho} aria-label={$t('inbox.filter.who')}>
        <option value="">{$t('inbox.filter.who_all')}</option>
        {#each whos as w (w.value)}<option value={w.value}>{w.value} ({w.n})</option>{/each}
      </select>
    {/if}
    {#if repos.length > 1 || fRepo}
      <select class="mini" class:set={fRepo} bind:value={fRepo} aria-label={$t('inbox.filter.repo')}>
        <option value="">{$t('inbox.filter.all_repos')}</option>
        {#each repos as r (r.value)}<option value={r.value}>{r.value} ({r.n})</option>{/each}
      </select>
    {/if}
    {#if channelsPresent.length > 1}
      <select class="mini" bind:value={fChannel} aria-label={$t('inbox.filter.channel')}>
        <option value="">{$t('inbox.filter.all_channels')}</option>
        {#each channelsPresent as c}<option value={c}>{channel(c, $t).label}</option>{/each}
      </select>
    {/if}
    {#if seqFacets.paso.length}
      <select class="mini" bind:value={filter.paso} aria-label={$t('inbox.filter.step')}><option value="">{$t('inbox.filter.step')}</option>{#each seqFacets.paso as v}<option value={v}>{v}</option>{/each}</select>
      <select class="mini" bind:value={filter.perfil} aria-label={$t('inbox.filter.profile')}><option value="">{$t('inbox.filter.profile')}</option>{#each seqFacets.perfil as v}<option value={v}>{v}</option>{/each}</select>
      <select class="mini" bind:value={filter.especialidad} aria-label={$t('inbox.filter.specialty')}><option value="">{$t('inbox.filter.specialty')}</option>{#each seqFacets.especialidad as v}<option value={v}>{v}</option>{/each}</select>
    {/if}
    {/if}
  </div>

  {#if stale.length}
    <div class="banner err" role="alert">
      {$t('ux.stale')} · {#each stale as k}
        {$t(`inbox.kind.${k}`)} ({last[k] ? new Date(last[k] ?? 0).toLocaleTimeString($dateLocale) : $t('ux.none')})
      {/each}
      <button class="ol-btn ghost" disabled={busy} on:click={() => load()}>{$t('ux.retry')}</button>
    </div>
  {/if}
  {#if pendingUpdate}
    <div class="banner err" role="status">{$t('ux.sent')}
      <button class="ol-btn ghost" disabled={busy} on:click={() => pendingUpdate && act(pendingUpdate, '')}>{$t('ux.resume')}</button>
    </div>
  {/if}
  {#if error}<p class="banner err" role="alert">{error}</p>{/if}
  {#if failedDraft}
    {@const f = failedDraft}
    <p class="banner err undone" role="alert"><span>{$t('inbox.undone', { title: f.title, error: f.error })}</span>
      <button class="ol-btn ghost sm" on:click={() => { failedDraft = null; showItem('open', f.key); }}>{$t('inbox.undone.see')}</button></p>
  {/if}

  {#if tracked.length && !ticketView}
    <section class="track" aria-label={$t('inbox.track.label')}>
      <button type="button" class="track-h" aria-expanded={!trackFolded} on:click={foldTrack}>
        <span class="caret" aria-hidden="true">›</span><b>{$t('inbox.track.label')}</b><span class="n">{tracked.length}</span>
        {#if stuckCount}<span class="tn-stuck">{$t('inbox.track.stuck_n', { n: stuckCount })}</span>{/if}
      </button>
      {#if !trackFolded}
        <ul class="track-l" class:tall={!!expanded} bind:this={shipmentList}>
          {#each tracked as { item, follow } (item.id)}
            {@const issue = issueOf(item.ref)}
            {@const shown = expanded === item.id}
            {@const tk = follow?.track}
            {@const from = src.outbox.find((o) => o.id === item.id)}
            <li class="trk" class:shown data-id={item.id}>
              <div class="trk-r">
                <button type="button" class="trk-t" aria-expanded={shown} on:click={() => toggleShipment(item.id)} title={item.title}>
                  <span class="caret" aria-hidden="true">›</span>
                  <span class="bar b-{tk?.tone ?? 'closed'}" aria-hidden="true">{#each STEPS as _, n}<i class:f={!!tk && (n <= tk.step || tk.tone === 'done')}></i>{/each}</span>
                  <span class="txt"><Title title={item.title} /></span>
                </button>
                <span class="trk-w">{#if from}<WhereTags where={{ ...whereOfDraft(from, projects, flows), office: null }} {open} hue={projectHue(projects, from.project_id)} />{/if}</span>
                <span class="trk-s tn-{tk?.tone ?? 'closed'}">
                  {#if tk}<b>{tk.now}</b>{#if tk.parts}<small>{tk.parts}</small>{/if}{#if tk.since}<small>{ago(tk.since, $t)}</small>{/if}
                  {:else}<b>{item.office ? $t('inbox.sent.to', { office: item.office }) : ''}</b><small>{ago(item.at, $t)}</small>{/if}
                </span>
                <span class="trk-i">{#if issue}<a href={issue.url} target="_blank" rel="noreferrer">{issue.label}</a>{/if}</span>
                <span class="trk-a">
                  {#if follow?.onAnswer}<button class="answer" on:click={follow.onAnswer}>{$t('inbox.kind.answer')}</button>
                  {:else if follow?.holder && follow.onAgent}<button class="holder" class:working={follow.holder.running} on:click={follow.onAgent} title={follow.step || $t('inbox.open.agent')}>{follow.holder.name}</button>{/if}
                </span>
                <button class="sent-x" aria-label="{$t('inbox.close')} · {item.title}" on:click={() => dismissShipment(item.id)}>×</button>
              </div>
              {#if shown}
                <div class="trk-d">
                  {#if follow}<TrackSteps {...follow} compact />{/if}
                  {#if item.ref || item.flowId}
                    <div class="trk-b">
                      {#if item.ref}<button class="lnk" on:click={() => showSent(item.id)}>{$t('inbox.sent.see_sent')}</button>{/if}
                      {#if item.flowId}<button class="lnk" on:click={() => open.office(item.flowId)}>{$t('inbox.open.office')}</button>{/if}
                    </div>
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}

  {#if ticketView}
    {#key ticketView}
      <Tickets mode={ticketView} {search} project={fProject === NO_PROJECT ? '' : fProject} {projects} agents={agentSlugs} ask={engine} follow={followTicket} {pulse} bind:selected={openTicket[ticketView]} />
    {/key}
  {:else}
  <div class="layout">
    <section class="list" aria-label={$t('inbox.header.title')}>
      {#if !loading && (visible.length || hiding.length)}
        <div class="lhead" class:hiding={hiding.length > 0}>
          <span class="lhead-n" title={hiding.join(' · ')}>{#each hiding.length ? rich($t('inbox.hiding', { total: base.length }), { n: visible.length }) : rich($t('inbox.list.count'), { n: visible.length }) as p}{#if p.b}<b>{p.s}</b>{:else}{p.s}{/if}{/each} {hiding.join(' · ')}</span>
          {#if hiding.length}<button class="lnk" on:click={showAll}>{$t('inbox.show_all')}</button>{/if}
          <div class="sort" role="radiogroup" aria-label={$t('inbox.sort.label')}>
            {#each INBOX_SORTS as s (s)}
              <button type="button" role="radio" aria-checked={sortBy === s} class:on={sortBy === s} title={$t(`inbox.sort.${s}`)} on:click={() => setSort(s)}>
                <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  {#if s === 'new'}<path d="M7 20V4m-4 4 4-4 4 4M14 6h7M14 11h5M14 16h3" />{:else if s === 'old'}<path d="M7 4v16m-4-4 4 4 4-4M14 6h3M14 11h5M14 16h7" />{:else}<path d="M12 3 2.5 20h19L12 3zM12 10v4M12 17.5v.01" />{/if}
                </svg><span>{$t(`inbox.sort.${s}`)}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}
      {#if picked.size && !stale.includes('approve')}
        <div class="bulk" role="toolbar" aria-label={$t('inbox.bulk.label')}>
          <span class="bulk-n">{#each rich($t(picked.size === 1 ? 'inbox.bulk.picked.one' : 'inbox.bulk.picked.other'), { n: picked.size }) as p}{#if p.b}<b>{p.s}</b>{:else}{p.s}{/if}{/each}</span>
          <button class="lnk" on:click={pickAll}>{$t('inbox.bulk.all')}</button>
          <button class="lnk" on:click={clearPicks}>{$t('inbox.bulk.none')} <kbd>Esc</kbd></button>
          <span class="spacer"></span>
          <button class="ol-btn ghost sm" disabled={busy || !testTo.includes('@')} on:click={testBatch} title={testTo ? $t('inbox.bulk.test_title', { to: testTo }) : $t('inbox.bulk.test_missing')}>{$t('inbox.bulk.test')}</button>
          <button class="ol-btn danger sm" on:click={() => { batch = 'reject'; batchNote = ''; }}>{$t('inbox.reject')}</button>
          {#if summary.sendable}<button class="ol-btn go sm" on:click={() => (batch = 'approve')}>{$t('inbox.bulk.approve_n', { n: summary.sendable })}</button>{/if}
        </div>
        {#if batch === 'approve'}
          <div class="choice" role="group" aria-label={$t('inbox.batch.label')}>
            <p>{#each rich($t(!summary.recipients ? 'inbox.batch.approve' : summary.recipients === 1 ? 'inbox.batch.approve_to.one' : 'inbox.batch.approve_to.other'), { n: summary.sendable, r: summary.recipients }) as p}{#if p.b}<b>{p.s}</b>{:else}{p.s}{/if}{/each}</p>
            {#if summary.test}<p class="banner info">{$t(summary.test === 1 ? 'inbox.batch.test.one' : 'inbox.batch.test.other', { n: summary.test, to: summary.testTo.join(', ') })}</p>{/if}
            {#if summary.rehearsal}<p class="banner info">{$t(summary.rehearsal === 1 ? 'inbox.batch.rehearsal.one' : 'inbox.batch.rehearsal.other', { n: summary.rehearsal })}</p>{/if}
            {#if summary.recipients && summary.real}<p class="banner err"><b>{$t(summary.real === 1 ? 'inbox.batch.real.one' : 'inbox.batch.real.other', { n: summary.real })}</b> {$t('inbox.batch.real_go')}</p>{/if}
            <div class="row-end"><button class="ol-btn ghost sm" on:click={() => (batch = null)}>{$t('inbox.back')}</button><button class="ol-btn go sm" disabled={busy} on:click={approveBatch}>{busy ? $t('inbox.approving') : $t('inbox.confirm')}</button></div>
          </div>
        {:else if batch === 'reject'}
          <form class="choice" on:submit|preventDefault={rejectBatch}>
            <label for="bx-note">{$t('inbox.batch.reject_why')}</label>
            <!-- svelte-ignore a11y-autofocus -->
            <input id="bx-note" bind:value={batchNote} required autofocus />
            <div class="row-end"><button type="button" class="ol-btn ghost sm" on:click={() => (batch = null)}>{$t('inbox.back')}</button><button class="ol-btn danger sm" disabled={busy || !batchNote.trim()}>{$t('inbox.bulk.reject_n', { n: picked.size })}</button></div>
          </form>
        {/if}
      {/if}

      {#if loading}
        <div class="pad"><Skeleton variant="rows" rows={7} /></div>
      {:else if visible.length === 0}
        <p class="ol-empty">{stale.length ? $t('ux.stale') : base.length ? $t('inbox.empty.filtered') : view === 'open' ? $t('inbox.empty.open') : $t('inbox.empty.settled')}</p>
      {/if}
      <ul class="rows">
        {#each visible as i (i.key)}
          {@const r = rows.get(i.key)}
          {@const day = dayHead.get(i.key)}
          {@const t0 = arrivedAt(i)}
          {#if day}<li class="bx-day" aria-hidden="true"><span>{$t(`inbox.day.${day}`)}</span><b>{dayCount.get(day) ?? 0}</b></li>{/if}
          {#if r}
            <li class="bx-row" class:on={selected?.key === i.key} class:picked={picked.has(i.key)} class:urgent={i.urgent} class:settling={settling.has(i.key)} class:ask={r.k === 'answer'} class:fresh={nowMin - t0 < 86_400_000} class:old={nowMin - t0 > 14 * 86_400_000} style="--oc:{r.hue};--kc:{HUE[r.k]}">
              {#if pickable(i)}
                <button class="mk" aria-pressed={picked.has(i.key)} aria-label={picked.has(i.key) ? $t('inbox.pick.remove') : $t('inbox.pick.add')}
                  title={$t('inbox.pick.title')} on:click={(e) => togglePick(i, e.shiftKey)}>
                  <span class="ini">{r.mark}</span>
                  <svg class="tick" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                </button>
              {:else}
                <span class="mk static" aria-hidden="true"><span class="ini">{r.mark}</span></span>
              {/if}
              <div class="cell">
              <button class="body" on:click={(e) => onRowClick(e, i)}>
                <b class="t" title={r.title}>{#if i.kind === 'approve' && isRehearsal(i.raw)}<span class="ensayo">{$t('inbox.rehearsal')}</span>{/if}<Title title={r.title} /></b>
              </button>
                <div class="sub">
                {#if r.where}<WhereTags where={r.where} {open} hue={r.k === 'task' || r.k === 'answer' ? projectHue(projects, r.where.project?.id) : r.hue} />{/if}
                <small class="meta">
                  {#if settling.has(i.key)}<span class="tag wip">{settling.get(i.key)}</span>{/if}
                  {#if r.k === 'failed'}<span class="kind">{$t('inbox.kind.failed')}</span>{/if}
                  {#if r.k === 'answer'}
                    {#if i.raw.status === 'owed'}<span class="tag owed" title={r.line}>{$t('inbox.row.answer.owed_short')}</span>
                    {:else}<span class="tag" title={r.line}>{Array.isArray(i.raw.options) && i.raw.options.length ? $t('inbox.row.answer.options_short', { n: i.raw.options.length }) : $t('inbox.row.answer.free_short')}</span>{/if}
                  {:else}
                    {#if r.k === 'task' && (i.raw.priority === 'urgent' || i.raw.priority === 'high')}<span class="tag prio prio-{i.raw.priority}">{$t(`inbox.priority.${i.raw.priority}`)}</span>{/if}
                    {#if r.line}<span class="line {r.tone ? `tn-${r.tone}` : ''}" class:late={r.k === 'task' && i.urgent} title={r.line}>{r.line}</span>{/if}
                  {/if}
                  {#if r.k === 'approve' || r.k === 'failed' || r.k === 'answer'}{#if r.agentId}<button class="who go" title={$t('inbox.row.asks', { who: r.who })} aria-label={$t('inbox.row.asks', { who: r.who })} on:click={() => open.agent(r.agentId)}>{r.who}</button>{:else}<span class="who" title={$t('inbox.row.asks', { who: r.who })}>{r.who}</span>{/if}{/if}
                  {#each r.meta as m}<span>{m}</span>{/each}
                  {#if r.lock}<span class="lock" title={$t('inbox.confidential')} aria-label={$t('inbox.confidential')}><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg></span>{/if}
                </small>
                </div>
              </div>
              <time class="age age--{ageTone(t0, nowMin)}" datetime={new Date(t0).toISOString()} title={fmt(new Date(t0).toISOString())}>{shortAge(t0, nowMin, lang)}</time>
            </li>
          {/if}
        {/each}
      </ul>
    </section>

    <section class="detail" aria-label={$t('inbox.detail.label')} bind:this={detailEl}>
      <button class="mobile-only ol-btn ghost" on:click={backToList}>← {$t('inbox.header.title')}</button>
      {#if notice}<p class="banner ok note" aria-live="polite">✓ {notice}</p>{/if}
      {#if selected}
        {@const i = selected}
        {@const r = i.raw}
        {#if stale.includes(kindOf(i))}
          <p class="banner err">{$t('ux.stale')} · {i.title}</p>
        {:else if i.kind === 'approve'}
          {#key i.key}
            {#if r.status === 'sent' && issueOf(r.sent_ref) && !shipments.some(s => s.id === r.id)}
              <button class="ol-btn ghost sm pin" on:click={() => pinShipment(shipmentOf(r))}>＋ {$t('inbox.track.label')}</button>
            {/if}
            <DraftDetail item={r} {projects} {flows} {open} follow={r.status === 'sent' ? followOf({ title: r.preview?.title ?? '', ref: r.sent_ref ?? '', at: r.sent_at ?? '' }) : null} agentName={agentNames[r.agent_id] ?? ''} hue={projectHue(projects, r.project_id)}
              working={settling.get(i.key) ?? ''} unsaved={unsaved.get(i.key) ?? null}
              on:start={onDecision} on:done={onDecided} on:fail={onDecisionFailed} on:changed={() => void load()} />
          {/key}
        {:else}
          {@const row = rows.get(i.key)}
          {#if i.kind !== 'answer'}
          <div class="ohead" style="--oc:{HUE[kindOf(i)]}">
            <div class="ol-mhead">
              <span class="ol-mark lg" aria-hidden="true">{row?.mark}</span>
              <div class="ol-ttl">
                <p class="ol-eyebrow">{$t(`inbox.kind.${kindOf(i)}`)}{#each row?.meta ?? [] as m}{' · '}{m}{/each}</p>
                <h2 class="otitle"><Title title={i.title} /></h2>
              </div>
            </div>
            {#if row?.where}<div class="owhere"><WhereTags where={row.where} {open} hue={projectHue(projects, row.where.project?.id)} /></div>{/if}
            <p class="ointent"><b>{i.kind === 'task' ? $t('inbox.detail.task') : $t('inbox.row.reminder.who')}</b> {row?.line}</p>
            {#if i.kind === 'task'}
              {#if handing}
                <SendTo {projects} allowNone bind:project={handProject} targets={officeTargets(flows, projects, handProject)} bind:target={handFlow} bind:note={handNote} {busy} locale={$locale} onSend={handoffTask} onCancel={() => (handing = false)} />
              {:else}
                <div class="acts">
                  <button class="ol-btn danger sm" disabled={busy} on:click={() => taskDrop(i)}>{$t('inbox.discard')}</button>
                  <button class="ol-btn ghost sm" disabled={!!pendingUpdate || busy} on:click={openHandoff}>{$t('inbox.handoff.title')}</button>
                  <span class="spacer"></span>
                  <button class="ol-btn go" disabled={busy} on:click={() => taskDone(i)}>{$t('inbox.task.done')}</button>
                </div>
              {/if}
            {:else if i.kind === 'reminder'}
              <div class="acts">
                <span class="spacer"></span>
                <button class="ol-btn ghost sm" disabled={busy} on:click={() => snooze(i)}>{$t('inbox.reminder.snooze')}</button>
                <button class="ol-btn go" disabled={busy} on:click={() => seen(i)}>{$t('inbox.reminder.seen')}</button>
              </div>
            {/if}
          </div>
          {/if}
          <div class="obody">
            {#if i.kind === 'answer'}
              <OfficeQuestions questions={[r]} open={src.questions} solo {agentNames} onChanged={(id) => { leave(`answer:${id}`); void load(); }} />
            {:else if i.kind === 'task'}
              <pre>{r.description || $t('inbox.task.no_description')}</pre>
            {:else if r.body}
              <pre>{r.body}</pre>
            {/if}
          </div>
        {/if}
      {:else if !loading}
        <div class="ol-empty"><p>{stale.length ? $t('ux.stale') : view === 'open' ? $t('inbox.detail.empty_open') : $t('inbox.detail.empty_pick')}</p></div>
      {/if}
    </section>
  </div>
  {/if}
  {#if Panels}<svelte:component this={Panels} showPortrait bind:this={panels} {graph} on:refresh={() => { void loadGraph(); void load(); }} />{/if}
</div>

<style>
  .bx { --ctl: 28px; --bar: 30px; height:100%; padding: 0; gap: 6px; font-size: 12px; position: relative; }
  .bx h1 { margin: 0; }
  .bx .ol-kpis { display: flex; }
  .bx .ol-kpi { flex-direction: row; align-items: center; gap: 6px; height: var(--ctl); padding: 0 9px; border-radius: 7px; }
  .bx .ol-strip { display: flex; gap: 12px; } .bx .ol-kpis { gap: 6px; } .bx .ol-title { margin: 0; font-size: 21px; font-weight: 800; letter-spacing: -.035em; }
  .bx .ol-kpi b { font: 800 17px/1 var(--font-display); letter-spacing: -.03em; text-shadow: none; } .bx .ol-kpi small { font-size: 11.5px; font-weight: 600; } .bx .ol-kpi.zero b { font-weight: 500; opacity: .6; }
  .bx .ol-kpi.zero:not(.on) { --c: #94A3B8 !important; background: var(--surface-1); }
  .bx .ol-kpi:disabled { opacity: .35; cursor: default; transform: none; box-shadow: none; }
  .bx .ol-tools { gap: 6px; }
  .ol-seg { flex-wrap: wrap; }
  .bx :global(.ol-seg) { padding: 2px; border-radius: 7px; } .bx :global(.ol-seg button) { height: 22px; padding: 0 9px; border-radius: 5px; font: 600 11.5px var(--font-display); }
  .bx :global(.ol-mark.lg) { width: 28px; height: 28px; border-radius: 7px; font-size: 10.5px; }
  .bx .ol-search { width: min(220px, 100%); height: var(--ctl); padding: 0 8px; gap: 6px; border-radius: 7px; } .bx .ol-search > span { font-size: 15px; } .bx .ol-search input { font-size: 12px; }
  .mini { height: var(--ctl); min-height: 0; padding-block: 0; border-radius: 7px; border: 1px solid var(--border-h); background: var(--surface-1); color: var(--text-1); font: inherit; font-size: 11.5px; }
  .hist { margin-left: auto; }
  .bx .hist { flex-wrap: nowrap; }
  .hist button { --c: #94A3B8; }

  .layout { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(340px, 42%) minmax(0, 1fr); gap: 6px; }
  section { min-height: 0; overflow: auto; border-radius: 9px; border: 1px solid var(--border); background: var(--surface-1); }
  .list { display: flex; flex-direction: column; container-type: inline-size; }
  .pad { padding: 10px; }

  /* rows: full-bleed lines split by hairlines, a kind-colored edge, the mark doubles as the batch picker */
  .rows { list-style: none; margin: 0; padding: 0; }
  .bx-row {
    position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: 9px; padding: 5px 10px 5px 12px;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent); transition: background .12s;
  }
  .bx-row::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--kc); opacity: .35; transition: opacity .12s; }
  .bx-row:hover { background: color-mix(in srgb, var(--oc) 6%, transparent); }
  .bx-row:hover::before { opacity: .7; }
  .bx-row.on { background: linear-gradient(90deg, color-mix(in srgb, var(--oc) 16%, transparent), color-mix(in srgb, var(--oc) 4%, transparent)); }
  .bx-row.on::before { opacity: 1; box-shadow: 0 0 10px var(--kc); }
  .bx-row.settling .t, .bx-row.settling .mk { opacity: .55; }
  .tag.wip { color: #22D3EE; }
  .undone { display: flex; align-items: center; gap: 10px; }
  .undone span { flex: 1; }
  .bx-row.picked { background: color-mix(in srgb, #34D399 9%, transparent); }
  .bx-row.urgent .who { color: #fda4af; }

  .mk {
    position: relative; flex: none; display: grid; place-items: center; width: 22px; height: 22px; margin-top: 5px; border-radius: 6px; padding: 0; cursor: pointer;
    font: 800 9.5px var(--font-display); color: color-mix(in srgb, var(--oc) 60%, white); background: color-mix(in srgb, var(--oc) 20%, var(--surface-2));
    border: 1px solid color-mix(in srgb, var(--oc) 40%, transparent); transition: background .12s, border-color .12s, transform .12s;
  }
  /* Who asks for an answer is round; a request to approve, square. */
  .bx-row.ask .mk { border-radius: 50%; }
  .mk.static { cursor: default; }
  .mk .tick { position: absolute; opacity: 0; transform: scale(.6); transition: opacity .12s, transform .12s; }
  .mk:not(.static):hover { border-color: #34D399; }
  .mk:not(.static):hover .ini { opacity: .25; }
  .mk:not(.static):hover .tick { opacity: .7; transform: scale(1); color: #34D399; }
  .bx-row.picked .mk { background: linear-gradient(180deg, #4ADE80, #14B8A6); border-color: #4ADE80; color: #04140C; }
  .bx-row.picked .mk .ini { opacity: 0; }
  .bx-row.picked .mk .tick { opacity: 1; transform: scale(1); color: #04140C; }
  .cell { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  /* Two lines a row, always: the title, and what it is for and who asks. Both cut with an ellipsis. */
  .sub { display: flex; align-items: center; gap: 10px; min-width: 0; height: 17px; overflow: hidden; } .sub > :global(.wh) { flex: none; flex-wrap: nowrap; max-width: 75%; } .sub .meta { flex: 0 1 auto; }
  /* The whole row picks the item; the names under it sit above that and open their own panel. */
  .body::after { content: ''; position: absolute; inset: 0; }
  .mk { z-index: 1; }
  .meta > :not(.line) { flex: none; max-width: 170px; overflow: hidden; text-overflow: ellipsis; }
  .meta > .who { flex: 0 1 auto; min-width: 0; max-width: none; }
  .meta .go { position: relative; z-index: 1; padding: 0; border: 0; background: none; font: inherit; color: inherit; cursor: pointer; }
  .meta .go:hover, .lk:hover { color: var(--text-1); text-decoration: underline; text-underline-offset: 3px; }
  .lk { padding: 0; border: 0; background: none; font: inherit; letter-spacing: inherit; text-transform: inherit; color: inherit; cursor: pointer; }
  .meta .go:focus-visible, .lk:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; border-radius: 3px; }
  .body { min-width: 0; display: flex; flex-direction: column; gap: 2px; padding: 0; border: 0; background: none; color: var(--text-1); text-align: left; font: inherit; cursor: pointer; }
  .t { font: 500 13px/18px var(--font-body); color: color-mix(in srgb, var(--text-1) 88%, transparent); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* Today's reads first; what has been there for weeks steps back. */
  .bx-row.fresh .t { font-weight: 700; color: var(--text-1); }
  .bx-row.old .t { color: color-mix(in srgb, var(--text-1) 72%, transparent); }
  .bx-row.on .t { color: #fff; }

  /* ---- the list's own head: how many, and the order */
  .lhead {
    position: sticky; top: 0; z-index: 3; flex: none; box-sizing: border-box; display: flex; align-items: center; gap: 10px; height: var(--bar); padding: 0 4px 0 12px;
    background: color-mix(in srgb, var(--surface-1) 92%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid var(--border);
  }
  .lhead.hiding { background: color-mix(in srgb, #FBBF24 9%, var(--surface-1)); border-bottom-color: color-mix(in srgb, #FBBF24 30%, var(--border)); }
  .lhead .lnk { flex: none; font-weight: 600; }
  .lhead-n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 11.5px var(--font-body, 'Manrope'), sans-serif; color: var(--text-3); }
  .lhead-n :global(b) { font: 700 12px var(--font-body); color: var(--text-1); font-variant-numeric: tabular-nums; }
  .sort { flex: none; margin-left: auto; display: inline-flex; gap: 1px; padding: 2px; border-radius: 8px; background: color-mix(in srgb, var(--surface-1) 60%, #000); border: 1px solid var(--border); }
  .sort button {
    display: inline-flex; align-items: center; gap: 5px; height: 18px; padding: 0 7px; border: 0; border-radius: 5px; cursor: pointer;
    font: 600 12px var(--font-body, 'Manrope'), sans-serif; color: var(--text-2); background: transparent; transition: background .15s, color .15s;
  }
  .sort button:hover { color: var(--text-1); background: var(--surface-2); }
  .sort button.on { color: #67e8f9; background: color-mix(in srgb, #22D3EE 16%, var(--surface-2)); box-shadow: inset 0 0 0 1px color-mix(in srgb, #22D3EE 40%, transparent); }
  .sort button:focus-visible { outline: 2px solid #22D3EE; outline-offset: 1px; }

  /* A phone: the mark already carries who asks, its words give their room to the names. */
  @container (max-width: 420px) { .sub > :global(.wh) { max-width: 100%; gap: 0 8px; } .sub > :global(.wh ~ .meta .who) { display: none; } }
  /* Narrow list: the order keeps its icons (each names itself on hover and to a screen reader). */
  @container (max-width: 640px) { .sort button span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } }

  /* ---- day headers, when ordered by date */
  .bx-day {
    position: sticky; top: var(--bar); z-index: 2; display: flex; align-items: center; gap: 7px; padding: 6px 12px 4px;
    background: linear-gradient(var(--surface-1) 70%, color-mix(in srgb, var(--surface-1) 0%, transparent));
  }
  .bx-day span { font: 800 13px/16px var(--font-display); letter-spacing: -.015em; color: var(--text-1); }
  .bx-day::after { content: ''; flex: 1; height: 1px; background: var(--border-h); }
  .bx-day b { font: 500 11px var(--font-mono, monospace); color: var(--text-3); font-variant-numeric: tabular-nums; }

  /* ---- age, its own column on the right: bright while fresh, faded once old */
  .age { align-self: start; font: 500 10.5px/17px var(--font-mono, monospace); color: var(--text-2); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .age--fresh { font-size: 12px; font-weight: 600; color: #67e8f9; }
  .age--old { color: var(--text-3); opacity: .75; }

  /* ---- what the row waits for, as a small tag instead of a sentence */
  .meta .tag {
    flex: none; padding: 0 5px; border-radius: 4px; font: 700 10px/13px var(--font-body, 'Manrope'), sans-serif;
    color: color-mix(in srgb, var(--kc) 70%, white); background: color-mix(in srgb, var(--kc) 13%, transparent); border: 1px solid color-mix(in srgb, var(--kc) 30%, transparent);
  }
  .meta .tag.prio-urgent { color: #fecdd3; background: color-mix(in srgb, #F43F5E 20%, transparent); border-color: color-mix(in srgb, #F43F5E 55%, transparent); }
  .meta .tag.prio-high { color: #fed7aa; background: color-mix(in srgb, #FB923C 16%, transparent); border-color: color-mix(in srgb, #FB923C 45%, transparent); }
  .meta .line.late { color: #fda4af; }
  .meta .tag.owed { color: #fed7aa; background: color-mix(in srgb, #FB923C 20%, transparent); border-color: color-mix(in srgb, #FB923C 55%, transparent); text-transform: uppercase; letter-spacing: .06em; font-size: 9.5px; }
  .owhere { margin: 0; }
  .line { flex: 0 1 auto; min-width: 90px; color: color-mix(in srgb, var(--oc) 55%, var(--text-2)); overflow: hidden; text-overflow: ellipsis; }
  .meta { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 11px; color: var(--text-3); white-space: nowrap; overflow: hidden; }
  .meta .who, .meta .go.who { font: italic 400 14px/16px var(--font-serif); letter-spacing: .01em; color: color-mix(in srgb, var(--text-1) 70%, var(--text-2)); }
  .meta .kind { padding: 0 6px; border-radius: 5px; font-size: 9.5px; font-weight: 800; letter-spacing: .05em; text-transform: uppercase; color: color-mix(in srgb, var(--kc) 75%, white); background: color-mix(in srgb, var(--kc) 16%, transparent); }
  .lock { display: inline-grid; color: #FBBF24; }
  .ensayo { display: inline-block; margin-right: 5px; padding: 0 6px; border-radius: 999px; border: 1px solid #a78bfa; color: #c4b5fd; font-size: 10px; font-weight: 700; vertical-align: 1px; }

  select.mini.set { border-color: #22D3EE; color: #67e8f9; }
  .hiding b { color: #fcd34d; }

  .bulk {
    position: sticky; top: var(--bar); z-index: 3; display: flex; align-items: center; gap: 8px; padding: 3px 6px 3px 14px;
    background: linear-gradient(90deg, color-mix(in srgb, #34D399 16%, var(--surface-1)), var(--surface-1)); border-bottom: 1px solid color-mix(in srgb, #34D399 35%, var(--border));
    animation: bx-in .15s ease-out;
  }
  .bulk-n { font-size: 12.5px; color: var(--text-1); } .bulk-n b { color: #6ee7b7; font-size: 14px; }
  .lnk { border: 0; background: none; padding: 0; color: #93c5fd; font: inherit; font-size: 12px; cursor: pointer; }
  .lnk:hover { text-decoration: underline; }
  @keyframes bx-in { from { opacity: 0; transform: translateY(-4px); } }

  .tn-live { color: #67e8f9; } .tn-wait { color: #fcd34d; } .tn-stuck { color: #fda4af; } .tn-done { color: #6ee7b7; } .tn-closed { color: var(--text-3); }
  /* What was sent, one line per request, in columns: where it is, its issue, who has it or the answer it waits for. */
  .track { flex: none; overflow: hidden; }
  .caret { flex: none; width: 10px; font-size: 16px; line-height: 1; color: var(--text-3); transition: transform .12s; }
  [aria-expanded=true] > .caret { transform: rotate(90deg); }
  .track-h { display: flex; align-items: center; gap: 8px; width: 100%; height: 24px; padding: 0 12px; border: 0; background: var(--surface-2); color: var(--text-1); font: inherit; font-size: 11.5px; text-align: left; cursor: pointer; }
  .track-h b { font: 800 13px var(--font-display); letter-spacing: -.015em; } .track-h .tn-stuck { font-weight: 700; }
  .track-h .n { font: 500 11px var(--font-mono); color: var(--text-3); font-variant-numeric: tabular-nums; }
  .track-l { list-style: none; margin: 0; padding: 0; max-height: 108px; overflow: auto; overscroll-behavior: contain; }
  .track-l.tall { max-height: 36vh; }
  .trk { border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent); }
  .trk.shown { background: color-mix(in srgb, var(--surface-2) 55%, transparent); }
  .trk-r { display: grid; grid-template-columns: minmax(0, 1fr) 180px 260px 84px 150px 20px; align-items: center; gap: 12px; min-height: 26px; padding: 0 6px 0 12px; font-size: 11.5px; }
  .trk-r:hover { background: color-mix(in srgb, var(--surface-2) 70%, transparent); }
  .trk-t { display: flex; align-items: center; gap: 8px; min-width: 0; height: 100%; padding: 0; border: 0; background: none; color: var(--text-1); font: inherit; text-align: left; cursor: pointer; }
  .txt, .trk-s, .trk-i, .holder { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { --c: #22D3EE; flex: none; display: grid; grid-template-columns: repeat(6, 9px); gap: 2px; }
  .bar i { height: 5px; border-radius: 2px; background: var(--border-h); } .bar i.f { background: var(--c); }
  .b-wait { --c: #FBBF24; } .b-stuck { --c: #F43F5E; } .b-done { --c: #34D399; } .b-closed { --c: #94A3B8; }
  .trk-s b { font: 700 12px var(--font-display); } .trk-s small { margin-left: 8px; font: 500 10.5px var(--font-mono); color: var(--text-3); }
  .trk-i { font: 600 11.5px var(--font-mono); }
  .trk-i a { color: #93c5fd; text-decoration: none; } .trk-i a:hover { text-decoration: underline; }
  .trk-a { display: flex; justify-content: flex-end; min-width: 0; }
  .answer, .holder { max-width: 100%; height: 20px; padding: 0 8px; border-radius: 5px; font: 700 11px var(--font-body); cursor: pointer; }
  .answer { color: #1a1306; background: #FBBF24; border: 1px solid #FBBF24; } .answer:hover { filter: brightness(1.1); }
  .holder { color: var(--text-2); background: none; border: 1px solid var(--border-h); } .holder:hover { color: var(--text-1); }
  .holder { font: italic 400 14px/16px var(--font-serif); }
  .holder.working { color: #6ee7b7; border-color: #34d39999; }
  .trk-d { display: grid; gap: 8px; padding: 4px 12px 10px 30px; }
  .trk-b { display: flex; gap: 16px; }
  .pin { margin: 10px 12px 0; }
  .sent-x { width: 20px; height: 20px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--text-3); font-size: 16px; line-height: 1; cursor: pointer; } .sent-x:hover { background: var(--surface-2); color: var(--text-1); }

  .detail { position: relative; }
  .note { margin: 10px 14px 0; }
  .ohead { position: sticky; top: 0; z-index: 2; padding: 8px 12px; display: flex; flex-direction: column; gap: 6px;
    background: radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--oc) 13%, transparent), transparent 60%), color-mix(in srgb, var(--surface-1) 96%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--oc) 22%, var(--border)); }
  .ohead .ol-mark { --oc: inherit; }
  .otitle { margin: 1px 0 0; font: 750 17px/22px var(--font-display); letter-spacing: -.02em; color: var(--text-1); }
  .ointent { margin: 0; padding: 6px 10px; border-radius: 8px; font-size: 12.5px; color: var(--text-1);
    background: color-mix(in srgb, var(--oc) 9%, var(--surface-2)); border: 1px solid color-mix(in srgb, var(--oc) 30%, var(--border)); }
  .ointent b { margin-right: 6px; font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: color-mix(in srgb, var(--oc) 70%, white); }
  .obody { padding: 8px 12px 12px; }
  /* A question: the offices' own card (OfficeQuestionCard) at its own size, without a second frame inside the pane. */
  .obody :global(.bq-card) { gap: 10px; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; }
  .obody :global(.bq-from) { font: italic 400 18px/22px var(--font-serif); }
  .obody :global(.bq-project) { font: 700 11.5px var(--font-display); }
  .obody :global(.bq-time) { font: 500 11px var(--font-mono); }
  .obody :global(.bq-question) { font: 700 17px/23px var(--font-display); letter-spacing: -.02em; text-wrap: pretty; max-width: 76ch; }
  .obody :global(.bq-ask) { font: 500 13px/19px var(--font-body); max-width: 88ch; }
  .obody :global(.bq-option-idx) { width: 16px; background: none; font: 800 17px/1 var(--font-display); }
  .obody :global(.bq-option), .obody :global(.bq-ask-ai) { min-height: 28px; padding: 5px 8px; border-radius: 7px; font-size: 12.5px; font-weight: 500; }
  .obody pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 12.5px/1.55 var(--font-body, inherit); color: var(--text-1); }

  .acts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .spacer { flex: 1; }
  .ol-btn.sm, .ol-btn.go { height: 26px; padding: 0 10px; border-radius: 7px; font-size: 11.5px; }
  .ol-btn.go { color: #04140C; background: linear-gradient(180deg, #4ADE80, #14B8A6); border-color: #4ADE80; box-shadow: 0 8px 20px -12px #22C55E; }
  kbd { font: 700 9px var(--font-mono); opacity: .7; border: 1px solid currentColor; border-radius: 4px; padding: 0 3px; }
  .banner { margin: 0; border-radius: 10px; padding: 7px 11px; font-size: 12.5px; line-height: 1.45; }
  .banner.err { background: color-mix(in srgb, #F43F5E 12%, transparent); border: 1px solid color-mix(in srgb, #F43F5E 55%, transparent); color: #fda4af; }
  .banner.info { background: color-mix(in srgb, #38BDF8 12%, transparent); border: 1px solid color-mix(in srgb, #38BDF8 45%, transparent); color: var(--text-1); }
  .banner.ok { background: color-mix(in srgb, #34D399 12%, transparent); border: 1px solid color-mix(in srgb, #34D399 45%, transparent); color: var(--text-1); }
  .choice { display: flex; flex-direction: column; gap: 8px; margin: 8px 12px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-2); }
  .choice p { margin: 0; font-size: 12.5px; }
  .choice label { font-size: 12.5px; font-weight: 700; color: var(--text-1); }
  .choice input { height: 32px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--border-h); background: var(--surface-1); color: var(--text-1); font: inherit; font-size: 13px; }
  .row-end { display: flex; gap: 6px; justify-content: flex-end; }
  .track button:focus-visible, .track a:focus-visible { outline: 2px solid var(--gold); outline-offset: -2px; }
  .mk:focus-visible, .body:focus-visible, .lnk:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }

  @media (max-width: 1400px) { .bx .ol-tools { gap: 8px; } .bx .ol-search { width: 165px; } .mini { max-width: 130px; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } }
  @media (max-width: 1100px) { .bx .ol-strip { flex-wrap: wrap; } }
  @media (max-width: 900px) {
    .bx { gap:6px; }
    .bx .ol-kpi { flex-direction: column; align-items: flex-start; gap: 0; height: auto; padding: 5px 8px; }
    .bx .ol-kpi small { font-size: 10px; }
    .bx .ol-search { width: 100%; }
    .layout { grid-template-columns: 1fr; }
    .list { max-height: 50vh; }
    .trk-r { grid-template-columns: minmax(0, 1fr) auto 24px; height: auto; gap: 2px 10px; padding: 6px 8px 6px 12px; }
    .trk-t { grid-column: 1 / 3; grid-row: 1; min-height: 26px; } .sent-x { grid-column: 3; grid-row: 1; }
    .trk-s { grid-column: 1; grid-row: 2; padding-left: 18px; } .trk-a { grid-column: 2 / 4; grid-row: 2; } .trk-i { grid-column: 1; grid-row: 3; padding-left: 18px; } .trk-w { grid-column: 1 / 4; grid-row: 4; padding-left: 18px; }
  }
  @media (prefers-reduced-motion: reduce) { .bx-row, .mk, .mk .tick, .bulk { transition: none; animation: none; } }
  .mobile-only { display: none; }
  @media (max-width: 900px) {
    .mobile-only { display: inline-flex; min-height: 40px; }
    .bx .ol-tools:not(.filtersOpen), .bx:not(.reading) .detail, .bx.reading .list,
    .bx.reading .track, .bx.reading .ol-strip, .bx.reading > .mobile-only, .bx.reading .ol-tools { display: none; }
    .bx .ol-kpis { grid-template-columns: repeat(auto-fit,minmax(95px,1fr)); width: 100%; }
    .bx .ol-kpi { min-height: 46px; align-items: center; }
    .bx .ol-kpi small { font-size: 12px; white-space: normal; overflow: visible; }
    .bx .ol-strip { flex-direction: column; align-items: stretch; gap: 6px; }
    .bx .list { max-height: none; }
    .bx .mini { max-width: 100%; min-height: 40px; }
    .bx .hist { margin: 0; overflow-x: auto; }
    .bx .detail { min-width: 0; overflow-wrap: anywhere; }
  }
  .layout { grid-template-rows:minmax(0,1fr); }
  .bx .ol-tools { flex:none; max-height:25%; overflow:auto; }
  @media (max-width:900px), (max-height:560px) {
    .bx .track-l, .bx .track-l.tall { max-height:14dvh; }
    .bx .ol-strip { flex:none; max-height:24%; overflow:auto; }
    .bx .ol-kpis { display:flex; overflow-x:auto; }
    .bx .ol-kpi { flex:1 0 85px; }
    .bx .mobile-only { flex:none; }
    .bx .ol-tools.filtersOpen ~ .track { display:none; }
  }
</style>
