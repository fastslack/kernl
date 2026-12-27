<script lang="ts">
  // The day sheet, shared by the agenda (events planner page) and the dashboard's System → Automations panel.
  // A list of what falls on the day on the left; the item picked, explained in full, on the right: what it is
  // and what it asks of you in one sentence, its state, every fact in words with what it means (a priority with
  // when to do it, a date with how far it is), its text rendered, and its actions by name. The full record comes
  // from `loadDetail` when the page passes one; without it the sheet says what the calendar entry carries.
  // Relative imports only, so it resolves the same under the extension builder and the dashboard's $shared alias.
  import { TL_COLORS } from '../timeline';
  import { bcp47 } from '../i18n';
  import { richText } from '../richtext';
  import { buildDetail, type Detail } from '../day-detail';
  import { dayModalDict } from './day-modal-i18n';
  import Empty from './Empty.svelte';

  export let open = false;
  export let date = '';
  export let events: any[] = [];
  export let onClose: () => void = () => {};
  // Management callbacks (no-ops by default → read-only fallback).
  export let onCreate: (payload: { type: string; title: string; time: string }) => void = () => {};
  export let onComplete: (ev: any) => void = () => {};
  export let onReschedule: (ev: any, targetDate: string) => void = () => {};
  export let onRename: (ev: any, title: string) => void = () => {};
  export let onDelete: (ev: any) => void = () => {};
  /** The item's full record (a task, a reminder, an event), or null when there is none to read. */
  export let loadDetail: ((ev: any) => Promise<Record<string, any> | null>) | null = null;
  /** The item to open picked (a row of «Hoy y vencido», «Próximos 7 días»…), else the first of the day. */
  export let focusId = '';
  export let busy = false;
  /** Active UI locale ("en", "es", "nl"…): picks the copy and the date format. Pass it reactively. */
  export let locale = '';

  $: dict = dayModalDict(locale);
  $: tr = (key: string, vars: Record<string, string | number> = {}): string =>
    (dict[key] ?? key).replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? ''));
  $: typeLabel = (type: string): string => dict['type.' + type] ?? type;
  $: weekday = date ? new Date(date + 'T12:00:00').toLocaleDateString(bcp47(locale), { weekday: 'long' }) : '';
  $: dayLabel = date ? new Date(date + 'T12:00:00').toLocaleDateString(bcp47(locale), { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  $: fmt = (t: number, withTime: boolean) => new Date(t).toLocaleString(bcp47(locale), withTime
    ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
    : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

  const todayStr = new Date().toISOString().split('T')[0];
  const MANAGEABLE = new Set(['task', 'reminder', 'event']);
  $: isToday = date === todayStr;
  const colorOf = (ev: any) => ev.color ?? TL_COLORS[ev.type] ?? 'var(--text-3)';

  // ── the item picked, and its record ──
  let pickedId = '';
  let focused = '';
  $: if (open && focusId && focusId !== focused) { const f = events.find((e) => e.id === focusId); if (f) { focused = focusId; void pick(f); } }
  $: if (open && events.length && !events.some((e) => e.id === pickedId)) pick(events[0]);
  $: if (!open) { pickedId = ''; records = {}; focused = ''; }
  $: picked = events.find((e) => e.id === pickedId) ?? null;
  let records: Record<string, Record<string, any> | null | undefined> = {};
  let loadingId = '';
  async function pick(ev: any) {
    pickedId = ev.id; renamingId = ''; reschedulingId = ''; confirmDelete = '';
    if (!loadDetail || !MANAGEABLE.has(ev.type) || records[ev.id] !== undefined) return;
    loadingId = ev.id;
    try { records = { ...records, [ev.id]: await loadDetail(ev) }; }
    catch { records = { ...records, [ev.id]: null }; }
    finally { if (loadingId === ev.id) loadingId = ''; }
  }
  // A record changed by an action is read again the next time it is picked.
  function stale(ev: any) { const { [ev.id]: _, ...rest } = records; records = rest; }
  $: detail = picked ? buildDetail(picked.type, records[picked.id] ?? null, picked, Date.now(), tr, fmt) as Detail : null;
  $: overdue = events.filter((e) => e.type === 'task' && records[e.id] && records[e.id]?.status !== 'done' && records[e.id]?.due_date && Date.parse(records[e.id]!.due_date + 'T12:00:00') < Date.now() - 43_200_000).length;
  $: counts = Object.entries<number>(events.reduce((m: Record<string, number>, e) => ({ ...m, [e.type]: (m[e.type] ?? 0) + 1 }), {}));

  function handleKeydown(e: KeyboardEvent) {
    if (!open) return;
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) { if (e.key === 'Escape') (t as HTMLInputElement).blur(); return; }
    if (e.key === 'Escape') onClose();
    const i = events.findIndex((x) => x.id === pickedId);
    if (e.key === 'ArrowDown' && i < events.length - 1) { e.preventDefault(); void pick(events[i + 1]); }
    if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); void pick(events[i - 1]); }
  }

  // ── actions ──
  let renamingId = '';
  let renameValue = '';
  let reschedulingId = '';
  let rescheduleValue = '';
  let confirmDelete = '';
  function startRename(ev: any) { renamingId = ev.id; renameValue = ev.title ?? ''; reschedulingId = ''; }
  function commitRename(ev: any) {
    const v = renameValue.trim();
    if (v && v !== ev.title) { onRename(ev, v); stale(ev); }
    renamingId = '';
  }
  function startReschedule(ev: any) { reschedulingId = ev.id; rescheduleValue = date; renamingId = ''; }
  function commitReschedule(ev: any) {
    if (rescheduleValue && rescheduleValue !== date) { onReschedule(ev, rescheduleValue); stale(ev); }
    reschedulingId = '';
  }
  function complete(ev: any) { onComplete(ev); stale(ev); }
  function remove(ev: any) {
    if (confirmDelete !== ev.id) { confirmDelete = ev.id; return; }
    confirmDelete = ''; onDelete(ev);
  }

  // ── add ──
  let showAdd = false;
  let newType = 'task';
  let newTitle = '';
  let newTime = '';
  function submitAdd() {
    const t = newTitle.trim();
    if (!t) return;
    onCreate({ type: newType, title: t, time: newTime });
    newTitle = ''; newTime = ''; showAdd = false;
  }
  function focusOn(input: HTMLInputElement) { input.focus(); input.select(); }
  const TONE: Record<string, string> = { rose: '#F43F5E', amber: '#FBBF24', green: '#34D399', cyan: '#22D3EE' };
