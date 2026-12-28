<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { notifications, unreadCount } from '$lib/stores.js';
  import type { DashboardNotification } from '$lib/stores.js';
  import { miniMd } from '$shared/mini-md.js';
  import { timeAgo } from '$shared/utils';
  import { t, dateLocale, type Translate } from '$lib/i18n/index.js';
  import { rpcOrCall } from '$lib/ws.js';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import ErrorState from '$shared/components/ErrorState.svelte';
  import { HttpFailure } from '$shared/feedback';
  import { markNotifRead as markRead, markAllNotifsRead as markAllRead } from '$lib/notifications.js';

  // Emoji shortcodes + markdown rendering
  const emojiMap: Record<string, string> = {
    ':warning:': '⚠️', ':bell:': '🔔', ':check:': '✅', ':x:': '❌',
    ':fire:': '🔥', ':rocket:': '🚀', ':star:': '⭐', ':chart:': '📊',
    ':money:': '💰', ':clock:': '🕐', ':mail:': '📧', ':phone:': '📱',
    ':heart:': '❤️', ':thumbsup:': '👍', ':thumbsdown:': '👎',
    ':exclamation:': '❗', ':question:': '❓', ':info:': 'ℹ️',
    ':bulb:': '💡', ':gear:': '⚙️', ':lock:': '🔒', ':unlock:': '🔓',
    ':link:': '🔗', ':pin:': '📌', ':calendar:': '📅', ':memo:': '📝',
    ':package:': '📦', ':bug:': '🐛', ':zap:': '⚡', ':wave:': '👋',
    ':sun:': '☀️', ':moon:': '🌙', ':cloud:': '☁️', ':rain:': '🌧️',
    ':trophy:': '🏆', ':target:': '🎯', ':muscle:': '💪', ':brain:': '🧠',
    ':house:': '🏠', ':car:': '🚗', ':pill:': '💊', ':salad:': '🥗',
    ':coffee:': '☕', ':beer:': '🍺', ':pizza:': '🍕',
    ':green_circle:': '🟢', ':red_circle:': '🔴', ':yellow_circle:': '🟡',
    ':white_check_mark:': '✅', ':heavy_check_mark:': '✔️',
    ':arrow_up:': '⬆️', ':arrow_down:': '⬇️', ':arrow_right:': '➡️',
    ':chart_increasing:': '📈', ':chart_decreasing:': '📉',
  };

  function renderBody(body: string): string {
    let s = body;
    for (const [code, emoji] of Object.entries(emojiMap)) {
      s = s.replaceAll(code, emoji);
    }
    // Also handle :emoji_name: pattern generically for common ones
    s = s.replace(/:([a-z_]+):/g, (match, name) => emojiMap[match] ?? match);
    // Bullet normalization
    s = s.replace(/\s*•\s*/g, '\n- ');
    return miniMd(s);
  }

  // ── State ──
  let channels: Array<{id: string; name: string; icon: string; running: boolean; connected: boolean; capabilities: string[]; uptime?: number}> = [];
  let filter: 'all' | 'unread' | 'high' | string = 'all';
  let sourceFilter = '';
  let searchQuery = '';
  let selectedId = '';
  let statsMode: 'volume' | 'sources' | 'channels' = 'volume';
  let showActions = '';
  let confirmPurge = false;

  // ── Derived ──
  $: allNotifs = $notifications;
  $: sources = [...new Set(allNotifs.map(n => n.source).filter(Boolean))].sort();

  $: filtered = allNotifs.filter(n => {
    if (filter === 'unread' && n.read) return false;
    if (filter === 'high' && n.priority !== 'high') return false;
    if (sourceFilter && n.source !== sourceFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q);
    }
    return true;
  });

  // ── Time grouping ──
  // The label is resolved at render (`notifications.group.<key>`) so it follows the language.
  type GroupKey = 'now' | '1h' | 'today' | 'yesterday' | 'week' | 'older';
  interface TimeGroup { key: GroupKey; items: DashboardNotification[] }
  $: groups = groupByTime(filtered);

  function groupByTime(items: DashboardNotification[]): TimeGroup[] {
    const now = Date.now();
    const buckets: Record<string, TimeGroup & {order: number}> = {};
    for (const n of items) {
      const age = now - new Date(n.created_at).getTime();
      let key: GroupKey, order: number;
      if (age < 5 * 60_000)        { key = 'now'; order = 0; }
      else if (age < 60 * 60_000)  { key = '1h'; order = 1; }
      else if (age < 24 * 60 * 60_000) { key = 'today'; order = 2; }
      else if (age < 48 * 60 * 60_000) { key = 'yesterday'; order = 3; }
      else if (age < 7 * 24 * 60 * 60_000) { key = 'week'; order = 4; }
      else { key = 'older'; order = 5; }
      if (!buckets[key]) buckets[key] = { key, order, items: [] };
      buckets[key].items.push(n);
    }
    return Object.values(buckets).sort((a, b) => a.order - b.order);
  }

  // ── Stats ──
  $: volumeByHour = computeVolumeByHour(allNotifs);
  $: bySource = computeBySource(allNotifs);
  $: byPriority = { high: allNotifs.filter(n => n.priority === 'high').length, normal: allNotifs.filter(n => n.priority === 'normal').length, low: allNotifs.filter(n => n.priority === 'low').length };

  function computeVolumeByHour(items: DashboardNotification[]): number[] {
    const hours = new Array(24).fill(0);
    const now = Date.now();
    for (const n of items) {
      const age = now - new Date(n.created_at).getTime();
      const h = Math.floor(age / 3_600_000);
      if (h < 24) hours[23 - h]++;
    }
    return hours;
  }

  function computeBySource(items: DashboardNotification[]): Array<{source: string; count: number; color: string}> {
    const map = new Map<string, number>();
    for (const n of items) { const s = n.source || 'system'; map.set(s, (map.get(s) ?? 0) + 1); }
    const palette = ['#3dd6c8', '#a855f7', '#f59e0b', '#3b82f6', '#ef4444', '#22c55e', '#ec4899', '#06b6d4'];
    return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([source, count], i) => ({ source, count, color: palette[i % palette.length] }));
  }

  // ── Channel icons ──
  const channelIcons: Record<string, string> = {
    telegram: '✈', mattermost: '💬', 'dashboard-notifications': '🖥', whatsapp: '📱', slack: '⚡', discord: '🎮', webchat: '🌐',
  };
  const channelColors: Record<string, string> = {
    telegram: '#229ED9', mattermost: '#0058CC', 'dashboard-notifications': '#3dd6c8', whatsapp: '#25D366', slack: '#4A154B', discord: '#5865F2', webchat: '#f59e0b',
  };

  // ── Priority visuals ──
  const priorityIcon: Record<string, string> = { high: '🔴', normal: '🔵', low: '⚪' };
  const priorityColor: Record<string, string> = { high: '#ef4444', normal: '#3dd6c8', low: 'var(--text-3)' };

  // Known priorities get a translated tag; anything else shows as it arrives.
  function priorityLabel(p: string, tr: Translate): string {
    return p === 'high' || p === 'normal' || p === 'low' ? tr(`notifications.priority.${p}`) : p;
  }

  // ── API ──
  async function fetchChannels() {
    try { const d = await rpcOrCall('channels.list', {}, () => fetch('/api/channels').then(r => r.json())) as any; channels = d.channels ?? []; } catch {}
  }

  async function deleteNotif(id: string) {
    await rpcOrCall('notifications.delete', { id }, () => fetch(`/api/notifications?id=${id}`, { method: 'DELETE' }).then(r => r.json()));
    notifications.update(list => list.filter(n => n.id !== id));
    showActions = '';
  }

  async function purgeOld() {
    await rpcOrCall('notifications.deleteOld', { daysOld: 7 }, () => fetch('/api/notifications?daysOld=7', { method: 'DELETE' }).then(r => r.json()));
    const d = await rpcOrCall('notifications.list', {}, () => fetch('/api/notifications').then(r => r.json())) as any;
    if (d) { notifications.set(d.notifications ?? []); unreadCount.set(d.unread ?? 0); }
    confirmPurge = false;
  }

  async function testChannel(id: string) {
    await rpcOrCall('channels.test', { id }, () => fetch('/api/channels/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }).then(r => r.json()));
  }

  async function toggleChannel(id: string, running: boolean) {
    const action = running ? 'channels.stop' : 'channels.start';
    const endpoint = running ? '/api/channels/stop' : '/api/channels/start';
    await rpcOrCall(action, { id }, () => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }).then(r => r.json()));
    await fetchChannels();
  }

  // ── Helpers ──
  // Takes the tag as an argument so the markup re-renders when the language changes.
  function timeFull(iso: string, tag: string): string {
    return new Date(iso).toLocaleString(tag, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  }

  // ── Keyboard ──
  let selectedIndex = -1;
  function onKey(e: KeyboardEvent) {
    // Typing in the search box (or any field) must never trigger shortcuts.
    const target = e.target as HTMLElement | null;
    if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'j') { selectedIndex = Math.min(selectedIndex + 1, filtered.length - 1); selectByIndex(); }
    else if (e.key === 'k') { selectedIndex = Math.max(selectedIndex - 1, 0); selectByIndex(); }
    else if (e.key === 'r' && selectedId) { markRead(selectedId); }
    else if (e.key === 'd' && selectedId) { deleteNotif(selectedId); selectedId = ''; selectedIndex = -1; }
    else if (e.key === 'Escape') { selectedId = ''; selectedIndex = -1; showActions = ''; confirmPurge = false; }
  }
  function selectByIndex() {
    if (!filtered[selectedIndex]) return;
    selectedId = filtered[selectedIndex].id;
    void tick().then(() => listEl?.querySelector('.N-row.sel')?.scrollIntoView({ block: 'nearest' }));
  }
  let listEl: HTMLElement | undefined;

  // The picked one is read in full beside the list; with nothing picked, the newest that passes the filters.
  $: current = filtered.find((n) => n.id === selectedId) ?? filtered[0];
  function pick(n: DashboardNotification) { selectedId = n.id; selectedIndex = filtered.indexOf(n); if (!n.read) markRead(n.id); }
  // One plain line for the list: no markdown marks, no emoji codes.
  function preview(body: string): string {
    return (body ?? '').replace(/:[a-z_]+:/g, '').replace(/[*_`#>\[\]]/g, '').replace(/\s+/g, ' ').trim();
  }

  // ── Initial list load ──
  // A failed load used to leave the stores empty, which read as "No
  // notifications". The error stays set while a retry is in flight (cleared only
  // on success) so ErrorState stays mounted and its 60 s auto-retry cap holds.
  let loadError: unknown = null;
  let loading = false;
  async function loadList() {
    loading = true;
    try {
      const d = await rpcOrCall('notifications.list', {}, async () => {
        const r = await fetch('/api/notifications');
        if (!r.ok) throw new HttpFailure(r.status, r.headers.get('content-type') ?? '', await r.text());
        return r.json();
      }) as any;
      notifications.set(d?.notifications ?? []);
      unreadCount.set(d?.unread ?? 0);
      loadError = null;
    } catch (e) {
      loadError = e;
    } finally { loading = false; }
  }

  // ── Lifecycle ──
  let refreshInterval: any;
  onMount(() => {
    void loadList();
    fetchChannels();
    refreshInterval = setInterval(fetchChannels, 15000);
    window.addEventListener('keydown', onKey);
  });
  onDestroy(() => {
    if (refreshInterval) clearInterval(refreshInterval);
    window.removeEventListener('keydown', onKey);
  });
</script>

<div class="ol-page fill N">
  <!-- one slim row: the title, the counts (they filter the list), the search, the page's actions -->
  <header class="N-top">
    <h1 class="N-title">{$t('notifications.title')}</h1>
    <div class="N-kpis" role="group" aria-label={$t('notifications.title')}>
      <button class="N-kpi" class:on={filter === 'all'} style="--c:#22D3EE" on:click={() => (filter = 'all')}><b>{allNotifs.length}</b>{$t('notifications.kpi.total')}</button>
      <button class="N-kpi" class:on={filter === 'unread'} style="--c:#FBBF24" on:click={() => (filter = filter === 'unread' ? 'all' : 'unread')}><b>{$unreadCount}</b>{$t('notifications.filter.unread').toLowerCase()}</button>
      <button class="N-kpi" class:on={filter === 'high'} class:alert={byPriority.high > 0 && filter !== 'high'} style="--c:#F43F5E" on:click={() => (filter = filter === 'high' ? 'all' : 'high')}><b>{byPriority.high}</b>{$t('notifications.filter.urgent').toLowerCase()}</button>
    </div>
    <label class="ol-search N-search">
      <span aria-hidden="true">⌕</span>
      <input type="text" bind:value={searchQuery} placeholder={$t('notifications.search.placeholder')} aria-label={$t('notifications.search.placeholder')} />
      {#if searchQuery}<button class="N-x" on:click={() => (searchQuery = '')} aria-label={$t('action.cancel')}>×</button>{/if}
    </label>
    <div class="N-acts">
      {#if $unreadCount > 0}
        <button class="ol-btn sm" on:click={markAllRead}>{$t('notifications.action.mark_all_read')}</button>
      {/if}
      {#if !confirmPurge}
        <button class="ol-btn ghost sm" on:click={() => (confirmPurge = true)}>{$t('notifications.action.purge')}</button>
      {:else}
        <button class="ol-btn danger sm" on:click={purgeOld}>{$t('notifications.action.purge_confirm')}</button>
        <button class="ol-btn ghost sm" on:click={() => (confirmPurge = false)}>{$t('action.cancel')}</button>
      {/if}
    </div>
  </header>

  <!-- the sources, as a segmented filter; the keys on the right -->
  <div class="N-tools">
    <div class="ol-seg N-seg" role="radiogroup" aria-label={$t('notifications.stats.by_source')}>
      <button role="radio" aria-checked={!sourceFilter} class:on={!sourceFilter} on:click={() => (sourceFilter = '')}>{$t('notifications.filter.all_sources')}</button>
      {#each bySource.slice(0, 8) as s (s.source)}
        <button role="radio" aria-checked={sourceFilter === s.source} class:on={sourceFilter === s.source} style="--c:{s.color}"
          on:click={() => (sourceFilter = sourceFilter === s.source ? '' : s.source)}>
          <i class="N-dot" style="background:{s.color}" aria-hidden="true"></i>{s.source}<em>{s.count}</em>
        </button>
      {/each}
    </div>
    <div class="N-kbd">
      <kbd>j</kbd><kbd>k</kbd> {$t('notifications.kbd.navigate')} · <kbd>r</kbd> {$t('notifications.kbd.read')} · <kbd>d</kbd> {$t('notifications.kbd.delete')}
    </div>
  </div>

  <div class="N-body">
    <!-- channels and the last day's volume -->
    <aside class="N-side">
      <section class="ol-card N-chans" style="--oc:#22D3EE">
        <h3 class="ol-h">{$t('notifications.channels.title')}<em>{channels.filter((c) => c.running && c.connected).length}/{channels.length}</em></h3>
        <ul class="N-chlist">
          {#each channels as ch (ch.id)}
            {@const color = channelColors[ch.id] ?? '#3dd6c8'}
            {@const live = ch.running && ch.connected}
            <li class="N-ch" class:live style="--c:{color}">
              <span class="N-ch-ic" aria-hidden="true">{channelIcons[ch.id] ?? '📡'}</span>
              <span class="N-ch-txt">
                <b title={ch.name}>{ch.name}</b>
                <small title={(ch.capabilities ?? []).join(' · ')}>
                  <i class="ol-st-dot" aria-hidden="true"></i>{$t(live ? 'notifications.channels.status.live' : ch.running ? 'notifications.channels.status.starting' : 'notifications.channels.status.off')}
                  {#if (ch.capabilities ?? []).length} · {(ch.capabilities ?? []).join(' · ').toLowerCase()}{/if}
                </small>
              </span>
              {#if ch.running}<button class="N-chbtn" on:click={() => testChannel(ch.id)} title={$t('settings.channels.test')} aria-label={$t('settings.channels.test')}>⚡</button>{/if}
              <button class="N-chbtn" class:on={ch.running} on:click={() => toggleChannel(ch.id, ch.running)}
                title={$t(ch.running ? 'settings.channels.stop' : 'settings.channels.start')} aria-label={$t(ch.running ? 'settings.channels.stop' : 'settings.channels.start')}>{ch.running ? '■' : '▶'}</button>
            </li>
          {/each}
        </ul>
      </section>
      <section class="ol-card N-stats" style="--oc:#A78BFA">
        <h3 class="ol-h">{$t('notifications.stats.volume')}</h3>
        <div class="N-spark" aria-hidden="true">
          {#each volumeByHour as v, i}
            {@const max = Math.max(1, ...volumeByHour)}
            <i style="height:{Math.max(4, (v / max) * 100)}%" class:hot={v > 0} title={$t('notifications.stats.hour_bar', { h: 24 - i, n: v })}></i>
          {/each}
        </div>
      </section>
    </aside>

    <!-- the list: one dense row each, grouped by time; it scrolls on its own -->
    <section class="ol-card N-listcard" style="--oc:#FBBF24">
      {#if loadError && allNotifs.length === 0}
        <ErrorState error={loadError} on:retry={loadList} />
      {:else if loading && allNotifs.length === 0}
        <Skeleton variant="rows" rows={8} />
      {:else if filtered.length === 0}
        <p class="ol-empty">{$t(searchQuery ? 'notifications.empty.no_matches' : filter === 'unread' ? 'notifications.empty.caught_up' : 'notifications.empty.none')}</p>
      {:else}
        <div class="N-list" bind:this={listEl} role="listbox" aria-label={$t('notifications.title')}>
          {#each groups as group (group.key)}
            <div class="N-grp"><span>{$t(`notifications.group.${group.key}`)}</span><em>{group.items.length}</em></div>
            {#each group.items as n (n.id)}
              <button class="N-row" role="option" aria-selected={current?.id === n.id} class:sel={current?.id === n.id} class:unread={!n.read}
                style="--c:{priorityColor[n.priority] ?? 'var(--text-3)'}" on:click={() => pick(n)}>
                <span class="N-row-top">
                  {#if !n.read}<i class="N-unread" aria-label={$t('notifications.filter.unread')}></i>{/if}
                  <b>{n.title}</b>
                  <time title={timeFull(n.created_at, $dateLocale)}>{timeAgo(n.created_at)}</time>
                </span>
                {#if n.body}<span class="N-row-prev">{preview(n.body)}</span>{/if}
              </button>
            {/each}
          {/each}
        </div>
      {/if}
    </section>

    <!-- the picked one, in full -->
    <section class="ol-card N-detail" style="--oc:{current ? priorityColor[current.priority] ?? '#22D3EE' : '#22D3EE'}">
      {#if current}
        <div class="N-d-head">
          <h2 class="N-d-title">{current.title}</h2>
          <div class="N-d-chips">
            {#if current.source}<span class="ol-chip soft" style="--c:{bySource.find((s) => s.source === current?.source)?.color ?? '#22D3EE'}">{current.source}</span>{/if}
            <span class="ol-chip" style="--c:{priorityColor[current.priority] ?? '#94a3b8'}"><i></i>{priorityLabel(current.priority, $t)}</span>
            <span class="N-d-time">{timeFull(current.created_at, $dateLocale)} · {timeAgo(current.created_at)}</span>
          </div>
        </div>
        <div class="N-d-body">{#if current.body}{@html renderBody(current.body)}{/if}</div>
        <div class="N-d-acts">
          {#if !current.read}<button class="ol-btn sm" on:click={() => current && markRead(current.id)}>✓ {$t('notifications.action.mark_read')}</button>{/if}
          <button class="ol-btn danger sm" on:click={() => { if (current) { deleteNotif(current.id); selectedId = ''; } }}>{$t('action.delete')}</button>
        </div>
      {:else}
        <p class="ol-empty">{$t('notifications.detail.pick')}</p>
      {/if}
    </section>
  </div>
</div>

<style>
  /* The office look (global ol-*) draws the frame, cards, chips and buttons; this lays the page out on one screen:
     only the channel list, the notification list and the picked one's text scroll. */
  .N { flex: 1; }
  .N-top { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; flex: none; }
  .N-title { margin: 0; font: 800 20px/1.1 var(--font-display); letter-spacing: -.01em; white-space: nowrap;
    background: linear-gradient(90deg, #FBBF24, #F472B6 60%, #A78BFA); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .N-kpis { display: flex; gap: 6px; flex-wrap: wrap; }
  .N-kpi { --c: #22D3EE; display: inline-flex; align-items: baseline; gap: 6px; height: 30px; padding: 0 12px; border-radius: 999px; cursor: pointer; font: 600 12px/28px var(--font-body); color: var(--text-2);
    background: linear-gradient(180deg, color-mix(in srgb, var(--c) 12%, var(--surface-1)), var(--surface-1)); border: 1px solid color-mix(in srgb, var(--c) 30%, var(--border)); transition: border-color .15s, box-shadow .15s, color .15s; }
  .N-kpi b { font: 800 15px var(--font-display); color: color-mix(in srgb, var(--c) 75%, white); font-variant-numeric: tabular-nums; }
  .N-kpi:hover { color: var(--text-1); border-color: color-mix(in srgb, var(--c) 60%, transparent); }
  .N-kpi.on { color: var(--text-1); border-color: var(--c); box-shadow: 0 0 0 1px var(--c) inset, 0 6px 16px -10px var(--c); }
  .N-kpi.alert { animation: ol-ring 2.4s ease-in-out infinite; }
  .N-search { flex: 1; min-width: 200px; height: 32px; }
  .N-x { background: none; border: 0; color: var(--text-3); cursor: pointer; font-size: 16px; }
  .N-acts { display: flex; gap: 6px; flex: none; }
  .ol-btn.sm { height: 28px; padding: 0 11px; font-size: 12px; }

  .N-tools { display: flex; align-items: center; gap: 12px; flex: none; min-width: 0; }
  .N-seg { overflow-x: auto; max-width: 100%; scrollbar-width: none; }
  .N-dot { width: 7px; height: 7px; border-radius: 50%; box-shadow: 0 0 6px currentColor; }
  .N-kbd { margin-left: auto; font-size: 11px; color: var(--text-3); white-space: nowrap; }
  .N-kbd kbd { font: 600 10px var(--font-mono); padding: 1px 5px; border-radius: 4px; border: 1px solid var(--border-h, var(--border)); background: var(--surface-2); color: var(--text-2); }

  .N-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 250px minmax(300px, 420px) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); gap: 12px; }
  .N-side { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .N-chans { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .N-chlist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; overflow: auto; min-height: 0; }
  .N-ch { --c: #3dd6c8; --sc: var(--text-3); display: flex; align-items: center; gap: 9px; padding: 6px 8px; border-radius: 10px; background: var(--surface-2); border: 1px solid var(--border); }
  .N-ch.live { --sc: #34D399; border-color: color-mix(in srgb, var(--c) 40%, var(--border)); background: linear-gradient(160deg, color-mix(in srgb, var(--c) 12%, var(--surface-2)), var(--surface-2)); }
  .N-ch-ic { display: grid; place-items: center; width: 28px; height: 28px; flex: none; border-radius: 50%; font-size: 14px; background: color-mix(in srgb, var(--c) 18%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--c) 40%, transparent); }
  .N-ch-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .N-ch-txt b { font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .N-ch-txt small { font-size: 10.5px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 4px; }
  .ol-st-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--sc); flex: none; }
  .N-ch.live .ol-st-dot { box-shadow: 0 0 7px var(--sc); }
  .N-chbtn { flex: none; width: 26px; height: 26px; border-radius: 8px; cursor: pointer; font-size: 11px; color: var(--text-2); background: var(--surface-1); border: 1px solid var(--border); }
  .N-chbtn:hover { color: var(--text-1); border-color: var(--c); }
  .N-chbtn.on { color: #F43F5E; }
  .N-stats { flex: none; }
  .N-spark { display: flex; align-items: flex-end; gap: 2px; height: 48px; }
  .N-spark i { flex: 1; border-radius: 2px 2px 0 0; background: color-mix(in srgb, #A78BFA 30%, var(--surface-2)); }
  .N-spark i.hot { background: linear-gradient(180deg, #A78BFA, color-mix(in srgb, #A78BFA 40%, transparent)); box-shadow: 0 0 8px -2px #A78BFA; }

  .N-listcard, .N-detail { min-height: 0; display: flex; flex-direction: column; }
  .N-listcard { padding: 8px; }
  .N-list { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 4px; padding: 1px; }
  .N-grp { display: flex; align-items: center; gap: 6px; padding: 6px 4px 2px; font: 800 10px var(--font-body); text-transform: uppercase; letter-spacing: .08em; color: var(--text-3); position: sticky; top: -1px; background: var(--surface-1); z-index: 1; }
  .N-grp em { font-style: normal; color: var(--text-2); }
  .N-row { --c: #22D3EE; width: 100%; text-align: left; display: flex; flex-direction: column; gap: 2px; padding: 6px 9px; border-radius: 9px; cursor: pointer; color: var(--text-2);
    background: var(--surface-2); border: 1px solid var(--border); border-left: 3px solid var(--c); font: 500 12px/1.35 var(--font-body); transition: border-color .15s, background .15s, color .15s; }
  .N-row:hover { color: var(--text-1); border-color: color-mix(in srgb, var(--c) 45%, var(--border)); border-left-color: var(--c); }
  .N-row.sel { color: var(--text-1); background: color-mix(in srgb, var(--c) 13%, var(--surface-2)); border-color: color-mix(in srgb, var(--c) 60%, transparent); }
  .N-row:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
  .N-row-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .N-row-top b { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .N-row.unread .N-row-top b { font-weight: 800; color: var(--text-1); }
  .N-row-top time { flex: none; font: 500 10.5px var(--font-mono); color: var(--text-3); }
  .N-unread { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--gold); box-shadow: 0 0 7px var(--gold); }
  .N-row-prev { color: var(--text-3); font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .N-detail { background: radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--oc) 12%, transparent), transparent 60%), var(--surface-1); border-color: color-mix(in srgb, var(--oc) 34%, var(--border)); }
  .N-d-head { flex: none; display: flex; flex-direction: column; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--border); }
  .N-d-title { margin: 0; font: 800 17px/1.25 var(--font-display); color: var(--text-1); }
  .N-d-chips { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .N-d-time { font-size: 11.5px; color: var(--text-3); }
  .N-d-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 2px; font-size: 13.5px; line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
  .N-d-body :global(code) { font-family: var(--font-mono); font-size: 12px; background: var(--surface-2); padding: 1px 5px; border-radius: 4px; }
  .N-d-body :global(a) { color: #7dd3fc; }
  .N-d-body :global(p) { margin: 0 0 8px; }
  .N-d-acts { flex: none; display: flex; gap: 8px; padding-top: 10px; border-top: 1px solid var(--border); }

  @media (max-width: 1200px) { .N-body { grid-template-columns: minmax(280px, 380px) minmax(0, 1fr); } .N-side { display: none; } }
  @media (max-width: 760px) { .N-body { grid-template-columns: minmax(0, 1fr); } .N-detail { display: none; } }
  @media (prefers-reduced-motion: reduce) { .N-kpi, .N-row { transition: none; } .N-kpi.alert { animation: none; } }
</style>
