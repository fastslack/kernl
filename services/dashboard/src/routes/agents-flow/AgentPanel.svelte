<script lang="ts">
  // The selected agent's drawer: AgentDrawer plus everything this world feeds
  // into its tabs — the detail fetch, the last result, the run history and its
  // steps, the chat with the agent, the workspace listing, the live stream,
  // and the actions (run, pause, rename, revision, skin).
  //
  // The world still owns the selection and the agent list: `selectedAgent`
  // and `agents` come in through bind:, so closing the drawer or an optimistic
  // edit made here lands back in AgentWorld3D (and rebuilds the scene) the
  // same way it did when this was inline. 'refresh' and 'moveagent' are
  // dispatched from here and forwarded by the world to the page unchanged.
  import { onMount, onDestroy, createEventDispatcher, tick } from 'svelte';
  import { toast, confirm as confirmDialog, describeError } from '$shared/feedback';
  import { wsConnected, type AgentFlowEvent } from '$lib/stores.js';
  import { runDetailToLiveEvents, runDetailToHistorySteps, pickLiveRun } from '$lib/live-poll.js';
  import { rpcOrCall } from '$lib/ws.js';
  import { agentSkinId, agentType, CHIEF_SKIN } from './office3d/types.js';
  import type { SkinDefinition } from './office3d/index.js';
  import CopyTextBtn from '$lib/components/CopyTextBtn.svelte';
  import WorkspaceTab from './WorkspaceTab.svelte';
  import ChatTab from './ChatTab.svelte';
  import HistoryTab from './HistoryTab.svelte';
  import LiveTab from './LiveTab.svelte';
  import AgentDrawer from '$lib/components/agent/AgentDrawer.svelte';
  import SkillsTab from '$lib/components/agent/tabs/SkillsTab.svelte';
  import OverviewTab from '$lib/components/agent/tabs/OverviewTab.svelte';
  import ConfigTab from '$lib/components/agent/tabs/ConfigTab.svelte';
  // Type only: ConfigTab mounts it, but `runtimeSectionRef` — the handle
  // the run-failure remedies steer — is still typed and held here.
  import type RuntimeSection from '$lib/components/agent/sections/RuntimeSection.svelte';
  import RunFailureCard from '$lib/components/agent/RunFailureCard.svelte';
  import type { RemedyKind } from '$lib/run-failure.js';
  import { goto } from '$app/navigation';
  import { LLM_SETTINGS_HREF } from '$lib/llm-error.js';
  import { panelTabComponents, tabMatches } from '$lib/panelTabRegistry';
  import { fmtRelTime, fmtTokens, triggerColor } from '$lib/display-format.js';
  import RunOutput from './RunOutput.svelte';
  import { isWorkspacePathHidden } from '$lib/workspace-tree.js';
  import { resolveAgentWorkspace, resolveAgentNotesWorkspace, dependsOnGoogleAuth } from '$lib/agent-helpers.js';
  import { fetchRecentRunSummaries } from './recent-runs.js';
  import { attachmentMarkers } from '$lib/chat-view.js';
  import { chatProjectChoices, defaultChatProject, chatProjectKey, type ChatProject } from '$lib/chat-project.js';
  import type { AttachmentMeta } from '$lib/attachments/types.js';
  import type { HistoryStep } from '$lib/history-steps.js';
  import { pendingChatReply } from '$lib/chat-handoff.js';
  import type { WorldAgent, WorldChain, WorldFlow, WorldStats } from './world-types.js';

  /** bind: — the drawer's close button clears it. */
  import AgentPortrait from './AgentPortrait.svelte';
  import { liveStepSummary } from '$lib/live-steps.js';
  import { runPreview } from '$lib/run-preview.js';
  export let showPortrait = false;
  export let selectedAgent: string | null;
  /** bind: — pause, rename, revision, skin and drawer edits patch it optimistically. */
  export let agents: WorldAgent[];
  export let chains: WorldChain[];
  export let flows: WorldFlow[];
  export let stats: WorldStats;
  export let runningAgentIds: Set<string>;
  export let flowEvents: AgentFlowEvent[];
  // Shared with My Office's report modal: one clipboard flash, one handler for
  // the draft chips in any run output, one sent-email viewer.
  export let copiedKey: string | null;
  export let copy: (text: string, key: string) => void;
  export let handleOutputClick: (e: MouseEvent) => void;
  export let openEmail: (id: string) => void;
  /** Speech bubble over the agent's desk in the 3D office. */
  export let showBubble: (aid: string, text: string, dur?: number) => void;

  const dispatch = createEventDispatcher();

  onMount(() => {
    loadContributedTabs();
  });

  /** The selected agent just finished a run: re-read the last result, and the
   *  run list too when HISTORY is the open tab. Called by the live-event
   *  dispatcher (office3d/events.ts) through the world. */
  export function refreshRuns(): void {
    loadLatestRun();
    if (panelTab === 'history') loadAgentRuns();
  }

  // Tabs contribuidos por extensiones (declarados en su manifest, expuestos por
  // /api/manifest). They are filtered by the selected office/agent and the
  // component bound in the registry is rendered. NOTHING is hardcoded by office name.
  let contributedTabs: Array<{ id: string; label: string; match?: { office?: string }; order?: number }> = [];
  async function loadContributedTabs() {
    try {
      const r = await fetch('/api/manifest');
      if (!r.ok) return;
      const m = await r.json();
      contributedTabs = Array.isArray(m?.agentPanelTabs) ? m.agentPanelTabs : [];
    } catch {}
  }
  $: myPanelTabs = contributedTabs
    .filter((t) => panelTabComponents[t.id] && tabMatches(t, selFlow ?? null))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  $: selData = selectedAgent ? agents.find(a => a.id === selectedAgent) : null;
  /** Raw `variables` column (WorkspaceTab reads __cwd_path__); not on the WorldAgent type. */
  $: selVariables = (selData as any)?.variables;

  $: selStats = selectedAgent ? stats[selectedAgent] : null;
  $: selChains = selectedAgent ? chains.filter(c => c.source_agent_id === selectedAgent || c.target_agent_id === selectedAgent) : [];
  $: selFlow = selData ? flows.find(f => f.id === selData.flow_id) : null;
  /** Declared chains, with the other end already named — TriggeringSection
   *  prints them and has no agent list of its own to resolve an id with. */
  $: selChainRows = selChains.map((c) => {
    const isOut = c.source_agent_id === selectedAgent;
    const otherId = isOut ? c.target_agent_id : c.source_agent_id;
    return { out: isOut, name: agents.find((a) => a.id === otherId)?.name ?? '?', label: c.label };
  });

  // ── What defines the selected agent ────────────────────────────────────
  // The system prompt for an LLM agent, the builtin handler for a scripted
  // one. Either way it is the answer to "what is this thing", so Overview
  // leads with it instead of burying it under a collapsed section at the end.
  // The graph payload already carries both, so the block renders with the
  // selection instead of flashing a loading line until the detail fetch lands.
  $: selPrompt = String(agentDetail?.agent?.system_prompt ?? selData?.system_prompt ?? '');

  // ── Full agent detail (fetched on demand) ──────────
  let agentDetail: {
    agent?: any;
    runs?: any[];
    triggers?: Array<{ event_name: string; filter?: string; cooldown_ms?: number; active?: number }>;
    schedules?: Array<{ cron_expression: string; interval_ms: number; goal_override?: string; next_run_at?: string; last_run_at?: string; active?: number }>;
    adhocConnections?: {
      invokedBy: Array<{ agent_id: string; agent_name: string; count: number; last_at: string }>;
      invoked: Array<{ agent_id: string; agent_name: string; count: number; last_at: string }>;
    };
  } | null = null;
  let detailLoading = false;

  async function loadAgentDetail(id: string) {
    detailLoading = true;
    try {
      const r = await fetch(`/api/agents/${id}`);
      agentDetail = await r.json();
    } catch { agentDetail = null; }
    detailLoading = false;
  }

  // Fire whenever a new agent is selected
  $: if (selectedAgent) loadAgentDetail(selectedAgent); else agentDetail = null;

  // The row the drawer's store is seeded with.
  //
  // `selData` is the world's list row and it is the one that refreshes — a
  // Pause writes into it optimistically — so it wins every key it has. What it
  // does not carry are the three limits that only GET /api/agents/:id returns
  // (max_iterations, max_tokens, max_errors), and RuntimeSection edits those.
  // Layering the detail underneath fills them in without letting a stale
  // detail row overwrite anything the list already knows.
  $: selRow = selData
    ? (agentDetail?.agent?.id === selData.id
        ? { ...agentDetail.agent, ...selData }
        : selData)
    : null;

  /**
   * A write from inside the drawer, reflected in the world's own list.
   *
   * Without this the node keeps its old colour and the header its old model
   * chip until the parent's next refetch pushes `agents` back down. Only the
   * keys the world's rows actually carry are copied — the drawer's agent is a
   * superset and the extra columns have no meaning out here.
   */
  function patchWorldAgent(next: Record<string, any> | null | undefined) {
    if (!next?.id) return;
    const keys = [
      'name', 'description', 'provider', 'model', 'model_chain', 'executor_type',
      'active', 'timeout_ms', 'role', 'rank_id', 'flow_id', 'system_prompt',
      'allowed_tools', 'consecutive_failures', 'auto_paused_at', 'auto_pause_reason',
      // Sin esta clave el attach del tab Skills se descartaba acá en silencio:
      // la escritura llegaba a la base, pero la fila del mundo (y con ella el
      // badge del tab) seguía mostrando la lista vieja hasta el próximo fetch.
      'skills_json',
    ];
    agents = agents.map((a) => {
      if (a.id !== next.id) return a;
      const merged: Record<string, any> = { ...a };
      for (const k of keys) if (next[k] !== undefined) merged[k] = next[k];
      return merged as typeof a;
    });
    // Keep the panel's own detail row in step too, so the limits it owns do
    // not snap back to their pre-edit values on the next reactive pass.
    const detail = agentDetail;
    if (detail && detail.agent && detail.agent.id === next.id) {
      agentDetail = { ...detail, agent: { ...detail.agent, ...next } };
    }
    // And ask the parent for server truth, exactly as the rename does.
    //
    // The optimistic update above only lives until the parent's 60s poll
    // re-pushes `graphData.agents` — and that poll compares `id + active`
    // only, so a changed model chain is "no structural diff" and it hands
    // back the very array this function just edited around. Observed: a
    // removed fallback reappeared about five seconds after it was removed,
    // with the database already correct. Debounced because autosave on the
    // numeric fields would otherwise refetch the whole graph per edit.
    clearTimeout(worldRefreshTimer);
    worldRefreshTimer = setTimeout(() => dispatch('refresh'), 1200);
  }
  let worldRefreshTimer: ReturnType<typeof setTimeout>;

  // Collapsible section state. It lives here and not inside each section so
  // that closing and reopening the drawer does not forget it.
  let collapsed = { mandate: false };
  // Last result folds to its header line (remembered per browser), so the
  // mandate below gets the room when you read or edit it.
  const RESULT_KEY = 'kernl.agentPanel.resultCollapsed';
  let resultCollapsed = (() => { try { return localStorage.getItem(RESULT_KEY) === '1'; } catch { return false; } })();
  function toggleResult() {
    resultCollapsed = !resultCollapsed;
    try { localStorage.setItem(RESULT_KEY, resultCollapsed ? '1' : '0'); } catch { /* private mode */ }
  }

  // ── Talk to agent ──────────────────────────────
  let chatInput = '';
  let chatSending = false;
  let starting = false;
  let startMsg = '';
  let togglingPause = false;
  let revisionBusy = false;
  let editingName = false;
  let editNameValue = '';
  let savingName = false;
  let chatHistory: Array<{ role: 'you' | 'agent'; text: string; ts: number; attachments?: AttachmentMeta[] }> = [];
  let chatHistoryLoading = false;
  let chatError = '';
  /** The run was accepted and the agent is working. Replaces the old trick of
   *  pushing a literal "Working on it..." bubble and later deleting whatever
   *  message happened to carry that exact text. */
  let chatPending = false;
  /** Projects this chat can be about, and the one it is about ('' = none).
   *  The kernel keeps runs and memory apart per project; see $lib/chat-project. */
  let chatProjects: ChatProject[] = [];
  let chatProject = '';

  async function loadChatProjects(agentId: string, flowId: string | undefined) {
    chatProjects = []; chatProject = '';
    if (!flowId) return;
    try {
      const office: any = await fetch(`/api/offices/${encodeURIComponent(flowId)}/projects`).then((r) => r.ok ? r.json() : null);
      const all: any = office?.serves_any ? await fetch('/api/projects').then((r) => r.ok ? r.json() : null) : null;
      if (selectedAgent !== agentId) return;
      chatProjects = chatProjectChoices(office, all);
      let saved: string | null = null;
      try { saved = localStorage.getItem(chatProjectKey(agentId)); } catch { /* private mode */ }
      chatProject = defaultChatProject(chatProjects, saved);
    } catch { /* no projects module: chat without project, as before */ }
  }

  function pickChatProject(slug: string) {
    if (slug === chatProject || chatSending) return;
    chatProject = slug;
    if (selectedAgent) {
      try { localStorage.setItem(chatProjectKey(selectedAgent), slug); } catch { /* private mode */ }
    }
    chatHistory = [];
    loadChatFromMemory();
  }
  let chatScrollEl: HTMLDivElement | null = null;

  /** Can this agent read what you write?
   *
   *  No, if it is backed by a builtin handler. `AgentExecutor.execute` (see
   *  services/kernel/src/modules/agents/executor.ts) short-circuits on
   *  `agent.builtin_handler` and calls `await handler()` — no arguments. The
   *  whole conversational goal this panel builds is discarded, the script runs
   *  as if you had pressed Run now, and its output comes back looking like a
   *  reply to a message nothing ever read. 31 of the agents on this floor are
   *  in that shape, so the tab says so instead of pretending. */
  $: chatCanConverse = !!selData && !selData.builtin_handler;

  function beginEditName() {
    if (!selData) return;
    editNameValue = selData.name;
    editingName = true;
  }
  function cancelEditName() {
    editingName = false;
    editNameValue = '';
  }
  // Skin picker — list of installed skins for the dropdown. The world
  // snapshots it once the skin registry has been initialised (buildScene).
  export let availableSkins: SkinDefinition[];
  let savingSkin = false;

  /** Persist a new skin choice for the currently-selected agent. The kernel
   *  saves it; the dashboard's reactive scene rebuild renders the new look on
   *  the next fingerprint diff. */
  async function changeSkin(skinId: string): Promise<void> {
    if (!selectedAgent || savingSkin) return;
    savingSkin = true;
    try {
      const r = await fetch(`/api/agents/${selectedAgent}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skin_id: skinId }),
      });
      const data = await r.json();
      if (data?.success) {
        agents = agents.map(a => a.id === selectedAgent ? { ...a, skin_id: skinId } : a);
        dispatch('refresh');
      }
    } catch (e: any) {
      // Best-effort — fall through, will retry on next interaction.
      // eslint-disable-next-line no-console
      console.error('changeSkin failed', e);
    } finally {
      savingSkin = false;
    }
  }

  async function saveEditName() {
    if (!selectedAgent || !selData || savingName) return;
    const next = editNameValue.trim();
    if (!next || next === selData.name) { cancelEditName(); return; }
    savingName = true;
    try {
      const r = await fetch(`/api/agents/${selectedAgent}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: next }),
      });
      const data = await r.json();
      if (data?.success) {
        agents = agents.map(a => a.id === selectedAgent ? { ...a, name: next } : a);
        loadAgentDetail(selectedAgent);
        editingName = false;
        // Ask the parent to re-fetch so its own `agents` (the source of truth
        // that gets re-pushed back as our prop) reflects the new name. Without
        // this, the next prop update overwrites our optimistic rename.
        dispatch('refresh');
      } else {
        startMsg = `✗ ${data?.error || 'could not rename'}`;
      }
    } catch (e: any) {
      startMsg = `✗ ${e?.message || 'network error'}`;
    } finally {
      savingName = false;
      setTimeout(() => { if (startMsg.startsWith('✗')) startMsg = ''; }, 4000);
    }
  }

  // ── Agent panel tabs ───────────────────────────
  // Core ids are literals; extension-contributed tabs use dynamic ids.
  let panelTab: 'info' | 'config' | 'live' | 'history' | 'memory' | 'chat' | 'workspace' | 'skills' | (string & {}) = 'info';
  let agentRuns: Array<{ id: string; status: string; steps_count: number; tokens_used: number; trigger_type: string; created_at: string; result?: string; error?: string }> = [];
  let workspaceFiles: Array<{ path: string; type: string; size: number }> = [];
  let workspaceFileContent: { path: string; content: string; source?: 'agent' | 'repo' } | null = null;
  let workspaceLoading = false;
  let workspacePreviewUrl: string | null = null;

  $: visibleWorkspaceFiles = workspaceFiles.filter(f => !isWorkspacePathHidden(f.path));

  // An agent that works on a repo keeps its own memory, notes and drafts
  // elsewhere. The tab used to show only the repo, so those were invisible
  // and nothing told the agent's files apart from the developer's code.
  let agentNotes: { wsId: string; label: string; files: Array<{ path: string; type: string; size: number }>; loading: boolean } | null = null;

  // ── Workspace tree ─────────────────────────────────────────────────
  // Row building moved to WorkspaceTab.svelte with the markup. Only the
  // collapse set stays, because loadWorkspaceFiles() resets it on reload.
  let wsCollapsed: Set<string> = new Set();

  // A __cwd_path__ repo is listed one folder at a time: the root on load, then
  // each folder the first time it is opened. A real repo mounted from the host
  // is hundreds of thousands of files; the whole tree in one answer was 35 MB.
  let wsLazy = false;
  /** Folders already fetched ('' = root), and the ones in flight. */
  let wsLoadedDirs: Set<string> = new Set();
  let wsLoadingDirs: Set<string> = new Set();
  /** Folders the server cut short: entries not listed. */
  let wsMore: Map<string, number> = new Map();
  /** Bumped on every reload, so a folder fetched for the previous agent is dropped. */
  let wsGeneration = 0;
  /** The agent whose tree is loaded — folders are only ever fetched for it. */
  let wsAgentId: string | null = null;

  /** Merge one listed level in; its subfolders start closed. */
  function addWsLevel(data: any): void {
    const entries: Array<{ path: string; type: string; size: number; count?: number }> = data?.files ?? [];
    const dir = String(data?.dir ?? '');
    for (const e of entries) if (e.type === 'dir') wsCollapsed.add(e.path);
    wsCollapsed = wsCollapsed;
    workspaceFiles = [...workspaceFiles, ...entries];
    wsLoadedDirs = new Set(wsLoadedDirs).add(dir);
    const hidden = Number(data?.total ?? 0) - entries.length;
    if (data?.truncated && hidden > 0) wsMore = new Map(wsMore).set(dir, hidden);
  }

  async function loadWsDir(agentId: string, dir: string): Promise<void> {
    const gen = wsGeneration;
    wsLoadingDirs = new Set(wsLoadingDirs).add(dir);
    try {
      const res = await fetch(`/api/agents/${agentId}/cwd-files?dir=${encodeURIComponent(dir)}`);
      const data: any = res.ok ? await res.json() : null;
      if (gen !== wsGeneration) return;
      if (data) addWsLevel(data);
      else wsLoadedDirs = new Set(wsLoadedDirs).add(dir); // don't retry a folder that failed
    } catch { /* stays unloaded; reopening retries */ }
    finally {
      if (gen === wsGeneration) {
        const next = new Set(wsLoadingDirs);
        next.delete(dir);
        wsLoadingDirs = next;
      }
    }
  }

  // Opening a folder (taking it out of `wsCollapsed`) fetches it the first time.
  $: if (wsLazy && wsAgentId && wsAgentId === selectedAgent) {
    for (const f of workspaceFiles) {
      if (f.type === 'dir' && !wsCollapsed.has(f.path) && !wsLoadedDirs.has(f.path) && !wsLoadingDirs.has(f.path)) {
        void loadWsDir(wsAgentId, f.path);
      }
    }
  }

  let runsLoading = false;
  let expandedRunId: string | null = null;
  let runSteps: HistoryStep[] = [];

  // Track loading + error separately from `runSteps`. Without these, an empty
  // result (e.g. a meeting event, or a run that errored before producing any
  // steps) leaves the UI stuck on "Loading steps…" forever because
  // `runSteps.length === 0` is also the initial state.
  let runStepsLoading = false;
  let runStepsError: string | null = null;

  async function loadAgentRuns() {
    if (!selectedAgent || runsLoading) return;
    runsLoading = true;
    try {
      const data: any = await rpcOrCall('agents.runs.list', { agent_id: selectedAgent, limit: 20 }, async () => {
        const r = await fetch(`/api/agents/${selectedAgent}/runs?limit=20`);
        return r.json();
      });
      agentRuns = data?.runs ?? [];
    } catch { agentRuns = []; }
    runsLoading = false;
  }

  async function loadChatFromMemory() {
    if (!selectedAgent) return;
    chatHistoryLoading = true;
    chatError = '';
    try {
      const projectQ = chatProject ? `&project=${encodeURIComponent(chatProject)}` : '';
      const res = await fetch(`/api/agents/${selectedAgent}/memory?limit=30${projectQ}`);
      const data: any = await res.json();
      const items = ((data?.memory ?? []) as Array<{ role: string; content: string; created_at: string; attachments?: AttachmentMeta[] }>)
        .filter(m => m.role === 'user' || m.role === 'assistant')
        // "[To X]" / "[From X]" are what the executor stores when a chain hands
        // a result between agents — the agents' traffic, not this conversation.
        .filter(m => !/^\[(To|From) [^\]]+\] /.test(m.content))
        .reverse(); // chronological
      chatHistory = items.map(m => ({
        role: m.role === 'user' ? 'you' as const : 'agent' as const,
        text: m.content,
        ts: new Date(m.created_at).getTime(),
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      }));
    } catch (e: any) {
      // Was swallowed silently, which made a failed fetch and a genuinely empty
      // thread look identical — and the empty one invites you to write.
      chatError = e?.message ?? String(e);
    } finally {
      chatHistoryLoading = false;
      scrollChatToEnd();
    }
  }

  /** Keep the newest message in view after loads, sends and replies. */
  async function scrollChatToEnd() {
    await tick();
    if (chatScrollEl) chatScrollEl.scrollTop = chatScrollEl.scrollHeight;
  }

  // Set when the kernel says the agent's __cwd_path__ doesn't exist on its side
  // (a host repo that isn't mounted): the executor runs in the office home
  // then, and the tab follows it instead of listing an empty path.
  let cwdMissingFor: string | null = null;
  $: cwdMissing = !!selectedAgent && cwdMissingFor === selectedAgent;
  $: selWorkspaceInfo = selData ? withMissingCwdHint(resolveAgentWorkspace(selData, flows, { cwdMissing }), selData) : null;

  function withMissingCwdHint<T extends { cwdHint: string }>(info: T, agent: any): T {
    if (!cwdMissing) return info;
    let cwd = '';
    try { cwd = String((typeof agent?.variables === 'string' ? JSON.parse(agent.variables) : agent?.variables)?.__cwd_path__ ?? ''); } catch { /* no vars */ }
    return { ...info, cwdHint: `${cwd} no está montado en el contenedor de LifeKernl: el agente trabaja acá` };
  }

  async function loadWorkspaceFiles() {
    if (!selectedAgent || workspaceLoading) return;
    const agent = agents.find(a => a.id === selectedAgent);
    if (!agent) return;
    let info = resolveAgentWorkspace(agent, flows, { cwdMissing });
    workspaceLoading = true;
    workspaceFileContent = null;
    workspacePreviewUrl = null;
    wsCollapsed = new Set();
    wsGeneration++;
    wsAgentId = agent.id;
    wsLazy = false;
    wsLoadedDirs = new Set();
    wsLoadingDirs = new Set();
    wsMore = new Map();
    const notesWs = resolveAgentNotesWorkspace(agent, flows, { cwdMissing });
    agentNotes = notesWs ? { ...notesWs, files: [], loading: true } : null;
    if (notesWs) void loadAgentNotes(agent.id, notesWs.wsId, wsGeneration);
    try {
      if (info.cwdPath) {
        // External __cwd_path__ repo — listed via the agent-scoped cwd endpoint,
        // its root only; folders load as they are opened.
        const res = await fetch(`/api/agents/${agent.id}/cwd-files`);
        const data: any = await res.json();
        workspaceFiles = [];
        addWsLevel(data);
        wsLazy = true;
        workspacePreviewUrl = typeof data?.preview_url === 'string' ? data.preview_url : null;
        // A kernel older than the `exists` flag lists a missing path as empty.
        if (data?.exists === false || (data?.exists === undefined && workspaceFiles.length === 0)) {
          cwdMissingFor = agent.id;
          wsLazy = false;
          info = resolveAgentWorkspace(agent, flows, { cwdMissing: true });
          workspacePreviewUrl = null;
          agentNotes = null; // the fallback workspace is the agent's own
        }
      }
      if (!info.cwdPath && info.wsId) {
        const res = await fetch(`/api/agents/workspace/${info.wsId}`);
        const data: any = await res.json();
        workspaceFiles = data?.files ?? [];
      } else if (!info.cwdPath) {
        workspaceFiles = [];
      }
    } catch { workspaceFiles = []; }
    workspaceLoading = false;
  }

  /** The agent's own files, beside the repo it works on. */
  async function loadAgentNotes(agentId: string, wsId: string, gen: number): Promise<void> {
    let files: Array<{ path: string; type: string; size: number }> = [];
    try {
      const res = await fetch(`/api/agents/workspace/${wsId}`);
      const data: any = res.ok ? await res.json() : null;
      files = (data?.files ?? []).filter((f: { path: string }) => !isWorkspacePathHidden(f.path));
    } catch { /* shown as empty */ }
    if (gen !== wsGeneration || wsAgentId !== agentId || !agentNotes) return;
    agentNotes = { ...agentNotes, files, loading: false };
  }

  /** `source` says which tree the file is in: the agent's own files or the repo. */
  async function loadWorkspaceFile(path: string, source: 'agent' | 'repo' = 'repo') {
    const agent = agents.find(a => a.id === selectedAgent);
    if (!agent) return;
    const info = resolveAgentWorkspace(agent, flows, { cwdMissing });
    const fromNotes = source === 'agent' && agentNotes;
    try {
      const url = fromNotes
        ? `/api/agents/workspace/${agentNotes!.wsId}/file?path=${encodeURIComponent(path)}`
        : info.cwdPath
          ? `/api/agents/${agent.id}/cwd-file?path=${encodeURIComponent(path)}`
          : `/api/agents/workspace/${info.wsId}/file?path=${encodeURIComponent(path)}`;
      const res = await fetch(url);
      const data: any = await res.json();
      workspaceFileContent = { path, content: data?.content ?? '', source };
    } catch { workspaceFileContent = { path, content: 'Error loading file', source }; }
  }

  async function loadRunSteps(runId: string) {
    if (expandedRunId === runId) {
      expandedRunId = null;
      runSteps = [];
      runStepsLoading = false;
      runStepsError = null;
      return;
    }
    expandedRunId = runId;
    runSteps = [];
    runStepsError = null;
    runStepsLoading = true;
    try {
      const data: any = await rpcOrCall('agents.runs.detail', { id: runId }, async () => {
        const r = await fetch(`/api/agents/runs/${runId}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
      // The user may have collapsed or switched runs while we awaited.
      if (expandedRunId !== runId) return;
      if (data?.error) throw new Error(String(data.error));
      runSteps = runDetailToHistorySteps(data ?? {}, runId);
    } catch (err) {
      if (expandedRunId === runId) {
        runSteps = [];
        runStepsError = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (expandedRunId === runId) runStepsLoading = false;
    }
  }

  // A choice the operator picked in a My Office report: send it here, as a chat turn.
  $: if ($pendingChatReply && selectedAgent === $pendingChatReply.agentId && !chatSending) {
    const text = $pendingChatReply.text;
    pendingChatReply.set(null);
    selectPanelTab('chat');
    void talkToAgent(text);
  }

  function selectPanelTab(tab: typeof panelTab) {
    panelTab = tab;
    if (tab === 'history') loadAgentRuns();
    if (tab === 'info') loadLatestRun();
    if (tab === 'workspace') loadWorkspaceFiles();
    // Re-read the thread from the server every time the tab is opened, not
    // only when the selected agent changes. The reply is persisted by the
    // executor the moment the run ends, so this is what makes an answer
    // recoverable after the page-side poll is interrupted — switching tabs,
    // closing the panel, a re-render — instead of lost with it.
    if (tab === 'chat' && !chatSending) loadChatFromMemory();
  }

  // ── Latest run result (shown prominently in Overview) ──
  let latestRun: { id: string; status: string; result?: string; error?: string; tokens_used: number; steps_count: number; trigger_type: string; created_at: string; duration_ms?: number } | null = null;
  let latestRunLoading = false;

  async function loadLatestRun() {
    if (!selectedAgent || latestRunLoading) return;
    latestRunLoading = true;
    try {
      const data: any = await rpcOrCall('agents.runs.list', { agent_id: selectedAgent, limit: 5 }, async () => {
        const r = await fetch(`/api/agents/${selectedAgent}/runs?limit=5`);
        return r.json();
      });
      const runs: any[] = data?.runs ?? [];
      // prefer most recent completed/failed run with a result or error
      latestRun = runs.find((r: any) => r.status === 'completed' || r.status === 'failed') ?? runs[0] ?? null;
    } catch { latestRun = null; }
    latestRunLoading = false;
  }

  // Agents whose builtin_handler starts with `gsync:` (contacts/gmail/calendar/
  // graph-enrich) speak to Google APIs. Surface a permanent inline Re-login
  // button in their description so the user can fix expired auth proactively —
  // without waiting for the next failed run to surface the LAST RESULT button.

  // ── RunFailureCard wiring (Task 10) ─────────────────────
  // The card only renders and dispatches a `kind`; it does not know how to
  // fix anything. This is where each of the five remedies actually lands —
  // `runtimeSectionRef` and `startAgent`/`startReauth` only exist in this
  // component's scope, so the mapping has to live here rather than inside
  // the card.
  let runtimeSectionRef: RuntimeSection | null = null;
  /**
   * The engine and the model chain live on the Configuración tab, which is
   * not mounted while the failure card (on Overview) is the one being read.
   * Open it and wait a tick so `runtimeSectionRef` points at a live section.
   */
  async function openRuntime(): Promise<RuntimeSection | null> {
    if (panelTab !== 'config') {
      selectPanelTab('config');
      await tick();
    }
    return runtimeSectionRef;
  }
  function handleRunFailureRemedy(kind: RemedyKind): void {
    switch (kind) {
      case 'pick-tool-capable-provider':
        void openRuntime().then((rt) => rt?.focusPrimaryPicker({ requireTools: true }));
        break;
      case 'switch-executor-claude-code':
        // Routed through RuntimeSection's own `setExecutor`, not
        // `store.patch()` directly. Both send the same write, but only
        // RuntimeSection's wrapper reads the reconciled result back into the
        // field that shows it (`.rt-err` under Executor) — a direct
        // `store.patch()` here would set the store's `error` and nothing
        // would ever render it, silently losing exactly the drift this
        // remedy exists to report.
        void openRuntime().then((rt) => rt?.setExecutor('claude_code'));
        break;
      case 'configure-provider':
        void goto(LLM_SETTINGS_HREF);
        break;
      case 'reauth-google':
        void startReauth('google');
        break;
      case 'retry':
        void startAgent();
        break;
    }
  }

  let reauthLoading = false;
  async function startReauth(provider: 'google'): Promise<void> {
    if (reauthLoading) return;
    reauthLoading = true;
    try {
      if (provider === 'google') {
        // Direct authenticated HTTP — skip the WS race. Re-login is a one-shot
        // user action; predictability beats latency. `?force=1` bypasses the
        // backend's "already authenticated" shortcut, which would otherwise
        // trip on a stale-but-revoked token row in google_tokens. The bearer
        // token comes from the layout's window.fetch interceptor.
        const r = await fetch('/api/google/auth/start?force=1', { method: 'POST' });
        const d: any = await r.json().catch(() => ({ error: `HTTP ${r.status} ${r.statusText}` }));
        if (!r.ok) { toast.error(d?.error ?? `HTTP ${r.status}`); return; }
        if (d?.error) { toast.error(String(d.error)); return; }
        if (d?.authUrl) { window.location.href = d.authUrl; return; }
        toast.error('Google did not return a sign-in link', { detail: JSON.stringify(d).slice(0, 200), action: { label: 'Retry', run: () => { void startReauth(provider); } } });
      }
    } catch (e: any) {
      const d = describeError(e);
      toast.error(d.title, { detail: d.detail, action: { label: 'Retry', run: () => { void startReauth(provider); } } });
    } finally {
      reauthLoading = false;
    }
  }

  // ── LIVE stream for the selected agent ────────
  $: liveIsRunning = !!selectedAgent && runningAgentIds.has(selectedAgent);
  // 60 cut a long run's first steps off the timeline while it was still
  // running; the world's buffer (1000 events, all agents) is the real bound.
  $: liveEvents = selectedAgent
    ? flowEvents.filter(e => e.data.agent_id === selectedAgent).slice(0, 400)
    : [];
  // derive current run id (from most recent event)
  $: liveRunId = (liveEvents.find(e => e.data.run_id) as any)?.data?.run_id ?? null;
  // only show events from the current run (so we don't leak prior runs' noise)
  $: socketRunEvents = liveRunId
    ? liveEvents.filter(e => e.data.run_id === liveRunId)
    : liveEvents;

  // LIVE reads the run from the server: opening the tab shows everything the
  // agent already did in it (the socket only brings what happens after the
  // page loaded), and the timeline keeps refreshing while the run goes on.
  // With the socket up, a read follows new events; without it, every tick.
  let polledEvents: AgentFlowEvent[] = [];
  let liveSteps: HistoryStep[] = [];
  let liveStepsRunId: string | null = null;
  let liveRunStatus: string | null = null;
  let liveStepsLoading = false;
  let liveReadCount = -1;
  let liveReadAt = 0;
  let polledFor: string | null = null;
  let livePollTimer: ReturnType<typeof setInterval> | null = null;
  let livePollAgent: string | null = null;
  let livePollBusy = false;
  let livePollAgain = false;
  $: livePolling = !$wsConnected && !!selectedAgent && panelTab === 'live';
  $: if (selectedAgent !== polledFor) {
    polledEvents = []; liveSteps = []; liveStepsRunId = null; liveRunStatus = null;
    liveReadCount = -1; liveReadAt = 0; polledFor = selectedAgent;
  }
  // Keyed by the agent, not only by "LIVE is open": clicking another agent
  // with LIVE open keeps the tab open, and the poll has to start over for it.
  $: setLivePoll(!!selectedAgent && panelTab === 'live' ? selectedAgent : null);
  function setLivePoll(agent: string | null) {
    if (livePollTimer && agent !== livePollAgent) { clearInterval(livePollTimer); livePollTimer = null; }
    livePollAgent = agent;
    if (agent && !livePollTimer) {
      liveStepsLoading = liveSteps.length === 0;
      void pollLiveRun(true);
      livePollTimer = setInterval(() => { void pollLiveRun(false); }, 2500);
    }
  }
  async function pollLiveRun(force: boolean) {
    const agentId = selectedAgent;
    if (!agentId) return;
    // A read for the previous agent may still be in flight: run this one right after it.
    if (livePollBusy) { if (force) livePollAgain = true; return; }
    const seen = socketRunEvents.length;
    if (!force && liveRunStatus !== null && seen === liveReadCount && $wsConnected
        && (liveRunStatus !== 'running' || Date.now() - liveReadAt < 15_000)) return;
    livePollBusy = true;
    try {
      let runId: string | null = liveRunId;
      if (!runId) {
        const list: any = await rpcOrCall('agents.runs.list', { agent_id: agentId, limit: 5 }, async () => {
          const r = await fetch(`/api/agents/${agentId}/runs?limit=5`);
          return r.json();
        });
        runId = pickLiveRun<{ id: string; status?: string }>(list?.runs ?? [])?.id ?? null;
      }
      if (!runId || selectedAgent !== agentId) return;
      const id = runId;
      const detail: any = await rpcOrCall('agents.runs.detail', { id }, async () => {
        const r = await fetch(`/api/agents/runs/${id}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
      if (selectedAgent !== agentId) return;
      polledEvents = runDetailToLiveEvents(detail ?? {}, agentId, id);
      liveSteps = runDetailToHistorySteps(detail ?? {}, id);
      liveStepsRunId = id;
      liveRunStatus = String(detail?.run?.status ?? 'running');
      liveReadCount = seen;
      liveReadAt = Date.now();
    } catch { /* next tick retries */ }
    finally {
      livePollBusy = false;
      if (selectedAgent === agentId) liveStepsLoading = false;
      if (livePollAgain) { livePollAgain = false; void pollLiveRun(true); }
    }
  }
  onDestroy(() => setLivePoll(null));
  // The head card follows the socket (instant); before it says anything, the stored run.
  $: liveCurrentRunEvents = socketRunEvents.length ? socketRunEvents : polledEvents;

  // Auto-switch to LIVE tab when an agent starts working (but don't hijack if user navigated)
  let lastRunningFor: string | null = null;
  $: if (liveIsRunning && selectedAgent && selectedAgent !== lastRunningFor) {
    lastRunningFor = selectedAgent;
    if (panelTab === 'info') panelTab = 'live';
  }
  $: if (!liveIsRunning) lastRunningFor = null;

  // Reset tab when agent changes. Default to LIVE if the agent is currently
  // running (anything streaming is more interesting than stats), otherwise
  // fall back to OVERVIEW.
  let lastSelectedAgent: string | null = null;
  // ?tab=<panelTab> deep-link — consumed once, on the first agent selection.
  let _deepLinkTab: typeof panelTab | null = (() => {
    try {
      const t = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('tab') : null;
      return t && ['info', 'config', 'live', 'history', 'memory', 'chat', 'workspace', 'skills'].includes(t) ? (t as typeof panelTab) : null;
    } catch { return null; }
  })();
  /** Open `agentId` on `tab` — the chief's office uses it to land a limit
   *  failure's fix on Settings. Same mechanism as the ?tab= deep link. */
  export function showAgentTab(agentId: string, tab: typeof panelTab): void {
    if (selectedAgent === agentId) { selectPanelTab(tab); return; }
    _deepLinkTab = tab;
    selectedAgent = agentId;
  }
  $: if (selectedAgent && selectedAgent !== lastSelectedAgent) {
    lastSelectedAgent = selectedAgent;
    if (_deepLinkTab) {
      panelTab = _deepLinkTab;
      if (_deepLinkTab === 'workspace') loadWorkspaceFiles();
      if (_deepLinkTab === 'history') loadAgentRuns();
      _deepLinkTab = null;
    } else {
      panelTab = runningAgentIds.has(selectedAgent) ? 'live' : 'info';
    }
    agentRuns = []; expandedRunId = null; chatHistory = []; latestRun = null;
    loadLatestRun();
    const agentId = selectedAgent;
    loadChatProjects(agentId, selData?.flow_id).then(() => { if (selectedAgent === agentId) loadChatFromMemory(); });
  }
  $: if (!selectedAgent) lastSelectedAgent = null;

  async function togglePause() {
    if (!selectedAgent || !selData || togglingPause) return;
    togglingPause = true;
    const wasActive = selData.active === 1;
    const nextActive = !wasActive;
    try {
      const r = await fetch(`/api/agents/${selectedAgent}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: nextActive }),
      });
      const data = await r.json();
      if (data?.success) {
        // Optimistically reflect in the local list; parent will push truth soon.
        agents = agents.map(a => a.id === selectedAgent ? { ...a, active: nextActive ? 1 : 0 } : a);
        // Refresh full detail so schedule next_run / etc. update too.
        loadAgentDetail(selectedAgent);
        startMsg = nextActive ? '✓ resumed — scheduler re-enabled' : '⏸ paused — scheduler + triggers off';
      } else {
        startMsg = `✗ ${data?.error || 'could not toggle'}`;
      }
    } catch (e: any) {
      startMsg = `✗ ${e?.message || 'network error'}`;
    } finally {
      togglingPause = false;
      setTimeout(() => { if (startMsg.includes('paused') || startMsg.includes('resumed') || startMsg.startsWith('✗')) startMsg = ''; }, 4000);
    }
  }

  // REVISION resolution from the 3D detail panel.
  //   accept = clear under_revision, keep agent running
  //   reject = clear under_revision AND deactivate (active=0)
  async function resolveRevision(mode: 'accept' | 'reject') {
    if (!selectedAgent || !selData || revisionBusy) return;
    const name = selData.name || 'this agent';
    const proceed = mode === 'accept'
      ? await confirmDialog({
          title: `Keep "${name}"?`,
          body: 'The review flag is cleared and the agent keeps running exactly as it is.',
          confirmLabel: 'Keep agent',
        })
      : await confirmDialog({
          title: `Reject "${name}"?`,
          body: 'The agent is switched off and stops running. Nothing is deleted: you can turn it back on later.',
          confirmLabel: 'Switch off',
        });
    if (!proceed) return;
    revisionBusy = true;
    const body = mode === 'accept'
      ? { under_revision: false }
      : { under_revision: false, active: false };
    try {
      const r = await fetch(`/api/agents/${selectedAgent}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (data?.success) {
        agents = agents.map(a => a.id === selectedAgent
          ? { ...a, under_revision: 0, ...(mode === 'reject' ? { active: 0 } : {}) }
          : a);
        loadAgentDetail(selectedAgent);
        startMsg = mode === 'accept' ? '✓ accepted — flag cleared' : '✗ rejected — agent deactivated';
      } else {
        startMsg = `✗ ${data?.error || 'could not update'}`;
      }
    } catch (e: any) {
      startMsg = `✗ ${e?.message || 'network error'}`;
    } finally {
      revisionBusy = false;
      setTimeout(() => { if (startMsg.includes('accepted') || startMsg.includes('rejected') || startMsg.startsWith('✗')) startMsg = ''; }, 4000);
    }
  }

  async function startAgent() {
    if (!selectedAgent || starting) return;
    starting = true;
    startMsg = '';
    showBubble(selectedAgent, '▶ starting…', 1200);
    try {
      const res: any = await rpcOrCall('agents.run', { agent_id: selectedAgent }, async () => {
        const r = await fetch('/api/agents/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: selectedAgent }),
        });
        return r.json();
      });
      if (res?.success || res?.run_id) {
        startMsg = `✓ started · run ${String(res.run_id || '').slice(0, 8)}`;
        if (panelTab === 'history') loadAgentRuns();
      } else {
        startMsg = `✗ ${res?.error || 'failed to start'}`;
      }
    } catch (e: any) {
      startMsg = `✗ ${e?.message || 'network error'}`;
    } finally {
      starting = false;
      setTimeout(() => { startMsg = ''; }, 5000);
    }
  }

  /** Detener: cancel this agent's run in flight. The LIVE stream reports the end. */
  async function stopAgent() {
    if (!selectedAgent) return;
    try {
      const res: any = await rpcOrCall('agents.stop', { agent_id: selectedAgent }, async () => {
        const r = await fetch('/api/agents/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: selectedAgent }),
        });
        return r.json();
      });
      startMsg = res?.cancelled ? '⏹ stopped' : `✗ ${res?.error || 'nothing to stop'}`;
    } catch (e: any) {
      startMsg = `✗ ${e?.message || 'network error'}`;
    } finally {
      setTimeout(() => { startMsg = ''; }, 5000);
    }
  }

  async function talkToAgent(text?: string, attachments: AttachmentMeta[] = []) {
    const msg = (text ?? chatInput).trim();
    const attachmentIds = attachments.map((a) => a.id);
    if (!selectedAgent || (!msg && !attachmentIds.length) || chatSending) return;
    chatInput = '';
    chatSending = true;
    chatError = '';

    chatHistory = [...chatHistory, {
      role: 'you', text: msg, ts: Date.now(),
      ...(attachments.length ? { attachments } : {}),
    }];
    scrollChatToEnd();
    showBubble(selectedAgent, msg || attachmentMarkers(attachments), 400);

    // Persist user message to agent memory (the ids are kept with the entry,
    // so the strip comes back when the thread is reloaded).
    fetch(`/api/agents/${selectedAgent}/memory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'user', content: msg,
        ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}),
        ...(chatProject ? { project: chatProject } : {}),
      }),
    }).catch(() => {});

    try {
      const recentWork = await fetchRecentRunSummaries(selectedAgent, 5);
      const agentName = selData?.name ?? 'Agent';
      const agentDesc = selData?.description ?? '';

      // Build conversation context from recent chat history. Past turns'
      // files are named inline; only this message's reach the model as content.
      const recent = chatHistory.slice(-10);
      const recentChat = recent.map((m, i) => {
        const marks = i < recent.length - 1 ? attachmentMarkers(m.attachments) : '';
        const line = [m.text, marks].filter(Boolean).join(' ');
        return m.role === 'you' ? `Boss: ${line}` : `${agentName}: ${line}`;
      }).join('\n');

      const conversationalGoal = `The boss is talking to you directly. You are ${agentName}: ${agentDesc}.

## CONVERSATION HISTORY (this is your ongoing conversation with the boss)
${recentChat || '(first message)'}

## YOUR RECENT WORK (what you actually did — cite it when relevant)
${recentWork}

## RULES
1. This is a CONVERSATION. Read the history above and respond in context.
2. If the boss asked something before and you answered, don't repeat — build on it.
3. If asked about data, USE YOUR TOOLS to get real numbers. Never answer from memory.
4. If asked to do something, DO IT with tools. Don't promise — execute.
5. Write detailed, structured responses with markdown formatting.
6. FORBIDDEN: "I will work on it", "the team is focused", "strategic initiatives". Use tools instead.
7. If you genuinely don't know, say "I don't know" — do not invent.
8. When you need the boss to choose between paths, do NOT list the options as a table or bullets. End your reply with ONE block like this (2-4 short options, written in the boss's language) — the dashboard turns it into buttons they click:
\`\`\`choices
{"question": "What do you want to do?", "options": ["First option", "Second option", "Third option"]}
\`\`\`

Boss says: "${msg || '(see the attached files)'}"`;
      // chat: true — the reply is for the operator, not handed down the agent's chains.
      const runArgs = {
        agent_id: selectedAgent, goal: conversationalGoal, chat: true,
        // The project this conversation is about: the run, its memory and any
        // letter it sends to another office carry it.
        ...(chatProject ? { project: chatProject } : {}),
        ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}),
      };
      const res: any = await rpcOrCall('agents.run', runArgs, async () => {
        const r = await fetch('/api/agents/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(runArgs),
        });
        return r.json();
      });

      if (res?.run_id) {
        // The run is queued; the agent is now working. A typing indicator in the
        // thread carries that, so no fake message has to be pushed and later
        // matched by its text to be removed.
        chatPending = true;
        scrollChatToEnd();

        // Poll until the agent's own timeout, plus a grace period. The old
        // budget was a hardcoded 60 × 3s = 3 min while agents are configured
        // for 5 (timeout_ms defaults to 300000), so a slow-but-successful run
        // reported "Timed out waiting for response" and its real answer was
        // never shown.
        const askedAgent = selectedAgent;
        // How many replies the thread held before this run. The check below
        // used to ask whether the thread had ANY agent message, which is true
        // the moment an agent has ever answered — so from the second exchange
        // onward a failed run fell through it and vanished, leaving the
        // operator with their own message and silence.
        const repliesBefore = chatHistory.filter((m) => m.role === 'agent').length;
        const budgetMs = Number(agentDetail?.agent?.timeout_ms ?? selData?.timeout_ms ?? 300000) + 30000;
        const attempts = Math.ceil(budgetMs / 3000);
        let answered = false;

        for (let i = 0; i < attempts && !answered; i++) {
          await new Promise(r => setTimeout(r, 3000));
          // The panel moved on. The run keeps going and the executor still
          // persists the reply, so it is waiting in memory the next time this
          // agent's thread is opened — but writing it into whatever thread is
          // on screen now would put one agent's answer under another's name.
          if (selectedAgent !== askedAgent) return;
          try {
            const detail: any = await rpcOrCall('agents.runs.detail', { id: res.run_id }, async () => {
              const r2 = await fetch(`/api/agents/runs/${res.run_id}`);
              return r2.json();
            });
            if (detail?.run?.status === 'completed' || detail?.run?.status === 'failed') {
              const ok = detail.run.status === 'completed';
              showBubble(askedAgent, ok ? 'Done!' : 'Failed', 200);
              answered = true;
              // Re-read the thread instead of appending the run result.
              // The executor writes the reply to the agent's memory, which is
              // the same source the tab loads from — building the thread by
              // hand here meant the two could disagree, and the reply existed
              // on the server while the pane showed a spinner.
              chatPending = false;
              await loadChatFromMemory();
              const gotReply = chatHistory.filter((m) => m.role === 'agent').length > repliesBefore;
              if (!gotReply) {
                // Memory gained nothing for THIS run — an executor that does
                // not persist, or a failure that wrote no answer. Fall back to
                // what the run itself reported, so the exchange never ends in
                // silence.
                const result = detail.run.result || detail.run.error || detail.run.status;
                const fullText = typeof result === 'string' ? result : JSON.stringify(result);
                chatHistory = [...chatHistory, {
                  role: 'agent',
                  text: ok ? fullText : `Failed: ${fullText}`,
                  ts: Date.now(),
                }];
              }
            }
          } catch { /* keep polling — a blip shouldn't end the wait */ }
        }

        if (!answered) {
          chatError =
            `No reply after ${Math.round(budgetMs / 60000)} min. The run may still be going — ` +
            `check History, and reopen this tab afterwards: the answer is saved with the agent ` +
            `whether or not this window was watching.`;
        }
      } else {
        chatError = 'The kernel did not start a run for this message.';
      }
    } catch (e: any) {
      chatError = e?.message ?? String(e);
    } finally {
      // Both flags clear only now. `chatSending` used to be reset here while the
      // polling ran unawaited in the background, so the field re-enabled and the
      // send button dropped its progress state seconds into a minutes-long run.
      chatPending = false;
      chatSending = false;
      scrollChatToEnd();
    }
  }