</script>

<svelte:window on:keydown={handleKeydown} />

{#if open}
  <div class="dm-overlay" on:click|self={onClose} role="presentation">
    <div class="dm" role="dialog" aria-modal="true" aria-label={tr('aria.label')}>
      <header class="dm-head">
        <div class="dm-date">
          <span class="dm-weekday">{weekday}{#if isToday}<b class="dm-today">{tr('today')}</b>{/if}</span>
          <h2>{dayLabel}</h2>
        </div>
        <div class="dm-counts">
          {#each counts as [ty, n] (ty)}
            <span class="dm-count" style="--c:{TL_COLORS[ty] ?? 'var(--text-3)'}"><i></i>{dict[`count.${ty}.${n === 1 ? 'one' : 'other'}`] ? tr(`count.${ty}.${n === 1 ? 'one' : 'other'}`, { n }) : `${n} ${typeLabel(ty).toLowerCase()}`}</span>
          {/each}
          {#if overdue}<span class="dm-count dm-count--late" style="--c:#F43F5E"><i></i>{tr(overdue === 1 ? 'count.overdue.one' : 'count.overdue', { n: overdue })}</span>{/if}
        </div>
        <button class="dm-x" on:click={onClose} aria-label={tr('close')} title={tr('close')}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>

      <div class="dm-body">
        <!-- the day, as a list -->
        <aside class="dm-list" aria-label={tr('list.title')}>
          {#if !events.length}
            <Empty message={tr('empty')} />
          {:else}
            <ul>
              {#each events as ev (ev.id)}
                <li>
                  <button class="dm-item" class:on={ev.id === pickedId} style="--c:{colorOf(ev)}" on:click={() => pick(ev)} aria-current={ev.id === pickedId}>
                    <span class="dm-item-bar" aria-hidden="true"></span>
                    <span class="dm-item-main">
                      <span class="dm-item-t">{ev.title}</span>
                      <span class="dm-item-m">
                        <b>{typeLabel(ev.type)}</b>
                        {#if ev.time && !/T/.test(ev.time)}<span class="mono">{ev.time}</span>{/if}
                        {#if records[ev.id]?.priority === 'urgent' || records[ev.id]?.priority === 'high'}<span class="dm-prio dm-prio--{records[ev.id]?.priority}">{tr('prio.' + records[ev.id]?.priority)}</span>{/if}
                        {#if records[ev.id]?.status === 'done'}<span class="dm-done">{tr('task.done')}</span>{/if}
                      </span>
                    </span>
                  </button>
                </li>
              {/each}
            </ul>
          {/if}

          {#if showAdd}
            <div class="dm-add">
              <div class="dm-row">
                <select bind:value={newType} class="dm-input" aria-label={tr('type.task')}>
                  <option value="task">{tr('type.task')}</option>
                  <option value="event">{tr('type.event')}</option>
                  <option value="reminder">{tr('type.reminder')}</option>
                </select>
                <input type="time" class="dm-input dm-time" bind:value={newTime} title={tr('time.optional')} aria-label={tr('time.optional')} />
              </div>
              <input class="dm-input" placeholder={tr('title.placeholder')} bind:value={newTitle} use:focusOn
                on:keydown={(e) => e.key === 'Enter' && submitAdd()} aria-label={tr('title.placeholder')} />
              <div class="dm-row">
                <button class="dm-btn dm-btn--go" on:click={submitAdd} disabled={busy || !newTitle.trim()}>{tr('add')}</button>
                <button class="dm-btn" on:click={() => (showAdd = false)}>{tr('cancel')}</button>
              </div>
            </div>
          {:else}
            <button class="dm-add-toggle" on:click={() => (showAdd = true)} disabled={busy}>{tr('add.toggle')}</button>
          {/if}
        </aside>

        <!-- the item, explained -->
        <section class="dm-detail">
          {#if picked && detail}
            {#key picked.id}
              <div class="dm-d" style="--c:{colorOf(picked)}">
                <div class="dm-chips">
                  <span class="dm-type"><i></i>{typeLabel(picked.type)}</span>
                  {#if detail.status}<span class="dm-chip" style="--t:{TONE[detail.status.tone ?? ''] ?? 'var(--text-2)'}">{detail.status.label}</span>{/if}
                  {#if detail.late}<span class="dm-chip dm-chip--late">{detail.late}</span>{/if}
                </div>

                {#if renamingId === picked.id}
                  <input class="dm-input dm-rename" bind:value={renameValue} use:focusOn
                    on:keydown={(e) => e.key === 'Enter' && commitRename(picked)} on:blur={() => commitRename(picked)} aria-label={tr('rename')} />
                {:else}
                  <h3 class="dm-title">{picked.title}</h3>
                {/if}
                {#if detail.summary}<p class="dm-summary">{detail.summary}</p>{/if}

                {#if loadingId === picked.id}
                  <div class="dm-skel" aria-label={tr('detail.loading')}><span></span><span></span><span></span><span></span></div>
                {:else if detail.facts.length}
                  <dl class="dm-facts">
                    {#each detail.facts as f (f.key)}
                      <div class="dm-fact" class:wide={f.kind === 'tags'} style="--t:{TONE[f.tone ?? ''] ?? 'var(--text-1)'}">
                        <dt>{f.label}</dt>
                        <dd>
                          {#if f.kind === 'tags'}
                            <span class="dm-tags">{#each f.tags ?? [] as tg (tg)}<span>{tg}</span>{/each}</span>
                          {:else if f.kind === 'progress'}
                            <span class="dm-prog"><span style="width:{f.progress}%"></span></span><b>{f.value}</b>
                          {:else if f.kind === 'link' && f.href}
                            <a href={f.href} target="_blank" rel="noopener noreferrer">{f.value} ↗</a>
                          {:else}
                            <b class:mono={f.kind === 'mono'}>{f.value}</b>
                          {/if}
                          {#if f.hint}<small>{f.hint}</small>{/if}
                        </dd>
                      </div>
                    {/each}
                  </dl>
                {/if}

                {#if detail.text}
                  <article class="dm-text">
                    <h4>{detail.textLabel}</h4>
                    <div class="dm-rich">{@html richText(detail.text)}</div>
                  </article>
                {:else if loadDetail && MANAGEABLE.has(picked.type) && loadingId !== picked.id && records[picked.id] === null}
                  <p class="dm-none">{tr('detail.none')}</p>
                {/if}

                {#if MANAGEABLE.has(picked.type)}
                  <div class="dm-acts">
                    {#if reschedulingId === picked.id}
                      <label class="dm-move"><span>{tr('move.to')}</span><input type="date" class="dm-input" bind:value={rescheduleValue} /></label>
                      <button class="dm-btn dm-btn--go" on:click={() => commitReschedule(picked)} disabled={busy}>{tr('move')}</button>
                      <button class="dm-btn" on:click={() => (reschedulingId = '')}>{tr('cancel')}</button>
                    {:else}
                      <button class="dm-btn dm-btn--go" on:click={() => complete(picked)} disabled={busy || records[picked.id]?.status === 'done'}>
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10" /></svg>{tr('complete')}
                      </button>
                      <button class="dm-btn" on:click={() => startReschedule(picked)} disabled={busy}>
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>{tr('reschedule')}
                      </button>
                      <button class="dm-btn" on:click={() => startRename(picked)} disabled={busy}>
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" /></svg>{tr('rename')}
                      </button>
                      <span class="dm-sp"></span>
                      <button class="dm-btn dm-btn--danger" class:ask={confirmDelete === picked.id} on:click={() => remove(picked)} disabled={busy}>
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>{confirmDelete === picked.id ? tr('delete.sure') : tr('delete')}
                      </button>
                    {/if}
                  </div>
                {/if}
              </div>
            {/key}
          {:else}
            <p class="dm-pick">{tr('detail.pick')}</p>
          {/if}
        </section>
      </div>
    </div>
  </div>
{/if}

<style>
  .dm-overlay { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 20px; background: rgba(3, 6, 12, .62); backdrop-filter: blur(5px); animation: dm-fade .15s ease-out; }
  .dm {
    width: min(1060px, 100%); height: min(760px, calc(100vh - 40px)); display: flex; flex-direction: column; overflow: hidden;
    border-radius: 18px; background: var(--surface-1, #12151c); border: 1px solid var(--border); box-shadow: 0 30px 80px -30px rgba(0, 0, 0, .9);
    font-family: var(--font-body, 'Manrope'), sans-serif; animation: dm-pop .2s cubic-bezier(.2, .9, .3, 1.15);
  }
  .mono { font-family: var(--font-mono, ui-monospace), monospace; }

  /* ── head: the day in two voices, what is on it ── */
  .dm-head { display: flex; align-items: center; gap: 16px; padding: 16px 18px 14px 22px; border-bottom: 1px solid var(--border); background: linear-gradient(180deg, color-mix(in srgb, var(--surface-2) 60%, transparent), transparent); }
  .dm-date { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .dm-weekday { display: inline-flex; align-items: center; gap: 8px; font: italic 400 16px/1.1 var(--font-serif, Georgia), serif; color: var(--text-2); text-transform: capitalize; }
  .dm-today { font: 800 9.5px var(--font-body, 'Manrope'), sans-serif; font-style: normal; letter-spacing: .1em; text-transform: uppercase; padding: 2px 7px; border-radius: 999px; color: #04121a; background: #22D3EE; }
  .dm-date h2 { margin: 0; font: 700 20px/1.15 var(--font-display, 'Geist'), sans-serif; letter-spacing: -.02em; color: var(--text-1); }
  .dm-counts { margin-left: auto; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
  .dm-count { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 10px; border-radius: 999px; font: 600 11.5px var(--font-body, 'Manrope'), sans-serif; color: color-mix(in srgb, var(--c) 65%, white); background: color-mix(in srgb, var(--c) 12%, transparent); border: 1px solid color-mix(in srgb, var(--c) 32%, transparent); }
  .dm-count i { width: 6px; height: 6px; border-radius: 50%; background: var(--c); }
  .dm-count--late { font-weight: 700; }
  .dm-x { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 9px; cursor: pointer; color: var(--text-2); background: var(--surface-2); border: 1px solid var(--border); transition: color .15s, border-color .15s; }
  .dm-x:hover { color: var(--text-1); border-color: color-mix(in srgb, #F43F5E 50%, var(--border)); }
  .dm-x:focus-visible, .dm-item:focus-visible, .dm-btn:focus-visible, .dm-add-toggle:focus-visible { outline: 2px solid #22D3EE; outline-offset: 2px; }

  /* ── body: list | detail ── */
  .dm-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(250px, 340px) minmax(0, 1fr); }
  .dm-list { min-height: 0; overflow-y: auto; padding: 10px; border-right: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
  .dm-list ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
  .dm-item { position: relative; width: 100%; display: flex; gap: 10px; padding: 9px 10px 9px 14px; border: 1px solid transparent; border-radius: 11px; text-align: left; cursor: pointer; background: transparent; color: var(--text-1); font: inherit; transition: background .15s, border-color .15s; }
  .dm-item:hover { background: var(--surface-2); }
  .dm-item.on { background: color-mix(in srgb, var(--c) 10%, var(--surface-2)); border-color: color-mix(in srgb, var(--c) 40%, var(--border)); }
  .dm-item-bar { position: absolute; left: 5px; top: 10px; bottom: 10px; width: 3px; border-radius: 3px; background: var(--c); opacity: .55; }
  .dm-item.on .dm-item-bar { opacity: 1; box-shadow: 0 0 8px var(--c); }
  .dm-item-main { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .dm-item-t { font: 600 13px/1.35 var(--font-display, 'Geist'), sans-serif; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .dm-item-m { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 11px; color: var(--text-3); }
  .dm-item-m b { font-weight: 700; color: color-mix(in srgb, var(--c) 70%, white); }
  .dm-prio { padding: 0 6px; border-radius: 5px; font-weight: 700; font-size: 10px; }
  .dm-prio--urgent { color: #fecdd3; background: color-mix(in srgb, #F43F5E 22%, transparent); }
  .dm-prio--high { color: #fed7aa; background: color-mix(in srgb, #FB923C 18%, transparent); }
  .dm-done { color: #6ee7b7; font-weight: 700; }

  /* ── detail ── */
  .dm-detail { min-height: 0; overflow-y: auto; }
  .dm-d { display: flex; flex-direction: column; gap: 14px; padding: 20px 26px 22px; animation: dm-in .18s ease-out; }
  .dm-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .dm-type { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 10px; border-radius: 999px; font: 800 10px var(--font-body, 'Manrope'), sans-serif; letter-spacing: .1em; text-transform: uppercase; color: color-mix(in srgb, var(--c) 70%, white); background: color-mix(in srgb, var(--c) 15%, transparent); border: 1px solid color-mix(in srgb, var(--c) 40%, transparent); }
  .dm-type i { width: 7px; height: 7px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); }
  .dm-chip { height: 24px; display: inline-flex; align-items: center; padding: 0 10px; border-radius: 999px; font: 700 11.5px var(--font-body, 'Manrope'), sans-serif; color: color-mix(in srgb, var(--t) 70%, white); background: color-mix(in srgb, var(--t) 12%, transparent); border: 1px solid color-mix(in srgb, var(--t) 32%, transparent); }
  .dm-chip--late { --t: #F43F5E; }
  .dm-title { margin: 0; font: 700 clamp(17px, 1.5vw, 20px)/1.3 var(--font-display, 'Geist'), sans-serif; letter-spacing: -.015em; color: var(--text-1); text-wrap: pretty; overflow-wrap: anywhere; }
  .dm-rename { font: 700 17px var(--font-display, 'Geist'), sans-serif; height: 40px; }
  .dm-summary { margin: -4px 0 0; font: italic 400 15.5px/1.4 var(--font-serif, Georgia), serif; color: color-mix(in srgb, var(--text-1) 80%, var(--c)); }

  .dm-facts { margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); border-radius: 13px; overflow: hidden; border: 1px solid var(--border); background: var(--surface-1); }
  /* Hairlines drawn by each cell, so a row that is not full ends clean instead of showing the gap colour. */
  .dm-fact { display: flex; flex-direction: column; gap: 4px; padding: 10px 13px; min-width: 0; box-shadow: 1px 0 0 var(--border), 0 1px 0 var(--border); }
  .dm-fact.wide { grid-column: 1 / -1; }
  .dm-fact dt { font: 700 9.5px var(--font-body, 'Manrope'), sans-serif; letter-spacing: .12em; text-transform: uppercase; color: var(--text-3); }
  .dm-fact dd { margin: 0; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .dm-fact dd b { font: 600 13.5px/1.3 var(--font-display, 'Geist'), sans-serif; color: var(--t); overflow-wrap: anywhere; }
  .dm-fact dd b.mono { font: 500 12.5px var(--font-mono, monospace); }
  .dm-fact dd small { font: 500 11.5px/1.3 var(--font-body, 'Manrope'), sans-serif; color: var(--text-3); }
  .dm-fact dd a { font: 600 13px var(--font-display, 'Geist'), sans-serif; color: #67e8f9; text-decoration: none; }
  .dm-fact dd a:hover { text-decoration: underline; }
  .dm-tags { display: flex; flex-wrap: wrap; gap: 5px; }
  .dm-tags span { padding: 2px 8px; border-radius: 6px; font: 500 11.5px var(--font-mono, monospace); color: var(--text-2); background: var(--surface-2); border: 1px solid var(--border); }
  .dm-prog { display: block; height: 5px; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
  .dm-prog span { display: block; height: 100%; background: linear-gradient(90deg, #22D3EE, #34D399); }

  .dm-text { display: flex; flex-direction: column; gap: 8px; padding: 14px 16px; border-radius: 13px; background: color-mix(in srgb, var(--c) 5%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--c) 20%, var(--border)); }
  .dm-text h4 { margin: 0; font: 400 17px/1.1 var(--font-serif, Georgia), serif; color: var(--text-1); }
  .dm-rich { font: 400 13.5px/1.65 var(--font-body, 'Manrope'), sans-serif; color: color-mix(in srgb, var(--text-1) 92%, transparent); overflow-wrap: anywhere; }
  .dm-rich :global(p) { margin: 0 0 .6em; }
  .dm-rich :global(p:last-child), .dm-rich :global(ul:last-child), .dm-rich :global(ol:last-child) { margin-bottom: 0; }
  .dm-rich :global(strong) { color: var(--text-1); font-weight: 700; }
  .dm-rich :global(ul), .dm-rich :global(ol) { margin: .1em 0 .6em; padding-left: 1.25em; }
  .dm-rich :global(li) { margin: .2em 0; }
  .dm-rich :global(code) { font: 500 .85em var(--font-mono, monospace); padding: .08em .4em; border-radius: 5px; color: color-mix(in srgb, var(--c) 55%, white); background: color-mix(in srgb, var(--c) 10%, var(--surface-2)); border: 1px solid color-mix(in srgb, var(--c) 20%, transparent); white-space: break-spaces; }
  .dm-none, .dm-pick { margin: 0; font: italic 400 15px var(--font-serif, Georgia), serif; color: var(--text-3); }
  .dm-pick { padding: 40px 26px; }

  .dm-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-top: 4px; }
  .dm-sp { flex: 1; }
  .dm-btn { display: inline-flex; align-items: center; gap: 7px; height: 36px; padding: 0 14px; border-radius: 10px; cursor: pointer; font: 600 13px var(--font-body, 'Manrope'), sans-serif; color: var(--text-1); background: var(--surface-2); border: 1px solid var(--border); transition: background .15s, border-color .15s, color .15s; }
  .dm-btn:hover:not(:disabled) { border-color: color-mix(in srgb, #22D3EE 45%, var(--border)); }
  .dm-btn:disabled { opacity: .4; cursor: not-allowed; }
  .dm-btn--go { color: #04140C; background: linear-gradient(180deg, #4ADE80, #22C55E); border-color: #4ADE80; }
  .dm-btn--go:hover:not(:disabled) { border-color: #86efac; filter: brightness(1.05); }
  .dm-btn--danger { color: #fda4af; }
  .dm-btn--danger:hover:not(:disabled), .dm-btn--danger.ask { color: #fff; background: color-mix(in srgb, #F43F5E 30%, var(--surface-2)); border-color: #F43F5E; }
  .dm-move { display: inline-flex; align-items: center; gap: 8px; font: 600 12.5px var(--font-body, 'Manrope'), sans-serif; color: var(--text-2); }

  .dm-input { height: 34px; padding: 0 10px; border-radius: 9px; background: var(--surface-2); color: var(--text-1); border: 1px solid var(--border-h, var(--border)); font: 500 13px var(--font-body, 'Manrope'), sans-serif; }
  .dm-input:focus { outline: none; border-color: #22D3EE; }
  .dm-time { width: 110px; }
  .dm-add { display: flex; flex-direction: column; gap: 6px; padding: 10px; border-radius: 11px; background: var(--surface-2); border: 1px solid var(--border); }
  .dm-row { display: flex; gap: 6px; }
  .dm-row .dm-input:first-child { flex: 1; }
  .dm-add-toggle { margin-top: auto; height: 38px; border-radius: 11px; cursor: pointer; font: 600 12.5px var(--font-body, 'Manrope'), sans-serif; color: var(--text-2); background: transparent; border: 1px dashed var(--border-h, var(--border)); transition: color .15s, border-color .15s; }
  .dm-add-toggle:hover:not(:disabled) { color: var(--text-1); border-color: #22D3EE; }

  .dm-skel { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; }
  .dm-skel span { height: 54px; border-radius: 10px; background: linear-gradient(90deg, var(--surface-1), var(--surface-2), var(--surface-1)); background-size: 200% 100%; animation: dm-shim 1.2s ease-in-out infinite; }

  @media (max-width: 760px) {
    .dm { height: calc(100vh - 24px); }
    .dm-body { grid-template-columns: 1fr; grid-template-rows: minmax(120px, 36%) 1fr; }
    .dm-list { border-right: 0; border-bottom: 1px solid var(--border); }
    .dm-counts { display: none; }
  }
  @keyframes dm-fade { from { opacity: 0; } }
  @keyframes dm-pop { from { opacity: 0; transform: translateY(10px) scale(.98); } }
  @keyframes dm-in { from { opacity: 0; transform: translateY(4px); } }
  @keyframes dm-shim { from { background-position: 100% 0; } to { background-position: -100% 0; } }
  @media (prefers-reduced-motion: reduce) {
    .dm-overlay, .dm, .dm-d, .dm-skel span { animation: none; }
    .dm-item, .dm-btn, .dm-x, .dm-add-toggle { transition: none; }
  }
</style>
