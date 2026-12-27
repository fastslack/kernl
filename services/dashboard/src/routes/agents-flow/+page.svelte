<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { confirm as confirmDialog } from '$shared/feedback';
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import { get } from 'svelte/store';
  import { agentFlowEvents, type AgentFlowEvent } from '$lib/stores.js';
  import { loadOfficeGraph } from '$lib/office/load-graph';
  import { runAgent } from '$lib/api.js';
  import { rpcOrCall } from '$lib/ws.js';
  import MessageStream from './MessageStream.svelte';
  import type AgentWorld3D from './AgentWorld3D.svelte';
  import { loadScrollMode } from './office3d/trackpad.js';
  import { LOOK, saveLook, type Look } from './office3d/look.js';
  import TimeMachine from './TimeMachine.svelte';
  import LearningLibrary from './LearningLibrary.svelte';
  import EngineRoom from './EngineRoom.svelte';
  import Constellation from './Constellation.svelte';
  import LearningOverview from './LearningOverview.svelte';
  import WorldSidePanels from './WorldSidePanels.svelte';
  import OfficeDirectory from '$lib/components/office/OfficeDirectory.svelte';
  import OfficeRail from '$lib/components/office/OfficeRail.svelte';
  import CommandBar from '$lib/components/office/CommandBar.svelte';
  import OfficePanel from '$lib/components/office/OfficePanel.svelte';
  import OfficeWizard from '$lib/components/office/OfficeWizard.svelte';
  import MeetingModal, { type MeetingStart } from '$lib/components/office/MeetingModal.svelte';
  import ActivityPanel, { type ActivityTab, type HumanMeetingState, type WaitingCard } from '$lib/components/office/ActivityPanel.svelte';
  import { buildModeratorGoal, resolveAgentMeeting, type AgentMeetingResolution } from '$lib/office/meeting-model.js';
  import type { MeetingInput, MgmtInput } from '$lib/office/activity-model.js';
  import Toast from '$lib/components/ui/Toast.svelte';
  import { t, locale } from '$lib/i18n/index.js';
  import { buildRailModel, latestRunStatus } from '$lib/office/rail-model.js';
  import { shortcutFor } from '$lib/office/shortcuts.js';
  import { fetchOfficeTemplates, fetchLicenseFeatures, moveAgentToOffice, runAgentWithGoal, setOfficePaused, type OfficeReport, type OfficeTemplatesResponse } from '$lib/office/office-api.js';
  import { environmentLicensed, officeRepoPath } from '$lib/office/team-model.js';
  import { errorMessage } from '$lib/office/office-errors.js';
  import { fetchPanel, fetchPanelOffices } from '$lib/panels/client.js';
  import { pipelineView } from '$lib/panels/views.js';
  import { anchorMap } from '$lib/panels/anchors.js';
  import { goalBadge } from '$lib/goal-parts.js';

  // ── Types ──────────────────────────────────────
  interface AgentData {
    id: string; name: string; description: string;
    system_prompt: string; goal_template: string;
    provider: string; model: string;
    max_iterations: number; timeout_ms: number; active: number;
    max_tokens: number; max_errors: number;
    allowed_tools: string; denied_tools: string;
    show_on_dashboard: number;
    builtin_handler: string;
    variables: string; // JSON key-value pairs
    flow_id: string;
    role?: string;
    rank_id?: string;
  }
  interface ChainData {
    id: string; source_agent_id: string; target_agent_id: string;
    label: string; condition: string; pass_result: number;
    delay_ms: number; active: number;
  }
  interface TriggerData { id: string; agent_id: string; event_name: string; cooldown_ms: number; }
  interface ScheduleData { id: string; agent_id: string; interval_ms: number; cron_expression?: string; active?: number; next_run_at: string; }
  interface RunData {
    id: string; agent_id: string; trigger_type: string;
    status: string; steps_count: number; tokens_used: number; created_at: string; goal?: string;
  }
  interface StatsData { total_runs: number; completed: number; failed: number; success_rate: number; }
  interface FlowData {
    id: string; name: string; description: string;
    color: string; active: number;
    created_at: string; updated_at: string;
    kind?: string | null; repo_isolation?: string; home_repo_path?: string;
    paused?: number;
  }
  interface RankData {
    id: string; name: string; level: number;
    insignia: string; color: string; description: string;
    active: number;
  }
  interface GraphData {
    agents: AgentData[]; chains: ChainData[];
    triggers: TriggerData[]; schedules: ScheduleData[];
    recentRuns: RunData[];
    stats: Record<string, StatsData>;
    flows: FlowData[];
    ranks: RankData[];
    /** Agents busy on work that is not a run of theirs (a DevOps ticket's checks on the host); absent on older kernels. */
    busy?: Array<{ agent_id: string; tag: string; title: string }>;
  }
  // ── Constants ──────────────────────────────────
  const PALETTE = [
    { color: '#6366f1', glow: 'rgba(99,102,241,0.15)' },
    { color: '#8b5cf6', glow: 'rgba(139,92,246,0.15)' },
    { color: '#ec4899', glow: 'rgba(236,72,153,0.15)' },
    { color: '#06b6d4', glow: 'rgba(6,182,212,0.15)' },
    { color: '#10b981', glow: 'rgba(16,185,129,0.15)' },
    { color: '#f59e0b', glow: 'rgba(245,158,11,0.15)' },
    { color: '#ef4444', glow: 'rgba(239,68,68,0.15)' },
    { color: '#3b82f6', glow: 'rgba(59,130,246,0.15)' },
    { color: '#14b8a6', glow: 'rgba(20,184,166,0.15)' },
    { color: '#f97316', glow: 'rgba(249,115,22,0.15)' },
  ];

  // ── State ──────────────────────────────────────
  let graphData: GraphData | null = null;
  // First-fetch lifecycle for the 3D boot loader: it must keep the loader up
  // until the graph data has actually arrived (or definitively failed), instead
  // of revealing an empty office on a blind timer.
  let dataLoaded = false;   // first fetchGraph() has resolved (success or empty)
  let dataError = false;    // first fetchGraph() returned null / threw
  let selectedAgentId: string | null = null;
  let agentColors: Record<string, { color: string; glow: string }> = {};
  let pollTimer: ReturnType<typeof setInterval>;
  let hostTimer: ReturnType<typeof setInterval>;
  let hostCurrent: { repo: string; iid: string } | null = null;  // issue the host engine is resolving
  let hostDeploying = false;  // a deploy is in flight on the host → animate the Deployer
  // Oficinas and 3D are two tabs of the top bar over this one page:
  // /agents-flow?view=offices and /agents-flow. The URL is the source of truth,
  // so the tab bar, the back button and a shared link all agree, and switching
  // never remounts the 3D world.
  $: directoryView = $page.url.searchParams.get('view') === 'offices';
  // ?tm=<a person's name or ref> opens the time machine on them.
  let tmOpen = false;
  // The experience library (books, weeks, lineage): ?library opens it, ?library=<lesson id> on that lesson.
  let libOpen = false;
  let libLesson = '';
  let libFromUrl: string | null = null;
  // Relate's engine room: ?engine opens it.
  let engOpen = false;
  let engFromUrl = false;
  // The constellation of lessons: ?sky opens it.
  let skyOpen = false;
  let skyFromUrl = false;
  // Everything the agents learned, on one screen: ?learning opens it.
  let learnOpen = false;
  let learnFromUrl = false;
  let tmSubject = '';
  /** An agent's time machine (opened from its drawer, or ?tm-agent=<id or name>). */
  let tmAgent = '';
  /** Re-mounts the panel when it is opened on someone else. */
  let tmKey = 0;
  let tmFromUrl = '';
  $: { const q = $page.url.searchParams.get('tm'); if (q && q !== tmFromUrl) { tmFromUrl = q; tmSubject = q; tmAgent = ''; tmOpen = true; } }
  let tmAgentFromUrl = '';
  $: { if ($page.url.searchParams.has('engine') && !engFromUrl) { engFromUrl = true; engOpen = true; } }
  $: { if ($page.url.searchParams.has('sky') && !skyFromUrl) { skyFromUrl = true; skyOpen = true; } }
  $: { if ($page.url.searchParams.has('learning') && !learnFromUrl) { learnFromUrl = true; learnOpen = true; } }
  $: { const q = $page.url.searchParams.get('library'); if (q !== null && q !== libFromUrl) { libFromUrl = q; libLesson = q; libOpen = true; } }
  $: { const q = $page.url.searchParams.get('tm-agent'); if (q && q !== tmAgentFromUrl) { tmAgentFromUrl = q; tmAgent = q; tmSubject = ''; tmOpen = true; } }
  async function showWorld(): Promise<void> {
    if (!directoryView) return;
    const u = new URL($page.url);
    u.searchParams.delete('view');
    await goto(u.pathname + u.search, { keepFocus: true, noScroll: true });
  }
  let streamOpen = false;
  let streamAutoScroll = true;
  let streamHeight = 280;

  // ── Stream features ──────────────────────
  let streamSearch = '';
  let streamTypeFilter = 'all';
  let streamAgentFilter = 'all';
  let persistedEvents: any[] = [];
  let persistedTotal = 0;
  let showPersisted = false;
  let persistedLoading = false;

  // Flow selector
  let selectedFlowId: string | null = null;
  // ?embed=1&follow=<agent>: the header's agent window — only the world, its camera on that agent.
  $: embed = $page.url.searchParams.get('embed') === '1';
  $: follow = embed ? $page.url.searchParams.get('follow') ?? '' : '';
  let flows: FlowData[] = [];
  /** View-menu entries the 3D world's plugins offer (refreshed when the scene is ready and after each one runs). */
  let worldViewItems: Array<{ id: string; label: string; run(): void; section: string; group?: string }> = [];
  /** Headline numbers the extension buildings publish (the header bar shows them). */
  let worldStats: import('$shared/world-plugin.js').WorldStats[] = [];
  // The directory view unmounts the world: its plugins' numbers (and their camera) are gone with it.
  $: if (directoryView) worldStats = [];
  let ranks: RankData[] = [];

  // Derived
  $: agents = graphData?.agents ?? [];
  $: chains = graphData?.chains ?? [];
  $: triggers = graphData?.triggers ?? [];
  $: schedules = graphData?.schedules ?? [];
  $: runs = graphData?.recentRuns ?? [];
  // Their run ended but the work goes on for them (tests, a preview, end-to-end checks): counted as working, or an
  // office in full swing read "0 working".
  $: busyAgents = graphData?.busy ?? [];
  $: stats = graphData?.stats ?? {};
  $: todayRuns = runs.filter(r => (r.created_at || '').startsWith(new Date().toISOString().slice(0, 10))).length;
  $: runningAgents = new Set(runs.filter(r => r.status === 'running').map(r => r.agent_id));

  // ── Live flow events (real-time WS) ────────────
  $: flowEvents = $agentFlowEvents;

  // ── Stream filtering & metrics ───────────────
  // Only the Message Stream bar reads these: while it's hidden (View menu) they
  // aren't computed at all, so a busy event feed costs nothing but the 3D's
  // own needs (liveRunningAgents below stays — the world animates from it).
  $: streamAgentNames = !streamVisible ? [] : (() => {
    const names = new Set<string>();
    for (const e of flowEvents) {
      const n = String(e.data.agent_name ?? e.data.source_agent_name ?? '');
      if (n) names.add(n);
    }
    return Array.from(names).sort();
  })();

  $: filteredFlowEvents = !streamVisible ? [] : (() => {
    let evts = flowEvents;
    if (streamTypeFilter !== 'all') {
      evts = evts.filter(e => {
        const t = e.event.split(':').pop() ?? '';
        if (streamTypeFilter === 'step') return t === 'step';
        if (streamTypeFilter === 'run') return t === 'run_started' || t === 'run_completed';
        if (streamTypeFilter === 'chain') return t === 'chain_triggered';
        if (streamTypeFilter === 'error') return t === 'run_completed' && e.data.status !== 'completed';
        if (streamTypeFilter === 'rate_limit') return String(e.data.type) === 'rate_limit_wait';
        return true;
      });
    }
    if (streamAgentFilter !== 'all') {
      evts = evts.filter(e => {
        const n = String(e.data.agent_name ?? e.data.source_agent_name ?? '');
        return n === streamAgentFilter;
      });
    }
    if (streamSearch) {
      const q = streamSearch.toLowerCase();
      evts = evts.filter(e => eventDetail(e).toLowerCase().includes(q) || eventAgentName(e).toLowerCase().includes(q) || e.event.toLowerCase().includes(q));
    }
    return evts;
  })();

  $: streamTokenTotal = !streamVisible ? 0 : flowEvents.reduce((sum, e) => sum + (Number(e.data.tokens_used) || 0), 0);

  $: streamRunDurations = !streamVisible ? {} : (() => {
    const starts: Record<string, string> = {};
    const durations: Record<string, number> = {};
    for (const e of flowEvents) {
      const rid = String(e.data.run_id ?? '');
      if (!rid) continue;
      if (e.event.includes('run_started')) starts[rid] = e.ts;
      if (e.event.includes('run_completed') && starts[rid]) {
        durations[rid] = new Date(e.ts).getTime() - new Date(starts[rid]).getTime();
      }
    }
    return durations;
  })();

  async function loadPersistedEvents() {
    persistedLoading = true;
    try {
      const d = await rpcOrCall('agents.eventLog.list', { limit: 500 }, async () => {
        const r = await fetch('/api/agents/event-log?limit=500');
        return r.json();
      });
      persistedEvents = d.events ?? [];
      persistedTotal = d.total ?? 0;
    } catch { /* ignore */ }
    persistedLoading = false;
  }

  async function clearPersistedEvents() {
    if (!(await confirmDialog({ title: 'Clear all saved event logs?', body: 'The saved history of agent events is erased for good. Live events are not affected.', confirmLabel: 'Clear logs', danger: true }))) return;
    try { await rpcOrCall('agents.eventLog.clear', {}, async () => { await fetch('/api/agents/event-log', { method: 'DELETE' }); }); } catch { /* ignore */ }
    persistedEvents = [];
    persistedTotal = 0;
  }

  // Agents with currently running runs (based on real-time events).
  // A run cut short by a kernel restart never sends run_completed: the startup
  // sweep only marks it failed in the DB, and this tab keeps its events across
  // the reconnect. So a run the poll already sees finished counts as completed,
  // or its agent would show as working until the page is reloaded.
  // The poll lists every open run (the latest 50 plus all still running), so a run this tab saw start before the poll
  // was asked for, that the poll no longer lists as open, is over too: on a busy instance the finished run is out of the
  // latest 50 by then, and its agent showed as working, on an issue long closed, until the page was reloaded.
  $: openRuns = new Set(runs.filter(r => r.status === 'running' || r.status === 'pending').map(r => r.id));
  $: liveRunningAgents = (() => {
    const started = new Set<string>();
    const completedRuns = new Set<string>(
      runs.filter(r => r.status !== 'running' && r.status !== 'pending').map(r => r.id),
    );
    for (const e of flowEvents) {
      if (e.event === 'agent:flow:run_completed') completedRuns.add(String(e.data.run_id));
    }
    for (const e of flowEvents) {
      const id = String(e.data.run_id);
      if (e.event !== 'agent:flow:run_started' || completedRuns.has(id)) continue;
      if (polledRunStarts.has(id) && !openRuns.has(id)) continue;
      started.add(String(e.data.agent_id));
    }
    return started;
  })();
  // The Resolver "runs" while the host engine is resolving an issue (even when it isn't
  // a LifeKernl agent_run) → so the 3D world animates it as the one fixing the code.
  $: hostResolverId = hostCurrent ? (agents.find(a => a.name === 'Resolver')?.id ?? null) : null;
  // The Deployer "runs" while a deploy is in flight on the host (approve-fix/batch), even
  // when it isn't a LifeKernl agent_run → so the 3D world animates it when you deploy.
  $: hostDeployerId = hostDeploying ? (agents.find(a => a.name === 'Deployer')?.id ?? null) : null;
  // What each working agent is on, for the WORKING list: the goal of its open
  // run, from the live run_started when this tab saw it, else from the poll.
  $: workingOn = (() => {
    const out = new Map<string, { tag: string; title: string }>();
    for (const e of flowEvents) {
      const aid = String(e.data.agent_id ?? '');
      if (e.event !== 'agent:flow:run_started' || !aid || out.has(aid) || !liveRunningAgents.has(aid)) continue;
      const goal = String(e.data.goal ?? '').trim();
      if (goal) out.set(aid, goalBadge(goal));
    }
    for (const r of runs) {
      if (r.status === 'running' && r.goal && !out.has(r.agent_id)) out.set(r.agent_id, goalBadge(r.goal));
    }
    for (const b of busyAgents) {
      if (!out.has(b.agent_id) && (b.tag || b.title)) out.set(b.agent_id, { tag: b.tag, title: b.title });
    }
    return out;
  })();
  $: effectiveRunning = new Set([...runningAgents, ...liveRunningAgents, ...busyAgents.map(b => b.agent_id),
      ...(hostResolverId ? [hostResolverId] : []), ...(hostDeployerId ? [hostDeployerId] : [])]);

  // ── Fetch ──────────────────────────────────────
  // The runs this tab had seen start when the last poll that answered was asked for (see openRuns).
  let polledRunStarts = new Set<string>();
  const lifetime = new AbortController();
  async function fetchGraph() {
    const seen = new Set(get(agentFlowEvents).filter(e => e.event === 'agent:flow:run_started').map(e => String(e.data.run_id)));
    const data = await loadOfficeGraph<GraphData>(selectedFlowId, lifetime.signal);
    if (data) polledRunStarts = seen;
    return data;
  }

  function assignColors(ag: AgentData[]) {
    const c: typeof agentColors = {};
    ag.forEach((a, i) => { c[a.id] = PALETTE[i % PALETTE.length]; });
    agentColors = c;
  }

  // ── Office shell ────────────────────────────────────────────────
  const RAIL_KEY = 'kernl.offices.railCollapsed';
  type ToastState = { message: string; kind: 'success' | 'error' | 'info'; actionLabel: string; leadId: string };
  const NO_TOAST: ToastState = { message: '', kind: 'success', actionLabel: '', leadId: '' };

  let worldClass: typeof AgentWorld3D | null = null;
  let worldImport: Promise<void> | null = null;
  let worldFailed = false;

  function loadWorld() {
    worldFailed = false;
    return worldImport ??= import('./AgentWorld3D.svelte')
      .then(m => { worldClass = m.default; })
      .catch(() => { worldImport = null; worldFailed = true; });
  }

  $: if (!directoryView && !worldClass && !worldFailed) void loadWorld();

  let world: AgentWorld3D | null = null;
  let scrollMode = loadScrollMode();
  /** The world is painted once, when it loads, so another look needs a fresh page. */
  function changeLook(look: Look): void {
    saveLook(look);
    const url = new URL(window.location.href);
    url.searchParams.delete('look');
    if (url.href === window.location.href) window.location.reload(); else window.location.replace(url);
  }
  /** The world's agent and chief panels while the directory (no 3D) is shown. */
  let sidePanels: WorldSidePanels | null = null;
  let rail: OfficeRail | null = null;
  let wizardOpen = false;
  let panelOfficeId: string | null = null;
  let inboxCount = 0;
  let templatesResponse: OfficeTemplatesResponse | null = null;
  let templatesError = false;
  let envAvailable: boolean | null = null;
  /** Office whose camera flight could not run yet (scene not built); retried on `sceneready`. */
  let pendingFocusOfficeId: string | null = null;
  let deepLinksApplied = false;
  let toast: ToastState = NO_TOAST;
  let railCollapsed = readRailCollapsed();
  // Message Stream bar at the bottom: hidden until turned on from the View menu (remembered per browser).
  const STREAM_KEY = 'kernl.offices.streamVisible';
  let streamVisible = (() => { try { return localStorage.getItem(STREAM_KEY) === '1'; } catch { return false; } })();
  function toggleStreamVisible() {
    streamVisible = !streamVisible;
    try { localStorage.setItem(STREAM_KEY, streamVisible ? '1' : '0'); } catch { /* private mode */ }
  }

  // ── Meetings and activity ─────────────────────────────────────
  type AgentMeetingRequest = Extract<MeetingStart, { moderator: 'agent' }>;
  /**
   * `resolution` latches the terminal "not_opened" outcome: `$agentFlowEvents` is newest-first and
   * capped, so once the moderator's `run_completed` scrolls out of the window `resolveAgentMeeting`
   * would otherwise fall back to "waiting" and the card would revert forever. Retry/dismiss clear
   * the whole entry, which resets the latch.
   */
  type PendingAgentMeeting = { request: AgentMeetingRequest; moderatorName: string; runId: string; firedAt: number; resolution: AgentMeetingResolution | null };
  let meetingOpen = false;
  let meetingBusy = false;
  let meetingError = '';
  let activityOpen = false;
  let activityTab: ActivityTab = 'meetings';
  let meetings: MeetingInput[] = [];
  let mgmtEntries: MgmtInput[] = [];
  let humanMeeting: HumanMeetingState = { active: false, topic: '', attendees: 0 };
  /** The "Un agente" meeting being waited on: its moderator run and when it was fired. */
  let agentMeeting: PendingAgentMeeting | null = null;

  $: agentMeetingResolution = agentMeeting
    ? agentMeeting.resolution ??
      resolveAgentMeeting($agentFlowEvents, {
        moderatorId: agentMeeting.request.moderatorId,
        attendeeIds: agentMeeting.request.attendeeIds,
        runId: agentMeeting.runId,
        firedAt: agentMeeting.firedAt,
      })
    : null;
  $: latchAgentMeetingResolution(agentMeeting, agentMeetingResolution);
  $: handleAgentMeeting(agentMeetingResolution);
  $: waitingCard = waitingCardFor(agentMeeting, agentMeetingResolution);

  /** Freezes a "not_opened" resolution onto the pending entry so it stops being recomputed (see the type comment above). */
  function latchAgentMeetingResolution(pending: PendingAgentMeeting | null, resolution: AgentMeetingResolution | null) {
    if (!pending || pending.resolution || !resolution || resolution.state !== 'not_opened') return;
    agentMeeting = { ...pending, resolution };
  }

  function handleAgentMeeting(resolution: AgentMeetingResolution | null) {
    if (!resolution || resolution.state !== 'opened') return;
    agentMeeting = null;
    // The live transcript is a right-hand panel too; either drawer would cover it.
    activityOpen = false;
    panelOfficeId = null;
    void enterWorld(() => world?.openLiveMeeting(resolution.meetingId));
  }

  function waitingCardFor(pending: PendingAgentMeeting | null, resolution: AgentMeetingResolution | null): WaitingCard | null {
    if (!pending || !resolution) return null;
    if (resolution.state === 'not_opened') {
      return {
        state: 'not_opened',
        moderatorName: pending.moderatorName,
        status: resolution.result.status,
        result: resolution.result.preview,
        error: resolution.result.error,
      };
    }
    return { state: 'waiting', moderatorName: pending.moderatorName };
  }

  function openMeetingModal() {
    meetingError = '';
    meetingOpen = true;
  }

  function openActivity(tab: ActivityTab) {
    world?.closeRightPanels();
    activityTab = tab;
    activityOpen = true;
    panelOfficeId = null;
  }

  function toggleActivity() {
    if (activityOpen) activityOpen = false;
    else openActivity(activityTab);
  }

  async function fireAgentMeeting(request: AgentMeetingRequest) {
    const goal = buildModeratorGoal({
      attendeeIds: request.attendeeIds,
      topic: request.topic,
      context: request.context,
      points: request.points,
      rounds: request.rounds,
      urgency: request.urgency,
    });
    const firedAt = Date.now();
    const { runId } = await runAgentWithGoal(request.moderatorId, goal);
    const moderatorName = agents.find((a) => a.id === request.moderatorId)?.name ?? '';
    agentMeeting = { request, moderatorName, runId, firedAt, resolution: null };
  }

  async function onMeetingStart(e: CustomEvent<MeetingStart>) {
    const start = e.detail;
    if (start.moderator === 'me') {
      meetingOpen = false;
      // The human meeting's own chat panel is a right-hand surface too; either drawer would cover it.
      activityOpen = false;
      panelOfficeId = null;
      await enterWorld();
      const started = world?.startHumanMeeting({
        topic: start.topic,
        description: start.context,
        topics: start.points,
        attendeeIds: start.attendeeIds,
      });
      if (started === false) {
        world?.openHumanMeeting();
        toast = { ...NO_TOAST, kind: 'info', message: $t('meeting.shell.human_busy') };
      }
      return;
    }
    meetingBusy = true;
    meetingError = '';
    try {
      await fireAgentMeeting(start);
      meetingOpen = false;
      openActivity('meetings');
    } catch (err) {
      meetingError = $t('meeting.shell.start_failed', { error: errorMessage(err) });
    } finally {
      meetingBusy = false;
    }
  }

  async function retryAgentMeeting() {
    if (!agentMeeting) return;
    const request = agentMeeting.request;
    agentMeeting = null;
    try {
      await fireAgentMeeting(request);
    } catch (err) {
      toast = { ...NO_TOAST, kind: 'error', message: $t('meeting.shell.start_failed', { error: errorMessage(err) }) };
    }
  }

  function readRailCollapsed(): boolean {
    try {
      const saved = localStorage.getItem(RAIL_KEY);
      if (saved !== null) return saved === '1';
      return typeof window !== 'undefined' && window.innerWidth < 1100;
    } catch {
      return false;
    }
  }

  function toggleRail() {
    railCollapsed = !railCollapsed;
    try { localStorage.setItem(RAIL_KEY, railCollapsed ? '1' : '0'); } catch { /* private mode */ }
  }

  $: activeFlows = flows.filter((f) => f.active === 1);

  // ── Destroyed offices stay standing in the 3D world until the crew blows them up ──
  // The kernel already deleted them; only the world sees these ghosts, so the
  // rail, the directory and the panel move on at once. Dropped on 'demolished'.
  let ghosts: Array<{ flow: FlowData; agentIds: Set<string> }> = [];
  $: worldFlows = ghosts.length
    ? [...flows, ...ghosts.filter((g) => !flows.some((f) => f.id === g.flow.id && f.active === 1)).map((g) => g.flow)]
    : flows;
  $: worldAgents = ghosts.length
    ? agents.map((a) => {
        const g = ghosts.find((x) => x.agentIds.has(a.id));
        return g ? { ...a, flow_id: g.flow.id } : a;
      })
    : agents;
  $: railModel = buildRailModel({
    agents,
    flows,
    ranks,
    runningIds: effectiveRunning,
    lastRunStatus: latestRunStatus(graphData?.recentRuns ?? []),
  });
  $: panelOffice = panelOfficeId ? (activeFlows.find((f) => f.id === panelOfficeId) ?? null) : null;
  $: panelAgents = panelOfficeId ? (railModel.offices.find((o) => o.id === panelOfficeId)?.agents ?? []) : [];
  $: inactiveAgentIds = agents.filter((a) => a.active !== 1).map((a) => a.id);
  $: panelMoveTargets = railModel.offices
    .filter((o) => o.id !== panelOfficeId)
    .map((o) => ({ id: o.id, name: o.name, color: o.color }));
  // Every agent the backend unassigns on delete — the panel's team list hides the top agent.
  $: panelDeleteCount = panelOfficeId ? agents.filter((a) => a.flow_id === panelOfficeId).length : 0;
  $: panelRepoPath = repoPathFor(panelOffice, agents);
  // A failed template load is retried when the wizard opens (it shows its loading state meanwhile).
  // Only on the opening transition, so a load that fails again doesn't retry in a loop.
  let wizardWasOpen = false;
  $: if (wizardOpen !== wizardWasOpen) {
    wizardWasOpen = wizardOpen;
    if (wizardOpen && templatesError) loadTemplates();
  }

  async function refresh() {
    if (!graphData) dataLoaded = false;
    dataError = false;
    const fresh = await fetchGraph();
    if (lifetime.signal.aborted) return;
    if (fresh) {
      const initial = !graphData;
      graphData = fresh;
      flows = fresh.flows ?? flows;
      ranks = fresh.ranks ?? ranks;
      assignColors(fresh.agents);
      applyDeepLinksOnce();
      if (initial) void loadPanelAnchors();
    }
    dataError = !graphData;
    dataLoaded = true;
  }

  // One-click office on/off from a directory card.
  let powerBusy: string | null = null;
  async function setOfficePower(flowId: string, paused: boolean) {
    if (powerBusy) return;
    powerBusy = flowId;
    try {
      await setOfficePaused(flowId, paused);
      await refresh();
    } catch (err) {
      toast = { ...NO_TOAST, kind: 'error', message: $t('office.power.failed', { error: errorMessage(err) }) };
    } finally {
      powerBusy = null;
    }
  }

  function openPanel(flowId: string) {
    world?.closeRightPanels();
    sidePanels?.close();
    panelOfficeId = flowId;
    activityOpen = false;
    world?.selectAgent(null);
    pendingFocusOfficeId = world?.focusOfficeById(flowId) ? null : flowId;
    // The license answers once; a failed read (kernel restarting) is retried on the next open.
    if (envAvailable === null) void loadLicense();
  }

  async function enterWorld(action?: () => void) {
    await Promise.all([showWorld(), loadWorld()]);
    await tick();
    if (world && !directoryView) action?.();
  }

  /** The office environment ships with the DevOps extension license (pro:devops), not a 404 probe. */
  async function loadLicense() {
    try {
      envAvailable = environmentLicensed(await fetchLicenseFeatures());
    } catch {
      envAvailable = null;
    }
  }

  function repoPathFor(office: FlowData | null, list: AgentData[]): string {
    if (!office) return '';
    const id = office.id;
    return officeRepoPath(office.home_repo_path, list.filter((a) => a.flow_id === id).map((a) => a.variables));
  }

  function onSceneReady() {
    worldViewItems = world?.pluginViewItems() ?? [];
    const id = pendingFocusOfficeId;
    pendingFocusOfficeId = null;
    if (id && id === panelOfficeId) world?.focusOfficeById(id);
  }

  async function moveAgent(agentId: string, flowId: string) {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent || agent.flow_id === flowId) return;
    try {
      await moveAgentToOffice(agentId, flowId);
      await refresh();
    } catch (err) {
      toast = { ...NO_TOAST, kind: 'error', message: $t('office.shell.move_failed', { error: errorMessage(err) }) };
    }
  }

  /** The lot the wizard was opened from (a click on a free lot in 3D); '' = any. */
  let wizardLot = '';
  function openWizard(lotId = ''): void {
    wizardLot = lotId;
    wizardOpen = true;
  }

  async function onOfficeCreated(e: CustomEvent<{ report: OfficeReport; name: string; agentCount: number }>) {
    wizardOpen = false;
    // The team is complete: the construction crew can start as soon as the office shows up.
    world?.officeCreated(e.detail.report.flowId);
    await refresh();
    const { report, name, agentCount } = e.detail;
    const lead = agents.find((a) => a.flow_id === report.flowId && a.role === 'manager');
    toast = {
      kind: 'success',
      message: report.warnings.length
        ? `${$t('office.wizard.created', { name, n: agentCount })} · ${$t('office.shell.warning', { warning: report.warnings[0] })}`
        : $t('office.wizard.created', { name, n: agentCount }),
      actionLabel: lead ? $t('office.wizard.run_lead') : '',
      leadId: lead?.id ?? '',
    };
    setTimeout(() => world?.focusOfficeById(report.flowId), 300);
  }

  async function onOfficeDeleted(e: CustomEvent<{ unassigned: number; flowId: string }>) {
    panelOfficeId = null;
    // Snapshot the office before the refresh drops it, then send the crew.
    const flow = flows.find((f) => f.id === e.detail.flowId);
    if (flow) {
      ghosts = [...ghosts, { flow: { ...flow }, agentIds: new Set(agents.filter((a) => a.flow_id === flow.id).map((a) => a.id)) }];
      void enterWorld(() => world?.demolishOffice(flow.id));
    }
    await refresh();
    rail?.expandUnassigned();
    toast = { ...NO_TOAST, kind: 'info', message: $t('office.shell.deleted', { n: e.detail.unassigned }) };
  }

  async function onToastAction() {
    const leadId = toast.leadId;
    toast = NO_TOAST;
    if (!leadId) return;
    // Same call the removed 2D "▶ Run" button made (doRunAgent).
    try {
      await runAgent(leadId);
      world?.focusAgentById(leadId);
    } catch (err) {
      toast = { ...NO_TOAST, kind: 'error', message: errorMessage(err) };
    }
  }

  // The right button pans the camera, so the browser's menu stays shut over
  // the 3D — and over the panels and modals on it too, where it used to pop
  // up. A text field keeps it, for paste.
  function onContextMenu(e: MouseEvent) {
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
    e.preventDefault();
  }

  function onShortcut(e: KeyboardEvent) {
    if (wizardOpen || meetingOpen) return;
    // Any open dialog (shared Modal, the world's own modals, other aria-modal surfaces) owns the keyboard.
    if (document.querySelector('.k-scrim, .modal-overlay, [aria-modal="true"]')) return;
    const action = shortcutFor(e);
    if (!action || action === 'close' || action === 'help') return;
    e.preventDefault();
    if (action === 'new-office') openWizard();
    else if (action === 'new-meeting') openMeetingModal();
    else if (action === 'search') {
      if (directoryView) document.querySelector<HTMLInputElement>('.directory input')?.focus();
      else void rail?.focusSearch();
    }
    else if (action === 'fit') void enterWorld(() => world?.fitAll());
  }

  /** Office → panel view its 3D whiteboard opens. Reloaded when offices change. */
  let panelAnchors = new Map<string, string>();
  /** Offices whose panels draw their flow (a board): the directory offers it on the 3D track. */
  let flowOffices = new Set<string>();
  async function loadPanelAnchors() {
    const offices = await fetchPanelOffices();
    panelAnchors = anchorMap(offices);
    const read = await Promise.all(offices.map(async (o) => ({ id: o.flowId, res: await fetchPanel(o.flowId) })));
    flowOffices = new Set(read.filter((r) => r.res?.spec && pipelineView(r.res.spec)).map((r) => r.id));
  }
  /** Bumped to open the office panel on its flow, drawn as the 3D track. */
  let flowRequest = 0;
  function openFlow(flowId: string) {
    panelInitialView = null;
    flowRequest += 1;
    openPanel(flowId);
  }

  /** Panel view a deep link asked for; the office panel opens on it. */
  let panelInitialView: string | null = null;

  function applyDeepLinks() {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('new') === 'office') openWizard();
      // ?office=<id or name>[&panel=<view>] opens that office, on one of its panels; &flow, on its flow in 3D.
      const officeRef = url.searchParams.get('office');
      if (officeRef) {
        const ref = officeRef.toLowerCase();
        const match = flows.find((f) => f.id === officeRef) ?? flows.find((f) => f.name.toLowerCase() === ref);
        panelInitialView = url.searchParams.get('panel');
        if (url.searchParams.has('flow')) openFlow(match?.id ?? officeRef);
        else void openPanel(match?.id ?? officeRef);
      }
      if (url.searchParams.has('new') || url.searchParams.has('office')) {
        url.searchParams.delete('new');
        url.searchParams.delete('office');
        url.searchParams.delete('panel');
        url.searchParams.delete('flow');
        window.history.replaceState(null, '', url.toString());
      }
    } catch { /* ignore */ }
  }

  /** Deep links apply once, on the first successful graph load (mount or a later refresh). */
  function applyDeepLinksOnce() {
    if (deepLinksApplied) return;
    deepLinksApplied = true;
    applyDeepLinks();
  }

  /** While loading (and after a failure) the response is null: host availability is unknown. */
  function loadTemplates() {
    templatesResponse = null;
    templatesError = false;
    const loc = get(locale);
    const language = loc === 'es' || loc === 'nl' ? loc : 'en';
    fetchOfficeTemplates(language)
      .then((res) => { templatesResponse = res; templatesError = false; })
      .catch(() => { templatesResponse = null; templatesError = true; });
  }

  // ── Lifecycle ──────────────────────────────────
  onMount(async () => {
    loadTemplates();
    void loadLicense();
    await refresh();
    if (lifetime.signal.aborted) return;
    // Optional host→3D bridge: an external extension can expose a host engine's
    // state to animate the Resolver. In core this is a no-op.
    const pollHost = async () => {
      try {
        return;
      } catch {}
    };
    pollHost();
    hostTimer = setInterval(pollHost, 3000);
    pollTimer = setInterval(async () => {
      if (!graphData) {
        if (dataLoaded) await refresh();
        return;
      }
      const newData = await fetchGraph();
      if (!newData) return;
      const agentKey = (list: AgentData[]) => JSON.stringify(list.map(a => `${a.id}:${a.active}:${a.flow_id ?? ''}`));
      const flowKey = (list: FlowData[]) => JSON.stringify(list.map(f => `${f.id}:${f.name}:${f.kind ?? ''}:${f.color}:${f.active}`));
      const agentsChanged = agentKey(newData.agents) !== agentKey(graphData?.agents ?? []);
      const chainsChanged = JSON.stringify(newData.chains.map(c => c.id)) !==
                            JSON.stringify((graphData?.chains ?? []).map(c => c.id));
      // Offices created, renamed, recolored or deleted elsewhere (MCP tool,
      // another tab, an extension install) must reach the rail and the world.
      const flowsChanged = flowKey(newData.flows ?? []) !== flowKey(flows);
      // Only reassign graphData when something the UI cares about changed — a
      // fresh array ref would otherwise re-trigger reactive blocks (3D scene
      // fingerprint, derived stats) on every poll with no structural diff.
      if (flowsChanged) void loadPanelAnchors();
      if (!graphData || agentsChanged || chainsChanged || flowsChanged) {
        graphData = newData;
        flows = newData.flows ?? flows;
        ranks = newData.ranks ?? ranks;
        assignColors(graphData.agents);
      } else {
        // Stats/runs may have updated — refresh only those slots in place.
        graphData = { ...graphData!, stats: newData.stats, recentRuns: newData.recentRuns };
      }
    }, 60000);
  });

  // ── Stream helpers (kept in parent for filteredFlowEvents search) ──
  function eventAgentName(evt: AgentFlowEvent): string {
    return String(evt.data.agent_name ?? evt.data.source_agent_name ?? '');
  }

  function eventDetail(evt: AgentFlowEvent): string {
    const t = evt.event.split(':').pop() ?? '';
    if (t === 'run_started') return `Goal: ${String(evt.data.goal ?? '').slice(0, 120)}`;
    if (t === 'run_completed') {
      const status = evt.data.status === 'completed' ? 'Success' : evt.data.status === 'cancelled' ? 'Stopped' : 'Failed';
      return `${status} | ${evt.data.steps_count ?? 0} steps | ${evt.data.tokens_used ?? 0} tokens | ${String(evt.data.result_preview ?? evt.data.error ?? '').slice(0, 150)}`;
    }
    if (t === 'chain_triggered') return `Triggering "${evt.data.target_agent_name}" via chain "${evt.data.chain_label}"`;
    if (t === 'step') {
      const st = String(evt.data.type ?? '');
      if (st === 'tool_call') return `${evt.data.tool_name}(${String(evt.data.content_preview ?? '').slice(0, 150)})`;
      return String(evt.data.content_preview ?? '').slice(0, 200);
    }
    return JSON.stringify(evt.data).slice(0, 150);
  }

  onDestroy(() => { lifetime.abort(); if (pollTimer) clearInterval(pollTimer); if (hostTimer) clearInterval(hostTimer); });
