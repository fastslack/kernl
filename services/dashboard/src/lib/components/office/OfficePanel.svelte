<script lang="ts" context="module">
	export interface PanelOffice {
		id: string;
		name: string;
		color: string;
		kind?: string | null;
		/** The extension that created it, if any. */
		source_extension_id?: string;
		description?: string;
		repo_isolation?: string;
		home_repo_path?: string;
		/** 1 = switched off: its agents never run. */
		paused?: number;
	}

	export interface PanelMoveTarget {
		id: string;
		name: string;
		color: string;
	}
</script>

<script lang="ts">
	import OfficeProjects from './OfficeProjects.svelte';
	import OfficeQuestions from './OfficeQuestions.svelte';
	import OfficeAuditCard from './OfficeAuditCard.svelte';
	import OfficeToday from './OfficeToday.svelte';
	import OfficeReports from './OfficeReports.svelte';
	import { extPages } from '$lib/ext-host.js';
	import { extOfficeInbox, inboxSourcesFor, fetchExtInbox, actExtInbox, type ExtInboxInfo } from '$lib/office/ext-inbox.js';
	import { mergeInbox, type InboxItem } from '$lib/office/inbox.js';
	import { officeTabContext } from '$lib/office/ext-tab-loader.js';
	import { officeTabKey } from '$lib/office/ext-tabs.js';
	import { normalizeTab, officeTabList, resolveTab, type OfficeTabId } from '$lib/office/office-tabs.js';
	import { page } from '$app/stores';
	import type { PendingQuestion } from '../../../routes/agents-flow/world-types.js';
	import PanelHost from '$lib/components/panels/PanelHost.svelte';
	import { createEventDispatcher, onDestroy, tick } from 'svelte';
	import Drawer from '$lib/components/ui/Drawer.svelte';
	import Icon, { type IconName } from '$lib/components/ui/Icon.svelte';
	import { hueOf } from '$lib/panels/look.js';
	import LockedFeature from '$lib/components/ui/LockedFeature.svelte';
	import OfficeInfraPanel from '$lib/components/OfficeInfraPanel.svelte';
	import ExportOfficeDialog from './ExportOfficeDialog.svelte';
	import DeleteOfficeDialog from './DeleteOfficeDialog.svelte';
	import ExtOfficeTab from './ExtOfficeTab.svelte';
	import { extOfficeTabs, tabsForKind } from '$lib/office/ext-tabs.js';
	import RepoPicker from './RepoPicker.svelte';
	import { isAbsoluteHostPath } from '$lib/host-path.js';
	import { createAgent } from '$lib/api.js';
	import { t, locale } from '$lib/i18n/index.js';
	import { extWorlds, extensionKindLabel } from '$lib/world-plugins.js';
	import { OFFICE_KINDS, officeKindOf } from '$lib/office/office-kinds.js';
	import { OFFICE_PALETTE } from '$lib/office/office-palette.js';
	import { CADENCE_PRESETS, checkEvery, choiceForInterval, everyFor, parseEvery, type CadenceChoice } from '$lib/office/cadence.js';
	import {
		updateOffice,
		moveAgentToOffice,
		setOfficeLead,
		setLeadDistributes,
		setOfficePaused,
		setAgentActive,
		addLeadSchedule,
		updateSchedule,
		deleteSchedule,
		setOfficeRepo,
		type OfficePatch,
	} from '$lib/office/office-api.js';
	import { errorMessage } from '$lib/office/office-errors.js';
	import {
		cadencePlan,
		distributeState,
		leadSchedule,
		leadStatus,
		manualChainCount,
		type TeamChain,
		type TeamSchedule,
	} from '$lib/office/team-model.js';
	import { placeMenu, type MenuPlacement } from '$lib/office/menu-placement.js';
	import { probePanel } from '$lib/panels/client.js';
	import { pipelineView, workAreas, settingsViews, todayViews as viewsForToday } from '$lib/panels/views.js';
	import { textOf } from '$lib/panels/template.js';
	import type { RailAgent } from '$lib/office/rail-model.js';

	export let open = false;
	export let office: PanelOffice | null = null;
	export let agents: RailAgent[] = [];
	export let unassigned: RailAgent[] = [];
	/** Graph chains; the panel reads the lead → member ones. */
	export let chains: TeamChain[] = [];
	/** Graph schedules (active rows only). */
	export let schedules: TeamSchedule[] = [];
	/** Agents with active = 0 — a paused agent that is still finishing a run shows "working" in the rail. */
	export let inactiveIds: string[] = [];
	/** Offices a member of this one can move to. */
	export let moveTargets: PanelMoveTarget[] = [];
	/** The kernel's schedule floor (KERNEL_AGENT_MIN_SCHEDULE_SECONDS default). */
	export let minScheduleSeconds = 300;
	/** The repo the office's agents work on (home_repo_path, else the __cwd_path__ they share). */
	export let repoPath = '';
	/** null while the shell does not know yet (templates loading or failed): only an explicit false blocks Host. */
	export let hostAllowed: boolean | null = null;
	/** Real number of agents the backend will unassign on delete (includes the top agent the team list hides). */
	export let deleteCount: number | null = null;
	/** null while the shell is still reading the license. */
	export let envAvailable: boolean | null = null;
	export let otherOfficeNames: string[] = [];
	export let top = '52px';
	/** View of the office's declared panels to open first (from ?panel= in the URL). */
	export let initialPanelView: string | null = null;
	/** Bumped by a shortcut that opens this office on its flow, drawn as the 3D track. */
	export let flowRequest = 0;

	const dispatch = createEventDispatcher<{ close: void; changed: void; agentopen: { id: string }; deleted: { unassigned: number; flowId: string } }>();

	type FieldStatus = { status: 'idle' | 'saving' | 'saved' | 'error'; error?: string };
	const MENU_SIZE = { width: 232, height: 200 };
	let fields: Record<string, FieldStatus> = {};
	let name = '';
	let purpose = '';
	let loadedId = '';
	let bringOpen = false;
	let busy = '';
	let actionError = '';
	let teamError = '';
	let deleteOpen = false;
	let menuFor: string | null = null;
	let menuPos: MenuPlacement = { top: 0, left: 0, flipped: false };
	let menuEl: HTMLDivElement | undefined;
	let cadenceChoice: CadenceChoice = 'manual';
	let cadenceCustom = '';
	let cadenceError = '';
	let cadenceLoadedKey = '';
	let repoEditing = false;
	let repoDraft = '';
	let repoGitInit = true;
	let repoNote = '';
	/** "Quitar repo" strips the agents' repo variables: it takes a second click. */
	let repoConfirmRemove = false;
	/** The lead a schedule 'add' was already sent for, until the refreshed schedules prove it landed. */
	let cadencePendingAdd: string | null = null;

	// ── Tabs ───────────────────────────────────────────────────
	// Same strip as the agent drawer, tinted with the office colour so the
	// two panels never read as one. Panels only shows up when the office
	// declares some (panels.v1); it opens first because it is the office's
	// own working surface.
	// `ext:<slug>:<id>`: a tab an extension adds for offices of its kind (lib/office/ext-tabs.ts).
	type OfficeTab = OfficeTabId;
	let tab: OfficeTab = 'today';
	let hasPanels = false;
	/** The operator picked a tab: the panels probe landing late must not yank them back. */
	let tabTouched = false;

	/** The office whose panels the probe read, and the view that draws its flow (a board), if any. */
	let panelsFor = '';
	let flowView: string | null = null;
	let panelHost: PanelHost | undefined;
	let flowHandled = 0;

	async function probePanels(flowId: string) {
		hasPanels = false;
		todayViews = { kpis: null, timeline: null, board: null };
		setViews = [];
		workTitle = '';
		panelsFor = '';
		flowView = null;
		// A read that fails (the kernel busy for seconds, an extension reloading) is tried again; only "no panel" is final.
		let res: Awaited<ReturnType<typeof probePanel>>['panel'] = null;
		for (const wait of [0, 2000, 5000, 15000, 30000]) {
			if (wait) await new Promise((r) => setTimeout(r, wait));
			if (office?.id !== flowId) return;
			const got = await probePanel(flowId);
			res = got.panel;
			if (!got.failed) break;
		}
		if (office?.id !== flowId) return;
		hasPanels = !!res?.spec && workAreas(res.spec).length > 0;
		todayViews = res?.spec ? viewsForToday(res.spec) : { kpis: null, timeline: null, board: null };
		setViews = res?.spec ? settingsViews(res.spec) : [];
		workTitle = res?.spec?.workTitle ? textOf(res.spec.workTitle, $locale) : '';
		flowView = hasPanels && res ? pipelineView(res.spec) : null;
		panelsFor = flowId;
		// Opened on one of its views (an object in the world): that view lives in Work.
		if (hasPanels && initialPanelView && !tabTouched) tab = 'work';
	}

	/** The office's panel views placed on Settings (its own log, say). */
	let setViews: string[] = [];
	/** The office's panel views placed on Today (panels.v1 `place`). */
	let todayViews: { kpis: string | null; timeline: string | null; board: string | null } = { kpis: null, timeline: null, board: null };
	/** What the office calls its Work tab (panels.v1 workTitle). */
	let workTitle = '';
	/** Today → one of the office's views, in Work. */
	async function openWorkView(viewId: string) {
		tab = 'work';
		tabTouched = true;
		await tick();
		panelHost?.openView(viewId);
	}

	/** Panels → the flow, as the 3D track: the shortcut in the header, and the ones that open the office on it. */
	async function showFlow() {
		tab = 'work';
		tabTouched = true;
		await tick();
		await panelHost?.showFlow();
	}
	// Only once the probe has read THIS office: a request made while another office was open waits for it.
	$: if (flowRequest !== flowHandled && office && panelsFor === office.id) {
		flowHandled = flowRequest;
		if (flowView) void showFlow();
	}

	const iconOf = (n: string) => n as IconName;
	let tabWord = '';
	// Once the office's panels are probed its tabs are known: a link to one it lacks lands on Today, never a blank body.
	$: if (office && panelsFor === office.id) {
		const next = resolveTab(tab, tabList.map((it) => it.id), tabWord);
		// The word waits for the extension tabs (the manifest can arrive after the office): kept until one matches.
		if (tabWord && next.startsWith('ext:')) tabWord = '';
		if (next !== tab) tab = next;
	}
	$: tabList = officeTabList({
		hasWork: hasPanels,
		workLabel: workTitle || $t('office.panel.tab_work'),
		ext: extTabs.map((et) => ({ key: et.key, label: et.label, icon: et.icon })),
		inboxCount,
		agents: agents.length,
		working,
		hostBroken,
	}, (k) => $t(k));

	// What this office waits on from the operator (pending + "Te toca"). Every
	// office has the tab: any agent can raise a question. Polled while open.
	let officeQuestions: PendingQuestion[] = [];
	async function loadOfficeQuestions() {
		const flowId = office?.id;
		if (!flowId) return;
		try {
			const lists = await Promise.all(['pending', 'owed'].map(async (st) => {
				const r = await fetch(`/api/agents/questions?status=${st}&limit=200`);
				return r.ok ? ((await r.json()).questions ?? []) as PendingQuestion[] : [];
			}));
			if (office?.id !== flowId) return;
			// A question keeps the office its agent was in when it asked: an agent
			// that moved since still brings its open questions to its new office.
			const members = new Set(agents.map((a) => a.id));
			officeQuestions = lists.flat().filter((q) => q.flow_id === flowId || members.has(q.from_agent_id));
			// Waiting on the operator wins over everything else the panel can open on.
		} catch { /* keep the last list */ }
	}
	// What the office's extensions add to Today's inbox (approvals and the like), read with the questions.
	let extInbox: InboxItem[] = [];
	$: inboxSources = office ? inboxSourcesFor($extOfficeInbox, kind) : [];
	const rpcFor = (src: ExtInboxInfo) => {
		const ctx = officeTabContext({ slug: src.slug, id: 'inbox', icon: 'inbox', title: src.slug, entry: 'frontend/entry.js', version: '0', export: '', kinds: src.kinds });
		return (action: string, params: Record<string, unknown>) => ctx.rpc(action, params);
	};
	async function loadExtInbox() {
		const flowId = office?.id;
		if (!flowId || inboxSources.length === 0) { extInbox = []; return; }
		const lists = await Promise.all(inboxSources.map((src) => fetchExtInbox(src, flowId, rpcFor(src)).catch(() => [] as InboxItem[])));
		if (office?.id === flowId) extInbox = lists.flat();
	}
	$: if (office && inboxSources) void loadExtInbox();
	async function actOnItem(item: InboxItem, action: string, note: string) {
		const src = inboxSources.find((s) => s.slug === item.source);
		if (!src) return;
		await actExtInbox(src, item.id, action, note, rpcFor(src));
		await Promise.all([loadExtInbox(), loadOfficeQuestions()]);
	}
	/** Where an inbox item's full view lives: one of its extension's tabs, opened on it. */
	let extTabParams: Record<string, Record<string, string>> = {};
	function openItem(item: InboxItem) {
		if (!item.open) return;
		const key = officeTabKey({ slug: item.source, id: item.open.tab });
		if (!extTabs.some((et) => et.key === key)) return;
		extTabParams = { ...extTabParams, [key]: item.open.params ?? {} };
		selectTab(key as OfficeTab);
	}
	$: inboxCount = mergeInbox(officeQuestions, extInbox).length;
	const questionsTimer = setInterval(() => { if (open) { void loadOfficeQuestions(); void loadExtInbox(); } }, 20_000);
	onDestroy(() => clearInterval(questionsTimer));
	$: agentNames = Object.fromEntries(agents.map((a) => [a.id, a.name]));

	/** A member's avatar: initials on a colour that is theirs across every visit. */
	const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

	function selectTab(next: OfficeTab) {
		tab = next;
		tabWord = '';
		tabTouched = true;
	}

	$: if (office && office.id !== loadedId) {
		loadedId = office.id;
		name = office.name;
		purpose = office.description ?? '';
		fields = {};
		bringOpen = false;
		actionError = '';
		teamError = '';
		deleteOpen = false;
		menuFor = null;
		repoEditing = false;
		repoNote = '';
		repoConfirmRemove = false;
		const raw = $page.url.searchParams.get('tab') ?? '';
		const asked = normalizeTab(raw);
		tab = asked ?? 'today';
		// A bare word that names no core tab (`?tab=repos`) names an extension's tab: resolved once the tabs are known.
		tabWord = asked ? '' : raw;
		tabTouched = !!asked || !!raw;
		officeQuestions = [];
		extInbox = [];
		extTabParams = {};
		void probePanels(office.id);
		void loadOfficeQuestions();
	}
	// Kinds installed extensions declare (their own building in 3D) keep their id.
	$: extKinds = $extWorlds.flatMap((w) => w.kinds.map((k) => k.id));
	$: kind = office?.kind && extKinds.includes(office.kind) ? office.kind : officeKindOf(office);
	/** What extensions add for this kind of office: its work lives in the modal, not on a page of its own. */
	$: extTabs = office ? tabsForKind($extOfficeTabs, kind, $locale, office.source_extension_id) : [];
	/** The dashboard of the extension that created the office, when it has a page of its own. */
	$: ownPage = office?.source_extension_id ? $extPages.find((p) => p.extensionId === office.source_extension_id) : undefined;
	// An office with extension tabs opens on the first one, unless its panels or its questions claim it first.
	$: kindLabel = (k: string) => extensionKindLabel(k, $locale) ?? $t(`office.kind.${k}`);
	$: nameTaken = !!office && name.trim().toLowerCase() !== office.name.trim().toLowerCase()
		&& otherOfficeNames.some((n) => n.trim().toLowerCase() === name.trim().toLowerCase());
	$: palette = office && !(OFFICE_PALETTE as readonly string[]).includes(office.color) ? [office.color, ...OFFICE_PALETTE] : [...OFFICE_PALETTE];
	$: working = agents.filter((a) => a.state === 'working').length;
	$: isolation = office?.repo_isolation === 'host' ? 'host' : 'sandbox';
	$: hostBroken = office?.repo_isolation === 'host' && hostAllowed === false;

	$: lead = leadStatus(agents);
	$: leadId = lead.kind === 'one' ? lead.leadId : null;
	// The set the kernel counts (Task 4): the rail's office agents, paused ones included; the rail already drops the top agent.
	$: memberIds = agents.filter((a) => a.id !== leadId).map((a) => a.id);
	$: distribute = distributeState(chains, leadId, memberIds);
	$: manualChains = manualChainCount(chains, leadId, memberIds);
	$: currentSchedule = leadSchedule(schedules, leadId);
	$: cadenceKey = `${office?.id ?? ''}:${leadId ?? ''}:${currentSchedule?.id ?? ''}:${currentSchedule?.interval_ms ?? 0}:${currentSchedule?.cron_expression ?? ''}`;
	$: if (cadenceKey !== cadenceLoadedKey) {
		cadenceLoadedKey = cadenceKey;
		cadencePendingAdd = null;
		loadCadence(currentSchedule);
	}
	$: menuAgent = menuFor ? (agents.find((a) => a.id === menuFor) ?? null) : null;

	const ids = { name: 'k-op-name', purpose: 'k-op-purpose', kind: 'k-op-kind', cadence: 'k-op-cadence' };

	function loadCadence(schedule: TeamSchedule | null) {
		const picked = choiceForInterval(schedule?.cron_expression ? null : schedule?.interval_ms);
		cadenceChoice = schedule?.cron_expression ? 'custom' : picked.choice;
		cadenceCustom = picked.custom;
		cadenceError = '';
	}

	function markSaved(field: string) {
		fields = { ...fields, [field]: { status: 'saved' } };
		setTimeout(() => {
			if (fields[field]?.status === 'saved') fields = { ...fields, [field]: { status: 'idle' } };
		}, 1500);
	}

	async function save(field: string, patch: OfficePatch) {
		if (!office) return;
		fields = { ...fields, [field]: { status: 'saving' } };
		try {
			await updateOffice(office.id, patch);
			markSaved(field);
			dispatch('changed');
		} catch (err) {
			fields = { ...fields, [field]: { status: 'error', error: errorMessage(err) } };
		}
	}

	function blurOnEnter(e: KeyboardEvent) {
		if (e.key === 'Enter') (e.currentTarget as HTMLElement).blur();
	}

	function saveKind(e: Event) {
		const value = (e.currentTarget as HTMLSelectElement).value;
		void save('kind', { kind: value });
	}

	function saveName() {
		if (!office) return;
		const value = name.trim();
		if (!value) { name = office.name; return; }
		if (value === office.name || nameTaken) return;
		void save('name', { name: value });
	}

	function savePurpose() {
		if (!office || purpose.trim() === (office.description ?? '').trim()) return;
		void save('purpose', { description: purpose.trim() });
	}

	async function addAgent() {
		if (!office) return;
		busy = 'new';
		actionError = '';
		try {
			const res = (await createAgent({ name: $t('office.panel.new_agent'), flow_id: office.id })) as {
				agent_id?: string;
				agent?: { id?: string };
				id?: string;
			};
			dispatch('changed');
			const id = res?.agent_id ?? res?.agent?.id ?? res?.id;
			if (id) dispatch('agentopen', { id });
		} catch (err) {
			actionError = errorMessage(err);
		} finally {
			busy = '';
		}
	}

	async function bring(agentId: string) {
		if (!office) return;
		busy = agentId;
		actionError = '';
		try {
			await moveAgentToOffice(agentId, office.id);
			bringOpen = false;
			dispatch('changed');
		} catch (err) {
			actionError = errorMessage(err);
		} finally {
			busy = '';
		}
	}

	let exportOpen = false;

	// ── Member menu ────────────────────────────────────────────
	async function openMenu(e: MouseEvent, agentId: string) {
		if (menuFor === agentId) { menuFor = null; return; }
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		menuPos = placeMenu(rect, MENU_SIZE, { width: window.innerWidth, height: window.innerHeight });
		menuFor = agentId;
		await tick();
		menuEl?.querySelector<HTMLElement>('button, select')?.focus({ preventScroll: true });
	}

	function onWindowClick(e: MouseEvent) {
		if (!menuFor) return;
		if (menuEl && e.target instanceof Node && menuEl.contains(e.target)) return;
		menuFor = null;
	}

	function onWindowKeydown(e: KeyboardEvent) {
		if (menuFor && e.key === 'Escape') {
			// Bound with |capture: Svelte attaches the Drawer's window listener (a child)
			// before this component's, so a bubbling listener here would run after it.
			e.preventDefault();
			e.stopPropagation();
			menuFor = null;
		}
	}

	async function teamAction(key: string, action: () => Promise<unknown>) {
		menuFor = null;
		busy = key;
		teamError = '';
		try {
			await action();
			dispatch('changed');
		} catch (err) {
			teamError = errorMessage(err);
		} finally {
			busy = '';
		}
	}

	function openMember(agentId: string) {
		menuFor = null;
		dispatch('agentopen', { id: agentId });
	}

	function makeLead(agentId: string) {
		if (!office) return;
		const flowId = office.id;
		void teamAction(`lead:${agentId}`, () => setOfficeLead(flowId, agentId));
	}

	function moveMember(agentId: string, e: Event) {
		const flowId = (e.currentTarget as HTMLSelectElement).value;
		if (!flowId) return;
		void teamAction(`move:${agentId}`, () => moveAgentToOffice(agentId, flowId));
	}

	function togglePause(agentId: string) {
		const paused = inactiveIds.includes(agentId);
		void teamAction(`pause:${agentId}`, () => setAgentActive(agentId, paused));
	}

	function togglePower() {
		if (!office) return;
		const flowId = office.id;
		const paused = office.paused !== 1;
		void teamAction('power', () => setOfficePaused(flowId, paused));
	}

	// Switched off while runs are still finishing: "Cortar ya" cancels them.
	$: draining = office?.paused === 1 && working > 0;
	function cutNow() {
		if (!office) return;
		const flowId = office.id;
		void teamAction('power', () => setOfficePaused(flowId, true, true));
	}

	function toggleDistribute(e: Event) {
		// Show the real state until the refreshed graph arrives; a failure then leaves it right.
		(e.currentTarget as HTMLInputElement).checked = distribute === 'on';
		if (!office || !leadId) return;
		const flowId = office.id;
		const enable = distribute !== 'on';
		void teamAction('distribute', () => setLeadDistributes(flowId, enable));
	}

	// ── Lead cadence ───────────────────────────────────────────
	async function applyCadence(choice: CadenceChoice, custom: string) {
		if (!leadId || fields.cadence?.status === 'saving') return;
		cadenceError = '';
		const every = everyFor(choice, custom);
		let nextMs: number | null = null;
		if (every !== null) {
			const check = checkEvery(every, minScheduleSeconds);
			if (check === 'invalid') { cadenceError = $t('office.cadence.invalid'); return; }
			if (check === 'too_short') { cadenceError = $t('office.cadence.too_short', { min: Math.ceil(minScheduleSeconds / 60) }); return; }
			nextMs = parseEvery(every);
		}
		const plan = cadencePlan(currentSchedule, nextMs);
		if (plan.action === 'none') return;
		// Adding already went out for this lead; the schedules prop hasn't caught up yet — wait for
		// cadenceKey to move (leadSchedule finds the new row) before another 'add' can be planned.
		if (plan.action === 'add' && cadencePendingAdd === leadId) return;
		const agentId = leadId;
		fields = { ...fields, cadence: { status: 'saving' } };
		try {
			if (plan.action === 'add') { await addLeadSchedule(agentId, plan.intervalMs); cadencePendingAdd = agentId; }
			else if (plan.action === 'update') await updateSchedule(plan.scheduleId, { interval_ms: plan.intervalMs });
			else await deleteSchedule(plan.scheduleId);
			markSaved('cadence');
			dispatch('changed');
		} catch (err) {
			fields = { ...fields, cadence: { status: 'error', error: errorMessage(err) } };
		}
	}

	function onCadenceSelect(e: Event) {
		const value = (e.currentTarget as HTMLSelectElement).value as CadenceChoice;
		cadenceChoice = value;
		cadenceError = '';
		if (value !== 'custom') void applyCadence(value, '');
	}

	function applyCustomCadence() {
		if (!cadenceCustom.trim()) return;
		void applyCadence('custom', cadenceCustom);
	}

	// ── Repo ───────────────────────────────────────────────────
	function startRepoEdit() {
		repoEditing = true;
		repoDraft = repoPath;
		repoGitInit = true;
		repoNote = '';
		repoConfirmRemove = false;
		fields = { ...fields, repo: { status: 'idle' } };
	}

	async function saveRepo(path: string | null) {
		if (!office) return;
		const flowId = office.id;
		const clean = path === null ? null : path.trim();
		if (clean !== null && !isAbsoluteHostPath(clean)) {
			fields = { ...fields, repo: { status: 'error', error: $t('office.panel.repo_absolute') } };
			return;
		}
		fields = { ...fields, repo: { status: 'saving' } };
		try {
			const result = await setOfficeRepo(flowId, clean, repoGitInit);
			repoEditing = false;
			repoConfirmRemove = false;
			repoNote = result.git === 'missing' ? $t('office.panel.repo_git_missing') : result.git === 'failed' ? result.gitDetail : '';
			markSaved('repo');
			dispatch('changed');
		} catch (err) {
			fields = { ...fields, repo: { status: 'error', error: errorMessage(err) } };
		}
	}

	// The directory tile's state and colours, so the drawer reads as that tile grown.
	type OfficeState = 'working' | 'review' | 'paused' | 'idle' | 'off' | 'draining';
	const STATE_COLOR: Record<OfficeState, string> = { working: '#34D399', draining: '#FBBF24', review: '#FB923C', paused: '#60A5FA', idle: '#94A3B8', off: '#64748B' };
	const AGENT_COLOR: Record<RailAgent['state'], string> = { working: '#34D399', paused: '#60A5FA', error: '#F43F5E', idle: '#94A3B8' };
	$: officeState = ((): OfficeState => {
		if (office?.paused === 1) return working > 0 ? 'draining' : 'off';
		if (agents.some((a) => a.state === 'error')) return 'review';
		if (working > 0) return 'working';
		if (agents.length && agents.every((a) => a.state === 'paused')) return 'paused';
		return 'idle';
	})();

	function statusText(field: string): string {
		const f = fields[field];
		if (!f) return '';
		if (f.status === 'saving') return $t('office.common.saving');
		if (f.status === 'saved') return $t('office.common.saved');
		if (f.status === 'error') return $t('office.common.save_failed', { error: f.error ?? '' });
		return '';
	}
