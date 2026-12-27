<script lang="ts">
  // The Today page's chosen panels: suggestions, weather, shopping, money… One with nothing to say is not drawn as an
  // empty box; it is named in a line at the end. The choice is per browser, under the key the old Home page used, so
  // it carries over (its agenda, tasks, reminders and agents panels are part of Today itself now).
  // Loaded on demand by the page: the day and the team paint first.
  import { data, life, comms, house, finance, subscriptions, healthData } from '$lib/stores.js';
  import { rpcOrCall } from '$lib/ws.js';
  import Badge from '$shared/components/Badge.svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { fmtDate, formatCents, weatherEmoji, aqLabel, uvLabel } from '$shared/utils';
  import { checkShoppingItem, listEmailSuggestions, approveEmailSuggestion, dismissEmailSuggestion } from '$lib/api.js';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { t, dateLocale, type Translate } from '$lib/i18n/index.js';

  // ── Stores ──
  $: d = ($data as any);
  $: kpis = d?.kpis ?? {};
  $: crm = d?.crm ?? {};
  const unchecked = (it: { checked?: boolean | number }) => !it.checked;
  $: shopping = d?.shopping ?? {};
  $: lf = ($life as any);
  $: cm = ($comms as any);
  $: ho = ($house as any);
  $: fi = ($finance as any);
  $: su = ($subscriptions as any);
  $: he = ($healthData as any);

  // ── Weather (nested under .current) ──
  $: weather = lf?.weather;
  $: wCurrent = weather?.current;
  $: wDaily = weather?.daily ?? [];
  $: sunTimes = lf?.sunTimes;
  $: airQuality = lf?.airQuality;
  $: moonPhase = lf?.moonPhase;

  // ── Finance ──
  $: accounts = (fi?.accounts ?? []) as any[];
  $: totalBalance = accounts.reduce((s: number, a: any) => s + (a.balance_cents ?? 0), 0);
  $: monthExpenses = fi?.monthlySpending?.total_cents ?? 0;

  // ── Subscriptions ──
  $: activeSubs = su?.active ?? [];
  $: monthlySubsCost = su?.monthlyCost ?? 0;

  // ── Comms ──
  $: drafts = (cm?.drafts ?? []) as any[];
  $: recentSent = (cm?.recentSent ?? cm?.sent ?? []) as any[];

  // ── House ──
  $: overdueMaintenanceList = (ho?.overdueMaintenance ?? []) as any[];
  $: activeProjects = (ho?.activeProjects ?? []) as any[];
  $: openIncidents = (ho?.openIncidents ?? []) as any[];

  // ── Health ──
  $: lastMetrics = (he?.recentMetrics ?? []) as any[];


  // ── Which panels ──
  const ALL = ['suggestions', 'weather', 'shopping', 'finance', 'comms', 'crm', 'house', 'health'] as const;
  type PanelId = typeof ALL[number];
  const STORAGE_KEY = 'mtw-home-panels';
  let selected: PanelId[] = ['suggestions', 'weather'];
  let choosing = false;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (Array.isArray(saved)) selected = ALL.filter((id) => saved.includes(id));
  } catch { /* keep the default */ }
  function toggle(id: PanelId) {
    selected = selected.includes(id) ? selected.filter((p) => p !== id) : [...selected, id];
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(selected)); } catch { /* this tab keeps it */ }
  }

  $: quiet = {
    suggestions: !suggestionsLoading && !suggestionsList.length,
    weather: !wCurrent,
    shopping: !shopping.activeLists?.length && !shopping.lowStock?.length,
    finance: !accounts.length && !monthExpenses && !activeSubs.length,
    comms: !drafts.length && !recentSent.length,
    crm: !crm.byRelationship && !crm.recentInteractions?.length,
    house: !overdueMaintenanceList.length && !activeProjects.length && !openIncidents.length,
    health: !he?.todayMetrics?.length && !lastMetrics.length && !he?.upcomingAppointments?.length,
  } as Record<PanelId, boolean>;
  $: shown = selected.filter((id) => !quiet[id]);
  $: silent = selected.filter((id) => quiet[id]);

  /** Which plural key a count takes. */
  const plural = (n: number): 'one' | 'other' => (n === 1 ? 'one' : 'other');

  // Same steps as the shared `timeAgo`, with the text from the dictionary.
  function ago(iso: string | undefined | null, tr: Translate): string {
    if (!iso) return '?';
    try {
      const diff = Date.now() - new Date(iso).getTime();
      const secs = Math.floor(diff / 1000);
      if (secs < 60) return tr('home.ago.now');
      const mins = Math.floor(secs / 60);
      if (mins < 60) return tr('home.ago.min', { n: mins });
      const hours = Math.floor(mins / 60);
      if (hours < 24) return tr('home.ago.h', { n: hours });
      return tr('home.ago.d', { n: Math.floor(hours / 24) });
    } catch {
      return '?';
    }
  }

  // The shared `aqLabel` / `uvLabel` return an English label: map it to a key,
  // and show the label as it came when it is one this page does not know.
  const AQ_KEYS = {
    Good: 'home.weather.aq.good',
    Fair: 'home.weather.aq.fair',
    Moderate: 'home.weather.aq.moderate',
    Poor: 'home.weather.aq.poor',
    Hazardous: 'home.weather.aq.hazardous',
  } as const;
  const UV_KEYS = {
    Low: 'home.weather.uvi.low',
    Moderate: 'home.weather.uvi.moderate',
    High: 'home.weather.uvi.high',
    'Very High': 'home.weather.uvi.very_high',
    Extreme: 'home.weather.uvi.extreme',
  } as const;
  const aqText = (label: string, tr: Translate): string =>
    label in AQ_KEYS ? tr(AQ_KEYS[label as keyof typeof AQ_KEYS]) : label;
  const uvText = (label: string, tr: Translate): string =>
    label in UV_KEYS ? tr(UV_KEYS[label as keyof typeof UV_KEYS]) : label;

  const MOON_KEYS: Record<string, string> = {
    'New Moon': 'new', 'Waxing Crescent': 'waxing_crescent', 'First Quarter': 'first_quarter', 'Waxing Gibbous': 'waxing_gibbous',
    'Full Moon': 'full', 'Waning Gibbous': 'waning_gibbous', 'Last Quarter': 'last_quarter', 'Waning Crescent': 'waning_crescent',
  };
  const moonText = (phase: string, tr: Translate): string =>
    MOON_KEYS[phase] ? tr(`home.weather.moon.${MOON_KEYS[phase]}` as 'home.weather.moon.new') : phase;
  /** A bare `YYYY-MM-DD` is a local day: read as UTC it showed the day before, west of Greenwich. */
  const localDate = (s: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : s);

  // ── Actions ──
  let actionLoading: Record<string, boolean> = {};

  async function doAction(key: string, fn: () => Promise<unknown>) {
    actionLoading[key] = true;
    actionLoading = actionLoading;
    try {
      await fn();
      // Refresh data
      const d = await rpcOrCall('dashboard.full', {}, async () => {
        const r = await fetch('/api/dashboard');
        return r.ok ? r.json() : null;
      });
      if (d) data.set(d);
    } catch (e) {
      console.error('Action failed:', e);
    } finally {
      delete actionLoading[key];
      actionLoading = actionLoading;
    }
  }

  async function doCheckItem(itemId: string, checked: boolean) {
    await doAction('shop-' + itemId, () => checkShoppingItem(itemId, checked));
  }

  // ── AI Email Suggestions panel ──
  // Loads pending suggestions extracted from emails by EmailAnalysisService.
  interface Suggestion {
    id: string;
    type: 'task' | 'reminder' | 'contact' | 'shopping';
    payload: Record<string, unknown>;
    subject?: string;
    from_email?: string;
    created_at: string;
  }
  let suggestionsList: Suggestion[] = [];
  let suggestionsCounts = { task: 0, reminder: 0, contact: 0, shopping: 0 };
  let suggestionsTotal = 0;
  let suggestionsLoading = false;

  async function loadSuggestions() {
    suggestionsLoading = true;
    try {
      const r = await listEmailSuggestions(20) as {
        suggestions?: Suggestion[];
        counts?: typeof suggestionsCounts;
        total?: number;
      };
      suggestionsList = r?.suggestions ?? [];
      suggestionsCounts = r?.counts ?? suggestionsCounts;
      suggestionsTotal = r?.total ?? suggestionsList.length;
    } catch (e) {
      console.warn('loadSuggestions failed:', e);
    } finally {
      suggestionsLoading = false;
    }
  }

  async function doApproveSuggestion(s: Suggestion) {
    actionLoading['sug-' + s.id] = true;
    actionLoading = actionLoading;
    try {
      const r = await approveEmailSuggestion(s.id) as { ok?: boolean; error?: string };
      if (r?.ok) {
        // Optimistic remove + count adjustment so the panel feels snappy
        // without waiting for a full dashboard refresh.
        suggestionsList = suggestionsList.filter((x) => x.id !== s.id);
        if (suggestionsCounts[s.type] > 0) suggestionsCounts[s.type]--;
        if (suggestionsTotal > 0) suggestionsTotal--;
      } else {
        console.warn('approve failed:', r?.error);
      }
    } finally {
      delete actionLoading['sug-' + s.id];
      actionLoading = actionLoading;
    }
  }

  async function doDismissSuggestion(s: Suggestion) {
    actionLoading['sug-' + s.id] = true;
    actionLoading = actionLoading;
    try {
      await dismissEmailSuggestion(s.id);
      suggestionsList = suggestionsList.filter((x) => x.id !== s.id);
      if (suggestionsCounts[s.type] > 0) suggestionsCounts[s.type]--;
      if (suggestionsTotal > 0) suggestionsTotal--;
    } catch (e) {
      console.warn('dismiss failed:', e);
    } finally {
      delete actionLoading['sug-' + s.id];
      actionLoading = actionLoading;
    }
  }

  const SUG_ICON = { task: 'check', reminder: 'clock', contact: 'users', shopping: 'inbox' } as const;

  function suggestionTitle(s: Suggestion, tr: Translate): string {
    const p = s.payload as Record<string, string>;
    return (p.title || p.name) ?? tr('home.suggestions.untitled');
  }

  // Asked for only while the panel is chosen: who never opted in does not pay for the call.
  let asked = false;
  $: if (selected.includes('suggestions') && !asked) { asked = true; void loadSuggestions(); }

  let root: HTMLElement;
  onMount(() => {
    const close = (e: MouseEvent) => { if (choosing && !root.querySelector('.choose')?.contains(e.target as Node)) choosing = false; };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  });