</script>

<svelte:head>
  <title>Agent Flow — LifeKernl</title>
</svelte:head>

<svelte:window on:keydown={onShortcut} />

<div class="flow-shell" class:embed on:contextmenu={onContextMenu} role="presentation">
  <div class="office-layout" class:office-layout--collapsed={railCollapsed} class:office-layout--directory={directoryView}>
    <div class="office-rail-container" class:rail-hidden={directoryView}>
    <OfficeRail
      bind:this={rail}
      model={railModel}
      loading={!dataLoaded}
      error={dataError}
      selectedOfficeId={panelOfficeId}
      {selectedAgentId}
      collapsed={railCollapsed}
      on:officeselect={(e) => world?.focusOfficeById(e.detail.id)}
      on:officeedit={(e) => openPanel(e.detail.id)}
      on:agentselect={(e) => { panelOfficeId = null; activityOpen = false; selectedAgentId = e.detail.id; world?.focusAgentById(e.detail.id); }}
      on:agentmove={(e) => moveAgent(e.detail.agentId, e.detail.flowId)}
      on:newoffice={() => openWizard()}
      on:headquarters={() => world?.openHeadquartersInbox()}
      on:togglecollapse={toggleRail}
    />
    </div>
    <div class="office-main">
      <CommandBar
        agents={agents.length}
        working={effectiveRunning.size}
        runsToday={todayRuns}
        inbox={inboxCount}
        pluginStats={worldStats}
        on:focusplugin={(e) => enterWorld(() => (worldStats.find((s) => s.title === e.detail.stats.title) ?? e.detail.stats).focus?.())}
        extraItems={[
          { id: 'learning', label: $t('lo.title'), section: $t('office.bar.sec_learn'), icon: 'spark' },
          { id: 'library', label: $t('lib.title'), section: $t('office.bar.sec_learn'), icon: 'folder' },
          { id: 'sky', label: $t('sky.title'), section: $t('office.bar.sec_learn'), icon: 'star' },
          { id: 'time-machine', label: $t('tm.title'), section: $t('office.bar.sec_learn'), icon: 'clock' },
          { id: 'engine', label: $t('eng.title'), section: $t('office.bar.sec_learn'), icon: 'server' },
          ...worldViewItems.map((i) => ({ id: i.id, label: i.label, section: i.section, group: i.group, icon: 'globe' })),
        ]}
        on:newoffice={() => openWizard()}
        on:meeting={openMeetingModal}
        on:activity={toggleActivity}
        on:fit={() => enterWorld(() => world?.fitAll())}
        bind:scrollMode
        look={LOOK}
        on:look={(e) => changeLook(e.detail)}
        on:turntable={() => enterWorld(() => world?.toggleRotationMode())}
        on:perf={() => enterWorld(() => world?.togglePerfHud())}
        on:stream={toggleStreamVisible}
        {streamVisible}
        on:extra={(e) => e.detail.id === 'time-machine' ? enterWorld(() => { tmOpen = true; }) : e.detail.id === 'learning' ? enterWorld(() => { learnOpen = true; libOpen = false; skyOpen = false; engOpen = false; }) : e.detail.id === 'library' ? enterWorld(() => { libLesson = ''; libOpen = true; engOpen = false; }) : e.detail.id === 'engine' ? enterWorld(() => { engOpen = true; libOpen = false; skyOpen = false; }) : e.detail.id === 'sky' ? enterWorld(() => { skyOpen = true; libOpen = false; engOpen = false; }) : enterWorld(() => { worldViewItems.find((i) => i.id === e.detail.id)?.run(); worldViewItems = world?.pluginViewItems() ?? []; })}
        on:inbox={() => enterWorld(() => world?.openHeadquartersInbox())}
        on:registerrepo={() => enterWorld(() => world?.openRegisterRepo())}
      />
      <div class="world3d-wrapper">
        {#if !directoryView}
        <div class="world-layer">
        {#if worldFailed}
          <button class="ol-btn" on:click={loadWorld}>{$t('action.retry')}</button>
        {:else if !worldClass}
          <div role="status">{$t('live.loading')}</div>
        {:else}
        <svelte:component this={worldClass}
          bind:this={world}
          bind:scrollMode
          {embed}
          {follow}
          agents={worldAgents}
          {chains}
          flows={worldFlows}
          {panelAnchors}
          {ranks}
          {dataLoaded}
          {dataError}
          flowEvents={$agentFlowEvents}
          runningAgentIds={effectiveRunning}
          {workingOn}
          {stats}
          on:refresh={refresh}
          on:officeclick={(e) => openPanel(e.detail.flowId)}
          on:panelclick={(e) => { panelInitialView = e.detail.view; openPanel(e.detail.flowId); }}
          on:demolished={(e) => (ghosts = ghosts.filter((g) => g.flow.id !== e.detail.flowId))}
          on:inbox={(e) => (inboxCount = e.detail.count)}
          on:moveagent={(e) => moveAgent(e.detail.agentId, e.detail.flowId)}
          on:newoffice={(e) => openWizard(e.detail?.lotId ?? '')}
          on:agentselect={(e) => { selectedAgentId = e.detail.id; if (e.detail.id) { panelOfficeId = null; activityOpen = false; } }}
          on:timemachine={(e) => { tmSubject = ''; tmAgent = e.detail.agentId ?? ''; tmKey += 1; tmOpen = true; world?.selectAgent(null); }}
          on:sceneready={onSceneReady}
          on:worldchange={() => { worldViewItems = world?.pluginViewItems() ?? []; }}
          on:worldstats={(e) => { worldStats = e.detail; }}
          on:meetings={(e) => (meetings = e.detail.list)}
          on:mgmtlog={(e) => (mgmtEntries = e.detail.entries)}
          on:humanmeeting={(e) => (humanMeeting = e.detail)}
          on:liveopen={() => { void showWorld(); activityOpen = false; panelOfficeId = null; }}
        />
        {/if}
        </div>
        {/if}
        {#if tmOpen && !directoryView}
          {#key tmKey}
            <TimeMachine world={world} subject={tmSubject} agent={tmAgent} on:close={() => { tmOpen = false; tmSubject = ''; tmAgent = ''; }} />
          {/key}
        {/if}
        {#if libOpen && !directoryView}
          <LearningLibrary world={world} flows={worldFlows.map((f) => ({ id: f.id, name: f.name }))} learningId={libLesson}
            on:close={() => { libOpen = false; libLesson = ''; }} />
        {/if}
        {#if learnOpen && !directoryView}
          <LearningOverview flows={worldFlows.map((f) => ({ id: f.id, name: f.name }))}
            on:close={() => { learnOpen = false; }}
            on:lineage={(e) => { learnOpen = false; libLesson = e.detail.id; libOpen = true; }} />
        {/if}
        {#if skyOpen && !directoryView && !libOpen && !engOpen}
          <Constellation world={world} on:close={() => { skyOpen = false; }} />
        {/if}
        {#if engOpen && !directoryView && !libOpen}
          <EngineRoom world={world} on:close={() => { engOpen = false; }} />
        {/if}
        {#if directoryView}
          <OfficeDirectory model={railModel} loading={!dataLoaded} error={dataError} inbox={inboxCount} {powerBusy}
            {flowOffices}
            on:select={(e) => openPanel(e.detail.id)}
            on:flow={(e) => openFlow(e.detail.id)}
            on:power={(e) => setOfficePower(e.detail.id, e.detail.paused)}
            on:headquarters={() => { panelOfficeId = null; sidePanels?.openChief(); }}
            on:agent={(e) => { panelOfficeId = null; sidePanels?.openAgent(e.detail.id); }}
            on:retry={refresh} />
          <WorldSidePanels bind:this={sidePanels} graph={graphData} on:refresh={refresh} on:inbox={(e) => (inboxCount = e.detail.count)} />
        {/if}
        <OfficePanel
          open={!!panelOffice}
          office={panelOffice}
          agents={panelAgents}
          unassigned={railModel.unassigned}
          {chains}
          {schedules}
          inactiveIds={inactiveAgentIds}
          moveTargets={panelMoveTargets}
          repoPath={panelRepoPath}
          hostAllowed={templatesResponse ? templatesResponse.host_allowed : null}
          deleteCount={panelDeleteCount}
          {envAvailable}
          otherOfficeNames={activeFlows.filter((f) => f.id !== panelOfficeId).map((f) => f.name)}
          top="0px"
          initialPanelView={panelInitialView}
          {flowRequest}
          on:close={() => { panelOfficeId = null; panelInitialView = null; }}
          on:changed={refresh}
          on:agentopen={(e) => { panelOfficeId = null; if (directoryView) sidePanels?.openAgent(e.detail.id); else world?.focusAgentById(e.detail.id); }}
          on:deleted={onOfficeDeleted}
        />
        <ActivityPanel
          open={activityOpen}
          tab={activityTab}
          {meetings}
          entries={mgmtEntries}
          waiting={waitingCard}
          {humanMeeting}
          top="0px"
          on:close={() => (activityOpen = false)}
          on:tab={(e) => (activityTab = e.detail.tab)}
          on:openmeeting={(e) => { activityOpen = false; panelOfficeId = null; void enterWorld(() => world?.openLiveMeeting(e.detail.id)); }}
          on:archive={(e) => world?.dismissMeeting(e.detail.id)}
          on:archiveall={() => world?.dismissAllReadMeetings()}
          on:convene={openMeetingModal}
          on:retry={retryAgentMeeting}
          on:dismisswaiting={() => (agentMeeting = null)}
          on:openhuman={() => { activityOpen = false; void enterWorld(() => world?.openHumanMeeting()); }}
        />
        <Toast
          message={toast.message}
          kind={toast.kind}
          actionLabel={toast.actionLabel}
          on:dismiss={() => (toast = NO_TOAST)}
          on:action={onToastAction}
        />
      </div>
    </div>
  </div>

  <OfficeWizard
    open={wizardOpen}
    templates={templatesResponse}
    {templatesError}
    existingNames={activeFlows.map((f) => f.name)}
    lot={wizardLot}
    on:close={() => (wizardOpen = false)}
    on:created={onOfficeCreated}
  />

  <MeetingModal
    open={meetingOpen}
    {agents}
    flows={activeFlows}
    busy={meetingBusy}
    error={meetingError}
    on:close={() => (meetingOpen = false)}
    on:start={onMeetingStart}
  />

  <!-- Message Stream Panel -->
  {#if streamVisible && !embed}
  <MessageStream
    bind:open={streamOpen}
    bind:height={streamHeight}
    bind:streamTypeFilter
    bind:streamAgentFilter
    bind:streamSearch
    bind:streamAutoScroll
    bind:showPersisted
    {flowEvents}
    {filteredFlowEvents}
    {streamAgentNames}
    {streamTokenTotal}
    {streamRunDurations}
    {agentColors}
    {liveRunningAgents}
    {persistedEvents}
    {persistedTotal}
    {persistedLoading}
    on:clear={() => agentFlowEvents.set([])}
    on:togglePersisted={() => { if (showPersisted) loadPersistedEvents(); }}
    on:clearPersisted={clearPersistedEvents}
    on:selectAgent={e => { selectedAgentId = e.detail; }}
  />
  {/if}
</div>


<style>
  /* ── Shell: fills the full-bleed slot ── */
  .flow-shell {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
  }

  .office-layout {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 272px minmax(0, 1fr);
  }
  .office-layout--collapsed { grid-template-columns: 52px minmax(0, 1fr); }
  .office-layout.office-layout--directory { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
  .office-rail-container { min-height: 0; overflow: hidden; }
  .office-rail-container.rail-hidden { display: none; }
  .office-main {
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .world-layer { position: absolute; inset: 0; isolation: isolate; }
  /* Embedded (the header's agent window): only the world. */
  .flow-shell.embed .office-layout { grid-template-columns: minmax(0, 1fr); }
  .flow-shell.embed .office-rail-container { display: none; }
  .flow-shell.embed .office-main { grid-template-rows: minmax(0, 1fr); }
  .flow-shell.embed .office-main > :global(:not(.world3d-wrapper)) { display: none; }
  .world3d-wrapper {
    position: relative;
    min-height: 0;
    /* Edge to edge: the rail and the command bar already frame the world. */
    overflow: hidden;
  }
  @media (max-width: 900px) {
    .office-layout { grid-template-columns: 220px minmax(0, 1fr); }
    .office-layout--collapsed { grid-template-columns: 52px minmax(0, 1fr); }
  }
  @media (max-width: 700px) {
    .office-layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(120px, 28%) minmax(0, 1fr); }
    .office-layout--collapsed { grid-template-columns: 52px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
  }
  .office-rail-container { overflow:auto; }
</style>