</script>

<svelte:window on:click={onWindowClick} on:keydown|capture={onWindowKeydown} on:scroll|capture={() => (menuFor = null)} on:resize={() => (menuFor = null)} />

<Drawer open={open && !!office} {top} width="clamp(480px, 64vw, 1080px)" label={office ? $t('office.panel.label', { name: office.name }) : ''} on:close>
	<svelte:fragment slot="head">
		{#if office}
			<!-- The tile the drawer opened from, grown: mark, name, state, who is working, the switch. -->
			<div class="op-hero" style:--oc={office.color}>
				<div class="ol-mhead">
					<span class="ol-mark lg" aria-hidden="true">{office.name.slice(0, 2).toUpperCase()}</span>
					<!-- Name, and under it what the office is doing: the drawer already says it is an office. -->
					<div class="ol-ttl">
						<h2 class="ol-title">{office.name}</h2>
						<div class="op-meta">
							<span class="ol-st" class:live={officeState === 'working'} style:--sc={STATE_COLOR[officeState]}><i aria-hidden="true"></i>{$t('office.directory.' + officeState)}</span>
							<span class="ol-chip soft" style:--c={office.color}>{kindLabel(kind)}</span>
							<span class="ol-cnt">{#if working > 0}<b>{$t('office.panel.working', { n: working })}</b> · {/if}{$t('office.panel.agents', { n: agents.length })}</span>
							{#if draining}
								<span class="ol-chip soft" style="--c:#FBBF24"><i aria-hidden="true"></i>{$t('office.power.draining', { n: working })}</span>
								<button class="ol-chip op-cut" style="--c:#F87171" type="button" disabled={busy === 'power'} title={$t('office.power.cut_now_help')} on:click={cutNow}>{$t('office.power.cut_now')}</button>
							{:else if office.paused === 1}<span class="ol-chip soft" style="--c:#64748B"><i aria-hidden="true"></i>{$t('office.power.off_help')}</span>{/if}
						</div>
					</div>
					<button class="op-power" class:on={office.paused !== 1} type="button" role="switch" aria-checked={office.paused !== 1}
						disabled={busy === 'power'}
						title={$t(office.paused === 1 ? 'office.power.turn_on' : 'office.power.turn_off')}
						on:click={togglePower}>
						<span class="ol-corner" class:on={office.paused !== 1} aria-hidden="true">⏻</span>{$t(office.paused === 1 ? 'office.power.off' : 'office.power.on')}
					</button>
					{#if flowView && panelsFor === office.id}
						<!-- Straight to the office's flow on the 3D track, wherever the drawer is. -->
						<button class="op-flow" type="button" title={$t('office.panel.flow_3d_help')} on:click={showFlow}>
							<Icon name="cube" size={14} />{$t('office.panel.flow_3d')}
						</button>
					{/if}
					{#if ownPage}
						<a class="op-flow" href="/{ownPage.view}" title={$t('office.panel.dashboard_help')}>
							<Icon name="grid" size={14} />{$t('office.panel.dashboard')}
						</a>
					{/if}
					<!-- Export sits up here as an icon: a footer bar took height from the panels. -->
					<button class="op-icon" type="button" title={$t('office.panel.export')} aria-label={$t('office.panel.export')} on:click={() => (exportOpen = true)}><Icon name="download" size={15} /></button>
					<button class="op-icon op-close" type="button" aria-label={$t('office.common.close')} on:click={() => dispatch('close')}><Icon name="x" size={15} /></button>
				</div>
				<span class="ol-meter op-meter" aria-hidden="true"><i style="width: {working ? Math.max(8, (working / Math.max(1, agents.length)) * 100) : 0}%"></i></span>
				<div class="ol-seg op-tabs" role="tablist" aria-label={$t('office.panel.tabs_label')}>
					{#each tabList as it (it.id)}
						<button role="tab" type="button" style:--c={office.color} aria-selected={tab === it.id} class:on={tab === it.id} on:click={() => selectTab(it.id)}>
							<Icon name={iconOf(it.icon)} size={13} />
							<span>{it.label}</span>
							{#if it.count !== undefined}<em>{it.count}</em>{/if}
							{#if it.live}<span class="op-tab-live" aria-hidden="true"></span>{/if}
							{#if it.warn}<span class="op-tab-warn" aria-hidden="true">!</span>{/if}
						</button>
					{/each}
				</div>
			</div>
		{/if}
	</svelte:fragment>

	{#if office}
		<!-- The office's own panels (panels.v1). The tab only exists when it declares some. -->
		{#if tab === 'work' && hasPanels}
		<section class="op-panels" style="--oc:{office.color}">
			<PanelHost bind:this={panelHost} flowId={office.id} initialView={initialPanelView} showLog={false} />
		</section>
		{/if}
		{#each extTabs as et (et.key)}
			{#if tab === et.key}
			<section class="op-ext" style="--oc:{office.color}">
				<ExtOfficeTab info={et} office={{ id: office.id, name: office.name, color: office.color, kind }} params={extTabParams[et.key] ?? {}} />
			</section>
			{/if}
		{/each}

		{#if tab === 'settings'}
		<div class="op-settings">
		<div class="op-set-col">
		<section class="ol-card" style="--oc:#22D3EE">
			<h3 class="ol-h">{$t('office.panel.identity')}</h3>
			<div class="k-field">
				<label class="k-label" for={ids.name}>{$t('office.panel.name')}<span class="op-status">{statusText('name')}</span></label>
				<input id={ids.name} class="k-input" bind:value={name} aria-invalid={nameTaken} maxlength="40"
					on:blur={saveName} on:keydown={blurOnEnter} />
				{#if nameTaken}<p class="k-error">{$t('office.panel.name_taken')}</p>{/if}
			</div>
			<div class="k-field">
				<label class="k-label" for={ids.purpose}>{$t('office.panel.purpose')}<span class="op-status">{statusText('purpose')}</span></label>
				<textarea id={ids.purpose} class="k-input" rows="3" bind:value={purpose} placeholder={$t('office.panel.purpose_ph')} on:blur={savePurpose}></textarea>
			</div>
		</section>
		<section class="ol-card" style="--oc:{office.color}">
			<h3 class="ol-h">{$t('office.panel.look')}</h3>
			<div class="k-field">
				<span class="k-label" id="k-op-color">{$t('office.panel.color')}<span class="op-status">{statusText('color')}</span></span>
				<div class="op-swatches" role="radiogroup" aria-labelledby="k-op-color">
					{#each palette as color, i (color)}
						<button class="op-swatch" type="button" role="radio" aria-checked={office.color === color} aria-label={$t('office.common.color_n', { n: i + 1, total: palette.length })}
							style="background:{color};--sw:{color}" on:click={() => { if (office && office.color !== color) void save('color', { color }); }}></button>
					{/each}
				</div>
			</div>
			<div class="k-field">
				<label class="k-label" for={ids.kind}>{$t('office.panel.kind')}<span class="op-status">{statusText('kind')}</span></label>
				<select id={ids.kind} class="k-input" value={kind} title={$t('office.kind.help')}
					on:change={saveKind}>
					{#each [...OFFICE_KINDS, ...extKinds] as k (k)}<option value={k}>{kindLabel(k)}</option>{/each}
				</select>
			</div>
			{#each ['name', 'color', 'kind', 'purpose'] as field (field)}
				{#if fields[field]?.status === 'error'}<p class="k-error" role="alert">{statusText(field)}</p>{/if}
			{/each}
		</section>
		<section class="ol-card op-card op-danger" style="--oc:#F43F5E">
			<div class="op-danger-txt">
				<h3 class="ol-h">{$t('office.panel.danger')}</h3>
				<p class="k-help">{$t('office.panel.danger_help')}</p>
			</div>
			<button class="ol-btn danger" type="button" on:click={() => (deleteOpen = true)}><Icon name="trash" size={14} />{$t('office.panel.delete')}</button>
		</section>
		</div>
		<div class="op-set-col">
		<section class="ol-card op-card" style="--oc:#34D399">
			<h3 class="ol-h">{$t('office.panel.repo')}<span class="op-status">{statusText('repo')}</span></h3>
			{#if repoEditing}
				<RepoPicker bind:value={repoDraft} label={$t('office.panel.repo_path')} required allowRegistered
					disabled={fields.repo?.status === 'saving'} invalid={fields.repo?.status === 'error'}
					on:change={() => (fields = { ...fields, repo: { status: 'idle' } })} />
				<label class="op-check">
					<input type="checkbox" bind:checked={repoGitInit} />
					<span>{$t('office.panel.repo_git_init')}</span>
				</label>
				<div class="op-actions">
					<button class="ol-btn" type="button" disabled={!repoDraft.trim() || fields.repo?.status === 'saving'} on:click={() => saveRepo(repoDraft)}>
						<Icon name="check" size={14} />{$t('office.panel.repo_save')}
					</button>
					<button class="ol-btn ghost" type="button" on:click={() => (repoEditing = false)}>{$t('office.common.cancel')}</button>
				</div>
			{:else if repoPath}
				<div class="ol-row op-repo" style="--oc:#34D399">
					<span class="ol-mark" aria-hidden="true"><Icon name="branch" size={14} /></span>
					<code>{repoPath}</code>
					<span class="ol-chip soft" style="--c:{isolation === 'host' ? '#FB923C' : '#34D399'}">{isolation === 'host' ? $t('office.panel.host') : $t('office.panel.sandbox')}</span>
				</div>
				{#if repoConfirmRemove}
					<div class="op-actions">
						<button class="ol-btn danger" type="button" disabled={fields.repo?.status === 'saving'} on:click={() => saveRepo(null)}>
							<Icon name="x" size={14} />{$t('office.panel.repo_remove_confirm')}
						</button>
						<button class="ol-btn ghost" type="button" on:click={() => (repoConfirmRemove = false)}>{$t('office.common.cancel')}</button>
					</div>
				{:else}
					<div class="op-actions">
						<button class="ol-btn ghost" type="button" on:click={startRepoEdit}><Icon name="pencil" size={14} />{$t('office.panel.repo_change')}</button>
						<button class="ol-btn ghost" type="button" disabled={fields.repo?.status === 'saving'} on:click={() => (repoConfirmRemove = true)}>
							<Icon name="x" size={14} />{$t('office.panel.repo_remove')}
						</button>
					</div>
				{/if}
				<p class="k-help">{$t('office.panel.repo_remove_help')}</p>
				<div class="k-field">
					<span class="k-label" id="k-op-iso">{$t('office.panel.isolation')}<span class="op-status">{statusText('isolation')}</span></span>
					<div class="ol-seg op-iso" role="radiogroup" aria-labelledby="k-op-iso">
						<button type="button" role="radio" style="--c:#34D399" class:on={isolation === 'sandbox'} aria-checked={isolation === 'sandbox'}
							on:click={() => { if (isolation !== 'sandbox') void save('isolation', { repo_isolation: 'sandbox' }); }}><Icon name="grid" size={13} />{$t('office.panel.sandbox')}</button>
						<button type="button" role="radio" style="--c:#FB923C" class:on={isolation === 'host'} aria-checked={isolation === 'host'} disabled={hostAllowed === false && isolation !== 'host'}
							on:click={() => { if (isolation !== 'host') void save('isolation', { repo_isolation: 'host' }); }}><Icon name="server" size={13} />{$t('office.panel.host')}</button>
					</div>
					<p class="k-help">{$t('office.panel.isolation_help')}{#if hostAllowed === false} {$t('office.panel.host_off')}{/if}</p>
				</div>
				{#if hostBroken}
					<div class="op-callout" role="alert">
						<Icon name="alert" />
						<div>
							<p>{$t('office.panel.host_broken')}</p>
							<button class="ol-btn" type="button" on:click={() => void save('isolation', { repo_isolation: 'sandbox' })}>{$t('office.panel.switch_sandbox')}</button>
						</div>
					</div>
				{/if}
			{:else}
				<p class="k-help">{$t('office.panel.no_repo')}</p>
				<button class="ol-btn op-self-start" type="button" on:click={startRepoEdit}><Icon name="branch" size={14} />{$t('office.panel.repo_set')}</button>
			{/if}
			{#if fields.repo?.status === 'error'}<p class="k-error" role="alert">{statusText('repo')}</p>{/if}
			{#if repoNote}<p class="k-help">{repoNote}</p>{/if}
		</section>
		<section class="ol-card op-card" style="--oc:#60A5FA">
			<h3 class="ol-h">{$t('office.panel.tab_projects')}</h3>
			<OfficeProjects flowId={office.id} leadId={agents.find((a) => a.lead)?.id ?? null} />
		</section>
		</div>
		<div class="op-set-col">
		<section class="ol-card op-card" style="--oc:#FB923C">
			<h3 class="ol-h">{$t('office.panel.environment')}</h3>
			{#if envAvailable === true}
				<OfficeInfraPanel flowId={office.id} officeName={office.name} color={office.color} />
			{:else if envAvailable === false}
				<LockedFeature title={$t('office.locked.environment_title')} description={$t('office.locked.environment_body')} />
			{/if}
		</section>
		<section class="ol-card op-card op-audit" style="--oc:#94A3B8">
			{#each setViews as sv (sv)}
				<section class="ol-card op-card op-setview"><PanelHost flowId={office.id} only={sv} place="settings" compact showLog={false} /></section>
			{/each}
			<OfficeAuditCard flowId={office.id} />
		</section>
		</div>
		</div>
		{/if}

		{#if tab === 'team'}
		<section class="ol-card op-card" style="--oc:#A78BFA">
			<h3 class="ol-h">{$t('office.panel.team', { n: agents.length })}{#if working > 0}<small>{$t('office.panel.working', { n: working })}</small>{/if}</h3>
			{#if agents.length === 0}
				<p class="k-help">{$t('office.panel.no_agents')}</p>
			{:else}
				<ul class="ol-list op-members">
					{#each agents as agent (agent.id)}
						<li class="ol-row op-member" class:lead={agent.lead} style:--oc={hueOf(agent.name)}>
							<button class="op-member-main" type="button" on:click={() => openMember(agent.id)} title={$t('office.panel.menu_open')}>
								<span class="ol-mark op-avatar" aria-hidden="true">{initials(agent.name)}{#if agent.lead}<span class="op-crown"><Icon name="star" size={9} filled /></span>{/if}</span>
								<span class="ol-row-txt"><b>{agent.name}</b>{#if agent.lead}<small class="op-lead">{$t('office.rail.lead')}</small>{/if}</span>
							</button>
							{#if agent.state !== 'idle'}
								<span class="ol-st" class:live={agent.state === 'working'} style:--sc={AGENT_COLOR[agent.state]}><i aria-hidden="true"></i>{$t(`office.state.${agent.state}`)}</span>
							{/if}
							<button class="ol-btn ghost op-open" type="button" aria-haspopup="menu" aria-expanded={menuFor === agent.id}
								aria-label={$t('office.panel.member_menu', { name: agent.name })} disabled={busy.endsWith(`:${agent.id}`)}
								on:click|stopPropagation={(e) => openMenu(e, agent.id)}>
								<Icon name="more" size={14} />
							</button>
						</li>
					{/each}
				</ul>
			{/if}

			{#if menuAgent}
				{@const m = menuAgent}
				<div bind:this={menuEl} class="op-menu" class:op-menu--up={menuPos.flipped} role="menu" tabindex="-1"
					style="top:{menuPos.top}px;left:{menuPos.left}px">
					<button class="op-menu-item" type="button" role="menuitem" on:click={() => openMember(m.id)}>
						<Icon name="chev-r" size={14} />{$t('office.panel.menu_open')}
					</button>
					{#if !m.lead}
						<button class="op-menu-item" type="button" role="menuitem" on:click={() => makeLead(m.id)}>
							<Icon name="star" size={14} />{$t('office.panel.menu_make_lead')}
						</button>
					{/if}
					{#if moveTargets.length > 0}
						<div class="op-menu-move">
							<span class="op-menu-label" id="k-op-move-{m.id}"><Icon name="move" size={14} />{$t('office.panel.menu_move')}</span>
							<select class="k-input" aria-labelledby="k-op-move-{m.id}" title={$t('office.panel.move_label', { name: m.name })}
								on:change={(e) => moveMember(m.id, e)}>
								<option value="">{$t('office.panel.move_pick')}</option>
								{#each moveTargets as target (target.id)}<option value={target.id}>{target.name}</option>{/each}
							</select>
						</div>
					{/if}
					<button class="op-menu-item" type="button" role="menuitem" on:click={() => togglePause(m.id)}>
						<Icon name={inactiveIds.includes(m.id) ? 'play' : 'minus'} size={14} />
						{inactiveIds.includes(m.id) ? $t('office.panel.menu_resume') : $t('office.panel.menu_pause')}
					</button>
				</div>
			{/if}

			<div class="op-actions">
				<button class="ol-btn" type="button" disabled={busy === 'new'} on:click={addAgent}><Icon name="plus" size={14} />{$t('office.panel.new_agent')}</button>
				<button class="ol-btn ghost" type="button" aria-expanded={bringOpen} on:click={() => (bringOpen = !bringOpen)}><Icon name="move" size={14} />{$t('office.panel.bring')}</button>
			</div>
			{#if bringOpen}
				{#if unassigned.length === 0}
					<p class="k-help">{$t('office.panel.no_unassigned')}</p>
				{:else}
					<ul class="ol-list op-bring">
						{#each unassigned as agent (agent.id)}
							<li><button class="ol-row" type="button" style:--oc={hueOf(agent.name)} disabled={busy === agent.id} on:click={() => bring(agent.id)}>
								<span class="ol-mark" aria-hidden="true">{initials(agent.name)}</span>
								<span class="ol-row-txt"><b>{agent.name}</b></span>
								<Icon name="plus" size={13} />
							</button></li>
						{/each}
					</ul>
				{/if}
			{/if}

			{#if teamError}<p class="k-error" role="alert">{teamError}</p>{/if}
			{#if actionError}<p class="k-error" role="alert">{actionError}</p>{/if}
		</section>

		<section class="ol-card op-card" style="--oc:#FBBF24">
			<h3 class="ol-h">{$t('office.panel.coordination')}</h3>
			<div class="op-toggle-row">
				<label class="op-switch">
					<input type="checkbox" role="switch" checked={distribute === 'on'} disabled={!leadId || busy === 'distribute'} on:change={toggleDistribute} />
					<span class="op-switch-track" aria-hidden="true"><span class="op-switch-thumb"></span></span>
					<span>{$t('office.panel.distribute')}</span>
				</label>
				<p class="k-help">{$t('office.panel.distribute_help')}</p>
				{#if lead.kind === 'none'}
					<p class="k-help">{$t('office.panel.no_lead')}</p>
				{:else if lead.kind === 'many'}
					<p class="k-help">{$t('office.panel.many_leads')}</p>
				{:else if distribute === 'partial'}
					<p class="k-help">{$t('office.panel.distribute_partial')}</p>
				{/if}
				{#if manualChains > 0}<p class="k-help">{$t('office.panel.distribute_manual', { n: manualChains })}</p>{/if}
			</div>

			<div class="k-field">
				<label class="k-label" for={ids.cadence}>{$t('office.panel.cadence')}<span class="op-status">{statusText('cadence')}</span></label>
				<select id={ids.cadence} class="k-input" value={cadenceChoice} disabled={!leadId || fields.cadence?.status === 'saving'} on:change={onCadenceSelect}>
					{#each CADENCE_PRESETS as preset (preset)}<option value={preset}>{$t(`office.cadence.${preset}`)}</option>{/each}
					<option value="custom">{$t('office.cadence.custom')}</option>
				</select>
				{#if cadenceChoice === 'custom'}
					<input class="k-input" bind:value={cadenceCustom} placeholder={$t('office.cadence.custom_ph')} aria-label={$t('office.cadence.custom')}
						aria-invalid={!!cadenceError} disabled={!leadId || fields.cadence?.status === 'saving'} on:blur={applyCustomCadence} on:keydown={blurOnEnter} />
				{/if}
				{#if currentSchedule?.cron_expression}
					<p class="k-help">{$t('office.panel.cadence_cron', { cron: currentSchedule?.cron_expression ?? '' })}</p>
				{/if}
				<p class="k-help">{$t('office.cadence.help')}</p>
				{#if cadenceError}<p class="k-error" role="alert">{cadenceError}</p>{/if}
				{#if fields.cadence?.status === 'error'}<p class="k-error" role="alert">{statusText('cadence')}</p>{/if}
			</div>
		</section>
		{/if}


		{#if tab === 'reports'}
		<section class="op-today">
			<OfficeReports flowId={office.id} color={office.color} />
		</section>
		{/if}

		{#if tab === 'today'}
		<section class="op-today">
			<OfficeToday flowId={office.id} color={office.color} {agents} questions={officeQuestions} {agentNames}
				onChanged={loadOfficeQuestions} {extInbox} onAct={actOnItem} onOpen={openItem} {todayViews} onOpenWork={openWorkView} />
		</section>
		{/if}


	{/if}

</Drawer>

{#if office}
	<ExportOfficeDialog open={exportOpen} officeId={office.id} on:close={() => (exportOpen = false)} />
	<DeleteOfficeDialog
		open={deleteOpen}
		officeId={office.id}
		officeName={office.name}
		agentCount={deleteCount ?? agents.length}
		on:close={() => (deleteOpen = false)}
		on:deleted={(e) => { deleteOpen = false; dispatch('deleted', e.detail); }}
	/>
{/if}

<style>
	/* Hero: the directory tile, grown. The office colour washes the head so it never reads as an agent's drawer;
	   mark, title, state, meter, chips and tabs come from office-look.css. */
	.op-hero {
		position: relative; display: grid; gap: 8px; margin: -16px -16px -14px -20px; padding: 10px 16px 8px 20px;
		background:
			radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--oc) 22%, transparent), transparent 60%),
			linear-gradient(180deg, color-mix(in srgb, var(--oc) 8%, var(--surface-1)), var(--surface-1));
		border-bottom: 1px solid color-mix(in srgb, var(--oc) 30%, var(--border));
	}
	.op-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-width: 0; margin-top: 3px; }
	.op-hero .ol-mhead .ol-title { margin: 0; font-size: 19px; }
	/* How many are working, as the head's bottom edge instead of a row of its own. */
	.op-meter { position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 0; }
	.op-meter i { border-radius: 0; }
	.op-cut { cursor: pointer; }
	.op-cut:hover:not(:disabled) { background: color-mix(in srgb, var(--c) 32%, transparent); }
	.op-cut:disabled { opacity: .55; cursor: wait; }
	.op-cut:focus-visible { outline: 2px solid var(--c); outline-offset: 2px; }

	/* Power: the directory's round switch, with its word beside it. */
	.op-power {
		flex: none; display: inline-flex; align-items: center; gap: 7px; padding: 0 10px 0 0; border: 0; background: none; cursor: pointer;
		font: 700 12px var(--font-body); color: var(--text-3);
	}
	.op-power.on { color: var(--green); }
	.op-power .ol-corner { position: static; }
	.op-power:hover:not(:disabled) .ol-corner { border-color: var(--text-2); }
	.op-power:disabled { opacity: .55; cursor: wait; }
	.op-power:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; border-radius: 999px; }
	/* The flow shortcut: the gold of the 3D track's toggle, so the two read as one way in. */
	a.op-flow { text-decoration: none; }
	.op-flow {
		flex: none; display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border-radius: 999px; cursor: pointer;
		font: 700 12px var(--font-body); color: #FCD34D; background: color-mix(in srgb, #FBBF24 12%, var(--surface-2));
		border: 1px solid color-mix(in srgb, #FBBF24 40%, var(--border)); transition: background .15s, border-color .15s, box-shadow .15s;
	}
	.op-flow:hover { background: color-mix(in srgb, #FBBF24 22%, var(--surface-2)); border-color: #FBBF24; box-shadow: 0 0 12px -4px rgba(251, 191, 36, .7); }
	.op-flow:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
	.op-icon {
		flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; cursor: pointer;
		color: var(--text-2); background: var(--surface-2); border: 1px solid var(--border); transition: color .15s, border-color .15s, background .15s;
	}
	.op-icon:hover { color: var(--text-1); border-color: var(--border-h); }
	.op-close:hover { color: #F43F5E; border-color: color-mix(in srgb, #F43F5E 45%, transparent); background: color-mix(in srgb, #F43F5E 12%, var(--surface-2)); }
	.op-icon:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }

	/* Tabs: ol-seg, scrolling sideways when the drawer is narrow. */
	.op-tabs { display: flex; max-width: 100%; overflow-x: auto; scrollbar-width: none; justify-self: start; }
	.op-tabs::-webkit-scrollbar { display: none; }
	.op-tabs button { flex: none; height: 26px; padding: 0 10px; }
	.op-tabs button :global(svg) { color: color-mix(in srgb, var(--c) 70%, white); }
	.op-tab-live { width: 6px; height: 6px; border-radius: 50%; background: #34D399; box-shadow: 0 0 8px #34D399; animation: ol-blink 1.3s ease-in-out infinite; }
	.op-tab-warn { display: grid; place-items: center; width: 15px; height: 15px; border-radius: 50%; background: #F43F5E; color: #fff; font: 800 9.5px var(--font-body); box-shadow: 0 0 8px #F43F5E; }

	/* Body */
	.op-panels { padding: 10px 0 6px; height: 100%; min-height: 0; box-sizing: border-box; }
	.op-today { height: 100%; min-height: 0; }
	.op-ext { padding: 0 0 6px; min-width: 0; height: 100%; min-height: 0; box-sizing: border-box; }
	.op-card { margin-top: 10px; }
	.op-card:first-child { margin-top: 12px; }
	.op-status { margin-left: auto; font-weight: 600; font-size: 11px; text-transform: none; letter-spacing: 0; color: var(--text-3); }
	.op-actions { display: flex; flex-wrap: wrap; gap: 8px; }
	.op-swatches { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
	.op-swatch {
		width: 26px; height: 26px; padding: 0; border-radius: 8px; border: 2px solid transparent; cursor: pointer;
		transition: transform .2s cubic-bezier(.34, 1.56, .64, 1), box-shadow .2s;
	}
	.op-swatch:hover { transform: translateY(-2px) scale(1.08); }
	.op-swatch[aria-checked='true'] { border-color: #fff; box-shadow: 0 0 0 2px var(--surface-1), 0 6px 16px -4px var(--sw); transform: scale(1.1); }
	.op-swatch:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }

	/* Members: ol-rows laid out as a grid so a big team stays on screen. */
	.op-members { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 6px; }
	.op-member { gap: 6px; padding: 5px 5px 5px 8px; }
	.op-member.lead { border-color: color-mix(in srgb, #FBBF24 50%, transparent); }
	.op-member-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 9px; padding: 0; border: 0; background: none; cursor: pointer; text-align: left; color: inherit; font: inherit; }
	.op-member-main:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; border-radius: 8px; }
	.op-avatar { position: relative; overflow: visible; }
	.op-crown { position: absolute; right: -5px; top: -5px; display: grid; place-items: center; width: 14px; height: 14px; border-radius: 50%; background: #FBBF24; color: #3b2a00; box-shadow: 0 0 8px #FBBF24; }
	.op-lead { color: #FBBF24; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; font-size: 9.5px; }
	.op-open { flex: none; width: 28px; height: 28px; padding: 0; justify-content: center; }
	.op-bring { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 6px; }
	.op-bring .ol-row { border-style: dashed; }
	.op-bring .ol-row :global(svg) { flex: none; color: var(--oc); }
	.op-bring .ol-row:disabled { opacity: .5; cursor: wait; }

	.op-menu {
		position: fixed; z-index: var(--z-modal); width: 232px; padding: 6px; display: grid; gap: 2px;
		background: linear-gradient(180deg, color-mix(in srgb, var(--gold) 5%, var(--surface-2)), var(--surface-1)); border: 1px solid var(--border-h); border-radius: 12px;
		box-shadow: 0 18px 48px rgba(0, 0, 0, .55); outline: none;
	}
	.op-menu--up { box-shadow: 0 -16px 40px rgba(0, 0, 0, 0.45); }
	.op-menu-item {
		display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 0; border-radius: 8px;
		background: transparent; color: var(--text-1); font: 600 12.5px/1.2 var(--font-body); text-align: left; cursor: pointer;
	}
	.op-menu-item :global(svg) { color: var(--gold); }
	.op-menu-item:hover, .op-menu-item:focus-visible { background: color-mix(in srgb, var(--gold) 12%, transparent); outline: none; }
	.op-menu-move { display: grid; gap: 4px; padding: 6px 8px; }
	.op-menu-label { display: flex; align-items: center; gap: 8px; font: 500 12.5px/1.2 var(--font-body); color: var(--text-2); }

	.op-toggle-row { display: grid; gap: 4px; }
	.op-toggle-row .k-help { margin: 0; }
	.op-switch { position: relative; display: flex; align-items: center; gap: 10px; cursor: pointer; font: 700 13px/1.3 var(--font-body); color: var(--text-1); }
	.op-switch input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }
	.op-switch-track {
		position: relative; flex: none; width: 36px; height: 20px; border-radius: 10px;
		background: var(--surface-3); border: 1px solid var(--border-h); transition: background 240ms var(--ease-out), box-shadow 240ms;
	}
	.op-switch-thumb {
		position: absolute; top: 3px; left: 3px; width: 12px; height: 12px; border-radius: 50%;
		background: var(--text-2); transition: transform 280ms cubic-bezier(.34, 1.56, .64, 1);
	}
	.op-switch input:checked + .op-switch-track { background: #FBBF24; border-color: #FBBF24; box-shadow: 0 0 12px -2px #FBBF24; }
	.op-switch input:checked + .op-switch-track .op-switch-thumb { transform: translateX(16px); background: #1a1300; }
	.op-switch input:focus-visible + .op-switch-track { outline: 2px solid #FBBF24; outline-offset: 2px; }
	.op-switch input:disabled + .op-switch-track { opacity: 0.45; }

	.op-repo code { flex: 1; min-width: 0; font: 500 12.5px/1.4 var(--font-mono); color: var(--text-1); overflow-wrap: anywhere; }
	.op-iso { justify-self: start; align-self: start; }
	.op-iso button:disabled { opacity: .45; cursor: not-allowed; }
	.op-check { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text-2); cursor: pointer; }
	.op-check input { accent-color: #34D399; }
	.op-self-start { align-self: flex-start; }
	.op-callout {
		display: grid; grid-template-columns: 16px 1fr; gap: 8px; padding: 10px 12px; border-radius: 10px; color: var(--text-1); font-size: 12.5px;
		background: color-mix(in srgb, #F43F5E 10%, transparent); border: 1px solid color-mix(in srgb, #F43F5E 40%, transparent);
	}
	.op-callout :global(svg) { color: #F43F5E; }
	.op-callout p { margin: 0 0 8px; }
	/* A view the office places on Settings: bounded, it scrolls inside like the column. */
	.op-setview { height: 240px; min-height: 0; display: flex; flex-direction: column; padding: 8px; }
	.op-danger { flex-direction: row; align-items: center; justify-content: space-between; gap: 12px; }
	.op-danger-txt { display: grid; gap: 4px; min-width: 0; }
	.op-danger .k-help { margin: 0; }

	/* Settings: every setting of the office on one screen, in three columns; only the activity log scrolls. */
	.op-settings { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: minmax(0, 1fr); gap: 10px; height: 100%; box-sizing: border-box; padding-top: 12px; }
	/* A column taller than the modal scrolls on its own: the tab never scrolls as a page. */
	.op-set-col { display: flex; flex-direction: column; gap: 10px; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
	.op-settings .op-set-col > :global(.ol-card) { margin-top: 0; }
	.op-settings .op-danger { flex-direction: column; align-items: stretch; gap: 8px; }
	.op-audit { max-height: 230px; display: flex; flex-direction: column; }
	@media (max-width: 760px) { .op-settings { grid-template-columns: minmax(0, 1fr); height: auto; } .op-set-col { overflow: visible; } }
	@media (prefers-reduced-motion: reduce) {
		.op-switch-track, .op-switch-thumb, .op-swatch, .op-icon { transition: none; }
		.op-swatch:hover { transform: none; }
		.op-tab-live { animation: none; }
	}
</style>