</script>

{#if selData}
  <AgentDrawer
    agentId={selData.id}
    listRow={selRow}
    flow={selFlow ?? null}
    offices={flows}
    on:move={(e) => dispatch('moveagent', { agentId: selData.id, flowId: e.detail.flowId })}
    extraTabs={myPanelTabs}
    running={liveIsRunning}
    historyCount={agentRuns.length}
    workspaceCount={wsLazy ? 0 : visibleWorkspaceFiles.length}
    {starting}
    {startMsg}
    {togglingPause}
    {revisionBusy}
    {savingName}
    bind:editingName
    bind:editNameValue
    bind:panelTab
    timeMachine
    on:timemachine={() => dispatch('timemachine', { agentId: selData?.id })}
    on:close={() => { selectedAgent = null; }}
    on:tab={(e) => selectPanelTab(e.detail.tab)}
    on:run={startAgent}
    on:stop={stopAgent}
    on:resume={togglePause}
    on:revision={(e) => resolveRevision(e.detail.mode)}
    on:rename-begin={beginEditName}
    on:rename-cancel={cancelEditName}
    on:rename-save={saveEditName}
    on:changed={(e) => patchWorldAgent(e.detail.agent)}
  >

    <svelte:fragment slot="portrait">
      {#if showPortrait && (panelTab === 'info' || panelTab === 'live')}
        {@const step = liveCurrentRunEvents.find(e => e.event === 'agent:flow:step')}
        <AgentPortrait agent={selRow} color={selFlow?.color || '#22D3EE'} running={liveIsRunning}
          activity={liveIsRunning ? (step ? liveStepSummary(step) : '') : runPreview(latestRun?.error || latestRun?.result)} />
      {/if}
    </svelte:fragment>
    <!-- ──────────────── OVERVIEW TAB ────────────────
         `let:store` is the read-only handle AgentDrawer publishes over the
         store it owns. Every section below reads the agent from it; what
         this component still passes down is what only it has — its own
         detail fetch, the chain rows resolved against the world's agent
         list, the skin registry, and the three blocks that call back into
         this scope, which go in as slots so they keep their place in the
         order instead of being pushed to the end. -->
    <svelte:fragment slot="overview" let:store>
      <OverviewTab
        {store}
        stats={selStats}
        lastRun={latestRun}
        prompt={selPrompt}
        loading={detailLoading}
        chains={selChainRows}
        triggers={agentDetail?.triggers ?? null}
        schedules={agentDetail?.schedules ?? null}
        connections={agentDetail?.adhocConnections ?? null}
        bind:collapsed
      >
        <!-- ─── Latest result hero card ───
             The failure card lives in here, so it only appears when the last
             run failed — and the same card carries the output when it did
             not. Everything it calls (`RunOutput`, the remedy handler,
             the jump to HISTORY) is this component's. -->
        <svelte:fragment slot="result">
          {#if latestRun && (latestRun.result || latestRun.error)}
            {@const rc = latestRun.status === 'completed' ? '#34D399' : latestRun.status === 'failed' ? '#F43F5E' : '#94A3B8'}
            <section class="ol-card result-hero" class:result-ok={latestRun.status === 'completed'} class:result-fail={latestRun.status === 'failed'} style="--oc: {rc}">
              <div class="result-hero-top">
                <h3 class="ol-h result-hero-h">
                  <button class="result-hero-toggle" type="button" aria-expanded={!resultCollapsed} on:click={toggleResult}>
                    <span class="result-hero-caret" class:open={!resultCollapsed} aria-hidden="true">▸</span>
                    <span class="ol-st" style="--sc: {rc}"><i></i>{latestRun.status === 'completed' ? '✓' : latestRun.status === 'failed' ? '✗' : '●'}</span>
                    <span class="result-hero-lbl">Last result</span>
                  </button>
                  <small class="result-hero-date">
                    {fmtRelTime(latestRun.created_at)}
                    {#if latestRun.created_at}
                      <span class="result-hero-date-full">{String(latestRun.created_at).slice(0,16).replace('T',' ')}</span>
                    {/if}
                  </small>
                </h3>
                <div class="result-hero-meta">
                  <span class="ol-chip" style="--c: {triggerColor(latestRun.trigger_type)}"><i></i>{latestRun.trigger_type}</span>
                  <span class="ol-chip soft">{latestRun.steps_count} steps</span>
                  <span class="ol-chip soft">{fmtTokens(latestRun.tokens_used)} tok</span>
                </div>
              </div>
              {#if resultCollapsed}
                <!-- Folded: the header line above carries status, age and size. -->
              {:else if latestRun.error}
                <div class="result-hero-body result-hero-err copy-wrap">
                  <CopyTextBtn text={latestRun.error} title="Copy error" />
                  <RunFailureCard
                    error={latestRun.error}
                    agentType={agentType(selData)}
                    on:remedy={(e) => handleRunFailureRemedy(e.detail.kind)}
                  />
                </div>
              {:else if latestRun.result}
                <div class="result-hero-body ip-out-md copy-wrap" on:click={handleOutputClick} role="presentation">
                  <CopyTextBtn text={latestRun.result} title="Copy result" />
                  <RunOutput text={latestRun.result} />
                </div>
              {/if}
              {#if !resultCollapsed}
              <div class="result-hero-actions">
                <button class="ol-btn ghost sm" on:click={() => latestRun && copy(latestRun.result ?? latestRun.error ?? '', 'hero-' + latestRun.id)}>
                  {copiedKey === 'hero-' + latestRun.id ? '✓ copied' : '⧉ copy'}
                </button>
                <button class="ol-btn ghost sm" on:click={() => { selectPanelTab('history'); }}>See all runs →</button>
              </div>
              {/if}
            </section>
          {:else if latestRunLoading}
            <div class="ol-empty result-hero-loading">Loading last result…</div>
          {/if}
        </svelte:fragment>

        <svelte:fragment slot="auth">
          {#if dependsOnGoogleAuth(selData)}
            <div class="ol-card ip-auth-cta" style="--oc: #F59E0B" title="This agent talks to Google — re-login any time tokens expire.">
              <span class="ol-st" style="--sc: #F59E0B"><i></i><span class="ip-auth-hint">Depends on Google auth</span></span>
              <button
                class="ol-btn sm"
                disabled={reauthLoading}
                on:click={() => startReauth('google')}
              >
                <span aria-hidden="true">🔑</span>
                <span>{reauthLoading ? '… opening Google' : 'Re-login Google'}</span>
              </button>
            </div>
          {/if}
        </svelte:fragment>

        <svelte:fragment slot="footer">
          {#if detailLoading && !agentDetail}
            <div class="ol-empty">Loading full details…</div>
          {/if}
        </svelte:fragment>
      </OverviewTab>
    </svelte:fragment>

    <!-- ──────────────── CONFIG TAB ────────────────
         Filled here rather than left to the drawer's default for what only
         this component has: the skin registry and its write (which repaints
         the node in the world), and the handle the failure remedies steer. -->
    <svelte:fragment slot="config" let:store>
      <ConfigTab
        {store}
        running={liveIsRunning}
        skins={agentSkinId(selRow) === CHIEF_SKIN ? [] : availableSkins}
        defaultSkin={agentSkinId(selRow)}
        {savingSkin}
        ready={!!agentDetail?.agent}
        bind:runtimeSection={runtimeSectionRef}
        on:skin={(e) => changeSkin(e.detail.skinId)}
      />
    </svelte:fragment>

    <!-- ──────────────── SKILLS TAB ────────────────
         `selRow` and not `selData`: the drawer's own store is seeded from
         the same row, so both read one `skills_json`. The change event goes
         through patchWorldAgent like every other write in here, which is
         what keeps the tab's badge and the world's list in step without a
         refetch. -->
    <svelte:fragment slot="skills">
      <div class="ip-body">
        <SkillsTab
          agent={selRow}
          on:change={(e) => patchWorldAgent({ id: selData.id, skills_json: JSON.stringify(e.detail.skills) })}
        />
      </div>
    </svelte:fragment>

    <!-- ──────────────── LIVE TAB ──────────────── -->
    <svelte:fragment slot="live">
      <LiveTab
        agentName={selData.name}
        events={liveCurrentRunEvents}
        steps={liveSteps}
        runId={liveStepsRunId}
        running={liveIsRunning || liveRunStatus === 'running'}
        stepsLoading={liveStepsLoading}
        polling={livePolling}
        onOutputClick={handleOutputClick}
        onOpenEmail={(id) => openEmail(id)}
        nameOf={(id) => agents.find((a) => a.id === id)?.name}
      />
    </svelte:fragment>

    <!-- ──────────────── HISTORY TAB ──────────────── -->
    <svelte:fragment slot="history">
      <HistoryTab
        stats={selStats}
        runs={agentRuns}
        {runsLoading}
        {expandedRunId}
        steps={runSteps}
        stepsLoading={runStepsLoading}
        stepsError={runStepsError}
        {copiedKey}
        onToggleRun={loadRunSteps}
        onRetryRun={(id) => { expandedRunId = null; loadRunSteps(id); }}
        onCopy={copy}
        onOutputClick={handleOutputClick}
        onOpenEmail={(id) => openEmail(id)}
        nameOf={(id) => agents.find((a) => a.id === id)?.name}
      />
    </svelte:fragment>

    <!-- ──────────────── TABS CONTRIBUIDOS POR EXTENSIONES ──────────────── -->
    <svelte:fragment slot="extra" let:tabId>
      <div class="ip-body ip-ext-body">
        <svelte:component this={panelTabComponents[tabId]} />
      </div>
    </svelte:fragment>

    <!-- ──────────────── CHAT TAB ──────────────── -->
    <svelte:fragment slot="chat">
      <ChatTab
        agent={selData}
        canConverse={chatCanConverse}
        history={chatHistory}
        historyLoading={chatHistoryLoading}
        error={chatError}
        pending={chatPending}
        bind:input={chatInput}
        sending={chatSending}
        bind:scrollEl={chatScrollEl}
        {starting}
        projects={chatProjects}
        project={chatProject}
        onPickProject={pickChatProject}
        onSend={(d) => talkToAgent(d.text, d.attachments)}
        onStart={startAgent}
        onSeeHistory={() => selectPanelTab('history')}
        onOutputClick={handleOutputClick}
      />
    </svelte:fragment>

    <!-- ──────────────── WORKSPACE TAB ──────────────── -->
    <svelte:fragment slot="workspace">
      <WorkspaceTab
        info={selWorkspaceInfo}
        variables={selVariables}
        previewUrl={workspacePreviewUrl}
        loading={workspaceLoading}
        files={visibleWorkspaceFiles}
        notes={agentNotes}
        lazy={wsLazy}
        more={wsMore}
        loadingDirs={wsLoadingDirs}
        bind:collapsed={wsCollapsed}
        bind:fileContent={workspaceFileContent}
        onOpenFile={loadWorkspaceFile}
      />
    </svelte:fragment>
  </AgentDrawer>
{/if}

<style>
  /* ── Body (scrollable) ────────── */
  .ip-body{
    flex:1;overflow-y:auto;overflow-x:hidden;
    padding:12px 14px 20px;
    scrollbar-width:thin;scrollbar-color:rgba(120,130,160,.25) transparent;
  }
  .ip-body::-webkit-scrollbar{width:6px}
  .ip-body::-webkit-scrollbar-thumb{background:rgba(120,130,160,.2);border-radius:3px}
  .ip-body::-webkit-scrollbar-thumb:hover{background:rgba(120,130,160,.35)}

  /* ── Markdown output box (run.result); its inner rules live in panel-globals.css ── */
  .ip-out-md{
    font:400 12.5px/1.6 var(--font-body);color:var(--text-1);
    padding:10px 12px;border-radius:10px;background:color-mix(in srgb, var(--surface-2) 60%, #000);
    word-break:break-word;overflow-wrap:anywhere;max-height:380px;overflow-y:auto;
    scrollbar-width:thin;scrollbar-color:rgba(120,130,160,.25) transparent;
  }

  .ol-btn.sm{height:28px;padding:0 10px;font-size:11.5px}

  /* ── Last result (Overview): an ol-card tinted by the run's state ── */
  .result-hero{margin:0 0 10px;gap:8px}
  .result-hero-loading{padding:12px}
  .result-hero-top{display:flex;align-items:center;justify-content:space-between;gap:6px 10px;flex-wrap:wrap}
  .result-hero-h{flex:1}
  /* The heading is the fold toggle: a button that keeps the heading's look. */
  .result-hero-toggle{display:inline-flex;align-items:center;gap:8px;background:none;border:none;padding:0;cursor:pointer;font:inherit;color:inherit;letter-spacing:inherit;text-transform:inherit}
  .result-hero-toggle:hover .result-hero-lbl{color:var(--text-1)}
  .result-hero-toggle:focus-visible{outline:2px solid var(--gold);outline-offset:2px;border-radius:4px}
  .result-hero-caret{display:inline-block;font-size:9px;color:var(--text-3);transition:transform .2s}
  .result-hero-caret.open{transform:rotate(90deg)}
  .result-hero-date{font-size:11.5px;color:var(--text-2)}
  .result-hero-date-full{font:400 10px var(--font-mono, monospace);color:var(--text-3);margin-left:6px}
  .result-hero-meta{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
  .result-hero-body{max-height:260px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:rgba(120,130,160,.25) transparent}
  .result-hero-err{padding:8px 10px;border-radius:10px;background:color-mix(in srgb, #F43F5E 8%, transparent);border:1px solid color-mix(in srgb, #F43F5E 22%, transparent)}
  .result-hero-actions{display:flex;justify-content:flex-end;gap:6px}

  /* ── Inline "Re-login Google" CTA, always shown for gsync:* agents ── */
  .ip-auth-cta{flex-direction:row;align-items:center;justify-content:space-between;gap:10px;margin:0 0 10px;padding:8px 12px}
  .ip-auth-hint{text-transform:uppercase;letter-spacing:.06em}
  @media (prefers-reduced-motion: reduce){ .result-hero-caret{transition:none} }
</style>
