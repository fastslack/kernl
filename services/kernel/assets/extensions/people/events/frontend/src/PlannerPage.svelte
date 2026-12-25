<script lang="ts">
  // /planner — migrated from services/dashboard/src/routes/planner/+page.svelte
  // (Fase 2b). Lives in the events extension: it owns the `calendar` WS
  // channel + `dashboard.calendar` RPC that hydrate the planner store. All
  // mutations preserve the shell's rpcOrCall / WS-only semantics via ctx.rpc.
  import { onMount, onDestroy } from 'svelte';
  import { createI18n, bcp47 } from '$shared/i18n';
  import { dicts } from './i18n/index.js';
  import PageShell from '$shared/components/page/PageShell.svelte';
  import StatTile from '$shared/components/page/StatTile.svelte';
  import Card from '$shared/components/page/Card.svelte';
  import Chip from '$shared/components/page/Chip.svelte';
  import Btn from '$shared/components/page/Btn.svelte';
  import { PALETTE } from '$shared/components/page/palette';
  import Empty from '$shared/components/Empty.svelte';
  import DayModal from '$shared/components/DayModal.svelte';
  import { TL_COLORS } from './constants';
  import type { ExtPageContext } from '$shared/types';

  export let ctx: ExtPageContext;

  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  const uiLocale = i18n.locale;
  onDestroy(i18n.destroy);

  // Short month / weekday names in the active language. The trailing dot some
  // locales add to abbreviations is dropped; `cap` keeps the row labels capitalised.
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  $: monthName = (month: number): string =>
    new Date(Date.UTC(2024, month, 1, 12)).toLocaleDateString(bcp47($uiLocale), { month: 'short', timeZone: 'UTC' }).replace(/\.$/, '');
  // Indexed like Date#getUTCDay(): 0 = Sunday. 2024-09-01 was a Sunday.
  $: weekdayName = (dow: number): string =>
    new Date(Date.UTC(2024, 8, 1 + dow, 12)).toLocaleDateString(bcp47($uiLocale), { weekday: 'short', timeZone: 'UTC' }).replace(/\.$/, '');

  const planner = ctx.getStore('planner') as any;

  const post = (url: string, body: unknown) =>
    ctx.fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // Calendar payload (same shape as the `planner` store). HTTP route always
  // exists; WS is tried first.
  const fetchCalendar = (start: string, days: number) =>
    ctx.rpc('dashboard.calendar', { start, days },
      () => ctx.fetchJson(`/api/dashboard/calendar?start=${encodeURIComponent(start)}&days=${days}`));

  // Tasks (rpcOrCall semantics — WS raced against HTTP).
  const updateTaskStatus = (id: string, status: string) =>
    ctx.rpc('tasks.updateStatus', { id, status }, () => post('/api/tasks/update-status', { id, status }));
  const updateTaskField = (id: string, field: string, value: unknown) =>
    ctx.rpc('tasks.updateField', { id, field, value }, () => post('/api/tasks/update-field', { id, field, value }));
  const createTask = (task: { title: string; due_date?: string }) =>
    ctx.rpc('tasks.create', task, () => post('/api/tasks/create', task));
  const deleteTask = (id: string) =>
    ctx.rpc('tasks.delete', { id }, () => post('/api/tasks/delete', { id }));
  const rescheduleTask = (id: string, dueDate: string) => updateTaskField(id, 'due_date', dueDate);
  const completeTask = (id: string) => updateTaskStatus(id, 'done');
  const renameTask = (id: string, title: string) => updateTaskField(id, 'title', title);

  // Reminders (WS RPC — no legacy HTTP route, except dismiss/snooze).
  const createReminder = (r: { title: string; trigger_at: string; repeat?: string; body?: string }) =>
    ctx.rpc('reminders.create', r);
  const rescheduleReminder = (id: string, triggerAt: string) =>
    ctx.rpc('reminders.reschedule', { id, trigger_at: triggerAt });
  const renameReminder = (id: string, title: string) =>
    ctx.rpc('reminders.update', { id, title });
  const dismissReminder = (id: string) =>
    ctx.rpc('reminders.dismiss', { id }, () => post('/api/reminders/dismiss', { id }));

  // Events (WS RPC).
  const createEvent = (e: { title: string; start_at: string; end_at?: string; type?: string }) =>
    ctx.rpc('events.create', e);
  const rescheduleEvent = (id: string, startAt: string) =>
    ctx.rpc('events.reschedule', { id, start_at: startAt });
  const completeEvent = (id: string) =>
    ctx.rpc('events.update', { id, status: 'completed' });
  const renameEvent = (id: string, title: string) =>
    ctx.rpc('events.update', { id, title });
  const cancelEvent = (id: string) =>
    ctx.rpc('events.update', { id, status: 'cancelled' });

  $: cal = ($planner as any);

  let selectedDay = '';
  let modalOpen = false;
  let busy = false;
  let dragType = '';
  let dragId = '';
  let dragTime: string | null = null;
  let dragOverDay = '';
  const todayStr = new Date().toISOString().split('T')[0];

  // Build a full ISO timestamp for a day + optional HH:MM time (defaults 09:00).
  function isoAt(day: string, time: string | null): string {
    const t = time && /^\d{2}:\d{2}/.test(time) ? time.slice(0, 5) : '09:00';
    return `${day}T${t}:00`;
  }

  // Re-fetch the calendar payload and update the store so the grid + modal
  // reflect the mutation. (WS pushes also reconcile eventually.)
  async function refresh() {
    if (!cal) return;
    try {
      const fresh = await fetchCalendar(cal.start, cal.dayCount);
      if (fresh) planner.set(fresh);
    } catch (e) {
      console.error('[planner] refresh failed', e);
    }
  }

  // Run a mutation with a busy guard, then refresh.
  async function mutate(fn: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    try {
      await fn();
      await refresh();
    } catch (e) {
      console.error('[planner] mutation failed', e);
    } finally {
      busy = false;
    }
  }

  function rescheduleChip(ev: any, day: string) {
    if (ev.type === 'task') return mutate(() => rescheduleTask(ev.id, day));
    if (ev.type === 'reminder') return mutate(() => rescheduleReminder(ev.id, isoAt(day, ev.time)));
    if (ev.type === 'event') return mutate(() => rescheduleEvent(ev.id, isoAt(day, ev.time)));
  }
  function completeChip(ev: any) {
    if (ev.type === 'task') return mutate(() => completeTask(ev.id));
    if (ev.type === 'reminder') return mutate(() => dismissReminder(ev.id));
    if (ev.type === 'event') return mutate(() => completeEvent(ev.id));
  }
  function renameChip(ev: any, title: string) {
    if (ev.type === 'task') return mutate(() => renameTask(ev.id, title));
    if (ev.type === 'reminder') return mutate(() => renameReminder(ev.id, title));
    if (ev.type === 'event') return mutate(() => renameEvent(ev.id, title));
  }
  function deleteChip(ev: any) {
    if (ev.type === 'task') return mutate(() => deleteTask(ev.id));
    if (ev.type === 'reminder') return mutate(() => dismissReminder(ev.id));
    if (ev.type === 'event') return mutate(() => cancelEvent(ev.id));
  }
  function createOnDay(payload: { type: string; title: string; time: string }) {
    const { type, title, time } = payload;
    if (type === 'task') return mutate(() => createTask({ title, due_date: selectedDay }));
    if (type === 'reminder') return mutate(() => createReminder({ title, trigger_at: isoAt(selectedDay, time) }));
    if (type === 'event') return mutate(() => createEvent({ title, start_at: isoAt(selectedDay, time) }));
  }

  // ── Drag-to-reschedule across day cells ──
  function onChipDragStart(ev: any, e: DragEvent) {
    dragType = ev.type; dragId = ev.id; dragTime = ev.time ?? null;
    e.dataTransfer?.setData('text/plain', `${ev.type}:${ev.id}`);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }
  function onCellDrop(day: string) {
    if (!dragId || !dragType) return;
    rescheduleChip({ id: dragId, type: dragType, time: dragTime }, day);
    dragType = ''; dragId = ''; dragTime = null; dragOverDay = '';
  }
  const DRAGGABLE = new Set(['task', 'reminder', 'event']);

  // ── Declutter ──
  // The planner shows only the user's own items (tasks + real reminders/events),
  // never the ~10 module feeds (subscriptions, health, meals, research, goals,
  // vehicles, documents…) or the automation/system processes that flood it.
  const PERSONAL = new Set(['task', 'reminder', 'event']);
  let importantOnly = false;
  let expanded = false; // density toggle: compact icon-chips vs. titled rows

  function isImportant(ev: any): boolean {
    return ev.type === 'task' && (ev.extra === 'high' || ev.extra === 'urgent');
  }
  // `important` is passed explicitly so Svelte tracks it as a reactive dep.
  function visibleEvents(list: any[], important: boolean): any[] {
    const base = (list ?? []).filter((ev) => PERSONAL.has(ev.type));
    return important ? base.filter(isImportant) : base;
  }

  // ── Presentation helpers (icons + per-type grouping) ──────────────────
  // Inline stroke icons keyed by item type — tinted via `color: currentColor`.
  const ICON: Record<string, string> = {
    task: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 11.5l2.6 2.6L19 6.2"/><path d="M20 12.2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9.2"/></svg>',
    reminder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9"/><path d="M10.2 19a2 2 0 0 0 3.6 0"/></svg>',
    event: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3M16 3v3M4 9h16"/><rect x="4" y="5.5" width="16" height="15" rx="2.4"/></svg>',
  };
  // Type labels are translated at render: `type.<t>` (singular), `legend.<t>`, `tile.<t>`.
  const GROUP_ORDER = ['event', 'reminder', 'task'];

  // Collapse a day's items into one chip per type with a count + importance flag.
  function groupByType(events: any[]): any[] {
    const m = new Map<string, any>();
    for (const ev of events) {
      if (!PERSONAL.has(ev.type)) continue;
      const g = m.get(ev.type) ?? { type: ev.type, count: 0, important: false, color: ev.color ?? TL_COLORS[ev.type] };
      g.count++;
      if (isImportant(ev)) g.important = true;
      m.set(ev.type, g);
    }
    return GROUP_ORDER.filter((t) => m.has(t)).map((t) => m.get(t));
  }

  // Rich multi-line native tooltip for a cell (icon glyph + time + title).
  function dayTooltip(events: any[]): string {
    const glyph: Record<string, string> = { task: '☑', reminder: '⏰', event: '◆' };
    return events
      .map((ev) => {
        const t = ev.time ? ` ${String(ev.time).slice(0, 5)}` : '';
        return `${glyph[ev.type] ?? '•'}${t}  ${ev.title}`;
      })
      .join('\n');
  }

  // Build calendar grid
  $: gridData = cal ? buildGrid(cal) : null;

  function buildGrid(c: any) {
    if (!c.start || !c.dayCount) return null;
    const firstDate = new Date(c.start + 'T12:00:00Z');
    const endD = new Date(firstDate);
    endD.setUTCDate(endD.getUTCDate() + c.dayCount);
    const endDateStr = endD.toISOString().split('T')[0];
    const gridStart = new Date(firstDate);
    const fDow = gridStart.getUTCDay();
    gridStart.setUTCDate(gridStart.getUTCDate() - (fDow === 0 ? 6 : fDow - 1));
    const lastDate = new Date(firstDate);
    lastDate.setUTCDate(lastDate.getUTCDate() + c.dayCount - 1);
    const gridEnd = new Date(lastDate);
    const lDow = gridEnd.getUTCDay();
    gridEnd.setUTCDate(gridEnd.getUTCDate() + (lDow === 0 ? 0 : 7 - lDow));

    const dates = [];
    const gd = new Date(gridStart);
    while (gd <= gridEnd) {
      const gs = gd.toISOString().split('T')[0];
      dates.push({
        date: gs,
        dow: gd.getUTCDay(),
        day: gd.getUTCDate(),
        month: gd.getUTCMonth(),
        year: gd.getUTCFullYear(),
        outside: gs < c.start || gs >= endDateStr
      });
      gd.setUTCDate(gd.getUTCDate() + 1);
    }
    // Month header spans: one per run of weeks starting in the same month. A month
    // that holds a single week has no room for its year beside the next one's.
    const totalWeeks = dates.length / 7;
    const spans: { key: number; month: number; year: number; weeks: number }[] = [];
    for (let w = 0; w < totalWeeks; w++) {
      const md = dates[w * 7];
      const key = md.year * 100 + md.month;
      const last = spans[spans.length - 1];
      if (last && last.key === key) last.weeks++;
      else spans.push({ key, month: md.month, year: md.year, weeks: 1 });
    }
    // The label is built at render so it follows the active language.
    const months = spans.map((s) => ({ month: s.month, year: s.year, weeks: s.weeks }));
    return { dates, totalWeeks, months, startStr: c.start, endDateStr };
  }

  // ── Summary strip: counts over the visible range + next upcoming item ──
  $: summary = (cal && gridData) ? buildSummary(cal, gridData.dates) : null;

  function buildSummary(c: any, dates: any[]) {
    const counts: Record<string, number> = { task: 0, reminder: 0, event: 0 };
    let next: { ev: any; date: string } | null = null;
    for (const dd of dates) {
      if (dd.outside) continue;
      const items = (c.days?.[dd.date] ?? []).filter((ev: any) => PERSONAL.has(ev.type));
      for (const ev of items) counts[ev.type] = (counts[ev.type] ?? 0) + 1;
      if (!next && dd.date >= todayStr && items.length) {
        next = { ev: items.find((ev: any) => ev.type === 'event') ?? items[0], date: dd.date };
      }
    }
    // Days until the next item; worded in the header line, where the language is tracked.
    let nextDays = 0;
    if (next) {
      nextDays = Math.round(
        (new Date(next.date + 'T00:00:00Z').getTime() - new Date(todayStr + 'T00:00:00Z').getTime()) / 86400000
      );
    }
    return { counts, next, nextDays };
  }

  // Locate today's column so we can highlight the active week + scroll to it.
  $: todayIndex = gridData ? gridData.dates.findIndex((d: any) => d.date === todayStr) : -1;
  $: weekOfToday = todayIndex >= 0 ? Math.floor(todayIndex / 7) : -1;

  // Action: center the horizontal timeline on today when the board mounts.
  function centerToday(node: HTMLElement) {
    setTimeout(() => {
      const el = node.querySelector('.pl-cell.today') as HTMLElement | null;
      el?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' });
    }, 60);
    return {};
  }

  // The item a list row was opened for: picked in the sheet, and added to the day when the calendar does not carry it
  // there (an overdue task from before the loaded range, an item the «important only» filter hides).
  let focusEv: any = null;
  $: selectedEvents = withFocus(visibleEvents(cal?.days?.[selectedDay] ?? [], importantOnly), focusEv);
  function withFocus(list: any[], f: any): any[] {
    if (!f || list.some((e) => e.id === f.id)) return list;
    return [{ time: null, extra: null, color: TL_COLORS[f.type] ?? null, ...f }, ...list];
  }

  // ── The lists under the calendar ──────────────────────────────────────
  // «Hoy y vencido» is the agenda brain's plan (what to do today, overdue first); «Próximos 7 días» and
  // «Importantes» come from the same calendar payload as the grid. A row opens its day, where it is acted on.
  let plan: any = null;
  let planLoading = true;
  onMount(async () => {
    // The calendar store is filled by the live `calendar` channel, which can take a while to push after the page
    // opens: ask for it now when it is still empty (the kernel answers in well under a second).
    if (!$planner) {
      ctx.rpc('dashboard.calendar', {}, () => ctx.fetchJson('/api/dashboard/calendar'))
        .then((fresh: any) => { if (fresh && !$planner) planner.set(fresh); })
        .catch(() => { /* the live channel still fills it */ });
    }
    // Without the live socket (still connecting when the page opens) the same action answers over HTTP.
    try { plan = await ctx.rpc('agendaBrain.today', {}, () => post('/api/rpc/agendaBrain.today', {})); } catch { plan = null; }
    planLoading = false;
  });

  function dayOffset(n: number): string {
    const d = new Date(todayStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().split('T')[0];
  }
  // Reactive so the rows re-render when the language changes.
  $: dayLabel = (date: string): string => {
    if (date === todayStr) return $t('day.today');
    if (date === dayOffset(1)) return $t('day.tomorrow');
    const d = new Date(date + 'T12:00:00Z');
    const dm = d.toLocaleDateString(bcp47($uiLocale), { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
    return `${weekdayName(d.getUTCDay())} ${dm}`;
  };
  /** The plan's reasons come in English from the agenda brain. */
  $: why = (s: string): string =>
    String(s ?? '').replace(
      /(\d+)d overdue|due today|due tomorrow|due in (\d+)d|high priority|not urgent|urgent/g,
      (m: string, overdue?: string, dueIn?: string) => {
        if (overdue !== undefined) return $t('why.overdue', { n: overdue });
        if (dueIn !== undefined) return $t('why.due.in', { n: dueIn });
        if (m === 'due today') return $t('why.due.today');
        if (m === 'due tomorrow') return $t('why.due.tomorrow');
        if (m === 'high priority') return $t('why.high');
        if (m === 'not urgent') return $t('why.not.urgent');
        return $t('why.urgent');
      },
    );

  $: upcoming = cal ? buildUpcoming(cal.days, importantOnly) : [];
  function buildUpcoming(days: any, important: boolean) {
    const out: Array<{ date: string; ev: any }> = [];
    for (let i = 0; i < 7; i++) {
      const date = dayOffset(i);
      for (const ev of visibleEvents(days?.[date] ?? [], important)) out.push({ date, ev });
    }
    return out;
  }
  $: importantList = cal ? buildImportant(cal.days) : [];
  function buildImportant(days: any) {
    const out: Array<{ date: string; ev: any }> = [];
    for (const [date, list] of Object.entries(days ?? {})) {
      for (const ev of (list as any[]) ?? []) if (isImportant(ev)) out.push({ date, ev });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  // The day sheet explains each item from its full record. Tasks have no single-read call, so the list is read once
  // per opening and kept; reminders and events have their own detail reads.
  let taskIndex: Promise<Map<string, any>> | null = null;
  async function loadDetail(ev: any): Promise<Record<string, any> | null> {
    if (ev.type === 'task') {
      taskIndex ??= ctx.rpc('tasks.list', {}, () => ctx.fetchJson('/api/tasks/all'))
        .then((r: any) => new Map((r?.tasks ?? []).map((x: any) => [x.id, x])))
        .catch(() => { taskIndex = null; return new Map(); });
      return (await taskIndex).get(ev.id) ?? null;
    }
    if (ev.type === 'reminder') return (await ctx.fetchJson(`/api/reminders/detail?id=${encodeURIComponent(ev.id)}`))?.reminder ?? null;
    if (ev.type === 'event') {
      const r: any = await ctx.rpc('events.detail', { id: ev.id });
      return r?.event ? { ...r.event, summary: r.event.summary ?? r.summary } : null;
    }
    return null;
  }

  function openDayModal(date: string, ev: any = null) {
    // Open for any in-range day so items can be added even to empty days. With `ev`, that item opens picked.
    taskIndex = null;
    focusEv = ev?.id ? { id: ev.id, type: ev.type ?? 'task', title: ev.title, time: ev.time ?? null, color: ev.color ?? undefined, extra: ev.extra ?? null } : null;
    selectedDay = date;
    modalOpen = true;
  }

  // ── Header band: one-line summary + KPI tiles, all from data already loaded ──
  $: rangeTotal = summary ? GROUP_ORDER.reduce((s, ty) => s + (summary?.counts[ty] ?? 0), 0) : 0;
  $: subLine = !cal
    ? $t('sub.loading')
    : [
        $t('sub.total', { n: rangeTotal }),
        plan?.counts ? $t('sub.today', { n: plan.counts.dueToday }) : '',
        summary?.next
          ? $t(summary.nextDays <= 0 ? 'sub.next.today' : summary.nextDays === 1 ? 'sub.next.tomorrow' : 'sub.next.days',
              { title: summary.next.ev.title, n: summary.nextDays })
          : '',
      ].filter(Boolean).join(' · ');
  // Compact board fits one screen; the titled board is taller, so the page flows.
  $: bodyRows = !cal || !gridData ? 'auto minmax(0, 1fr)' : expanded ? 'auto 360px' : 'auto minmax(0, 1fr)';
</script>

<PageShell title={$t('header.title')} sub={subLine} cols="repeat(3, minmax(0, 1fr))" rows={bodyRows} flow={expanded}>
  <svelte:fragment slot="tiles">
    {#each GROUP_ORDER as ty}
      <StatTile color={TL_COLORS[ty]} value={summary ? summary.counts[ty] ?? 0 : '—'} label={$t('tile.' + ty)} title={$t('type.' + ty)} />
    {/each}
    <StatTile color={PALETTE.rose} value={plan?.counts ? plan.counts.overdue : '—'} label={$t('tile.overdue')} />
    <StatTile color={PALETTE.cyan} value={cal ? upcoming.length : '—'} label={$t('tile.week')} title={$t('tile.week.title')} />
    <StatTile clickable on={importantOnly} color={PALETTE.gold} value={cal ? importantList.length : '—'} label={$t('tile.important')}
      title={$t('tile.important.title')} on:click={() => (importantOnly = !importantOnly)} />
  </svelte:fragment>
  <svelte:fragment slot="actions">
    <Btn title={$t('action.density.title')} on:click={() => (expanded = !expanded)}>{expanded ? $t('action.expanded') : $t('action.compact')}</Btn>
    <Btn variant="primary" disabled={!cal} on:click={() => openDayModal(todayStr)}>{$t('action.today')}</Btn>
  </svelte:fragment>

  {#if !cal}
    <Card title={$t('calendar.title')} scroll={false} style="grid-column: 1 / -1">
      <div class="pl-loading" role="status" aria-live="polite">
        <span class="pl-spin" aria-hidden="true"></span><span>{$t('sub.loading')}</span>
      </div>
      <div class="pl-skel-board" aria-hidden="true">
        {#each Array(7) as _, r}
          <div class="pl-skel-row">{#each Array(26) as _, c}<span class="pl-skel-cell" style="--i:{(r + c) % 12}"></span>{/each}</div>
        {/each}
      </div>
    </Card>
    {#each Array(3) as _}
      <Card>
        <div aria-hidden="true">{#each Array(6) as _, i}<span class="pl-skel-line" style="--i:{i}; width:{90 - (i % 3) * 18}%"></span>{/each}</div>
      </Card>
    {/each}
  {:else if !gridData}
    <Card scroll={false} style="grid-column: 1 / -1"><Empty message={$t('calendar.unavailable')} /></Card>
  {:else}
    <!-- Calendar board: the legend and the importance filter sit in the card heading -->
    <Card title={$t('calendar.title')} scroll={false} style="grid-column: 1 / -1; max-height: none">
      <svelte:fragment slot="head">
        <div class="pl-legend">
          {#each GROUP_ORDER as ty}
            <span class="pl-legend-item" title={$t('type.' + ty)}><span class="pl-ic" style="color:{TL_COLORS[ty]}">{@html ICON[ty]}</span>{$t('legend.' + ty)}</span>
          {/each}
          <span class="pl-legend-item"><span class="pl-star">★</span> {$t('legend.important')}</span>
        </div>
        <Chip small label="{importantOnly ? '★' : '☆'} {$t('filter.important')}" color={PALETTE.gold} on={importantOnly} on:click={() => (importantOnly = !importantOnly)} />
      </svelte:fragment>
      <div class="pl-board {expanded ? 'expanded' : ''}">
        <div class="pl-layout">
          <!-- Row labels Mon-Sun -->
          <div class="pl-rowlabels">
            <div class="pl-monthbar"></div>
            {#each [1, 2, 3, 4, 5, 6, 0] as dow, i}
              <div class="pl-rowlbl {i >= 5 ? 'weekend' : ''}">{cap(weekdayName(dow))}</div>
            {/each}
          </div>
          <!-- Scrollable grid -->
          <div class="pl-scroll" use:centerToday>
            <!-- Month headers -->
            <div class="pl-monthrow">
              {#each gridData.months as m}
                <div class="pl-monthlbl" style="width:calc(var(--cw) * {m.weeks})">{m.weeks > 1 ? `${monthName(m.month)} ${m.year}` : monthName(m.month)}</div>
              {/each}
            </div>
            <!-- Day grid -->
            <div class="pl-grid">
              {#each gridData.dates as dd, i}
                {@const events = visibleEvents(cal.days?.[dd.date] ?? [], importantOnly)}
                {@const groups = groupByType(events)}
                {@const isToday = dd.date === todayStr}
                {@const cls = ['pl-cell', dd.outside ? 'outside' : '', isToday ? 'today' : '', events.length ? 'has' : '', (dd.dow === 0 || dd.dow === 6) ? 'weekend' : '', dragOverDay === dd.date ? 'dragover' : '', (weekOfToday >= 0 && Math.floor(i / 7) === weekOfToday) ? 'thisweek' : ''].filter(Boolean).join(' ')}
                <div
                  class={cls}
                  style="--d:{Math.floor(i / 7) * 4}ms"
                  title={events.length ? dayTooltip(events) : ''}
                  on:click={() => !dd.outside && openDayModal(dd.date)}
                  role="button"
                  tabindex={dd.outside ? -1 : 0}
                  on:keypress={e => e.key === 'Enter' && !dd.outside && openDayModal(dd.date)}
                  on:dragover={e => { if (!dd.outside) { e.preventDefault(); dragOverDay = dd.date; } }}
                  on:dragleave={() => { if (dragOverDay === dd.date) dragOverDay = ''; }}
                  on:drop={e => { if (!dd.outside) { e.preventDefault(); onCellDrop(dd.date); } }}
                >
                  <div class="pl-cell-card">
                    <div class="pl-cell-top">
                      <span class="pl-num">{dd.day}</span>
                      {#if isToday}<span class="pl-today-tag">{$t('cell.today')}</span>{/if}
                    </div>
                    {#if events.length}
                      {#if expanded}
                        <div class="pl-rows">
                          {#each events.slice(0, 3) as ev}
                            <div
                              class="pl-row {isImportant(ev) ? 'imp' : ''}"
                              style="--c:{ev.color ?? TL_COLORS[ev.type]}"
                              draggable={DRAGGABLE.has(ev.type)}
                              on:dragstart={e => onChipDragStart(ev, e)}
                            >
                              <span class="pl-row-ic">{@html ICON[ev.type]}</span>
                              {#if ev.time}<span class="pl-row-tm">{String(ev.time).slice(0, 5)}</span>{/if}
                              <span class="pl-row-title">{ev.title}</span>
                            </div>
                          {/each}
                          {#if events.length > 3}<div class="pl-row-more">{$t('cell.more', { n: events.length - 3 })}</div>{/if}
                        </div>
                      {:else}
                        <div class="pl-chips">
                          {#each groups as g}
                            <span
                              class="pl-chip {g.important ? 'imp' : ''}"
                              style="color:{g.color}"
                              draggable={DRAGGABLE.has(g.type)}
                              on:dragstart={e => onChipDragStart({ id: (events.find(e2 => e2.type === g.type) ?? {}).id, type: g.type, time: (events.find(e2 => e2.type === g.type) ?? {}).time }, e)}
                            >
                              <span class="pl-chip-ic">{@html ICON[g.type]}</span>
                              {#if g.count > 1}<span class="pl-chip-n">{g.count}</span>{/if}
                            </span>
                          {/each}
                        </div>
                      {/if}
                    {/if}
                    {#if !groups.length && !dd.outside}
                      <span class="pl-add" aria-hidden="true">+</span>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          </div>
        </div>
      </div>
    </Card>

    <Card title={$t('today.title')} count={plan?.counts ? $t('today.count', { overdue: plan.counts.overdue, today: plan.counts.dueToday }) : ''}>
      <ul class="pl-ul">
        {#if planLoading}
          {#each Array(5) as _, i}<li class="pl-skel-li" aria-hidden="true"><span class="pl-skel-line" style="--i:{i}; width:{88 - (i % 3) * 16}%"></span></li>{/each}
        {/if}
        {#each plan?.items ?? [] as it}
          <li><button on:click={() => openDayModal(it.daysUntilDue == null ? todayStr : dayOffset(it.daysUntilDue), it)}>
            <span class="pl-li-ic" style="color:{TL_COLORS[it.type ?? 'task']}">{@html ICON[it.type ?? 'task']}</span>
            <span class="pl-li-txt"><span class="pl-li-t">{it.title}</span><small class:late={(it.daysUntilDue ?? 0) < 0}>{why(it.why)}</small></span>
          </button></li>
        {:else}
          {#if !planLoading}<li class="pl-empty">{$t('today.empty')}</li>{/if}
        {/each}
      </ul>
    </Card>
    <Card title={$t('week.title')} count={upcoming.length}>
      <ul class="pl-ul">
        {#each upcoming as u}
          <li><button on:click={() => openDayModal(u.date, u.ev)}>
            <span class="pl-li-day">{dayLabel(u.date)}</span>
            <span class="pl-li-ic" style="color:{u.ev.color ?? TL_COLORS[u.ev.type]}">{@html ICON[u.ev.type]}</span>
            <span class="pl-li-txt"><span class="pl-li-t">{u.ev.title}</span>{#if u.ev.time && !String(u.ev.time).startsWith('00:00')}<small>{String(u.ev.time).slice(0, 5)}</small>{/if}</span>
          </button></li>
        {:else}
          <li class="pl-empty">{$t('week.empty')}</li>
        {/each}
      </ul>
    </Card>
    <Card title={$t('important.title')} count={importantList.length}>
      <ul class="pl-ul">
        {#each importantList as u}
          <li><button on:click={() => openDayModal(u.date, u.ev)}>
            <span class="pl-li-day" class:late={u.date < todayStr}>{dayLabel(u.date)}</span>
            <span class="pl-star">★</span>
            <span class="pl-li-txt"><span class="pl-li-t">{u.ev.title}</span></span>
          </button></li>
        {:else}
          <li class="pl-empty">{$t('important.empty')}</li>
        {/each}
      </ul>
    </Card>
  {/if}
</PageShell>

<DayModal
  open={modalOpen}
  date={selectedDay}
  events={selectedEvents}
  {busy}
  locale={$uiLocale}
  focusId={focusEv?.id ?? ''}
  onClose={() => { modalOpen = false; focusEv = null; }}
  onCreate={createOnDay}
  onComplete={completeChip}
  onReschedule={rescheduleChip}
  onRename={renameChip}
  onDelete={deleteChip}
  {loadDetail}
/>

<style>
  /* ── Calendar card heading: legend ───────────────────────────── */
  .pl-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-left: 6px; min-width: 0; font-size: 11px; color: var(--text-3); }
  .pl-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
  .pl-ic { width: 14px; height: 14px; display: inline-flex; }
  .pl-ic :global(svg) { width: 100%; height: 100%; }
  .pl-star { color: var(--gold); font-size: 13px; line-height: 1; }

  /* ── The lists under the calendar (they scroll inside their cards) ── */
  .pl-ul { list-style: none; margin: 0; padding: 0; }
  .pl-ul li button { width: 100%; display: flex; align-items: flex-start; gap: 8px; padding: 6px 6px; border: 0; border-radius: 8px; background: none; color: var(--text-1); font: inherit; text-align: left; cursor: pointer; }
  .pl-ul li button:hover { background: var(--surface-2); }
  .pl-li-ic { width: 14px; height: 14px; flex: none; display: inline-flex; margin-top: 2px; }
  .pl-li-ic :global(svg) { width: 100%; height: 100%; }
  .pl-li-day { flex: none; width: 70px; white-space: nowrap; font: 600 11px var(--font-mono); color: var(--text-2); margin-top: 2px; }
  .pl-li-day.late, .pl-li-txt small.late { color: #fb7185; }
  .pl-li-txt { display: flex; flex-direction: column; min-width: 0; }
  .pl-li-t { font-size: 13px; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .pl-li-txt small { font-size: 11px; color: var(--text-3); }
  .pl-empty { padding: 10px 6px; font-size: 12.5px; color: var(--text-3); }

  /* ── Loader: a spinner line plus a shimmering outline of the calendar and the lists ── */
  .pl-loading { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--text-2); }
  .pl-spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--gold) 25%, transparent); border-top-color: var(--gold); animation: plSpin .8s linear infinite; }
  @keyframes plSpin { to { transform: rotate(360deg); } }
  .pl-skel-board { padding: 22px 0 4px 40px; display: flex; flex-direction: column; gap: 4px; overflow: hidden; }
  .pl-skel-row { display: flex; gap: 4px; }
  .pl-skel-cell { flex: none; width: 46px; height: 34px; border-radius: 8px; }
  .pl-skel-cell, .pl-skel-line {
    background: linear-gradient(90deg, var(--surface-2) 0%, color-mix(in srgb, var(--gold) 10%, var(--surface-3)) 50%, var(--surface-2) 100%);
    background-size: 300% 100%;
    animation: plShimmer 1.4s ease-in-out infinite;
    animation-delay: calc(var(--i, 0) * 60ms);
  }
  .pl-skel-line { display: block; height: 12px; border-radius: 6px; margin: 10px 6px; }
  .pl-skel-li { list-style: none; }
  @keyframes plShimmer { 0% { background-position: 100% 0; } 100% { background-position: -100% 0; } }
  @media (prefers-reduced-motion: reduce) {
    .pl-spin, .pl-skel-cell, .pl-skel-line { animation: none; }
  }

  /* ── Board container ─────────────────────────────────────────── */
  .pl-board {
    --cw: 50px;
    --ch: 38px;
    /* The Card draws the frame; the board only keeps its cell sizes. */
    position: relative;
    min-width: 0;
    overflow: hidden;
    animation: plRise .4s ease both;
  }
  @keyframes plRise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }

  .pl-layout { display: flex; gap: 0; }

  /* ── Sticky day-of-week rail ─────────────────────────────────── */
  .pl-rowlabels { display: flex; flex-direction: column; flex-shrink: 0; width: 40px; }
  .pl-monthbar { height: 22px; }
  .pl-rowlbl {
    height: var(--ch);
    transition: height .22s ease;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding-right: 8px;
    font-size: 10px;
    letter-spacing: .04em;
    text-transform: uppercase;
    color: var(--text-3);
    font-family: var(--font-mono);
  }
  .pl-rowlbl.weekend { color: var(--gold); opacity: .5; }

  .pl-scroll { flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: thin; scrollbar-color: var(--border-h) transparent; }
  .pl-scroll::-webkit-scrollbar { height: 8px; }
  .pl-scroll::-webkit-scrollbar-thumb { background: var(--border-h); border-radius: 999px; }
  .pl-scroll::-webkit-scrollbar-track { background: transparent; }

  /* ── Month headers ───────────────────────────────────────────── */
  .pl-monthrow { display: flex; height: 22px; }
  .pl-monthlbl {
    display: flex;
    align-items: center;
    padding: 0 10px;
    font-family: var(--font-display);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: .08em;
    text-transform: uppercase;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    box-sizing: border-box;
    border-left: 1px solid var(--border);
  }
  .pl-monthlbl:first-child { border-left: none; }

  /* ── Day grid (timeline, weeks flow horizontally) ────────────── */
  .pl-grid { display: grid; grid-template-rows: repeat(7, var(--ch)); grid-auto-flow: column; }

  .pl-cell {
    width: var(--cw);
    height: var(--ch);
    padding: 3px;
    outline: none;
    transition: width .22s ease, height .22s ease;
    animation: plCell .18s ease-out both;
    animation-delay: var(--d);
  }
  @keyframes plCell { from { opacity: 0; transform: scale(.9); } to { opacity: 1; transform: none; } }

  .pl-cell-card {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--surface-1);
    padding: 4px 5px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    transition: transform .14s ease, box-shadow .14s ease, background .14s ease, border-color .14s ease;
  }
  .pl-cell.has { cursor: pointer; }
  .pl-cell.has .pl-cell-card { background: var(--surface-2); }
  .pl-cell.has:hover .pl-cell-card {
    transform: translateY(-3px);
    border-color: var(--border-h);
    background: var(--surface-3);
    box-shadow: 0 10px 22px -12px rgba(0, 0, 0, .7);
  }
  .pl-cell:focus-visible .pl-cell-card { border-color: var(--gold); }

  .pl-cell.weekend .pl-cell-card { background: rgba(212, 168, 75, .035); }
  .pl-cell.weekend.has .pl-cell-card { background: var(--surface-2); }

  .pl-cell.outside { pointer-events: none; }
  .pl-cell.outside .pl-cell-card { opacity: .28; background: transparent; border-color: transparent; }

  /* Today: gold ring + glow + accented number */
  .pl-cell.today .pl-cell-card {
    border-color: var(--gold);
    box-shadow: 0 0 0 1px var(--gold) inset, 0 0 16px -4px rgba(212, 168, 75, .5);
    background: rgba(212, 168, 75, .08);
  }

  .pl-cell.dragover .pl-cell-card {
    border-color: var(--blue);
    border-style: dashed;
    background: rgba(91, 155, 247, .12);
  }

  .pl-cell-top { display: flex; align-items: center; justify-content: space-between; gap: 2px; }
  .pl-num {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    color: var(--text-3);
    line-height: 1;
  }
  .pl-cell.has .pl-num { color: var(--text-2); }
  .pl-cell.today .pl-num { color: var(--gold); }
  .pl-today-tag {
    font-family: var(--font-mono);
    font-size: 7px;
    font-weight: 700;
    letter-spacing: .06em;
    color: var(--gold);
    background: rgba(212, 168, 75, .14);
    border-radius: 3px;
    padding: 1px 3px;
    line-height: 1;
  }

  /* ── Per-type icon chips ─────────────────────────────────────── */
  .pl-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; margin-top: auto; }
  .pl-chip {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    border-radius: 5px;
    padding: 1px;
    cursor: grab;
  }
  .pl-chip:active { cursor: grabbing; }
  .pl-chip-ic { width: 12px; height: 12px; display: inline-flex; }
  .pl-chip-ic :global(svg) { width: 100%; height: 100%; filter: drop-shadow(0 1px 1px rgba(0, 0, 0, .35)); }
  .pl-chip-n {
    font-family: var(--font-mono);
    font-size: 8px;
    font-weight: 700;
    color: var(--text-2);
    line-height: 1;
  }
  /* Important tasks: bright halo ring around the chip */
  .pl-chip.imp {
    background: rgba(255, 255, 255, .06);
    box-shadow: 0 0 0 1.5px rgba(255, 255, 255, .85), 0 0 7px 0 rgba(255, 255, 255, .35);
  }
  .pl-chip.imp .pl-chip-n { color: var(--text-1); }


  /* ── Active week column tint ─────────────────────────────────── */
  .pl-cell.thisweek .pl-cell-card { box-shadow: inset 0 0 0 1px rgba(212, 168, 75, .07); }
  .pl-cell.thisweek.has .pl-cell-card { border-color: var(--border-h); }

  /* ── Empty-day add affordance ────────────────────────────────── */
  .pl-add {
    margin: auto;
    font-family: var(--font-mono);
    font-size: 16px;
    font-weight: 400;
    color: var(--text-3);
    opacity: 0;
    transform: scale(.7);
    transition: opacity .14s ease, transform .14s ease, color .14s ease;
    pointer-events: none;
  }
  .pl-cell:not(.has):not(.outside):hover .pl-add,
  .pl-cell:not(.has):not(.outside):focus-visible .pl-add {
    opacity: 1;
    transform: scale(1);
    color: var(--gold);
  }
  .pl-cell:not(.has):not(.outside):hover .pl-cell-card {
    border-color: var(--border-h);
    background: var(--surface-2);
  }

  /* ── Expanded (titled) mode ──────────────────────────────────── */
  .pl-board.expanded { --cw: 158px; --ch: 98px; }
  .pl-board.expanded .pl-num { font-size: 12px; }
  .pl-board.expanded .pl-cell-card { padding: 5px 6px; }

  .pl-rows { display: flex; flex-direction: column; gap: 2px; margin-top: 3px; overflow: hidden; }
  .pl-row {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 5px;
    border-radius: 5px;
    background: var(--surface-1);
    border-left: 2px solid var(--c);
    cursor: grab;
    transition: background .12s ease, transform .12s ease;
  }
  .pl-row:hover { background: var(--surface-3); transform: translateX(1px); }
  .pl-row:active { cursor: grabbing; }
  .pl-row-ic { width: 11px; height: 11px; display: inline-flex; color: var(--c); flex-shrink: 0; }
  .pl-row-ic :global(svg) { width: 100%; height: 100%; }
  .pl-row-tm {
    font-family: var(--font-mono);
    font-size: 8px;
    font-weight: 600;
    color: var(--text-3);
    flex-shrink: 0;
  }
  .pl-row-title {
    font-size: 10px;
    color: var(--text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pl-row.imp { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .14); }
  .pl-row.imp .pl-row-title { font-weight: 600; }
  .pl-row-more { font-size: 9px; color: var(--text-3); padding: 1px 5px; }

  /* ── Today pulse (subtle, reduced-motion aware) ──────────────── */
  @keyframes todayPulse {
    0%, 100% { box-shadow: 0 0 0 1px var(--gold) inset, 0 0 14px -5px rgba(212, 168, 75, .45); }
    50%      { box-shadow: 0 0 0 1px var(--gold) inset, 0 0 20px -2px rgba(212, 168, 75, .7); }
  }
  .pl-cell.today .pl-cell-card { animation: todayPulse 3s ease-in-out infinite; }
  @media (prefers-reduced-motion: reduce) {
    .pl-cell.today .pl-cell-card { animation: none; }
    .pl-cell { animation: none; }
    .pl-board { animation: none; }
  }
</style>
