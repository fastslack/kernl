<script lang="ts">
  /*
    /projects — the products and businesses your offices work for.

    Left: the list (status, offices, drafts waiting, data connection, leads).
    Right: either the guided "new project" form, or the selected project with
    its next steps and three tabs — the brief, the accounts it publishes
    from, and the optional data connection. Every field says what it is for.
  */
  import { onMount, tick } from 'svelte';
  import { apiFetchRaw, readApiError, rpcPost } from '$lib/api.js';
  import LinkedText from '$lib/components/ui/LinkedText.svelte';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import PageShell from '$shared/components/page/PageShell.svelte';
  import StatTile from '$shared/components/page/StatTile.svelte';
  import Card from '$shared/components/page/Card.svelte';
  import Btn from '$shared/components/page/Btn.svelte';
  import { PALETTE } from '$shared/components/page/palette';
  import BriefFields, { emptyBrief, type BriefDraft } from '$lib/components/projects/BriefFields.svelte';
  import DeployAccounts from '$lib/components/projects/DeployAccounts.svelte';
  import ForgeAccess from '$lib/components/projects/ForgeAccess.svelte';
  import PendingApprovals from '$lib/components/projects/PendingApprovals.svelte';
  import { goto } from '$app/navigation';
  import { t, locale } from '$lib/i18n';

  type Status = 'active' | 'paused' | 'archived';
  interface Brief {
    value_prop: string; audience: string; markets?: string[]; languages?: string[];
    voice?: string; pricing?: string; competitors?: string[]; links?: Record<string, string>;
  }
  interface Project {
    id: string; slug: string; name: string; status: Status; brief: Brief;
    connector_url: string; has_connector_token: boolean; last_pull_at: string | null;
    last_webhook_at: string | null; connector_error: string; home_flow_id?: string;
    pending_drafts?: number; leads?: number; offices?: Array<{ flow_id: string; name: string; active: boolean }>;
  }
  interface Link { kind: string; ref_id: string }
  interface OfficeRow { flow_id: string; name: string; active: boolean; settings: Record<string, unknown> }
  interface Flow { id: string; name: string; active?: number }

  /** What can be linked. `pick` kinds offer the accounts that really exist.
      Their wording lives in the dictionary: `projects.kind.<id>.label|help`, plus `.empty` for pick kinds and `.hint` for the rest. */
  const LINK_KINDS = [
    { id: 'website', kind: 'website', pick: false },
    { id: 'email', kind: 'email_account', pick: true },
    { id: 'linkedin', kind: 'social_account', pick: true },
    { id: 'whatsapp', kind: 'social_account', pick: true },
    { id: 'github', kind: 'github_connection', pick: true },
    { id: 'gitlab', kind: 'gitlab_connection', pick: true },
    { id: 'repo', kind: 'repo', pick: true },
    { id: 'task_project', kind: 'task_project', pick: false },
    { id: 'workspace', kind: 'workspace', pick: false },
    { id: 'other', kind: 'social_account', pick: false },
  ];
  $: kindLabel = (id: string) => $t(`projects.kind.${id}.label`);

  /** The tab's sections, in order (`projects.group.<id>.title|help|empty`). */
  const GROUPS = [
    { id: 'sites', icon: '🌐', kinds: ['website'] },
    { id: 'social', icon: '✉', kinds: ['email', 'linkedin', 'whatsapp', 'other'] },
    { id: 'code', icon: '⌘', kinds: ['repo'] },
    { id: 'work', icon: '▤', kinds: ['task_project', 'workspace'] },
  ] as const;
  const groupOfLink = (l: Link) => {
    if (l.kind === 'website') return 'sites';
    if (l.kind === 'email_account' || l.kind === 'social_account') return 'social';
    if (l.kind === 'repo' || l.kind === 'github_connection' || l.kind === 'gitlab_connection') return 'code';
    return 'work';
  };
  /** GitLab/GitHub accounts have their own rows (ForgeAccess), not a line in the repo list. */
  const FORGE_KINDS = ['gitlab_connection', 'github_connection'];
  /** Each resource group is its own tab, so the whole project fits one screen without scrolling. */
  type Tab = 'brief' | 'sites' | 'social' | 'code' | 'deploy' | 'work' | 'offices' | 'connector';
  const RESOURCE_TABS: readonly Tab[] = ['sites', 'social', 'code', 'deploy', 'work'];
  const kindsOf = (gid: string) => LINK_KINDS.filter((k) => (GROUPS.find((x) => x.id === gid)?.kinds as readonly string[] | undefined)?.includes(k.id));
  /** The section whose "Agregar" form is open ('' = none); the sites section always shows its own input. */
  let addOpen = '';
  let newSite = '';
  function openAdd(g: (typeof GROUPS)[number]) { addOpen = addOpen === g.id ? '' : g.id; linkKind = g.kinds[0]; linkRef = ''; }
  const addSite = () => run(async () => {
    if (!detail || !newSite.trim()) return;
    for (const url of newSite.split(/[\s,]+/).filter(Boolean)) {
      await call(`/api/projects/${detail.project.id}/links`, { method: 'POST', body: JSON.stringify({ kind: 'website', ref_id: url }) });
    }
    newSite = '';
    await load();
  }, $t('projects.notice.site_added'));
  const siteText = (url: string) => url.replace(/^https:\/\//, '');

  let accountOptions: Record<string, Array<{ ref: string; label: string }>> = { email: [], linkedin: [], whatsapp: [], github: [], gitlab: [], repo: [] };

  interface ForgeConn { id: string; name: string; details: Record<string, string>; lastTestOk: boolean | null }
  const forgeOptions = (r: { connections?: ForgeConn[] } | null) =>
    (r?.connections ?? []).map((c) => ({
      ref: c.id,
      label: [c.name, c.details.host?.replace(/^https?:\/\//, ''), c.details.auth === 'token' ? $t('projects.opt.personal_token') : c.details.app_id ? 'GitHub App' : '', c.lastTestOk === false ? $t('projects.opt.last_test_failed') : '']
        .filter(Boolean).join(' · '),
    }));

  async function loadAccountOptions() {
    const [mail, li, wa, gh, gl, rp] = await Promise.all([
      call('/api/email-accounts').catch(() => []),
      call('/api/linkedin/accounts').catch(() => ({ accounts: [] })),
      call('/api/channels/whatsapp/status').catch(() => null),
      rpcPost('github.connections.list').catch(() => null),
      rpcPost('gitlab.connections.list').catch(() => null),
      rpcPost('repos.list', { limit: 500 }).catch(() => null),
    ]);
    accountOptions = {
      email: (Array.isArray(mail) ? mail : []).map((a: { id: string; label: string; email: string }) => ({ ref: `comms:${a.id}`, label: `${a.label} · ${a.email}` })),
      linkedin: (li?.accounts ?? []).filter((a: { status: string }) => a.status === 'active').map((a: { id: string; display_name: string }) => ({ ref: `linkedin:${a.id}`, label: a.display_name })),
      whatsapp: wa?.bridge_connected && wa?.jid ? [{ ref: 'whatsapp:default', label: $t('projects.opt.whatsapp_linked', { number: String(wa.jid).split('@')[0] }) }] : [],
      github: forgeOptions(gh),
      gitlab: forgeOptions(gl),
      repo: ((rp?.repos ?? []) as Array<{ id: string; name: string; remote_url?: string; path?: string }>)
        .map((x) => ({ ref: x.id, label: [x.name, (x.remote_url || x.path || '').replace(/^(https?:\/\/|git@)/, '').replace(/\.git$/, '')].filter(Boolean).join(' · ') })),
    };
  }

  /** A linked ref as a person reads it. */
  $: linkLabel = (l: Link, opts: Record<string, Array<{ ref: string; label: string }>>): { kind: string; text: string } => {
    const forge = LINK_KINDS.find((k) => k.kind === l.kind && (k.id === 'github' || k.id === 'gitlab'));
    if (forge) return { kind: kindLabel(forge.id), text: opts[forge.id]?.find((o) => o.ref === l.ref_id)?.label ?? $t('projects.link.forge_gone', { forge: kindLabel(forge.id) }) };
    for (const k of ['email', 'linkedin', 'whatsapp', 'repo']) {
      // Older email links hold the bare account id, newer ones `comms:<id>`.
      const hit = opts[k]?.find((o) => o.ref === l.ref_id || (k === 'email' && o.ref === `comms:${l.ref_id}`));
      if (hit) return { kind: kindLabel(k), text: hit.label };
    }
    if (l.ref_id.startsWith('comms:')) return { kind: kindLabel('email'), text: $t('projects.link.mail_gone') };
    if (l.ref_id.startsWith('linkedin:')) return { kind: kindLabel('linkedin'), text: $t('projects.link.linkedin_gone') };
    if (l.ref_id === 'whatsapp:default') return { kind: kindLabel('whatsapp'), text: $t('projects.link.whatsapp_off') };
    if (l.kind === 'website') return { kind: kindLabel('website'), text: siteText(l.ref_id) };
    if (l.kind === 'email_account') return { kind: kindLabel('email'), text: l.ref_id.includes('@') ? l.ref_id : $t('projects.link.mail_gone') };
    if (l.kind === 'repo' && /^[0-9a-f-]{36}$/.test(l.ref_id)) return { kind: kindLabel('repo'), text: $t('projects.link.repo_gone') };
    if (l.kind === 'workspace') return { kind: kindLabel('workspace'), text: l.ref_id };
    if (l.kind === 'task_project') return { kind: kindLabel('task_project'), text: l.ref_id };
    const manual = LINK_KINDS.find((k) => k.kind === l.kind && !k.pick);
    return { kind: manual ? kindLabel(manual.id) : l.kind, text: l.ref_id };
  };

  let projects: Project[] = [];
  let flows: Flow[] = [];
  let loading = true;
  let error = '';
  let selectedId = '';
  let mode: 'view' | 'create' = 'view';
  let tab: Tab = 'brief';

  let detail: { project: Project; links: Link[]; offices: OfficeRow[] } | null = null;
  let editName = '';
  let editBrief: BriefDraft = emptyBrief();
  let editFields: BriefFields;
  let saving = false;
  let notice = '';

  // Create
  let newName = '';
  let newSlug = '';
  let slugTouched = false;
  let editingSlug = false;
  let newBrief: BriefDraft = emptyBrief();
  let createFields: BriefFields;
  let nameTouched = false;
  let createError = '';
  // Fill in from the website
  let newWebsite = '';
  let reading = false;
  let readError: { text: string; ai: boolean } | null = null;
  let readPages = 0;
  /** What the last reading wrote: a field still holding it can be rewritten, one the user edited is kept. */
  let readName = '';
  let readBrief: BriefDraft = emptyBrief();
  let readTurn = 0;

  let linkKind = 'email';
  let linkRef = '';

  let connUrl = '';
  let connToken = '';
  let webhook: { secret: string; path: string; url: string } | null = null;
  let pulling = false;
  let pullResult = '';

  let menuFor = '';

  async function call(path: string, init: RequestInit = {}): Promise<any> {
    const r = await apiFetchRaw(path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
    if (!r.ok) throw new Error((await readApiError(r)) ?? `HTTP ${r.status}`);
    return r.json();
  }

  // ?project=<id>&tab=<tab> opens that project on that tab (Growth sends here to set up «Datos del producto»).
  const TABS: readonly Tab[] = ['brief', ...RESOURCE_TABS, 'offices', 'connector'];
  /** Older links (Growth's «Sitios y cuentas») say `resources`: that was the sites first. */
  const tabFromLink = (t: string): Tab | null => (t === 'resources' ? 'sites' : (TABS as readonly string[]).includes(t) ? (t as Tab) : null);
  let deepLink: { id: string; tab: string } | null = (() => {
    try {
      const u = new URL(window.location.href);
      const id = u.searchParams.get('project') ?? '';
      return id ? { id, tab: u.searchParams.get('tab') ?? '' } : null;
    } catch { return null; }
  })();

  async function load() {
    try {
      const [list, fl] = await Promise.all([call('/api/projects'), call('/api/agents/flows')]);
      projects = list.projects ?? [];
      flows = (Array.isArray(fl) ? fl : fl.flows ?? []).filter((f: Flow) => f.active !== 0);
      error = '';
      if (mode === 'view' && deepLink && projects.some((p) => p.id === deepLink!.id || p.slug === deepLink!.id)) {
        const want = deepLink;
        deepLink = null;
        await select(projects.find((p) => p.id === want.id || p.slug === want.id)!.id);
        tab = tabFromLink(want.tab) ?? tab;
      } else if (mode === 'view') {
        if (selectedId && projects.some((p) => p.id === selectedId)) await select(selectedId, false);
        else if (projects.length) await select(projects[0].id);
        else detail = null;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  onMount(load);

  const toDraft = (b: Brief): BriefDraft => ({
    value_prop: b.value_prop ?? '', audience: b.audience ?? '', markets: b.markets ?? [], languages: b.languages ?? [],
    voice: b.voice ?? '', pricing: b.pricing ?? '', competitors: b.competitors ?? [],
  });
  const fromDraft = (d: BriefDraft, base: Brief = { value_prop: '', audience: '' }): Brief => ({
    ...base, value_prop: d.value_prop.trim(), audience: d.audience.trim(),
    markets: d.markets, languages: d.languages, competitors: d.competitors,
    voice: d.voice.trim() || undefined, pricing: d.pricing.trim() || undefined,
  });

  async function select(id: string, resetTab = true) {
    mode = 'view';
    selectedId = id;
    if (resetTab) { tab = 'brief'; webhook = null; pullResult = ''; notice = ''; }
    detail = await call(`/api/projects/${id}`);
    editName = detail!.project.name;
    editBrief = toDraft(detail!.project.brief);
    connUrl = detail!.project.connector_url;
    connToken = '';
  }

  async function run(fn: () => Promise<void>, ok = '') {
    saving = true;
    try {
      await fn();
      notice = ok;
      error = '';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }

  // ── Create ────────────────────────────────────────────
  const slugify = (s: string) =>
    s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  $: if (!slugTouched) newSlug = slugify(newName);
  $: slugTaken = projects.some((p) => p.slug === newSlug);
  $: nameError = !newName.trim() ? $t('projects.error.name_required') : '';
  $: slugError = !newSlug ? $t('projects.error.slug_empty') : slugTaken ? $t('projects.error.slug_taken') : newSlug === 'webhook' ? $t('projects.error.slug_reserved') : '';

  async function startCreate() {
    mode = 'create';
    newName = newSlug = createError = '';
    slugTouched = editingSlug = nameTouched = false;
    newBrief = emptyBrief();
    newWebsite = readName = '';
    readBrief = emptyBrief();
    readError = null;
    readPages = 0;
    reading = false;
    readTurn++;
    await tick();
    document.getElementById('new-website')?.focus();
  }

  async function readSite() {
    const url = newWebsite.trim();
    if (!url || reading) return;
    const turn = ++readTurn;
    reading = true;
    readError = null;
    readPages = 0;
    try {
      const r = await apiFetchRaw('/api/projects/read-site', { method: 'POST', body: JSON.stringify({ url, lang: $locale }) });
      if (turn !== readTurn) return;
      if (!r.ok) {
        const known: Record<number, string> = { 400: 'address', 502: 'unreachable', 422: 'empty', 503: 'ai' };
        const key = known[r.status];
        readError = { text: key ? $t(`projects.site.err.${key}`) : (await readApiError(r)) ?? `HTTP ${r.status}`, ai: r.status === 503 };
        return;
      }
      const got = (await r.json()) as { url: string; name: string; brief: BriefDraft; pages: string[] };
      if (turn !== readTurn) return;
      newWebsite = got.url;
      const mine = (now: string | string[], was: string | string[]) => now.length === 0 || JSON.stringify(now) === JSON.stringify(was);
      if (got.name && mine(newName.trim(), readName)) newName = got.name;
      const next: Record<string, string | string[]> = { ...newBrief };
      for (const [k, v] of Object.entries(got.brief) as Array<[keyof BriefDraft, string | string[]]>) {
        if (mine(newBrief[k], readBrief[k])) next[k] = v;
      }
      newBrief = next as unknown as BriefDraft;
      readName = got.name;
      readBrief = got.brief;
      readPages = got.pages.length;
      createFields?.showExtras();
    } catch (e) {
      if (turn === readTurn) readError = { text: e instanceof Error ? e.message : String(e), ai: false };
    } finally {
      if (turn === readTurn) reading = false;
    }
  }

  /** A pasted address is read right away. */
  async function onSitePaste() {
    await tick();
    if (/^(https?:\/\/)?[^\s/]+\.[^\s]{2,}$/i.test(newWebsite.trim())) void readSite();
  }

  async function create() {
    nameTouched = true;
    createError = '';
    const briefOk = createFields.validate();
    if (nameError || slugError) { document.getElementById(nameError ? 'new-name' : 'new-slug')?.focus(); return; }
    if (!briefOk) return;
    saving = true;
    try {
      const r = await call('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ slug: newSlug, name: newName.trim(), brief: fromDraft(newBrief), website: newWebsite.trim() || undefined }),
      });
      mode = 'view';
      selectedId = r.project.id;
      notice = $t('projects.notice.created');
      await load();
    } catch (e) {
      createError = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }

  function cancelCreate() {
    readTurn++;
    mode = 'view';
    if (projects.length && !detail) void select(projects[0].id);
  }

  // ── Edit ──────────────────────────────────────────────
  const saveBrief = () => {
    if (!detail || !editFields.validate()) return;
    return run(async () => {
      await call(`/api/projects/${detail!.project.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: editName.trim() || detail!.project.name, brief: fromDraft(editBrief, detail!.project.brief) }),
      });
      await load();
    }, $t('projects.notice.brief_saved'));
  };

  const setStatus = (p: Project, status: Status) => run(async () => {
    menuFor = '';
    await call(`/api/projects/${p.id}`, { method: 'PUT', body: JSON.stringify({ status }) });
    await load();
  }, $t(status === 'active' ? 'projects.notice.activated' : status === 'paused' ? 'projects.notice.paused' : 'projects.notice.archived'));

  const addLink = () => run(async () => {
    if (!detail || !linkRef.trim()) return;
    // A GitHub/GitLab connection has to reach this project's repos before it is linked.
    if (kind.id === 'github' || kind.id === 'gitlab') {
      await rpcPost(`${kind.id}.connections.check`, { id: linkRef, project_id: detail.project.id });
    }
    await call(`/api/projects/${detail.project.id}/links`, { method: 'POST', body: JSON.stringify({ kind: kind.kind, ref_id: linkRef.trim() }) });
    linkRef = '';
    await load();
  }, $t('projects.notice.linked'));

  // ForgeAccess tests the account before it calls these; they only write the link and reload.
  async function linkForge(kind: string, ref: string) {
    if (!detail) return;
    await call(`/api/projects/${detail.project.id}/links`, { method: 'POST', body: JSON.stringify({ kind, ref_id: ref }) });
    await Promise.all([load(), loadAccountOptions()]);
  }
  async function unlinkForge(kind: string, ref: string) {
    if (!detail) return;
    await call(`/api/projects/${detail.project.id}/links?kind=${encodeURIComponent(kind)}&ref_id=${encodeURIComponent(ref)}`, { method: 'DELETE' });
    await load();
  }

  const removeLink = (l: Link) => run(async () => {
    if (!detail) return;
    await call(`/api/projects/${detail.project.id}/links?kind=${encodeURIComponent(l.kind)}&ref_id=${encodeURIComponent(l.ref_id)}`, { method: 'DELETE' });
    await load();
  });

  const toggleOffice = (flowId: string, on: boolean) => run(async () => {
    if (!detail) return;
    const pid = detail.project.id;
    const has = detail.offices.some((o) => o.flow_id === flowId);
    if (on) await call(`/api/projects/${pid}/offices/${flowId}`, { method: 'PUT', body: JSON.stringify({ active: true }) });
    else if (has) await call(`/api/projects/${pid}/offices/${flowId}`, { method: 'DELETE' });
    await load();
  }, $t(on ? 'projects.notice.office_assigned' : 'projects.notice.office_removed'));

  /** The project's own office: shared offices (Ventas…) keep this project's documents in its workspace. */
  const setHomeOffice = (flowId: string) => run(async () => {
    if (!detail) return;
    await call(`/api/projects/${detail.project.id}`, { method: 'PUT', body: JSON.stringify({ home_flow_id: flowId }) });
    await load();
  }, $t(flowId ? 'projects.notice.home_saved' : 'projects.notice.home_cleared'));

  const saveConnector = () => run(async () => {
    if (!detail) return;
    const body: Record<string, string> = { url: connUrl.trim() };
    if (connToken) body.token = connToken;
    await call(`/api/projects/${detail.project.id}/connector`, { method: 'PUT', body: JSON.stringify(body) });
    connToken = '';
    await load();
  }, $t('projects.notice.connector_saved'));

  const showWebhook = () => run(async () => {
    if (!detail) return;
    webhook = await call(`/api/projects/${detail.project.id}/webhook-secret`);
  });

  async function pullNow() {
    if (!detail) return;
    pulling = true;
    pullResult = '';
    try {
      const r = await call(`/api/projects/${detail.project.id}/pull`, { method: 'POST', body: '{}' });
      pullResult = $t('projects.connector.pull_ok', { institutions: r.institutions, waitlist: r.waitlist });
      await load();
    } catch (e) {
      pullResult = $t('projects.connector.pull_fail', { error: e instanceof Error ? e.message : String(e) });
    } finally {
      pulling = false;
    }
  }

  /** Each project keeps one of the page's hues (`--pj-h0`…`--pj-h5`), picked from its id. */
  function hueOf(key: string): string {
    let h = 0;
    for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return `var(--pj-h${h % 6})`;
  }
  function initials(name: string): string {
    return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
  }
  /** "a <b>b</b> c" as runs, so the markup stays in the template (scoped styles, no {@html}). */
  const rich = (s: string) => {
    const p = s.split(/<(b|code|a)>(.*?)<\/\1>/);
    const out: Array<{ tag: string; text: string }> = [];
    for (let i = 0; i < p.length; i += 3) {
      if (p[i]) out.push({ tag: '', text: p[i] });
      if (p[i + 1]) out.push({ tag: p[i + 1], text: p[i + 2] });
    }
    return out;
  };
  /** A counted phrase: `<base>.one` for 1, `<base>.other` for the rest. */
  $: counted = (base: string, n: number) => $t(`${base}.${n === 1 ? 'one' : 'other'}`, { n });

  $: connState = (p: Project): { cls: string; label: string } => {
    if (!p.connector_url) return { cls: 'off', label: $t('projects.conn.none') };
    if (p.connector_error) return { cls: 'bad', label: $t('projects.conn.error', { error: p.connector_error }) };
    if (!p.last_pull_at) return { cls: 'warn', label: $t('projects.conn.no_data') };
    const fresh = Date.now() - Date.parse(p.last_pull_at) < 7 * 3600_000;
    return fresh ? { cls: 'ok', label: $t('projects.conn.fresh', { when: p.last_pull_at.slice(5, 16).replace('T', ' ') }) } : { cls: 'warn', label: $t('projects.conn.stale') };
  };

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); notice = $t('projects.notice.copied'); } catch { /* manual copy */ }
  }

  $: officeOn = new Set((detail?.offices ?? []).filter((o) => o.active).map((o) => o.flow_id));
  $: kind = LINK_KINDS.find((k) => k.id === linkKind) ?? LINK_KINDS[0];
  $: options = kind.pick ? accountOptions[kind.id] ?? [] : [];
  $: if (kind.pick && !options.some((o) => o.ref === linkRef)) linkRef = options[0]?.ref ?? '';
  let lastKind = linkKind;
  $: if (linkKind !== lastKind) { lastKind = linkKind; if (!kind.pick) linkRef = ''; }
  $: if (RESOURCE_TABS.includes(tab)) void loadAccountOptions();
  $: linksIn = (gid: string) => (detail?.links ?? []).filter((l) => groupOfLink(l) === gid && !FORGE_KINDS.includes(l.kind)).length;
  $: steps = detail
    ? [
        { done: true, label: $t('projects.steps.brief'), go: () => (tab = 'brief') },
        { done: detail.links.length > 0, label: $t('projects.steps.link'), go: () => (tab = 'social') },
        { done: officeOn.size > 0, label: $t('projects.steps.office'), go: () => (tab = 'offices') },
        { done: !!detail.project.connector_url, label: $t('projects.steps.connector'), optional: true, go: () => (tab = 'connector') },
      ]
    : [];
  $: pendingSteps = steps.filter((s) => !s.done && !s.optional).length;
  // Header KPIs, from the list the page already loads.
  $: activeN = projects.filter((p) => p.status === 'active').length;
  $: pausedN = projects.filter((p) => p.status === 'paused').length;
  $: draftsN = projects.reduce((n, p) => n + (p.pending_drafts ?? 0), 0);
  $: leadsN = projects.reduce((n, p) => n + (p.leads ?? 0), 0);
  $: connectedN = projects.filter((p) => connState(p).cls === 'ok').length;
</script>

<svelte:window on:click={() => (menuFor = '')} />

<div class="pj k-form">
<PageShell title={$t('projects.title')} sub="{counted('projects.sub.projects', projects.length)} · {counted('projects.sub.active', activeN)} · {counted('projects.sub.drafts', draftsN)}" cols="minmax(340px, 31%) minmax(0, 1fr)">
  <svelte:fragment slot="tiles">
    <StatTile color={PALETTE.sky} value={projects.length} label={$t('projects.tile.projects')} />
    <StatTile color={PALETTE.emerald} value={activeN} label={$t('projects.tile.active')} />
    <StatTile color={PALETTE.slate} value={pausedN} label={$t('projects.tile.paused')} />
    <StatTile color={PALETTE.gold} value={draftsN} label={$t('projects.tile.pending')} />
    <StatTile color={PALETTE.violet} value={leadsN} label={$t('projects.tile.leads')} />
    <StatTile color={PALETTE.cyan} value={connectedN} label={$t('projects.tile.fresh')} />
  </svelte:fragment>
  <svelte:fragment slot="actions">
    <Btn variant="primary" on:click={startCreate} disabled={mode === 'create'}>{$t('projects.new')}</Btn>
  </svelte:fragment>

  <!-- ── List ───────────────────────────────────────── -->
  <Card title={$t('projects.list.title')} count={projects.length}>
    {#if loading}
      <Skeleton variant="rows" rows={4} />
    {:else if projects.length === 0}
      <p class="muted pad">{$t('projects.list.empty')}</p>
    {/if}

    <ul class="list" aria-label={$t('projects.list.title')}>
      {#each projects as p (p.id)}
        {@const cs = connState(p)}
        {@const officeN = (p.offices ?? []).filter((o) => o.active).length}
        <li class:sel={mode === 'view' && p.id === selectedId} style="--hue: {hueOf(p.id)}">
          <button class="row" on:click={() => select(p.id)}>
            <span class="avatar" aria-hidden="true">{initials(p.name)}</span>
            <span class="name">{p.name}
              <small>
                <span class="pill st-{p.status}">{$t(`projects.status.${p.status}`)}</span>
                <span class="cdot {cs.cls}" title={cs.label} aria-hidden="true"></span>
                <span class="offs">{officeN ? counted('projects.list.offices', officeN) : $t('projects.list.offices.none')}</span>
              </small>
            </span>
            <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
            <span class="num pending" class:hot={(p.pending_drafts ?? 0) > 0}
              title={$t((p.pending_drafts ?? 0) > 0 ? 'projects.list.pending.hot_title' : 'projects.list.pending.none_title')}
              on:click={(e) => { if ((p.pending_drafts ?? 0) > 0) { e.stopPropagation(); void goto(`/inbox?kind=approve&project=${encodeURIComponent(p.id)}`); } }}>{p.pending_drafts ?? 0}<small>{$t('projects.list.pending.label')}</small></span>
            <span class="num leads" title={$t('projects.list.leads_title')}>{p.leads ?? 0}<small>{$t('projects.list.leads.label')}</small></span>
          </button>
          <button class="more" aria-label={$t('projects.list.more', { name: p.name })} on:click|stopPropagation={() => (menuFor = menuFor === p.id ? '' : p.id)}>⋯</button>
          {#if menuFor === p.id}
            <div class="menu" role="menu">
              {#if p.status !== 'active'}<button role="menuitem" on:click={() => setStatus(p, 'active')}>{$t('projects.menu.activate')}</button>{/if}
              {#if p.status === 'active'}<button role="menuitem" on:click={() => setStatus(p, 'paused')}>{$t('projects.menu.pause')}</button>{/if}
              {#if p.status !== 'archived'}<button role="menuitem" on:click={() => setStatus(p, 'archived')}>{$t('projects.menu.archive')}</button>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </Card>

  <!-- ── Right panel ────────────────────────────────── -->
  <Card cls="detail">
    <div class="dwrap" role="region" aria-label={$t(mode === 'create' ? 'projects.create.title' : 'projects.detail.aria')}>
    {#if error}<div class="banner err" role="alert"><LinkedText text={error} /></div>{/if}
    {#if mode === 'create'}
      <form class="create" novalidate on:submit|preventDefault={create}>
        <header>
          <h2>{$t('projects.create.title')}</h2>
          <p class="lead">{$t('projects.create.lead')}</p>
        </header>

        <div class="site-read">
          <label for="new-website">{$t('projects.site.label')}</label>
          <div class="site-row">
            <input id="new-website" type="url" inputmode="url" bind:value={newWebsite} autocomplete="off" spellcheck="false"
              placeholder={$t('projects.kind.website.hint')} aria-invalid={!!readError} aria-describedby="new-website-state"
              on:paste={() => setTimeout(onSitePaste)}
              on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void readSite(); } }} />
            <button type="button" class="btn primary" disabled={reading || !newWebsite.trim()} on:click={readSite}>{$t(reading ? 'projects.site.reading' : 'projects.site.read')}</button>
          </div>
          <div id="new-website-state" aria-live="polite">
            {#if reading}<p class="help busy">{$t('projects.site.reading_help')}</p>
            {:else if readError}<p class="err">{readError.text}{#if readError.ai} <a href="/settings?section=ai&card=providers">{$t('projects.site.err.ai_link')}</a>{/if}</p>
            {:else if readPages}<p class="help read-ok">✓ {$t(readPages === 1 ? 'projects.site.done.one' : 'projects.site.done.other', { n: readPages })}</p>
            {:else}<p class="help">{$t('projects.site.help')}</p>{/if}
          </div>
        </div>

        <div class="field">
          <label for="new-name">{$t('projects.create.name.label')} <span class="req" aria-hidden="true">*</span></label>
          <input id="new-name" bind:value={newName} on:blur={() => (nameTouched = true)} autocomplete="off"
            aria-invalid={nameTouched && !!nameError} placeholder={$t('projects.create.name.placeholder')} />
          {#if nameTouched && nameError}<p class="err" role="alert">{nameError}</p>{/if}
          {#if newName.trim()}
            {#if editingSlug}
              <div class="slug-edit">
                <label for="new-slug">{$t('projects.create.slug.label')}</label>
                <input id="new-slug" bind:value={newSlug} on:input={() => (slugTouched = true)} aria-invalid={!!slugError} />
              </div>
            {:else}
              <p class="help">{#each rich($t('projects.create.slug.inline', { slug: newSlug || '—' })) as r}{#if r.tag === 'code'}<code>{r.text}</code>{:else}{r.text}{/if}{/each} <button type="button" class="link" on:click={() => (editingSlug = true)}>{$t('projects.create.slug.change')}</button></p>
            {/if}
            {#if slugError}<p class="err" role="alert">{slugError}</p>{/if}
          {/if}
        </div>

        <BriefFields bind:this={createFields} bind:brief={newBrief} productName={newName} idPrefix="new" />

        {#if createError}<div class="banner err" role="alert">{createError}</div>{/if}
        <div class="actions">
          <button type="button" class="btn" on:click={cancelCreate}>{$t('action.cancel')}</button>
          <button class="btn primary" disabled={saving}>{$t(saving ? 'projects.create.submitting' : 'projects.create.submit')}</button>
        </div>
      </form>
    {:else if detail}
      <div class="dhead" style="--hue: {hueOf(detail.project.id)}">
        <span class="avatar big" aria-hidden="true">{initials(detail.project.name)}</span>
        <div class="dtitle">
          <h2>{detail.project.name} <span class="pill st-{detail.project.status}">{$t(`projects.status.${detail.project.status}`)}</span></h2>
          <p class="muted small">{#each rich($t('projects.detail.slug', { slug: detail.project.slug })) as r}{#if r.tag === 'code'}<code>{r.text}</code>{:else}{r.text}{/if}{/each}</p>
        </div>
        {#if notice}<span class="notice" aria-live="polite">✓ {notice}</span>{/if}
      </div>

      <PendingApprovals projectId={detail.project.id} offices={detail.offices} />

      {#if pendingSteps > 0}
        <ol class="steps" aria-label={$t('projects.steps.aria')}>
          {#each steps as s, i}
            <li class:is-done={s.done}>
              {#if s.done}
                <span class="step-done"><span class="mark" aria-hidden="true">✓</span>{s.label}<span class="sr-only"> {$t('projects.steps.done')}</span></span>
              {:else}
                <button type="button" on:click={s.go}>
                  <span class="mark" aria-hidden="true">{i + 1}</span>
                  {s.label}{#if s.optional}<em> {$t('projects.optional')}</em>{/if}
                </button>
              {/if}
            </li>
          {/each}
        </ol>
      {/if}

      <div class="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'brief'} class:on={tab === 'brief'} on:click={() => (tab = 'brief')}>{$t('projects.tab.brief')}</button>
        {#each GROUPS as g (g.id)}
          <button role="tab" aria-selected={tab === g.id} class:on={tab === g.id} on:click={() => (tab = g.id)}>{$t(`projects.group.${g.id}.title`)} <small>{linksIn(g.id)}</small></button>
          {#if g.id === 'code'}
            <button role="tab" aria-selected={tab === 'deploy'} class:on={tab === 'deploy'} on:click={() => (tab = 'deploy')}>{$t('projects.tab.deploy')}</button>
          {/if}
        {/each}
        <button role="tab" aria-selected={tab === 'offices'} class:on={tab === 'offices'} on:click={() => (tab = 'offices')}>{$t('projects.tab.offices')} <small>{officeOn.size}</small></button>
        <button role="tab" aria-selected={tab === 'connector'} class:on={tab === 'connector'} on:click={() => (tab = 'connector')}>{$t('projects.tab.connector')}</button>
      </div>

      {#if tab === 'brief'}
        <form class="stack" novalidate on:submit|preventDefault={saveBrief}>
          <div class="field">
            <label for="edit-name">{$t('projects.brief.name')}</label>
            <input id="edit-name" bind:value={editName} />
          </div>
          <BriefFields bind:this={editFields} bind:brief={editBrief} productName={editName} idPrefix="edit" />
          <div class="actions"><button class="btn primary" disabled={saving}>{$t(saving ? 'projects.brief.saving' : 'projects.brief.save')}</button></div>
        </form>
      {:else if tab === 'deploy'}
        <section class="res-group" id="res-deploy">
          <DeployAccounts projectId={detail.project.id} projectName={detail.project.name} except={['git']} title={$t('projects.deploy.title_services')} />
        </section>
      {:else if RESOURCE_TABS.includes(tab)}
        {#each GROUPS.filter((x) => x.id === tab) as g (g.id)}
          {@const mine = detail.links.filter((l) => groupOfLink(l) === g.id && !FORGE_KINDS.includes(l.kind))}
          <section class="res-group" class:dense={g.id === 'code'} id="res-{g.id}">
            <header class="res-head">
              <p class="help">{$t(`projects.group.${g.id}.help`)}</p>
              {#if g.id !== 'sites'}<button class="btn sm" on:click={() => openAdd(g)} aria-expanded={addOpen === g.id}>{$t(addOpen === g.id ? 'action.close' : 'projects.res.add')}</button>{/if}
            </header>
            {#if g.id === 'sites'}
              <form class="link-form" on:submit|preventDefault={addSite}>
                <div class="field grow">
                  <label for="new-site" class="sr">{$t('projects.res.site.label')}</label>
                  <input id="new-site" bind:value={newSite} placeholder={$t('projects.kind.website.hint')} autocomplete="off" />
                </div>
                <button class="btn" disabled={saving || !newSite.trim()}>{$t('projects.res.site.add')}</button>
              </form>
            {:else if addOpen === g.id}
              <form class="link-form" on:submit|preventDefault={addLink}>
                {#if g.kinds.length > 1}
                  <div class="field">
                    <label for="link-kind-{g.id}">{$t('projects.res.kind_label')}</label>
                    <select id="link-kind-{g.id}" bind:value={linkKind}>
                      {#each kindsOf(g.id) as k}<option value={k.id}>{kindLabel(k.id)}</option>{/each}
                    </select>
                  </div>
                {/if}
                <div class="field grow">
                  <label for="link-ref-{g.id}">{$t(kind.pick ? 'projects.res.ref.account' : 'projects.res.ref.name')}</label>
                  {#if kind.pick}
                    {#if options.length}
                      <select id="link-ref-{g.id}" bind:value={linkRef}>
                        {#each options as o}<option value={o.ref}>{o.label}</option>{/each}
                      </select>
                    {:else}
                      <p class="no-acc" id="link-ref-{g.id}">{$t(`projects.kind.${kind.id}.empty`)}</p>
                    {/if}
                  {:else}
                    <input id="link-ref-{g.id}" bind:value={linkRef} placeholder={$t(`projects.kind.${kind.id}.hint`)} />
                  {/if}
                </div>
                <button class="btn" disabled={saving || !linkRef.trim()}>{$t('projects.res.link')}</button>
              </form>
              <p class="help">{$t(`projects.kind.${kind.id}.help`)}</p>
            {/if}
            <ul class="links">
              {#each mine as l (l.kind + l.ref_id)}
                {@const ll = linkLabel(l, accountOptions)}
                <li>
                  {#if g.id !== 'sites' && g.id !== 'code'}<span class="chip">{ll.kind}</span>{/if}
                  {#if l.kind === 'website'}<a class="ref" href={l.ref_id} target="_blank" rel="noopener noreferrer">{ll.text} ↗</a>{:else}<span class="ref" title={l.ref_id}>{ll.text}</span>{/if}
                  <button class="x" aria-label={$t('projects.res.remove_aria', { name: ll.text })} title={$t('projects.res.remove')} on:click={() => removeLink(l)}>×</button>
                </li>
              {:else}
                <li class="no-links">{$t(`projects.group.${g.id}.empty`)}</li>
              {/each}
            </ul>
            {#if g.id === 'code'}
              <div class="code-side">
                <ForgeAccess projectId={detail.project.id} projectSlug={detail.project.slug} projectName={detail.project.name}
                  links={detail.links} options={{ gitlab: accountOptions.gitlab, github: accountOptions.github }} link={linkForge} unlink={unlinkForge} />
                <DeployAccounts projectId={detail.project.id} projectName={detail.project.name} only={['git']} title={$t('projects.deploy.title_author')}
                  help={$t('projects.deploy.help_author')} />
              </div>
            {/if}
          </section>
        {/each}
      {:else if tab === 'offices'}
      <div class="offices-box">
        <h3>{$t('projects.offices.title', { name: detail.project.name })}</h3>
        <p class="help">{$t('projects.offices.help')}</p>
        <div class="office-grid">
          {#each flows as f (f.id)}
            <label class="toggle"><input type="checkbox" checked={officeOn.has(f.id)} on:change={(e) => toggleOffice(f.id, e.currentTarget.checked)} />{f.name}</label>
          {:else}
            <span class="muted">{#each rich($t('projects.offices.empty')) as r}{#if r.tag === 'a'}<a href="/agents-flow?view=offices">{r.text}</a>{:else}{r.text}{/if}{/each}</span>
          {/each}
        </div>
        {#if officeOn.size > 0}
          <label class="home-office">
            <span>{$t('projects.offices.home')}</span>
            <select value={detail.project.home_flow_id ?? ''} on:change={(e) => setHomeOffice(e.currentTarget.value)}>
              <option value="">{$t('projects.offices.home_none')}</option>
              {#each flows.filter((f) => officeOn.has(f.id)) as f (f.id)}
                <option value={f.id}>{f.name}</option>
              {/each}
            </select>
          </label>
          <p class="help">{$t('projects.offices.home_help', { name: detail.project.name })}</p>
        {/if}
      </div>
      {:else}
        <p class="help">{#each rich($t('projects.connector.help')) as r}{#if r.tag === 'b'}<b>{r.text}</b>{:else}{r.text}{/if}{/each}</p>
        <form class="stack" on:submit|preventDefault={saveConnector}>
          <div class="field">
            <label for="conn-url">{$t('projects.connector.url.label')}</label>
            <input id="conn-url" bind:value={connUrl} placeholder={$t('projects.connector.url.placeholder')} />
          </div>
          <div class="field">
            <label for="conn-token">{$t('projects.connector.token.label')}</label>
            <input id="conn-token" type="password" bind:value={connToken} autocomplete="off"
              placeholder={$t(detail.project.has_connector_token ? 'projects.connector.token.placeholder_saved' : 'projects.connector.token.placeholder_new')} />
          </div>
          <div class="actions">
            <button type="button" class="btn" on:click={pullNow} disabled={pulling || !detail.project.connector_url}>{$t(pulling ? 'projects.testing' : 'projects.connector.test')}</button>
            <button class="btn primary" disabled={saving}>{$t('action.save')}</button>
          </div>
        </form>
        {#if pullResult}<p class="pull" aria-live="polite">{pullResult}</p>{/if}
        <details class="hook">
          <summary>{$t('projects.connector.hook.summary')}</summary>
          <p class="help">{$t('projects.connector.hook.help')}</p>
          {#if !webhook}
            <button class="btn" type="button" on:click={showWebhook}>{$t('projects.connector.hook.show')}</button>
          {:else}
            <button class="copyline" on:click={() => copy(webhook?.url || webhook?.path || '')}><span>{$t('projects.connector.hook.url')}</span><code>{webhook.url || webhook.path}</code><em>{$t('projects.connector.hook.copy')}</em></button>
            <button class="copyline" on:click={() => copy(webhook?.secret ?? '')}><span>{$t('projects.connector.hook.secret')}</span><code>{webhook.secret}</code><em>{$t('projects.connector.hook.copy')}</em></button>
          {/if}
        </details>
      {/if}

    {:else if !loading}
      <div class="intro">
        <div class="intro-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 21v-9" /><path d="M12 12C12 8 9 5 4 5c0 4 3 7 8 7Z" /><path d="M12 14c0-3.5 2.6-6 7-6 0 3.5-2.6 6-7 6Z" />
          </svg>
        </div>
        <h2>{$t('projects.intro.title')}</h2>
        <p>{#each rich($t('projects.intro.body')) as r}{#if r.tag === 'b'}<b>{r.text}</b>{:else}{r.text}{/if}{/each}</p>
        <ol class="how">
          <li><span>1</span>{$t('projects.intro.step1')}</li>
          <li><span>2</span>{$t('projects.intro.step2')}</li>
          <li><span>3</span>{$t('projects.intro.step3')}</li>
        </ol>
        <button class="btn primary big" on:click={startCreate}>{$t('projects.intro.cta')}</button>
      </div>
    {/if}
    </div>
  </Card>
</PageShell>
</div>

<style>
  /* The page's own palette. The active theme may flatten --teal & co. to grey;
     these hues stay warm and alive whatever theme is on. */
  /* Full-bleed view (+layout FULL_BLEED_VIEWS): the page brings its own thin margin and fills the height. */
  .pj {
    display: flex; flex-direction: column; flex: 1; min-height: 0;
    --pj-life: #34D399; --pj-life-2: #2DD4BF; --pj-on-life: #052E22;
    --pj-sun: #FBBF24; --pj-sky: #38BDF8; --pj-coral: #FB7185; --pj-violet: #A78BFA;
    --pj-h0: #34D399; --pj-h1: #38BDF8; --pj-h2: #FBBF24; --pj-h3: #FB7185; --pj-h4: #A78BFA; --pj-h5: #A3E635;
    --pj-grad: linear-gradient(135deg, var(--pj-life), var(--pj-life-2));
    --teal: var(--pj-life); /* children (BriefFields, ChipInput) pick up the page accent */
  }
  .banner { border-radius: var(--radius-sm); padding: 9px 12px; margin-bottom: 10px; font-size: 13.5px; }
  .banner.err { background: color-mix(in srgb, var(--pj-coral) 10%, transparent); border: 1px solid var(--pj-coral); color: var(--pj-coral); }
  .pj > :global(.ks-page) { flex: 1; }
  .dwrap { display: flex; flex-direction: column; min-width: 0; }
  h2 { margin: 0; font-family: var(--font-display); font-size: 18px; color: var(--text-1); font-weight: 600; }
  ul { list-style: none; margin: 0; padding: 0; }
  .list li { position: relative; display: flex; align-items: center; border-radius: 10px; margin-bottom: 2px; border: 1px solid transparent; transition: background 150ms ease-out, border-color 150ms ease-out; }
  .list li:hover { background: color-mix(in srgb, var(--hue) 6%, transparent); }
  .list li.sel { background: color-mix(in srgb, var(--hue) 11%, var(--surface-1)); border-color: color-mix(in srgb, var(--hue) 45%, transparent); box-shadow: inset 3px 0 0 var(--hue); }
  .row { flex: 1; display: grid; grid-template-columns: 34px minmax(0, 1fr) minmax(44px, auto) minmax(44px, auto); align-items: center; gap: 8px; min-height: 50px; padding: 5px 6px 5px 8px; background: none; border: 0; color: var(--text-1); text-align: left; cursor: pointer; font: inherit; border-radius: 10px; }
  .avatar { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; font-family: var(--font-display); font-weight: 700; font-size: 13.5px; color: var(--hue); background: color-mix(in srgb, var(--hue) 16%, transparent); border: 1px solid color-mix(in srgb, var(--hue) 35%, transparent); }
  .avatar.big { width: 40px; height: 40px; border-radius: 11px; font-size: 15px; flex: none; }
  .name { display: flex; flex-direction: column; gap: 3px; font-size: 14.5px; font-weight: 600; min-width: 0; }
  .name small { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; color: var(--text-2); font-size: 12px; font-weight: 400; }
  .pill { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600; padding: 1px 8px; border-radius: 999px; line-height: 1.6; vertical-align: middle; }
  .pill::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .st-active { color: var(--pj-life); background: color-mix(in srgb, var(--pj-life) 14%, transparent); }
  .st-paused { color: var(--pj-sun); background: color-mix(in srgb, var(--pj-sun) 14%, transparent); }
  .st-archived { color: var(--text-3); background: var(--surface-2); }
  .num { display: flex; flex-direction: column; align-items: flex-end; font-variant-numeric: tabular-nums; font-size: 16px; font-weight: 700; color: var(--text-2); }
  .num small { color: var(--text-3); font-size: 10.5px; font-weight: 400; white-space: nowrap; }
  .offs { white-space: nowrap; }
  .num.pending.hot { color: var(--pj-sun); cursor: pointer; border-radius: 8px; transition: background 150ms; }
  .num.pending.hot:hover { background: color-mix(in srgb, var(--pj-sun) 14%, transparent); }
  .num.pending.hot:hover small { text-decoration: underline; }
  .num.leads { color: var(--pj-sky); }
  .cdot { width: 7px; height: 7px; border-radius: 50%; background: var(--text-3); display: inline-block; }
  .cdot.ok { background: var(--pj-life); } .cdot.warn { background: var(--pj-sun); } .cdot.bad { background: var(--pj-coral); } .cdot.off { display: none; }
  .more { width: 36px; height: 36px; background: none; border: 0; color: var(--text-2); cursor: pointer; font-size: 18px; border-radius: 8px; }
  .more:hover { background: var(--surface-3); color: var(--text-1); }
  .menu { position: absolute; right: 6px; top: 46px; z-index: 20; background: var(--surface-3); border: 1px solid var(--border-h); border-radius: 10px; display: flex; flex-direction: column; min-width: 140px; padding: 4px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35); }
  .menu button { background: none; border: 0; color: var(--text-1); text-align: left; padding: 8px 12px; cursor: pointer; font: inherit; font-size: 13.5px; border-radius: 6px; }
  .menu button:hover { background: color-mix(in srgb, var(--pj-life) 12%, transparent); }
  .btn { background: var(--surface-2); border: 1px solid var(--border-h); color: var(--text-1); border-radius: 9px; padding: 8px 14px; cursor: pointer; font: inherit; font-size: 13.5px; min-height: 38px; transition: background 150ms ease-out, transform 120ms ease-out, box-shadow 150ms ease-out; }
  .btn:hover:not(:disabled) { background: var(--surface-3); }
  .btn:active:not(:disabled) { transform: scale(0.98); }
  .btn.primary { background: var(--pj-grad); color: var(--pj-on-life); border-color: transparent; font-weight: 700; box-shadow: 0 4px 16px color-mix(in srgb, var(--pj-life) 25%, transparent); }
  .btn.primary:hover:not(:disabled) { background: var(--pj-grad); filter: brightness(1.07); box-shadow: 0 6px 20px color-mix(in srgb, var(--pj-life) 35%, transparent); }
  .btn.big { padding: 11px 22px; font-size: 15px; }
  .btn:disabled { opacity: 0.45; cursor: default; box-shadow: none; }
  .link { background: none; border: 0; padding: 0; color: var(--pj-life); font: inherit; font-size: 12.5px; cursor: pointer; }
  .link:hover { text-decoration: underline; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  .field.grow { flex: 1; }
  label { font-size: 14px; font-weight: 600; color: var(--text-1); }
  .req { color: var(--pj-coral); }
  /* Fields take the shared .k-form look (app.css), the same one the account forms inside use. */
  button:focus-visible, summary:focus-visible { outline: 2px solid var(--pj-life); outline-offset: 2px; }
  input[aria-invalid='true'] { border-color: var(--pj-coral); }
  .help { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--text-2); }
  .help b { color: var(--text-1); font-weight: 600; }
  .err { margin: 0; font-size: 12.5px; color: var(--pj-coral); }
  code { font-family: var(--font-mono); font-size: 12px; color: var(--pj-life); background: color-mix(in srgb, var(--pj-life) 10%, transparent); padding: 1px 7px; border-radius: 5px; }
  .muted { color: var(--text-3); font-size: 13.5px; } .small { font-size: 12.5px; margin: 4px 0 0; } .pad { padding: 10px 6px; }
  .create { display: flex; flex-direction: column; gap: 18px; max-width: 760px; }
  .create header { display: flex; flex-direction: column; gap: 6px; }
  .site-read { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border-radius: 12px; border: 1px solid color-mix(in srgb, var(--pj-sky) 40%, var(--border)); background: linear-gradient(120deg, color-mix(in srgb, var(--pj-sky) 14%, transparent), color-mix(in srgb, var(--pj-life) 7%, transparent)); }
  .site-row { display: flex; flex-wrap: wrap; gap: 8px; }
  .site-row input { flex: 1 1 220px; min-width: 0; }
  .site-read .read-ok { color: var(--pj-life); }
  .site-read .err a { margin-left: 4px; color: inherit; font-weight: 700; }
  .busy { animation: site-busy 1.4s ease-in-out infinite; }
  @keyframes site-busy { 50% { opacity: 0.45; } }
  @media (prefers-reduced-motion: reduce) { .busy { animation: none; } }
  .lead { margin: 0; color: var(--text-2); font-size: 14px; line-height: 1.55; }
  .slug-edit { display: flex; align-items: center; gap: 10px; }
  .slug-edit label { font-size: 12.5px; font-weight: 500; color: var(--text-2); }
  .slug-edit input { flex: 1; min-height: 34px; padding: 6px 9px; font-family: var(--font-mono); font-size: 13px; }
  .actions { display: flex; justify-content: flex-end; gap: 10px; }
  .stack { display: flex; flex-direction: column; gap: 8px; max-width: 760px; }
  .dhead { display: flex; align-items: center; gap: 10px; margin: 0 0 6px; padding: 6px 12px; border-radius: 10px; background: linear-gradient(120deg, color-mix(in srgb, var(--hue) 16%, transparent), transparent 70%); border-bottom: 1px solid color-mix(in srgb, var(--hue) 25%, var(--border)); }
  .dtitle { flex: 1; min-width: 0; }
  .dtitle h2 { display: flex; align-items: center; gap: 10px; font-size: 18px; }
  .dtitle .small { margin-top: 2px; }
  .notice { color: var(--pj-life); font-size: 13px; font-weight: 600; background: color-mix(in srgb, var(--pj-life) 12%, transparent); padding: 4px 10px; border-radius: 999px; }
  .steps { display: flex; flex-wrap: wrap; gap: 6px; list-style: none; padding: 4px; margin: 0 0 8px; background: color-mix(in srgb, var(--pj-sun) 6%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--pj-sun) 25%, var(--border)); border-radius: 12px; }
  .steps button { display: flex; align-items: center; gap: 8px; background: none; border: 0; color: var(--text-1); font: inherit; font-size: 13.5px; cursor: pointer; padding: 6px 10px; border-radius: 8px; }
  .steps button:hover:not(:disabled) { background: color-mix(in srgb, var(--pj-sun) 12%, transparent); }
  .steps em { color: var(--text-3); font-style: normal; font-size: 12px; }
  .mark { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; border: 1.5px solid var(--pj-sun); color: var(--pj-sun); font-size: 12px; font-weight: 700; }
  .steps li.is-done .mark { background: var(--pj-life); border-color: var(--pj-life); color: var(--pj-on-life); }
  .tabs { display: flex; flex-wrap: wrap; gap: 2px; border-bottom: 1px solid var(--border); margin-bottom: 6px; }
  .tabs button { position: relative; background: none; border: 0; color: var(--text-2); padding: 7px 10px; cursor: pointer; font: inherit; font-size: 13.5px; border-radius: 8px 8px 0 0; white-space: nowrap; transition: color 150ms ease-out, background 150ms ease-out; }
  .tabs button:hover { color: var(--text-1); background: var(--surface-2); }
  .tabs button.on { color: var(--text-1); font-weight: 600; }
  .tabs button.on::after { content: ''; position: absolute; left: 10px; right: 10px; bottom: -1px; height: 3px; border-radius: 3px 3px 0 0; background: var(--pj-grad); }
  .tabs small { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; margin-left: 4px; border-radius: 999px; background: var(--surface-3); color: var(--text-2); font-size: 11px; font-weight: 600; }
  .tabs button.on small { background: color-mix(in srgb, var(--pj-life) 18%, transparent); color: var(--pj-life); }
  .link-form { display: flex; gap: 8px; align-items: flex-end; margin: 8px 0 4px; max-width: 760px; }
  .link-form select { min-width: 170px; }
  .res-group { margin-top: 0; padding: 8px 10px; max-width: none; border: 1px solid var(--border); border-radius: 12px; background: var(--surface-1); overflow: visible; }
  .res-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 4px; }
  .res-head .help { max-width: 760px; }
  /* Code: the repos on the left, the forge account and the commit author on the right. */
  .code-side { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
  @media (min-width: 1280px) {
    .res-group.dense { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 10px; align-items: start; }
    .res-group.dense > * { grid-column: 1; }
    .res-group.dense > .res-head { grid-column: 1 / -1; }
    .res-group.dense > .code-side { grid-column: 2; grid-row: 2 / span 4; margin-top: 4px; }
  }
  .btn.sm { min-height: 30px; padding: 4px 12px; font-size: 12.5px; }
  .res-group .links { margin-top: 6px; }
  a.ref { color: var(--pj-sky); text-decoration: none; }
  a.ref:hover { text-decoration: underline; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .links { margin-top: 8px; max-width: 760px; display: flex; flex-direction: column; gap: 4px; }
  .links li { display: flex; align-items: center; gap: 8px; padding: 3px 4px 3px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-1); }
  .links .no-links { color: var(--text-2); font-size: 13.5px; border-style: dashed; padding: 14px; background: none; }
  .chip { font-size: 12px; font-weight: 600; padding: 2px 10px; border-radius: 999px; color: var(--pj-sky); background: color-mix(in srgb, var(--pj-sky) 14%, transparent); white-space: nowrap; }
  .ref { flex: 1; font-size: 14px; color: var(--text-1); }
  /* Repos: one line each (name · remote), the full text on hover. */
  .res-group.dense .links { gap: 4px; }
  .res-group.dense .links li { padding: 3px 4px 3px 10px; min-height: 32px; }
  .res-group.dense .ref { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .no-acc { margin: 0; min-height: 40px; display: flex; align-items: center; font-size: 13px; color: var(--text-2); }
  .x { background: none; border: 0; color: var(--text-3); cursor: pointer; font-size: 18px; width: 36px; height: 36px; border-radius: 8px; }
  .x:hover { color: var(--pj-coral); background: color-mix(in srgb, var(--pj-coral) 10%, transparent); }
  .pull { font-size: 13.5px; color: var(--text-1); }
  .hook { margin-top: 16px; border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; max-width: 760px; }
  .hook summary { cursor: pointer; font-size: 13.5px; color: var(--text-1); font-weight: 500; }
  .hook[open] { display: flex; flex-direction: column; gap: 10px; }
  .copyline { display: flex; align-items: center; gap: 10px; width: 100%; background: var(--bg); border: 1px solid var(--border); border-radius: 9px; padding: 8px 10px; cursor: pointer; text-align: left; color: var(--text-1); }
  .copyline:hover { border-color: var(--pj-life); }
  .copyline span { font-size: 12px; color: var(--text-3); width: 70px; }
  .copyline code { flex: 1; background: none; color: var(--pj-life); word-break: break-all; padding: 0; }
  .copyline em { font-style: normal; font-size: 12px; color: var(--pj-life); }
  .offices-box { max-width: 760px; }
  .home-office { display: flex; align-items: center; gap: 10px; margin-top: 16px; font-size: 14px; color: var(--text-1); }
  .home-office select { min-width: 220px; }
  .step-done { display: flex; align-items: center; gap: 8px; color: var(--text-3); font-size: 13.5px; padding: 6px 10px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .offices-box h3 { margin: 0 0 4px; font-size: 15px; color: var(--text-1); font-weight: 600; }
  .office-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; margin-top: 10px; }
  .toggle { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 500; color: var(--text-1); padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; cursor: pointer; transition: border-color 150ms ease-out, background 150ms ease-out; }
  .toggle:hover { border-color: var(--border-h); }
  .toggle:has(input:checked) { border-color: color-mix(in srgb, var(--pj-violet) 60%, transparent); background: color-mix(in srgb, var(--pj-violet) 10%, transparent); }
  .toggle input { width: 16px; height: 16px; min-height: 0; accent-color: var(--pj-violet); }
  .intro { max-width: 560px; margin: 40px auto; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 14px; }
  .intro-icon { display: grid; place-items: center; width: 68px; height: 68px; border-radius: 20px; color: var(--pj-life); background: color-mix(in srgb, var(--pj-life) 14%, transparent); box-shadow: 0 0 40px color-mix(in srgb, var(--pj-life) 20%, transparent); }
  .intro h2 { font-size: 20px; line-height: 1.35; }
  .intro p { margin: 0; color: var(--text-2); font-size: 14.5px; line-height: 1.6; }
  .intro p b { color: var(--text-1); }
  .how { list-style: none; padding: 0; margin: 6px 0; display: flex; flex-direction: column; gap: 10px; text-align: left; width: 100%; }
  .how li { display: flex; gap: 12px; align-items: center; font-size: 14px; color: var(--text-1); background: var(--surface-2); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
  .how span { display: inline-grid; place-items: center; width: 26px; height: 26px; flex: none; border-radius: 50%; background: var(--pj-grad); color: var(--pj-on-life); font-weight: 700; font-size: 13px; }
  @media (max-width: 900px) { .link-form { flex-wrap: wrap; } }
  /* A phone has no room for the labels under the two numbers; their titles still say what they are. */
  @media (max-width: 700px) { .num small { display: none; } .row { gap: 6px; } }
  @media (prefers-reduced-motion: reduce) { .btn, .list li, .tabs button, .toggle, input, select { transition: none; } .btn:active:not(:disabled) { transform: none; } }
</style>
