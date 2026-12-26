<script lang="ts">
  // /tasks — migrated from services/dashboard/src/routes/tasks/+page.svelte
  // (Fase 2b). The shell keeps hydrating the "data" store (dashboard channel)
  // for this path; mutations go through ctx.rpc with HTTP fallbacks
  // (rpcOrCall semantics preserved).
  import { onMount, onDestroy } from 'svelte';
  import type { ExtPageContext } from '$shared/types';
  import { createI18n, bcp47, type Translate } from '$shared/i18n';
  import { dicts } from './i18n/index.js';
  import SuggestionDrawer from './SuggestionDrawer.svelte';

  export let ctx: ExtPageContext;

  // ── i18n ──
  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  const uiLocale = i18n.locale;
  onDestroy(i18n.destroy);

  // Local, translated counterpart of $shared/utils timeAgo.
  function timeAgo(iso: string | undefined | null, tr: Translate): string {
    if (!iso) return '?';
    try {
      const diff = Date.now() - new Date(iso).getTime();
      const secs = Math.floor(diff / 1000);
      if (secs < 60) return tr('time.now');
      const mins = Math.floor(secs / 60);
      if (mins < 60) return tr('time.minutes', { n: mins });
      const hours = Math.floor(mins / 60);
      if (hours < 24) return tr('time.hours', { n: hours });
      const days = Math.floor(hours / 24);
      return tr('time.days', { n: days });
    } catch {
      return '?';
    }
  }

  // Display label for a status/priority code; an unknown code shows as-is.
  function codeLabel(tr: Translate, group: 'status' | 'priority', code: string): string {
    const key = group + '.' + code;
    const text = tr(key);
    return text === key ? String(code ?? '').replace('_', ' ') : text;
  }

  const data = ctx.getStore('data') as any;

  const post = (url: string, body: unknown) =>
    ctx.fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const updateTaskStatus = (id: string, status: string) =>
    ctx.rpc('tasks.updateStatus', { id, status }, () => post('/api/tasks/update-status', { id, status }));
  const updateTaskPriority = (id: string, priority: string) =>
    ctx.rpc('tasks.updatePriority', { id, priority }, () => post('/api/tasks/update-priority', { id, priority }));
  const updateTaskField = (id: string, field: string, value: unknown) =>
    ctx.rpc('tasks.updateField', { id, field, value }, () => post('/api/tasks/update-field', { id, field, value }));
  const createTask = (task: { title: string; description?: string; priority?: string; context?: string; tags?: string; due_date?: string; estimated_minutes?: number }) =>
    ctx.rpc('tasks.create', task, () => post('/api/tasks/create', task));
  const deleteTask = (id: string) =>
    ctx.rpc('tasks.delete', { id }, () => post('/api/tasks/delete', { id }));
  async function fetchAllTasks(): Promise<any[]> {
    const r = await ctx.rpc('tasks.list', {}, () => ctx.fetchJson('/api/tasks/all'));
    return (r as any)?.tasks ?? r ?? [];
  }

  // ── Dashboard aggregate data ──
  $: d = ($data as any);
  $: tasks = d?.tasks ?? {};
  $: velocity = (tasks.velocity ?? []) as any[];
  $: completionStats = tasks.completionStats ?? {};
  $: kpis = tasks.kpis ?? {};

  // ── Full task list (from dedicated endpoint) ──
  let allTasks: any[] = [];
  let loading = true;

  async function loadTasks() {
    loading = true;
    [allTasks, suggestions] = await Promise.all([fetchAllTasks(), fetchSuggestions()]);
    loading = false;
  }

  // ── Suggestions: what a mail (or another source) left to take — accepted it is a task, dismissed it is gone ──
  let suggestions: any[] = [];
  async function fetchSuggestions(): Promise<any[]> {
    try {
      const r = await ctx.rpc('tasks.suggestions', {}, () => ctx.fetchJson('/api/tasks/suggestions'));
      return (r as any)?.tasks ?? [];
    } catch { return []; }
  }
  async function reviewSuggestion(task: any, decision: 'accept' | 'dismiss') {
    await doAction('r-' + task.id, () => ctx.rpc('tasks.review', { id: task.id, decision }, () => post('/api/tasks/review', { id: task.id, decision })));
    suggestions = suggestions.filter(x => x.id !== task.id);
    if (decision === 'accept') allTasks = [{ ...task, review: '' }, ...allTasks];
    refreshDashboard();
  }
  function sourceLabel(src: string): string {
    return src === 'mail' ? $t('source.mail') : src === 'agent_question' ? $t('source.office') : '';
  }

  onMount(loadTasks);

  // ── Filters ──
  let filter = 'active';
  let priorityFilter = 'all';
  let search = '';
  let sortBy = 'priority';

  const STATUS_OPTIONS = ['todo', 'in_progress', 'done', 'blocked'];
  const PRIORITY_OPTIONS = ['urgent', 'high', 'medium', 'low'];
  const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
  const STATUS_RANK: Record<string, number> = { in_progress: 0, todo: 1, blocked: 2, done: 3 };

  $: filtered = allTasks
    .filter(t => {
      if (filter === 'active' && (t.status === 'done')) return false;
      if (filter !== 'all' && filter !== 'active' && t.status !== filter) return false;
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
      if (search && !t.title.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    })
    .sort((a, b) => {
      if (sortBy === 'priority') return (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      if (sortBy === 'status') return (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      if (sortBy === 'due') return (a.due_date ?? 'z').localeCompare(b.due_date ?? 'z');
      if (sortBy === 'recent') return (b.updated_at ?? '').localeCompare(a.updated_at ?? '');
      return 0;
    });

  // ── Counts by status ──
  $: countByStatus = allTasks.reduce((m, t) => { m[t.status] = (m[t.status] ?? 0) + 1; return m; }, {} as Record<string, number>);
  $: totalActive = (countByStatus.todo ?? 0) + (countByStatus.in_progress ?? 0) + (countByStatus.blocked ?? 0);

  // ── Inline editing state ──
  let editingId: string | null = null;
  let expandedId: string | null = null;
  let actionLoading: Record<string, boolean> = {};

  // ── New task form ──
  let showNewForm = false;
  let newTitle = '';
  let newPriority = 'medium';
  let newContext = '';
  let newDueDate = '';

  // ── Actions ──
  async function doAction(key: string, fn: () => Promise<unknown>) {
    actionLoading[key] = true;
    actionLoading = actionLoading;
    try { await fn(); } catch (e) { console.error(e); }
    finally { delete actionLoading[key]; actionLoading = actionLoading; }
  }

  async function setStatus(id: string, status: string) {
    await doAction('s-' + id, () => updateTaskStatus(id, status));
    // Update local state immediately
    allTasks = allTasks.map(t => t.id === id ? {
      ...t, status,
      progress: status === 'done' ? 100 : t.progress,
      completed_at: status === 'done' ? new Date().toISOString() : t.completed_at,
      started_at: status === 'in_progress' ? (t.started_at ?? new Date().toISOString()) : t.started_at,
    } : t);
    refreshDashboard();
  }

  async function setPriority(id: string, priority: string) {
    await doAction('p-' + id, () => updateTaskPriority(id, priority));
    allTasks = allTasks.map(t => t.id === id ? { ...t, priority } : t);
  }

  async function setField(id: string, field: string, value: unknown) {
    await doAction('f-' + id, () => updateTaskField(id, field, value));
    allTasks = allTasks.map(t => t.id === id ? { ...t, [field]: value } : t);
  }

  async function addTask() {
    if (!newTitle.trim()) return;
    await doAction('new', () => createTask({
      title: newTitle.trim(),
      priority: newPriority,
      context: newContext,
      due_date: newDueDate || undefined,
    }));
    newTitle = ''; newPriority = 'medium'; newContext = ''; newDueDate = '';
    showNewForm = false;
    await loadTasks();
    refreshDashboard();
  }

  async function removeTask(id: string) {
    await doAction('del-' + id, () => deleteTask(id));
    allTasks = allTasks.filter(t => t.id !== id);
    refreshDashboard();
  }

  async function refreshDashboard() {
    try {
      const d = await ctx.rpc('dashboard.full', {}, async () => {
        const r = await ctx.fetchRaw('/api/dashboard');
        return r.ok ? r.json() : null;
      });
      if (d) data.set(d);
    } catch {}
  }

  function toggleExpand(id: string) {
    expandedId = expandedId === id ? null : id;
  }

  // ── Velocity chart helpers ──
  function velMax(vel: any[]): number {
    return Math.max(1, ...vel.map(v => Math.max(v.created, v.completed)));
  }

  // ── Progress bar width ──
  function pctBar(pct: number): string {
    return `width:${Math.max(0, Math.min(100, pct))}%`;
  }


  // ── Look: the bright palette of Sistema → Resumen, one colour per meaning ──
  const HUE = { cyan: '#22D3EE', violet: '#A78BFA', pink: '#F472B6', gold: '#FBBF24', emerald: '#34D399', sky: '#60A5FA', orange: '#FB923C', lime: '#A3E635', red: '#F43F5E', slate: '#94A3B8' };
  const STATUS_HUE: Record<string, string> = { todo: HUE.pink, in_progress: HUE.emerald, blocked: HUE.red, done: HUE.lime };
  const PRIORITY_HUE: Record<string, string> = { urgent: HUE.red, high: HUE.orange, medium: HUE.gold, low: HUE.slate };
  const statusHue = (s: string) => STATUS_HUE[s] ?? HUE.sky;
  const priorityHue = (p: string) => PRIORITY_HUE[p] ?? HUE.slate;
  const today = () => new Date().toISOString().split('T')[0];
  // A due date is a day: "2026-10-12" read as UTC midnight would show the evening before here.
  function fmtDue(due: string | null | undefined, loc: string): string {
    if (!due) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
    const date = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(due);
    if (Number.isNaN(date.getTime())) return due;
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(bcp47(loc), { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  }
  // Tags arrive as "a,b" or as a JSON array an agent wrote ('["a","b"]'): show them the same way.
  function tagList(tags: unknown): string {
    const raw = String(tags ?? '').trim();
    if (!raw) return '';
    if (raw.startsWith('[')) { try { const a = JSON.parse(raw); if (Array.isArray(a)) return a.map(String).filter(Boolean).map(x => '#' + x).join(' '); } catch {} }
    return raw.split(',').map(x => x.trim()).filter(Boolean).map(x => '#' + x.replace(/^#/, '')).join(' ');
  }
  $: overdueCount = allTasks.filter(t => t.status !== 'done' && t.due_date && t.due_date < today()).length;

  // ── The detail panel of a suggestion (as Growth opens its proposals): seen whole, decided, on to the next ──
  let drawerOpen = false;
  let drawerDetail: any = null;
  let drawerLoading = false;
  let drawerBusy = false;
  let drawerId = '';
  $: drawerIdx = suggestions.findIndex(x => x.id === drawerId);
  $: drawerPos = drawerIdx >= 0 ? `${drawerIdx + 1} / ${suggestions.length}` : '';

  async function openSuggestion(id: string) {
    drawerOpen = true; drawerId = id; drawerLoading = true;
    const local = suggestions.find(x => x.id === id);
    if (local) drawerDetail = { task: local, origin: null, related: [] };
    try {
      const d = await ctx.rpc('tasks.detail', { id }, () => ctx.fetchJson('/api/tasks/detail?id=' + encodeURIComponent(id)));
      if (drawerId === id && d) drawerDetail = d;
    } catch (e) { console.error(e); }
    finally { if (drawerId === id) drawerLoading = false; }
  }
  function closeDrawer() { drawerOpen = false; drawerId = ''; drawerDetail = null; }
  function stepDrawer(by: number) {
    if (!suggestions.length) return;
    const i = drawerIdx < 0 ? 0 : (drawerIdx + by + suggestions.length) % suggestions.length;
    openSuggestion(suggestions[i].id);
  }
  async function drawerDecide(decision: 'accept' | 'dismiss', start = false) {
    const task = drawerDetail?.task;
    if (!task) return;
    const idx = suggestions.findIndex(x => x.id === task.id);
    drawerBusy = true;
    try {
      await reviewSuggestion(task, decision);
      if (decision === 'accept' && start) await setStatus(task.id, 'in_progress');
    } finally { drawerBusy = false; }
    const next = suggestions[Math.min(Math.max(idx, 0), suggestions.length - 1)];
    if (next) openSuggestion(next.id); else closeDrawer();
  }
  async function drawerEdit(field: 'priority' | 'due_date', value: string) {
    const id = drawerDetail?.task?.id;
    if (!id) return;
    const v = value || null;
    drawerBusy = true;
    try {
      if (field === 'priority') await updateTaskPriority(id, value);
      else await updateTaskField(id, 'due_date', v);
    } catch (e) { console.error(e); return; }
    finally { drawerBusy = false; }
    drawerDetail = { ...drawerDetail, task: { ...drawerDetail.task, [field]: v } };
    suggestions = suggestions.map(x => x.id === id ? { ...x, [field]: v } : x);
  }

  // On a narrow screen the three panels take turns instead of stacking into a page scroll.
  let view: 'list' | 'suggest' | 'stats' = 'list';
</script>

{#if loading && !d}
  <div class="loading-view">{$t('state.loading')}</div>
{:else}
<div class="tk">
  <!-- ═══ 1 · title + new task ═══ -->
  <header class="top">
    <div class="tt">
      <h1>{$t('header.title')}</h1>
      <span class="sub">{$t('header.sub', { total: allTasks.length, active: totalActive })}</span>
    </div>
    {#if showNewForm}
      <div class="nf">
        <input class="in nf-title" bind:value={newTitle} placeholder={$t('form.title.placeholder')} on:keydown={e => e.key === 'Enter' && addTask()} />
        <select class="in" bind:value={newPriority}>
          {#each PRIORITY_OPTIONS as p}<option value={p}>{$t('priority.' + p)}</option>{/each}
        </select>
        <input class="in nf-ctx" bind:value={newContext} placeholder={$t('form.context.placeholder')} />
        <input class="in" type="date" bind:value={newDueDate} />
        <button class="btn primary" disabled={!newTitle.trim() || actionLoading['new']} on:click={addTask}>{actionLoading['new'] ? '…' : $t('form.add')}</button>
      </div>
    {/if}
    <button class="btn" class:primary={!showNewForm} on:click={() => showNewForm = !showNewForm}>
      {showNewForm ? $t('header.cancel') : '+ ' + $t('header.new')}
    </button>
  </header>

  <!-- ═══ 2 · vitals: each one filters the list ═══ -->
  <nav class="vitals">
    <button class="vt" class:on={filter === 'active'} style="--hue:{HUE.cyan}" on:click={() => { filter = 'active'; view = 'list'; }}>
      <span class="vk">{$t('filter.active')}</span><span class="vv num">{totalActive}</span>
    </button>
    {#each STATUS_OPTIONS as s}
      <button class="vt" class:on={filter === s} style="--hue:{statusHue(s)}" on:click={() => { filter = s; view = 'list'; }}>
        <span class="vk">{$t('status.' + s)}</span><span class="vv num">{countByStatus[s] ?? 0}</span>
      </button>
    {/each}
    <button class="vt" class:on={filter === 'all'} style="--hue:{HUE.sky}" on:click={() => { filter = 'all'; view = 'list'; }}>
      <span class="vk">{$t('filter.all')}</span><span class="vv num">{allTasks.length}</span>
    </button>
    <button class="vt" class:on={view === 'suggest'} style="--hue:{HUE.violet}" on:click={() => view = 'suggest'}>
      <span class="vk">{$t('suggest.title')}</span><span class="vv num">{suggestions.length}</span>
    </button>
    <div class="vt" style="--hue:{overdueCount ? HUE.red : HUE.gold}">
      <span class="vk">{$t('stats.last7')}</span>
      <span class="vv num">{completionStats.completedLast7 ?? 0}<small> · {kpis.onTrackPct ?? 100}% {$t('stats.ontrack')}</small></span>
    </div>
  </nav>

  <!-- narrow screens: the panels take turns -->
  <div class="tabs" role="tablist">
    <button role="tab" class:on={view === 'list'} on:click={() => view = 'list'}>{$t('header.title')} <b>{filtered.length}</b></button>
    <button role="tab" class:on={view === 'suggest'} on:click={() => view = 'suggest'}>{$t('suggest.title')} <b>{suggestions.length}</b></button>
    <button role="tab" class:on={view === 'stats'} on:click={() => view = 'stats'}>{$t('stats.completion')}</button>
  </div>

  <!-- ═══ 3 · list · suggestions · pace ═══ -->
  <div class="panels" data-view={view}>
    <section class="card p-list">
      <header>
        <h2>{$t('header.title')} <span class="cnt">{$t('toolbar.shown', { n: filtered.length })}</span></h2>
        <div class="tools">
          <input class="in search" bind:value={search} placeholder={$t('search.placeholder')} />
          <select class="in" bind:value={priorityFilter}>
            <option value="all">{$t('filter.priority.all')}</option>
            {#each PRIORITY_OPTIONS as p}<option value={p}>{$t('priority.' + p)}</option>{/each}
          </select>
          <select class="in" bind:value={sortBy}>
            <option value="priority">{$t('sort.priority')}</option>
            <option value="status">{$t('sort.status')}</option>
            <option value="due">{$t('sort.due')}</option>
            <option value="recent">{$t('sort.recent')}</option>
          </select>
        </div>
      </header>
      <ul class="rows scroll">
        {#if !filtered.length}<li class="empty">{$t('empty.filtered')}</li>{/if}
        {#each filtered as task (task.id)}
          <li class="row" class:done={task.status === 'done'} class:open={expandedId === task.id} style="--pc:{priorityHue(task.priority)}; --sc:{statusHue(task.status)}">
            <div class="r-main">
              <button class="ck" class:checked={task.status === 'done'} disabled={actionLoading['s-' + task.id]}
                title={task.status === 'done' ? $t('action.reopen') : $t('action.markdone')} aria-label={task.status === 'done' ? $t('action.reopen') : $t('action.markdone')}
                on:click={() => setStatus(task.id, task.status === 'done' ? 'todo' : 'done')}>{#if task.status === 'done'}<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>{:else if task.status === 'blocked'}⊘{/if}</button>
              <div class="r-body" on:click={() => toggleExpand(task.id)} role="button" tabindex="0" on:keydown={e => e.key === 'Enter' && toggleExpand(task.id)}>
                <span class="r-title" title={task.title}>{task.title}</span>
                <span class="r-meta">
                  {#if task.source === 'agent_question'}
                    <a class="chip" style="--tone:{HUE.gold}" href="/agents-flow" title={$t('source.office.hint')} on:click|stopPropagation>{sourceLabel(task.source)}</a>
                  {:else if sourceLabel(task.source)}<span class="chip" style="--tone:{HUE.sky}">{sourceLabel(task.source)}</span>{/if}
                  {#if task.context}<span class="m">{task.context}</span>{/if}
                  {#if tagList(task.tags)}<span class="m tags">{tagList(task.tags)}</span>{/if}
                  {#if task.status === 'in_progress' && task.progress > 0}<span class="bar"><i style={pctBar(task.progress)}></i></span><span class="m num">{task.progress}%</span>{/if}
                </span>
              </div>
              {#if task.due_date}
                <span class="due num" class:late={task.status !== 'done' && task.due_date < today()}>{fmtDue(task.due_date, $uiLocale)}</span>
              {:else}<span class="due"></span>{/if}
              <span class="chip" style="--tone:{priorityHue(task.priority)}">{codeLabel($t, 'priority', task.priority)}</span>
              <span class="chip st" style="--tone:{statusHue(task.status)}">{codeLabel($t, 'status', task.status)}</span>
              <span class="acts">
                {#if task.status !== 'in_progress' && task.status !== 'done'}
                  <button class="ib" title={$t('action.start')} aria-label={$t('action.start')} disabled={actionLoading['s-' + task.id]} on:click={() => setStatus(task.id, 'in_progress')}><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/></svg></button>
                {:else if task.status === 'in_progress'}
                  <button class="ib ok" title={$t('action.done')} aria-label={$t('action.done')} disabled={actionLoading['s-' + task.id]} on:click={() => setStatus(task.id, 'done')}><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
                {/if}
                {#if task.status === 'blocked'}
                  <button class="ib" title={$t('action.unblock')} aria-label={$t('action.unblock')} disabled={actionLoading['s-' + task.id]} on:click={() => setStatus(task.id, 'todo')}><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 4L3 7l3 3M3.5 7H10a3 3 0 010 6H8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
                {/if}
              </span>
            </div>

            {#if expandedId === task.id}
              <div class="r-more">
                <div class="fields">
                  <div class="f"><span class="fl">{$t('field.status')}</span>
                    <div class="seg">{#each STATUS_OPTIONS as s}<button class:on={task.status === s} style="--tone:{statusHue(s)}" disabled={actionLoading['s-' + task.id]} on:click={() => setStatus(task.id, s)}>{$t('status.' + s)}</button>{/each}</div>
                  </div>
                  <div class="f"><span class="fl">{$t('field.priority')}</span>
                    <div class="seg">{#each PRIORITY_OPTIONS as p}<button class:on={task.priority === p} style="--tone:{priorityHue(p)}" disabled={actionLoading['p-' + task.id]} on:click={() => setPriority(task.id, p)}>{$t('priority.' + p)}</button>{/each}</div>
                  </div>
                  <label class="f"><span class="fl">{$t('field.context')}</span>
                    <input class="in" value={task.context ?? ''} placeholder={$t('field.context.placeholder')} on:change={e => setField(task.id, 'context', e.currentTarget.value)} /></label>
                  <label class="f"><span class="fl">{$t('field.due')}</span>
                    <input class="in" type="date" value={task.due_date ?? ''} on:change={e => setField(task.id, 'due_date', e.currentTarget.value || null)} /></label>
                  <label class="f"><span class="fl">{$t('field.tags')}</span>
                    <input class="in" value={task.tags ?? ''} placeholder={$t('field.tags.placeholder')} on:change={e => setField(task.id, 'tags', e.currentTarget.value)} /></label>
                  <label class="f"><span class="fl">{$t('field.progress')} · <b class="num">{task.progress ?? 0}%</b></span>
                    <input type="range" min="0" max="100" step="5" value={task.progress ?? 0} on:change={e => setField(task.id, 'progress', parseInt(e.currentTarget.value))} /></label>
                </div>
                {#if task.description}<p class="desc">{task.description}</p>{/if}
                <div class="foot">
                  <span>{$t('footer.created', { ago: timeAgo(task.created_at, $t) })}</span>
                  {#if task.started_at}<span style="color:{HUE.sky}">▶ {$t('footer.started', { ago: timeAgo(task.started_at, $t) })}</span>{/if}
                  {#if task.completed_at}<span style="color:{HUE.lime}">✓ {$t('footer.completed', { ago: timeAgo(task.completed_at, $t) })}</span>{/if}
                  <button class="del" on:click={() => removeTask(task.id)}>{$t('action.delete')}</button>
                </div>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    </section>

    <section class="card p-suggest">
      <header><h2>{$t('suggest.title')} <span class="cnt">{suggestions.length}</span></h2></header>
      <p class="muted">{$t('suggest.sub')}</p>
      <ul class="sugs scroll">
        {#if !suggestions.length}<li class="empty">{$t('suggest.empty')}</li>{/if}
        {#each suggestions as s (s.id)}
          <li class="sg" class:sel={drawerOpen && drawerId === s.id} style="--hue:{s.source === 'agent_question' ? HUE.gold : HUE.violet}">
            <button class="sg-open" on:click={() => openSuggestion(s.id)} title={$t('drawer.open')}>
              <span class="sg-top">
                <span class="sg-title">{s.title}</span>
                <span class="when">{timeAgo(s.created_at, $t)}</span>
              </span>
              <span class="r-meta">
                {#if sourceLabel(s.source)}<span class="chip" style="--tone:{HUE.sky}">{sourceLabel(s.source)}</span>{/if}
                {#if s.due_date}<span class="due num" class:late={s.due_date < today()}>{fmtDue(s.due_date, $uiLocale)}</span>{/if}
                <span class="more">{$t('drawer.open')} →</span>
              </span>
              {#if s.description}<span class="sg-desc">{s.description}</span>{/if}
            </button>
            <div class="sg-acts">
              <button class="btn primary sm" disabled={actionLoading['r-' + s.id]} on:click={() => reviewSuggestion(s, 'accept')}>{$t('suggest.accept')}</button>
              <button class="btn sm ghost" disabled={actionLoading['r-' + s.id]} on:click={() => reviewSuggestion(s, 'dismiss')}>{$t('suggest.dismiss')}</button>
            </div>
          </li>
        {/each}
      </ul>
    </section>

    <section class="card p-stats scroll">
      <header><h2>{$t('stats.completion')}</h2></header>
      <div class="stats">
        <div><b class="num">{completionStats.completedLast7 ?? 0}</b><span>{$t('stats.last7')}</span></div>
        <div><b class="num">{completionStats.completedLast30 ?? 0}</b><span>{$t('stats.last30')}</span></div>
        <div><b class="num">{$t('stats.days', { n: kpis.avgCompletionDays ?? 0 })}</b><span>{$t('stats.avgduration')}</span></div>
        <div><b class="num">{kpis.onTrackPct ?? 100}%</b><span>{$t('stats.ontrack')}</span></div>
      </div>
      {#if velocity.length}
        <h3>{$t('stats.velocity')}</h3>
        <div class="vel">
          {#each velocity as week}
            <div class="vc">
              <div class="vb">
                <i class="cr" style="height:{Math.max(2, (week.created / velMax(velocity)) * 100)}%" title={$t('stats.velocity.created', { n: week.created })}></i>
                <i class="cp" style="height:{Math.max(2, (week.completed / velMax(velocity)) * 100)}%" title={$t('stats.velocity.completed', { n: week.completed })}></i>
              </div>
              <span>{week.week.split('-W')[1]}</span>
            </div>
          {/each}
        </div>
        <div class="legend"><span><i class="cr"></i>{$t('stats.legend.created')}</span><span><i class="cp"></i>{$t('stats.legend.completed')}</span></div>
      {/if}
      {#if tasks.byContext && Object.keys(tasks.byContext).length}
        <h3>{$t('stats.bycontext')}</h3>
        <ul class="ctx">
          {#each Object.entries(tasks.byContext).sort((a, b) => Number(b[1]) - Number(a[1])) as [name, count], i}
            <li style="--hue:{Object.values(HUE)[i % 8]}">
              <span class="cl">{name}</span>
              <span class="track"><i style="width:{Math.round((Number(count) / Math.max(1, totalActive)) * 100)}%"></i></span>
              <span class="num">{count}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>
</div>
{/if}

<SuggestionDrawer open={drawerOpen} detail={drawerDetail} loading={drawerLoading} busy={drawerBusy} position={drawerPos}
  t={$t} locale={bcp47($uiLocale)} fmtDue={(d) => fmtDue(d, $uiLocale)} ago={(iso) => timeAgo(iso, $t)}
  on:close={closeDrawer} on:prev={() => stepDrawer(-1)} on:next={() => stepDrawer(1)} on:open={(e) => openSuggestion(e.detail)}
  on:accept={(e) => drawerDecide('accept', e.detail.start)} on:dismiss={() => drawerDecide('dismiss')}
  on:priority={(e) => drawerEdit('priority', e.detail)} on:due={(e) => drawerEdit('due_date', e.detail)} />

<style>
  /* One screen: nothing scrolls but each panel's own list (Sistema → Resumen look). */
  .tk {
    display: grid; grid-template-rows: auto auto minmax(0, 1fr); gap: 10px;
    height: 100%; min-height: 0; box-sizing: border-box; padding: 12px 18px 14px; overflow: hidden;
  }
  .num { font-variant-numeric: tabular-nums; }
  .loading-view { display: grid; place-items: center; height: 100%; color: var(--text-3); }

  /* 1 ── title + new task */
  .top { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .tt { display: flex; align-items: baseline; gap: 10px; min-width: 0; margin-right: auto; }
  .tt h1 {
    margin: 0; font-size: 20px; font-weight: 800; white-space: nowrap;
    background: linear-gradient(90deg, #34D399, #22D3EE 50%, #A78BFA); -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  .sub { font-size: 11.5px; color: var(--text-3); white-space: nowrap; }
  .nf { display: flex; gap: 6px; flex: 1 1 auto; min-width: 0; max-width: 820px; }
  .nf-title { flex: 1 1 auto; min-width: 140px; }
  .nf-ctx { width: 130px; }

  .in {
    background: var(--surface-1); border: 1px solid var(--border); color: var(--text-1); border-radius: 8px;
    padding: 5px 9px; font: 12px var(--font-body); min-width: 0; box-sizing: border-box;
  }
  .in:focus-visible { outline: 2px solid #22D3EE; outline-offset: 1px; border-color: transparent; }
  .btn {
    border-radius: 8px; padding: 6px 12px; font: 700 12px var(--font-body); cursor: pointer; white-space: nowrap;
    border: 1px solid var(--border); background: var(--surface-1); color: var(--text-2); transition: transform .15s, box-shadow .2s, border-color .2s;
  }
  .btn:hover:not(:disabled) { transform: translateY(-1px); border-color: color-mix(in srgb, #22D3EE 50%, var(--border)); }
  .btn.primary { color: #06202a; border-color: transparent; background: linear-gradient(90deg, #34D399, #22D3EE); }
  .btn.primary:hover:not(:disabled) { box-shadow: 0 8px 18px -12px #22D3EE; }
  .btn.sm { padding: 4px 10px; font-size: 11.5px; }
  .btn.ghost:hover:not(:disabled) { border-color: color-mix(in srgb, #F43F5E 55%, var(--border)); color: #F43F5E; }
  .btn:disabled { opacity: .45; cursor: default; }
  .btn:focus-visible, .vt:focus-visible, .ib:focus-visible, .ck:focus-visible { outline: 2px solid #22D3EE; outline-offset: 2px; }

  /* 2 ── vitals */
  .vitals { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 8px; }
  .vt {
    display: flex; flex-direction: column; gap: 1px; padding: 7px 11px; border-radius: 12px; min-width: 0; text-align: left; cursor: pointer; font: inherit;
    background: linear-gradient(160deg, color-mix(in srgb, var(--hue) 14%, var(--surface-1)), var(--surface-1) 70%);
    border: 1px solid color-mix(in srgb, var(--hue) 32%, var(--border)); transition: transform .2s ease-out, box-shadow .2s, border-color .2s;
  }
  div.vt { cursor: default; }
  .vt:hover, .vt.on { transform: translateY(-1px); border-color: color-mix(in srgb, var(--hue) 60%, var(--border)); box-shadow: 0 10px 22px -16px var(--hue); }
  .vt.on { background: linear-gradient(160deg, color-mix(in srgb, var(--hue) 26%, var(--surface-1)), var(--surface-1) 75%); }
  .vk { font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; color: var(--hue); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .vv { font-size: 18px; font-weight: 800; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .vv small { font-size: 10.5px; font-weight: 600; color: var(--text-3); }

  .tabs { display: none; }

  /* 3 ── panels */
  .panels { display: grid; grid-template-columns: minmax(0, 2.3fr) minmax(280px, 1fr) minmax(240px, 0.8fr); gap: 10px; min-height: 0; }
  .card { background: var(--surface-1); border: 1px solid var(--border); border-radius: 12px; padding: 10px 13px; display: flex; flex-direction: column; gap: 8px; min-width: 0; min-height: 0; }
  .card > header { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: none; flex-wrap: wrap; }
  .card h2 { margin: 0; font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em; color: var(--text-2); display: flex; align-items: center; gap: 7px; white-space: nowrap; }
  .card h2::before { content: ''; width: 3px; height: 11px; border-radius: 2px; background: linear-gradient(#22D3EE, #A78BFA); flex: none; }
  .card h3 { margin: 6px 0 0; font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em; color: var(--text-3); }
  .cnt { font-size: 10px; font-weight: 700; letter-spacing: 0; text-transform: none; color: var(--text-3); }
  .tools { display: flex; gap: 6px; min-width: 0; }
  .search { width: 200px; }
  .scroll { overflow-y: auto; min-height: 0; scrollbar-width: thin; }
  .muted { color: var(--text-3); font-size: 11.5px; margin: -2px 0 0; flex: none; }
  .empty { list-style: none; color: var(--text-3); font-size: 12px; padding: 18px 4px; text-align: center; }

  .chip {
    font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .04em; padding: 1px 7px; border-radius: 999px; white-space: nowrap; text-decoration: none;
    color: color-mix(in srgb, var(--tone) 70%, white); background: color-mix(in srgb, var(--tone) 18%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 45%, transparent);
  }
  a.chip:hover { background: color-mix(in srgb, var(--tone) 30%, transparent); }

  /* list rows: one dense line each, detail on demand */
  .rows { list-style: none; margin: 0; padding: 0 2px 0 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
  .row { border-radius: 9px; border: 1px solid transparent; border-left: 3px solid var(--pc); background: color-mix(in srgb, var(--surface-2, var(--surface-1)) 55%, transparent); transition: background .15s, border-color .15s; }
  .row:hover, .row.open { background: color-mix(in srgb, var(--sc) 7%, var(--surface-1)); border-color: color-mix(in srgb, var(--sc) 25%, var(--border)); border-left-color: var(--pc); }
  .r-main { display: grid; grid-template-columns: 22px minmax(0, 1fr) 96px auto 88px 30px; align-items: center; gap: 8px; padding: 5px 8px; min-height: 34px; }
  .row .st { justify-self: start; }
  .ck {
    width: 18px; height: 18px; border-radius: 6px; display: grid; place-items: center; cursor: pointer; padding: 0;
    border: 1.5px solid color-mix(in srgb, var(--sc) 60%, var(--border)); background: transparent; color: #06202a; font-size: 11px; font-weight: 900;
  }
  .ck:hover { box-shadow: 0 0 8px var(--sc); }
  .ck.checked { background: #A3E635; border-color: #A3E635; }
  .r-body { min-width: 0; cursor: pointer; display: flex; flex-direction: column; gap: 1px; }
  .r-title { font-size: 12.5px; font-weight: 600; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row.done .r-title { color: var(--text-3); text-decoration: line-through; }
  .r-meta { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; font-size: 10.5px; color: var(--text-3); white-space: nowrap; }
  .r-meta:empty { display: none; }
  .m { overflow: hidden; text-overflow: ellipsis; }
  .tags { color: #A78BFA; }
  .bar { width: 46px; height: 4px; border-radius: 2px; background: color-mix(in srgb, #FFFFFF 8%, transparent); flex: none; overflow: hidden; }
  .bar i { display: block; height: 100%; background: linear-gradient(90deg, #34D399, #22D3EE); }
  .due { font-size: 11px; color: var(--text-2); white-space: nowrap; text-align: right; }
  .due.late { color: #F43F5E; font-weight: 700; }
  .acts { display: flex; justify-content: flex-end; }
  .ib {
    width: 26px; height: 26px; border-radius: 7px; border: 1px solid var(--border); background: transparent; color: #60A5FA; cursor: pointer; font-size: 11px;
    display: grid; place-items: center; transition: box-shadow .15s, border-color .15s;
  }
  .ib:hover:not(:disabled) { border-color: currentColor; box-shadow: 0 0 10px -2px currentColor; }
  .ib.ok { color: #A3E635; }
  .ib:disabled { opacity: .4; }

  .r-more { padding: 4px 10px 10px 38px; display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--border); }
  .fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px 12px; padding-top: 6px; }
  .f { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .fl { font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; color: var(--text-3); }
  .seg { display: flex; flex-wrap: wrap; gap: 4px; }
  .seg button {
    font: 700 10.5px var(--font-body); padding: 3px 8px; border-radius: 999px; cursor: pointer; color: var(--text-2);
    background: transparent; border: 1px solid var(--border);
  }
  .seg button.on, .seg button:hover:not(:disabled) { color: color-mix(in srgb, var(--tone) 70%, white); background: color-mix(in srgb, var(--tone) 18%, transparent); border-color: color-mix(in srgb, var(--tone) 50%, transparent); }
  input[type=range] { accent-color: #22D3EE; width: 100%; }
  .desc { margin: 0; font-size: 12px; color: var(--text-2); white-space: pre-line; max-height: 120px; overflow-y: auto; }
  .foot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; font-size: 10.5px; color: var(--text-3); }
  .del { margin-left: auto; background: none; border: none; color: #F43F5E; font: 700 11px var(--font-body); cursor: pointer; padding: 2px 4px; }
  .del:hover { text-decoration: underline; }

  /* suggestions */
  .sugs { list-style: none; margin: 0; padding: 0 2px 0 0; flex: 1; display: flex; flex-direction: column; gap: 7px; }
  .sg {
    padding: 8px 10px; border-radius: 11px; display: flex; flex-direction: column; gap: 5px;
    background: linear-gradient(160deg, color-mix(in srgb, var(--hue) 12%, var(--surface-1)), var(--surface-1) 70%);
    border: 1px solid color-mix(in srgb, var(--hue) 30%, var(--border)); transition: transform .2s ease-out, box-shadow .2s, border-color .2s;
  }
  .sg:hover { transform: translateY(-1px); border-color: color-mix(in srgb, var(--hue) 55%, var(--border)); box-shadow: 0 10px 22px -16px var(--hue); }
  .sg.sel { border-color: color-mix(in srgb, var(--hue) 75%, var(--border)); box-shadow: 0 0 0 1px color-mix(in srgb, var(--hue) 40%, transparent), 0 10px 22px -16px var(--hue); }
  .sg-open { all: unset; display: flex; flex-direction: column; gap: 5px; cursor: pointer; min-width: 0; border-radius: 8px; }
  .sg-open:focus-visible { outline: 2px solid #22D3EE; outline-offset: 3px; }
  .sg-open .more { margin-left: auto; font-size: 10.5px; font-weight: 700; color: var(--hue); opacity: .75; }
  .sg:hover .sg-open .more { opacity: 1; }
  .sg-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .sg-title { font-size: 12.5px; font-weight: 700; color: var(--text-1); line-height: 1.3; flex: 1; min-width: 0; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .when { color: var(--text-3); font-size: 10.5px; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .sg-desc { margin: 0; font-size: 11.5px; color: var(--text-3); white-space: pre-line; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .sg-acts { display: flex; gap: 6px; }
  .sg-acts .btn { flex: 1; }

  /* pace */
  .stats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 14px; flex: none; }
  .stats div { display: flex; flex-direction: column; }
  .stats b { font-size: 17px; font-weight: 800; color: var(--text-1); line-height: 1.2; }
  .stats span { font-size: 10.5px; color: var(--text-3); }
  .vel { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 4px; height: 70px; flex: none; }
  .vc { display: flex; flex-direction: column; align-items: center; gap: 3px; min-width: 0; }
  .vc span { font-size: 9.5px; color: var(--text-3); }
  .vb { flex: 1; width: 100%; display: flex; align-items: flex-end; justify-content: center; gap: 2px; }
  .vb i { width: 40%; max-width: 9px; border-radius: 3px 3px 0 0; }
  .cr { background: #60A5FA; }
  .cp { background: #A3E635; box-shadow: 0 0 8px -2px #A3E635; }
  .legend { display: flex; gap: 12px; font-size: 10.5px; color: var(--text-3); flex: none; }
  .legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
  .ctx { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
  .ctx li { display: grid; grid-template-columns: minmax(0, 90px) minmax(0, 1fr) auto; gap: 8px; align-items: center; font-size: 11.5px; color: var(--text-1); }
  .cl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
  .track { height: 6px; border-radius: 3px; background: color-mix(in srgb, #FFFFFF 7%, transparent); overflow: hidden; }
  .track i { display: block; height: 100%; border-radius: 3px; background: var(--hue); box-shadow: 0 0 8px -2px var(--hue); }

  /* medium width: the pace panel leaves, the list keeps its room */
  @media (max-width: 1280px) {
    .panels { grid-template-columns: minmax(0, 2fr) minmax(260px, 1fr); }
    .p-stats { display: none; }
    .r-main { grid-template-columns: 22px minmax(0, 1fr) 86px auto 30px; }
    .row .st { display: none; }
  }
  /* narrow or short: one panel at a time, picked by the tabs */
  @media (max-width: 900px), (max-height: 560px) {
    .tk { padding: 10px; gap: 8px; }
    .top { flex-wrap: wrap; }
    .nf { order: 3; flex-basis: 100%; max-width: none; flex-wrap: wrap; }
    .vitals { grid-template-columns: none; grid-auto-flow: column; grid-auto-columns: minmax(96px, 1fr); overflow-x: auto; scrollbar-width: none; padding-bottom: 2px; }
    .tk { grid-template-rows: auto auto auto minmax(0, 1fr); }
    .tabs { display: flex; gap: 4px; padding: 3px; border-radius: 10px; background: var(--surface-1); border: 1px solid var(--border); }
    .tabs button { flex: 1; padding: 7px 6px; border-radius: 8px; border: none; background: none; color: var(--text-2); font: 700 12px var(--font-body); cursor: pointer; }
    .tabs button.on { background: color-mix(in srgb, #22D3EE 16%, transparent); color: var(--text-1); box-shadow: inset 0 0 0 1px color-mix(in srgb, #22D3EE 45%, transparent); }
    .tabs b { color: #22D3EE; margin-left: 3px; }
    .panels { grid-template-columns: minmax(0, 1fr); }
    .panels > .card { display: none; }
    .panels[data-view='list'] .p-list, .panels[data-view='suggest'] .p-suggest, .panels[data-view='stats'] .p-stats { display: flex; }
    .tools { width: 100%; flex-wrap: wrap; }
    .search { flex: 1 1 100%; width: auto; }
    .tools select { flex: 1; }
    .r-main { grid-template-columns: 22px minmax(0, 1fr) auto 30px; }
    .r-main > .chip:not(.st), .row .st { display: none; }
    .r-more { padding-left: 10px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .vt, .sg, .btn { transition: none; }
    .vt:hover, .vt.on, .sg:hover, .btn:hover:not(:disabled) { transform: none; }
  }
</style>