</script>

<div class="panels" bind:this={root}>
  {#each shown as panelId (panelId)}
    {#if panelId === 'suggestions'}
    <section class="ol-card hp" style="--oc:#FBBF24">
      <div class="hp-head">
        <Icon name="spark" />
        <span class="hp-title">{$t('home.panel.suggestions')}</span>
        {#if suggestionsTotal > 0}
          <span class="hp-count">{suggestionsTotal}</span>
        {/if}
        <button class="hp-link" title={$t('home.suggestions.open_full')} aria-label={$t('home.suggestions.open_full')}
          on:click={() => goto('/mail/suggestions')}><Icon name="chev-r" size={14} /></button>
      </div>
      <div class="hp-body">
        {#if suggestionsLoading && suggestionsList.length === 0}
          <div class="hp-empty">{$t('home.suggestions.loading')}</div>
        {:else if suggestionsList.length === 0}
          <div class="hp-empty">{$t('home.suggestions.empty')}</div>
        {:else}
          <div class="sug-chips">
            {#if suggestionsCounts.task > 0}<span class="sug-chip"><Icon name="check" size={12} /> {$t(`home.suggestions.chip.tasks.${plural(suggestionsCounts.task)}`, { n: suggestionsCounts.task })}</span>{/if}
            {#if suggestionsCounts.reminder > 0}<span class="sug-chip"><Icon name="clock" size={12} /> {$t(`home.suggestions.chip.reminders.${plural(suggestionsCounts.reminder)}`, { n: suggestionsCounts.reminder })}</span>{/if}
            {#if suggestionsCounts.contact > 0}<span class="sug-chip"><Icon name="users" size={12} /> {$t(`home.suggestions.chip.contacts.${plural(suggestionsCounts.contact)}`, { n: suggestionsCounts.contact })}</span>{/if}
            {#if suggestionsCounts.shopping > 0}<span class="sug-chip"><Icon name="inbox" size={12} /> {suggestionsCounts.shopping}</span>{/if}
          </div>
          {#each suggestionsList.slice(0, 5) as s (s.id)}
            <div class="hp-row sug-row" title={s.subject ?? ''}>
              <span class="sug-icon"><Icon name={SUG_ICON[s.type]} size={14} /></span>
              <span class="hp-text">{suggestionTitle(s, $t)}</span>
              <div class="hp-actions">
                <button class="action-btn done-btn" title={$t('home.suggestions.approve')} aria-label={$t('home.suggestions.approve')}
                  disabled={actionLoading['sug-' + s.id]}
                  on:click={() => doApproveSuggestion(s)}><Icon name="check" size={14} /></button>
                <button class="action-btn" title={$t('home.suggestions.dismiss')} aria-label={$t('home.suggestions.dismiss')}
                  disabled={actionLoading['sug-' + s.id]}
                  on:click={() => doDismissSuggestion(s)}><Icon name="x" size={14} /></button>
              </div>
            </div>
          {/each}
          {#if suggestionsTotal > 5}
            <button class="sug-more" on:click={() => goto('/mail/suggestions')}>
              {$t('home.suggestions.see_all', { n: suggestionsTotal })}
            </button>
          {/if}
        {/if}
      </div>
    </section>
    {:else if panelId === 'weather'}
    <section class="ol-card hp" style="--oc:#2DD4BF">
      <div class="hp-head">
        <Icon name="sun" />
        <span class="hp-title">{lf?.city ?? $t('home.panel.weather')}</span>
      </div>
      <div class="hp-body">
        {#if !wCurrent}
          <div class="hp-empty">{$t('home.weather.empty')}</div>
        {:else}
          <div class="weather-hero">
            <span class="wh-emoji">{weatherEmoji(wCurrent.weatherCode ?? 0)}</span>
            <span class="wh-temp">{Math.round(wCurrent.temperature ?? 0)}°C</span>
            <span class="wh-feels">{$t('home.weather.feels', { n: Math.round(wCurrent.feelsLike ?? 0) })}</span>
          </div>
          <div class="weather-grid">
            <div class="wg-item">
              <span class="wg-label">{$t('home.weather.humidity')}</span>
              <span class="wg-val">{wCurrent.humidity ?? '—'}%</span>
            </div>
            <div class="wg-item">
              <span class="wg-label">{$t('home.weather.wind')}</span>
              <span class="wg-val">{Math.round(wCurrent.windSpeed ?? 0)} km/h</span>
            </div>
            {#if airQuality}
              {@const aq = aqLabel(airQuality.europeanAqi ?? 0)}
              <div class="wg-item">
                <span class="wg-label">{$t('home.weather.air')}</span>
                <span class="wg-val" style="color:{aq.c}">{aqText(aq.t, $t)}</span>
              </div>
            {/if}
            {#if wCurrent.uvIndex != null}
              {@const uv = uvLabel(wCurrent.uvIndex)}
              <div class="wg-item">
                <span class="wg-label">{$t('home.weather.uv')}</span>
                <span class="wg-val" style="color:{uv.c}">{uvText(uv.t, $t)}</span>
              </div>
            {/if}
          </div>
          {#if sunTimes}
            <div class="sun-row">
              <span><Icon name="sun" size={13} /> {sunTimes.sunrise?.slice(11,16) ?? '—'}</span>
              <span class="sun-sep">—</span>
              <span><Icon name="moon" size={13} /> {sunTimes.sunset?.slice(11,16) ?? '—'}</span>
              {#if moonPhase}
                <span class="moon-phase">{moonPhase.emoji ?? '🌑'} {moonText(moonPhase.phase ?? '', $t)}</span>
              {/if}
            </div>
          {/if}
          {#if wDaily.length > 0}
            <div class="mini-forecast">
              {#each wDaily.slice(0, 5) as day}
                <div class="mf-day">
                  <span class="mf-name">{localDate(day.date).toLocaleDateString($dateLocale, { weekday: 'short' })}</span>
                  <span class="mf-icon">{weatherEmoji(day.weatherCode ?? 0)}</span>
                  <span class="mf-temps">
                    <span class="mf-hi">{Math.round(day.tempMax ?? 0)}°</span>
                    <span class="mf-lo">{Math.round(day.tempMin ?? 0)}°</span>
                  </span>
                </div>
              {/each}
            </div>
          {/if}
        {/if}
      </div>
    </section>
    {:else if panelId === 'shopping'}
    <section class="ol-card hp" style="--oc:#FBBF24">
      <div class="hp-head">
        <Icon name="check" />
        <span class="hp-title">{$t('home.panel.shopping')}</span>
      </div>
      <div class="hp-body">
        {#if shopping.activeLists?.length}
          <div class="hp-section-label">{$t('home.shopping.active_lists')}</div>
          {#each shopping.activeLists.slice(0, 3) as list}
            <div class="hp-row">
              <span class="hp-text">{list.name}</span>
              <span class="hp-val-right">{list.checked ?? 0}/{list.total ?? list.items?.length ?? 0}</span>
            </div>
            {#if list.total > 0}
              <div class="mini-progress">
                <div class="mp-fill" style="width:{Math.round(((list.checked ?? 0) / (list.total || 1)) * 100)}%"></div>
              </div>
            {/if}
            <!-- Shopping list items with checkbox -->
            {#if list.items?.length}
              {#each list.items.filter(unchecked).slice(0, 4) as item}
                <div class="hp-row shop-item">
                  <button class="shop-check" title={$t('home.shopping.check_off')} aria-label={$t('home.shopping.check_off')}
                    disabled={actionLoading['shop-' + item.id]}
                    on:click={() => doCheckItem(item.id, true)}>○</button>
                  <span class="hp-text">{item.name}</span>
                  {#if item.quantity > 1}
                    <span class="hp-val-right">×{item.quantity}</span>
                  {/if}
                </div>
              {/each}
            {/if}
          {/each}
        {/if}
        {#if shopping.lowStock?.length}
          <div class="hp-section-label" style="margin-top:10px">{$t('home.shopping.low_stock', { n: shopping.lowStock.length })}</div>
          <div class="tag-cloud">
            {#each shopping.lowStock.slice(0, 12) as p}
              <span class="tag tag-orange">{p.name}</span>
            {/each}
          </div>
        {:else if !shopping.activeLists?.length}
          <div class="hp-empty">{$t('home.shopping.empty')}</div>
        {/if}
      </div>
    </section>
    {:else if panelId === 'finance'}
    <section class="ol-card hp" style="--oc:#34D399">
      <div class="hp-head">
        <Icon name="activity" />
        <span class="hp-title">{$t('home.panel.finance')}</span>
      </div>
      <div class="hp-body">
        {#if !fi}
          <div class="hp-empty">{$t('home.finance.empty')}</div>
        {:else}
          <div class="finance-hero">
            <div class="fh-block">
              <span class="fh-label">{$t('home.finance.balance')}</span>
              <span class="fh-val" class:positive={totalBalance >= 0} class:negative={totalBalance < 0}>{formatCents(totalBalance)}</span>
            </div>
            {#if monthExpenses}
              <div class="fh-block">
                <span class="fh-label">{$t('home.finance.this_month')}</span>
                <span class="fh-val negative">-{formatCents(monthExpenses)}</span>
              </div>
            {/if}
          </div>
          {#if accounts.length > 0}
            <div class="hp-section-label">{$t('home.finance.accounts')}</div>
            {#each accounts.slice(0, 5) as acc}
              <div class="hp-row">
                <span class="hp-text">{acc.name ?? acc.label}</span>
                <span class="hp-val-right" class:positive={acc.balance_cents >= 0} class:negative={acc.balance_cents < 0}>{formatCents(acc.balance_cents, acc.currency ?? 'EUR')}</span>
              </div>
            {/each}
          {/if}
          {#if activeSubs.length > 0}
            <div class="hp-section-label" style="margin-top:10px">{$t('home.finance.subscriptions')}</div>
            <div class="hp-row">
              <span class="hp-text">{$t(`home.finance.active_n.${plural(activeSubs.length)}`, { n: activeSubs.length })}</span>
              <span class="hp-val-right">{$t('home.finance.per_month', { amount: formatCents(monthlySubsCost) })}</span>
            </div>
          {/if}
        {/if}
      </div>
    </section>
    {:else if panelId === 'comms'}
    <section class="ol-card hp" style="--oc:#A78BFA">
      <div class="hp-head">
        <Icon name="mail" />
        <span class="hp-title">{$t('home.comms.title')}</span>
        {#if drafts.length > 0}
          <span class="hp-count">{$t(`home.comms.drafts_n.${plural(drafts.length)}`, { n: drafts.length })}</span>
        {/if}
      </div>
      <div class="hp-body">
        {#if drafts.length === 0 && recentSent.length === 0}
          <div class="hp-empty">{$t('home.comms.empty')}</div>
        {:else}
          {#if drafts.length > 0}
            <div class="hp-section-label">{$t('home.comms.drafts')}</div>
            {#each drafts.slice(0, 3) as c}
              <div class="hp-row">
                <span class="hp-text">{c.subject || $t('home.comms.no_subject')}</span>
                <Badge text={c.channel ?? 'email'} />
              </div>
            {/each}
          {/if}
          {#if recentSent.length > 0}
            <div class="hp-section-label" style="margin-top:8px">{$t('home.recent')}</div>
            {#each recentSent.slice(0, 4) as c}
              <div class="hp-row">
                <span class="hp-time">{ago(c.sent_at ?? c.updated_at, $t)}</span>
                <span class="hp-text">{c.subject || $t('home.comms.no_subject')}</span>
                <Badge text={$t('home.comms.sent')} variant="sent" />
              </div>
            {/each}
          {/if}
        {/if}
      </div>
    </section>
    {:else if panelId === 'crm'}
    <section class="ol-card hp" style="--oc:#2DD4BF">
      <div class="hp-head">
        <Icon name="users" />
        <span class="hp-title">{$t('home.panel.crm')}</span>
        <span class="hp-count">{crm.total ?? kpis.contacts?.total ?? 0}</span>
      </div>
      <div class="hp-body">
        {#if crm.byRelationship}
          <div class="crm-pills">
            {#each Object.entries(crm.byRelationship) as [rel, count]}
              <div class="crm-pill">
                <span class="cp-val">{count}</span>
                <span class="cp-label">{rel}</span>
              </div>
            {/each}
          </div>
        {/if}
        {#if crm.recentInteractions?.length}
          <div class="hp-section-label" style="margin-top:10px">{$t('home.recent')}</div>
          {#each crm.recentInteractions.slice(0, 5) as ix}
            <div class="hp-row">
              <span class="hp-time">{ago(ix.date, $t)}</span>
              <span class="hp-text">{ix.contact_name ?? ix.contact_id}</span>
              <Badge text={ix.type} />
            </div>
          {/each}
        {/if}
      </div>
    </section>
    {:else if panelId === 'house'}
    <section class="ol-card hp" style="--oc:#FB923C">
      <div class="hp-head">
        <Icon name="panel" />
        <span class="hp-title">{$t('home.panel.house')}</span>
        {#if overdueMaintenanceList.length > 0}
          <span class="hp-alert">{$t(`home.house.overdue_n.${plural(overdueMaintenanceList.length)}`, { n: overdueMaintenanceList.length })}</span>
        {/if}
      </div>
      <div class="hp-body">
        {#if !ho}
          <div class="hp-empty">{$t('home.house.empty')}</div>
        {:else}
          <div class="house-stats">
            <div class="hs-item">
              <span class="hs-num">{overdueMaintenanceList.length}</span>
              <span class="hs-lbl">{$t('home.house.maintenance')}</span>
            </div>
            <div class="hs-item">
              <span class="hs-num">{activeProjects.length}</span>
              <span class="hs-lbl">{$t('home.house.projects')}</span>
            </div>
            <div class="hs-item">
              <span class="hs-num" style={openIncidents.length > 0 ? 'color:var(--red)' : ''}>{openIncidents.length}</span>
              <span class="hs-lbl">{$t('home.house.incidents')}</span>
            </div>
          </div>
          {#if overdueMaintenanceList.length}
            <div class="hp-section-label">{$t('home.house.overdue_maintenance')}</div>
            {#each overdueMaintenanceList.slice(0, 4) as m}
              <div class="hp-row overdue-row">
                <span class="hp-text">{m.name}</span>
                <Badge text={m.priority ?? 'medium'} variant={m.priority ?? 'medium'} />
              </div>
            {/each}
          {/if}
          {#if openIncidents.length}
            <div class="hp-section-label" style="margin-top:8px">{$t('home.house.open_incidents')}</div>
            {#each openIncidents.slice(0, 3) as inc}
              <div class="hp-row {(inc.severity === 'emergency' || inc.severity === 'urgent') ? 'overdue-row' : ''}">
                <span class="hp-text">{inc.title}</span>
                <Badge text={inc.severity} variant={inc.severity} />
              </div>
            {/each}
          {/if}
        {/if}
      </div>
    </section>
    {:else if panelId === 'health'}
    <section class="ol-card hp" style="--oc:#FB7185">
      <div class="hp-head">
        <Icon name="activity" />
        <span class="hp-title">{$t('home.panel.health')}</span>
      </div>
      <div class="hp-body">
        {#if !he}
          <div class="hp-empty">{$t('home.health.empty')}</div>
        {:else}
          {#if he.todayMetrics?.length || lastMetrics.length}
            <div class="health-metrics">
              {#each (he.todayMetrics ?? lastMetrics).slice(0, 6) as m}
                <div class="hm-item">
                  <span class="hm-val">{m.value}{m.unit ? ` ${m.unit}` : ''}</span>
                  <span class="hm-type">{m.type ?? m.metric_type}</span>
                </div>
              {/each}
            </div>
          {:else}
            <div class="hp-empty">{$t('home.health.no_metrics')}</div>
          {/if}
          {#if he.upcomingAppointments?.length}
            <div class="hp-section-label" style="margin-top:10px">{$t('home.health.upcoming')}</div>
            {#each he.upcomingAppointments.slice(0, 3) as apt}
              <div class="hp-row">
                <span class="hp-time">{fmtDate(apt.date ?? apt.appointment_date)}</span>
                <span class="hp-text">{apt.title ?? apt.doctor ?? apt.description}</span>
              </div>
            {/each}
          {/if}
        {/if}
      </div>
    </section>
    {/if}
  {/each}
  <div class="foot">
    {#if silent.length}<p>{$t('home.panels.quiet')}: {silent.map((id) => $t(`home.panel.${id}`)).join(' · ')}</p>{/if}
    <div class="choose">
      <button class="ol-btn ghost" aria-expanded={choosing} on:click={() => (choosing = !choosing)}><Icon name="sliders" size={14} /> {$t('home.panels.title')}</button>
      {#if choosing}
        <div class="menu" role="group" aria-label={$t('home.panels.choose')}>
          <p>{$t('home.panels.choose')}</p>
          {#each ALL as id (id)}
            <label><input type="checkbox" checked={selected.includes(id)} on:change={() => toggle(id)} /> {$t(`home.panel.${id}`)}</label>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .panels { height: 100%; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; display: flex; flex-direction: column; gap: 10px; }
  .hp { flex: none; padding: 12px 14px; gap: 8px; }
  .hp-head { display: flex; align-items: center; gap: 8px; color: color-mix(in srgb, var(--oc) 75%, white); }
  .hp-title { flex: 1; min-width: 0; font: 700 14px/1.2 var(--font-display); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 2px 4px 4px; }
  .foot > p { margin: 0; font-size: 12.5px; color: var(--text-3); }
  .choose { position: relative; margin-left: auto; }
  .menu { position: absolute; right: 0; bottom: calc(100% + 6px); z-index: 20; width: 230px; padding: 10px; border-radius: 12px; background: var(--surface-2); border: 1px solid var(--border-h); box-shadow: 0 16px 40px -12px rgba(0,0,0,.7); }
  .menu p { margin: 0 4px 6px; font-size: 12px; color: var(--text-3); }
  .menu label { display: flex; align-items: center; gap: 9px; min-height: 32px; padding: 0 6px; border-radius: 7px; font-size: 13px; cursor: pointer; }
  .menu label:hover { background: var(--surface-3); }
  .menu input { accent-color: var(--gold); }
  .hp-count {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--text-3);
    background: var(--surface-2);
    padding: 2px 8px;
    border-radius: 10px;
  }
  .hp-alert {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--red);
    background: rgba(240, 71, 112, 0.12);
    padding: 2px 8px;
    border-radius: 10px;
    font-weight: 600;
  }


  .hp-empty {
    text-align: center;
    color: var(--text-3);
    font-size: 13px;
    padding: 24px 0;
  }

  .hp-section-label {
    font-size: 11.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--text-3);
    margin-bottom: 6px;
    margin-top: 4px;
  }

  .hp-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
    font-size: 13px;
  }
  .hp-row:last-child { border-bottom: none; }

  .overdue-row {
    background: rgba(240, 71, 112, 0.04);
    margin: 0 -16px;
    padding-left: 16px;
    padding-right: 16px;
    border-left: 2px solid var(--red);
  }

  .hp-time {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--text-3);
    white-space: nowrap;
    flex-shrink: 0;
    min-width: 50px;
  }

  .hp-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-1);
  }

  .hp-val-right {
    font-family: var(--font-mono);
    font-size: 13px;
    color: var(--text-2);
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* ── Action Buttons ──────────────────────────── */
  .hp-actions {
    display: flex;
    gap: 4px;
    flex-shrink: 0;
    margin-left: auto;
  }
  .action-btn {
    width: 28px;
    height: 28px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface-2);
    color: var(--text-3);
    font-size: 12px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s;
    padding: 0;
    line-height: 1;
  }
  .action-btn:hover:not(:disabled) {
    border-color: var(--border-h);
    color: var(--text-1);
    background: var(--surface-3);
  }
  .action-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .action-btn.done-btn:hover:not(:disabled) {
    border-color: var(--green);
    color: var(--green);
    background: rgba(61, 214, 140, 0.1);
  }

  /* ── AI Suggestions panel ────────────────────── */
  .hp-link {
    margin-left: 4px;
    background: transparent;
    border: 1px solid var(--surface-3);
    color: var(--text-2);
    font-size: 12px;
    padding: 1px 6px;
    border-radius: 4px;
    cursor: pointer;
    line-height: 1;
  }
  .hp-link:hover {
    border-color: var(--gold);
    color: var(--gold);
  }
  .sug-chips {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    margin: 4px 0 8px;
  }
  .sug-chip { display: inline-flex; align-items: center; gap: 5px;
    background: var(--surface-3);
    color: var(--text-2);
    font-size: 11.5px;
    padding: 2px 7px;
    border-radius: 9px;
    white-space: nowrap;
  }
  .sug-row { gap: 6px; }
  .sug-icon {
    width: 18px;
    text-align: center;
    font-size: 13px;
    color: var(--text-2);
    flex-shrink: 0;
  }
  .sug-more {
    width: 100%;
    margin-top: 6px;
    padding: 4px;
    background: transparent;
    border: 1px dashed var(--surface-3);
    color: var(--text-2);
    font-size: 12px;
    border-radius: 4px;
    cursor: pointer;
  }
  .sug-more:hover {
    border-color: var(--gold);
    color: var(--gold);
  }

  /* ── Shopping check ──────────────────────────── */
  .shop-item { padding-left: 8px; }
  .shop-check {
    width: 20px;
    height: 20px;
    border: 1px solid var(--border-h);
    border-radius: 50%;
    background: none;
    color: var(--text-3);
    font-size: 13px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    flex-shrink: 0;
    transition: all 0.15s;
  }
  .shop-check:hover:not(:disabled) {
    border-color: var(--green);
    color: var(--green);
    background: rgba(61, 214, 140, 0.1);
  }
  .shop-check:disabled { opacity: 0.4; cursor: default; }

  /* ── Weather ─────────────────────────────────── */
  .weather-hero {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 12px;
  }
  .wh-emoji { font-size: 28px; }
  .wh-temp {
    font-family: var(--font-display);
    font-size: 32px;
    font-weight: 700;
    color: var(--text-1);
    line-height: 1;
  }
  .wh-feels {
    font-size: 13px;
    color: var(--text-3);
  }
  .weather-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
    margin-bottom: 12px;
  }
  .wg-item { text-align: center; }
  .wg-label { display: block; font-size: 11.5px; color: var(--text-3); text-transform: uppercase; margin-bottom: 2px; }
  .wg-val { font-family: var(--font-mono); font-size: 13px; font-weight: 600; color: var(--text-1); }

  .sun-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
    padding: 8px 0;
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    margin-bottom: 10px;
  }
  .sun-sep { color: var(--text-3); }
  .moon-phase { margin-left: auto; font-size: 12px; color: var(--text-3); }

  .mini-forecast {
    display: flex;
    gap: 6px;
  }
  .mf-day {
    flex: 1;
    text-align: center;
    padding: 6px 2px;
    background: var(--surface-2);
    border-radius: 8px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .mf-name { font-size: 11.5px; color: var(--text-3); font-weight: 600; text-transform: uppercase; }
  .mf-icon { font-size: 16px; line-height: 1; }
  .mf-temps { font-family: var(--font-mono); font-size: 11.5px; }
  .mf-hi { color: var(--text-1); font-weight: 600; }
  .mf-lo { color: var(--text-3); margin-left: 2px; }

  /* ── Finance ─────────────────────────────────── */
  .finance-hero {
    display: flex;
    gap: 20px;
    margin-bottom: 12px;
  }
  .fh-block { flex: 1; }
  .fh-label { display: block; font-size: 11.5px; color: var(--text-3); text-transform: uppercase; margin-bottom: 4px; }
  .fh-val {
    font-family: var(--font-display);
    font-size: 22px;
    font-weight: 700;
    color: var(--text-1);
    line-height: 1;
  }
  .positive { color: var(--green) !important; }
  .negative { color: var(--red) !important; }

  /* ── CRM Pills ──────────────────────────────── */
  .crm-pills {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .crm-pill {
    background: var(--surface-2);
    border-radius: 8px;
    padding: 6px 12px;
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 60px;
  }
  .cp-val {
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 700;
    color: var(--text-1);
  }
  .cp-label { font-size: 11px; color: var(--text-3); text-transform: uppercase; letter-spacing: 0.3px; }

  /* ── House Stats ─────────────────────────────── */
  .house-stats {
    display: flex;
    gap: 12px;
    margin-bottom: 12px;
  }
  .hs-item {
    flex: 1;
    text-align: center;
    background: var(--surface-2);
    border-radius: 8px;
    padding: 8px 6px;
  }
  .hs-num {
    display: block;
    font-family: var(--font-display);
    font-size: 20px;
    font-weight: 700;
    color: var(--text-1);
    line-height: 1.2;
  }
  /* urgent coloring applied via inline style */
  .hs-lbl { font-size: 11px; color: var(--text-3); text-transform: uppercase; }

  /* ── Shopping ─────────────────────────────────── */
  .mini-progress {
    height: 3px;
    background: var(--surface-3);
    border-radius: 2px;
    overflow: hidden;
    margin: 2px 0 6px;
  }
  .mp-fill {
    height: 100%;
    background: var(--green);
    border-radius: 2px;
    transition: width 0.5s ease;
  }
  .tag-cloud { display: flex; flex-wrap: wrap; gap: 4px; }
  .tag {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 10px;
    font-size: 11.5px;
    font-weight: 600;
    font-family: var(--font-mono);
  }
  .tag-orange { background: rgba(240,136,62,.12); color: var(--orange); }

  /* ── Health ──────────────────────────────────── */
  .health-metrics {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }
  .hm-item {
    text-align: center;
    background: var(--surface-2);
    border-radius: 8px;
    padding: 8px 4px;
  }
  .hm-val {
    display: block;
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 700;
    color: var(--text-1);
  }
  .hm-type { font-size: 11px; color: var(--text-3); text-transform: uppercase; }

  .panels :global(svg) { flex: none; display: inline-block; vertical-align: -2px; }
</style>
