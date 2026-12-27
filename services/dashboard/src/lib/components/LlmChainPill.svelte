<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { wsConnected } from '$lib/stores.js';
  import { t } from '$lib/i18n';
  import { rpcPost } from '$lib/api';
  import { modelFamily } from '$lib/claude-accounts.js';
  import {
    fmtSince, fmtCountdown, fmtElapsed, oldestInFlight, inFlightTotal, chainPollMs,
    retiredModel, callsForLink, usageForLink, utcDay, fmtTokens, fmtCost,
    type ChainData, type ChainLink, type LlmCall, type UsageRow, type LinkUsage,
  } from '$lib/llm-chain.js';
  import { modelColor, scoreBand, shortModel } from '$lib/components/bench/model.js';
  import ProviderUsage from '$lib/components/llm/ProviderUsage.svelte';
  import { meteredAt } from '$lib/provider-usage.js';

  // ── LIVE pill: the stream status, and the models LifeKernl is running on ─────
  // The pill carries one dot per model of the chain, in the color the bench
  // gives that provider. The popover lists them with their health, the calls
  // running on each right now and the score each one got in the latest bench
  // run; a row opens in place onto everything the kernel knows about that link.
  let liveOpen = false;
  let chainData: ChainData | null = null;
  let chainErr = '';
  let chainLoading = false;
  /** Latest bench total per "<slug>/<model>", and per slug for a link with no explicit model. */
  let scores: Record<string, number> = {};

  /** The open row, by chain position; one at a time. */
  let openIdx: number | null = null;
  let detail: { key: string; calls: LlmCall[]; usage: LinkUsage | null; err: string; loading: boolean } | null = null;
  /** Ticks once a second while the popover shows something running. */
  let now = Date.now();

  const linkKey = (l: ChainLink, i: number) => `${i}:${l.slug}:${l.model}`;

  /** `quiet`: a background poll keeps the last good chain on a hiccup instead of blanking the list. */
  async function loadChain(quiet = false) {
    if (!quiet) { chainLoading = true; chainErr = ''; }
    try {
      const r = await fetch('/api/llm/chain');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      chainData = await r.json();
      chainErr = '';
    } catch (err) {
      if (!quiet || !chainData) {
        chainErr = err instanceof Error ? err.message : String(err);
        chainData = null;
      }
    } finally { chainLoading = false; }
  }
  async function loadScores() {
    try {
      const ov = await rpcPost('bench.overview');
      const next: Record<string, number> = {};
      for (const m of ov?.latest?.models ?? []) {
        if (typeof m.total !== 'number') continue;
        next[`${m.slug}/${m.model}`] = m.total;
        next[m.slug] ??= m.total;
      }
      scores = next;
    } catch { /* no bench yet, or the kernel predates it: no scores */ }
  }

  async function getJson<T>(url: string): Promise<T> {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  /**
   * The call log and the usage rollup of one link. The driver files a call
   * under the link's own slug and the adapters under the catalog slug, so a
   * link whose two differ ("claude_code" / "claude-code") reads both.
   */
  async function loadDetail(link: ChainLink, i: number) {
    const key = linkKey(link, i);
    if (detail?.key !== key) detail = { key, calls: [], usage: null, err: '', loading: true };
    const slugs = [...new Set([link.logSlug ?? link.slug, link.slug])];
    const day = utcDay();
    try {
      const [calls, usage] = await Promise.all([
        Promise.all(slugs.map((s) => getJson<{ calls: LlmCall[] }>(`/api/llm/calls?slug=${encodeURIComponent(s)}&limit=60`))),
        Promise.all(slugs.map((s) => getJson<{ rows: UsageRow[] }>(`/api/llm/usage?slug=${encodeURIComponent(s)}&from=${day}&to=${day}&group=model`))),
      ]);
      if (detail?.key !== key) return; // another row opened meanwhile
      detail = {
        key, err: '', loading: false,
        calls: callsForLink(calls.flatMap((c) => c.calls ?? []), link, 8),
        usage: usageForLink(usage.flatMap((u) => u.rows ?? []), link),
      };
    } catch (err) {
      if (detail?.key !== key) return;
      detail = { ...detail, err: err instanceof Error ? err.message : String(err), loading: false };
    }
  }

  // ── Claude accounts: how much of each subscription is used (5 h window, week, per-model week) ──
  type UsageWin = { key: 'session' | 'weekly' | 'model'; model?: string; pct: number; severity: string; resetsAt: string | null; blocking: boolean };
  type KernelLimit = { model: string; until: string; detail?: string };
  type ListedAccount = { id: string; label: string; connected: boolean; primary: boolean; down?: boolean; limits?: KernelLimit[]; identity?: { email?: string; organizationName?: string } | null };
  type AccRow = {
    id: string; name: string; email: string; org: string; primary: boolean; plan: string | null; windows: UsageWin[]; at: string; error?: string;
    down: boolean; limits: KernelLimit[];
  };
  let accounts: AccRow[] = [];
  let accLoading = false;
  let accErr = '';
  let accReadAt = 0;
  const ACC_EVERY = 60_000;
  const ACC_URL = '/api/llm/claude-code/accounts';
  function rowsOf(list: ListedAccount[], prev: AccRow[], usage?: Map<string, { plan: string | null; windows: UsageWin[]; at: string; error?: string }>): AccRow[] {
    const old = new Map(prev.map((a) => [a.id, a]));
    return list.filter((a) => a.connected).map((a) => {
      const u = usage?.get(a.id) ?? old.get(a.id);
      const email = a.identity?.email ?? '';
      return {
        id: a.id, name: a.label || email.split('@')[0] || a.id, email, org: a.identity?.organizationName ?? '', primary: a.primary,
        plan: u?.plan ?? null, windows: u?.windows ?? [], at: u?.at ?? '', error: u?.error, down: !!a.down, limits: a.limits ?? [],
      };
    });
  }
  async function loadAccounts(force = false) {
    if (accLoading || (!force && Date.now() - accReadAt < ACC_EVERY)) return;
    accLoading = true;
    try {
      const [list, usage] = await Promise.all([
        getJson<{ accounts: ListedAccount[] }>(ACC_URL),
        getJson<{ accounts: Array<{ id: string; usage: { plan: string | null; windows: UsageWin[]; at: string; error?: string } }> }>(`/api/llm/claude-code/usage${force ? '?refresh=1' : ''}`),
      ]);
      accErr = '';
      accounts = rowsOf(list.accounts, accounts, new Map(usage.accounts.map((u) => [u.id, u.usage])));
      accReadAt = Date.now();
    } catch (err) {
      accErr = err instanceof Error ? err.message : String(err);
    }
    finally { accLoading = false; }
  }

  // ── What each row shows ──
  const liveLimits = (a: AccRow) => a.limits.filter((l) => Date.parse(l.until) > Date.now());
  /** The columns: the 5-hour window, the week, then each per-model week any account has, in that order. */
  $: accCols = (() => {
    const models: string[] = [];
    for (const a of accounts) for (const w of a.windows) if (w.key === 'model' && w.model && !models.includes(w.model)) models.push(w.model);
    const has = (k: string) => accounts.some((a) => a.windows.some((w) => w.key === k));
    return [...(has('session') ? ['session'] : []), ...(has('weekly') ? ['weekly'] : []), ...models.map((m) => `model:${m}`)];
  })();
  const colLabel = (c: string, tr: (k: string) => string) => (c === 'session' ? tr('live.acc.session') : c === 'weekly' ? tr('live.acc.weekly') : modelFamily(c.slice(6)));
  const winOf = (a: AccRow, c: string) => a.windows.find((w) => (c.startsWith('model:') ? w.key === 'model' && w.model === c.slice(6) : w.key === c));
  $: accAt = accounts.reduce((m, a) => Math.max(m, a.at ? Date.parse(a.at) : 0), 0);
  const barColor = (w: UsageWin) => (w.blocking || w.pct >= 90 ? '#F43F5E' : w.pct >= 70 ? '#FBBF24' : '#34D399');
  /** "en 27 min", "a las 05:10", "jue 17:00". */
  function when(iso: string | null): string {
    if (!iso) return '';
    const d = new Date(iso), ms = d.getTime() - Date.now();
    if (ms <= 0) return '—';
    if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))} min`;
    const sameDay = d.toDateString() === new Date().toDateString();
    return d.toLocaleString(undefined, sameDay ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  }
  // The kernel knows the rotation and its model-specific exceptions. Usage
  // percentages can lag behind and never determine the next account here.
  function accState(a: AccRow, link: ChainLink, tr: (k: string, v?: Record<string, string>) => string) {
    const ids = link.eligibleAccountIds;
    const state = (tone: string, text: string) => ({ tone, text, full: text });
    if (a.down) return state('bad', tr('live.acc.down'));
    if (ids?.[0] === a.id) return state('on', tr('llm.next_account'));
    if (ids?.includes(a.id)) return state('idle', tr('live.acc.free'));
    const limit = liveLimits(a).filter((l) => l.model === '*' || l.model === link.model ||
      l.model.startsWith('claude-' + link.model + '-')).sort((x, y) => y.until.localeCompare(x.until))[0];
    if (limit) return state('warn', tr('live.acc.resets', { t: when(limit.until) }));
    if (ids || a.windows.some((w) => w.blocking)) return state('bad', tr('live.acc.blocked'));
    return state('idle', '—');
  }

  function toggleRow(link: ChainLink, i: number) {
    if (openIdx === i) { openIdx = null; detail = null; return; }
    openIdx = i;
    loadDetail(link, i);
  }

  // One poll at a time: each run schedules the next when it settles, faster
  // while the popover is open on something running.
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let pendingRefresh = false;
  let destroyed = false;
  async function poll(quiet = true) {
    if (polling) return;
    polling = true;
    clearTimeout(pollTimer);
    try {
      await loadChain(quiet);
      if (liveOpen && links.some(isClaudeCode)) void loadAccounts();
      const link = openIdx !== null ? links[openIdx] : undefined;
      if (liveOpen && link) await loadDetail(link, openIdx as number);
    } finally {
      polling = false;
      if (!destroyed) pollTimer = setTimeout(() => poll(), pendingRefresh ? 0 : chainPollMs(liveOpen, running));
      pendingRefresh = false;
    }
  }

  function toggleLive() {
    liveOpen = !liveOpen;
    if (liveOpen) { now = Date.now(); poll(false); loadScores(); }
    else { openIdx = null; detail = null; }
  }
  function refresh() {
    void poll(false);
    void loadScores();
    if (links.some(isClaudeCode)) void loadAccounts(true);
    for (const u of Object.values(usageTables)) void u?.load();
  }
  function orderChanged() {
    accReadAt = 0;
    if (polling) pendingRefresh = true;
    else void poll();
  }
  onMount(() => {
    void poll(false);
    window.addEventListener('kernl:llm-order', orderChanged);
    return () => window.removeEventListener('kernl:llm-order', orderChanged);
  });
  onDestroy(() => { destroyed = true; clearTimeout(pollTimer); clearInterval(clock); });

  // Svelte action — closes the popover when the user clicks anywhere
  // outside its wrapper. Inlined here because it's the only consumer.
  function clickOutside(node: HTMLElement, onOutside: () => void) {
    function handle(ev: MouseEvent) {
      if (node && !node.contains(ev.target as Node)) onOutside();
    }
    document.addEventListener('mousedown', handle, true);
    return { destroy() { document.removeEventListener('mousedown', handle, true); } };
  }
  function close() { liveOpen = false; openIdx = null; detail = null; }
  function onKey(ev: KeyboardEvent) { if (liveOpen && ev.key === 'Escape') close(); }

  $: links = chainData ? [chainData.primary, ...chainData.fallbacks] : [];
  $: limitedLinks = links.filter((link) => link.retirement || !['active', 'standby'].includes(link.status));
  $: running = inFlightTotal(links);
  // A chain that changed shape under an open row closes it rather than show another link's data.
  $: if (openIdx !== null && detail && (!links[openIdx] || linkKey(links[openIdx], openIdx) !== detail.key)) { openIdx = null; detail = null; }

  // The clock only runs while there is a timer on screen to move.
  let clock: ReturnType<typeof setInterval> | undefined;
  $: ticking = liveOpen && running > 0;
  $: if (ticking && !clock) { now = Date.now(); clock = setInterval(() => (now = Date.now()), 1000); }
  $: if (!ticking && clock) { clearInterval(clock); clock = undefined; }

  const scoreOf = (l: ChainLink) => scores[`${l.slug}/${l.model}`] ?? scores[l.slug];
  const STATUS_TONE: Record<ChainLink['status'], string> = {
    active: '#34D399', standby: '#94A3B8', 'no-key': '#64748B', quota: '#FBBF24', 'rate-limit': '#FBBF24', auth: '#F43F5E', degraded: '#FB923C',
  };
  const isClaudeCode = (l: ChainLink) => /^claude[-_]code$/.test(l.logSlug ?? l.slug);
  $: metered = meteredAt(links.map((l) => l.logSlug ?? l.slug));
  const usageTables: Record<string, ProviderUsage | undefined> = {};
</script>

<svelte:window on:keydown={onKey} />

<div class="live-pill-wrap" use:clickOutside={() => { if (liveOpen) close(); }}>
  <button
    type="button"
    class="ws-pill ws-pill-btn"
    class:connected={$wsConnected}
    class:open={liveOpen}
    class:busy={running > 0}
    on:click={toggleLive}
    aria-expanded={liveOpen}
    title={running > 0 ? `${$t('live.pillTitle')} · ${$t('live.pillRunning', { n: running })}` : $t('live.pillTitle')}
  >
    <span class="ws-dot"></span>
    <span class="ws-label">{$wsConnected ? 'LIVE' : 'POLL'}</span>
    {#if limitedLinks.length}<span class="lc-alert" title={limitedLinks.map((l) => `${l.model || l.slug}: ${l.retirement?.date ?? l.status}`).join(' · ')}>⚠ {limitedLinks.length}</span>{/if}
    {#if links.length}
      <span class="lc-dots" aria-hidden="true">
        {#each links.slice(0, 4) as l, i (l.slug + i)}<i style="background:{modelColor(l.slug)};color:{modelColor(l.slug)}" class:dim={l.status !== 'active' && l.status !== 'standby'} class:hot={(l.inFlight?.length ?? 0) > 0}></i>{/each}
      </span>
    {/if}
    {#if running > 0}<span class="lc-pill-count" aria-hidden="true">{running}</span>{/if}
  </button>
  {#if liveOpen}
    <div class="lc-pop" role="dialog" aria-label={$t('live.title')}>
      <header class="lc-head">
        <div>
          <div class="lc-title">{$t('live.title')}</div>
          <div class="lc-sub">
            {$t('llm.live_order')}
            {#if running > 0}<span class="lc-sub-run" aria-live="polite"><i></i>{$t('live.running', { n: running })}</span>{/if}
          </div>
        </div>
        <button type="button" class="lc-refresh" on:click={refresh} title={$t('llm.live_reload')} aria-label={$t('llm.live_reload')} disabled={chainLoading || accLoading}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5" /></svg>
        </button>
      </header>
      {#if chainLoading && !chainData}
        <div class="lc-empty">{$t('live.loading')}</div>
      {:else if chainErr}
        <div class="lc-empty lc-err">{$t('live.error', { err: chainErr })}</div>
      {:else if !links.length}
        <div class="lc-empty">{$t('live.empty')}</div>
      {:else}
        <ul class="lc-list">
          {#each links as link, i (link.slug + ':' + link.model + ':' + i)}
            {@const c = modelColor(link.slug)}
            {@const sc = scoreOf(link)}
            {@const busy = (link.inFlight?.length ?? 0) > 0}
            {@const oldest = oldestInFlight(link)}
            {@const isOpen = openIdx === i}
            {@const retired = retiredModel(link)}
            {@const notice = link.retirement}
            {@const nextAccount = accounts.find((a) => a.id === link.eligibleAccountIds?.[0])}
            <li class="lc-row" class:busy class:open={isOpen} style="--c:{c};--tone:{STATUS_TONE[link.status]}">
              <div class="lc-line">
                <button
                  type="button"
                  class="lc-toggle"
                  aria-expanded={isOpen}
                  aria-controls="lc-detail-{i}"
                  title={$t('live.expand')}
                  on:click={() => toggleRow(link, i)}
                >
                  <span class="lc-rank" title={i === 0 ? $t('live.primary') : $t('live.fallback', { n: i })}>{i === 0 ? '★' : i}</span>
                  <span class="lc-dot"></span>
                  <span class="lc-main">
                    <span class="lc-model" title={link.model}>{link.model ? shortModel(link.model) : $t('live.defaultModel')}</span>
                    <span class="lc-meta">
                      <span class="lc-prov">{link.slug}</span>
                      {#if notice}
                        <span class="lc-warn">{$t(notice.retired ? 'llm.live.past' : 'llm.live.until', { date: notice.date })}</span>
                      {:else if link.latencyMs !== undefined}
                        <span title={$t('live.d.latency')}>{Math.round(link.latencyMs)} ms</span>
                      {/if}
                      {#if link.blockedForMs && link.blockedForMs > 0}<span class="lc-warn">{$t('live.retryIn', { t: fmtCountdown(link.blockedForMs) })}</span>{/if}
                    </span>
                    {#if isClaudeCode(link) && accounts.length && link.eligibleAccountIds}
                      <span class="lc-routing">
                        {$t('llm.eligible', { ready: link.eligibleAccountIds.length, total: accounts.length })}
                        {#if nextAccount} · {$t('llm.next', { name: nextAccount.name })}{/if}
                      </span>
                    {/if}
                  </span>
                  {#if busy}
                    <span class="lc-run" title={(link.inFlight ?? []).map((f) => f.caller || $t('live.d.noCaller')).join(' · ')}>
                      <b>{$t('live.running', { n: link.inFlight?.length ?? 0 })}</b>
                      {#if oldest}<span class="lc-clock">{fmtElapsed(now - oldest)}</span>{/if}
                    </span>
                  {/if}
                  <span class="lc-status" class:attention={retired}>{retired ? $t('llm.live.retired') : $t(`live.status.${link.status}`)}</span>
                  <svg class="lc-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </button>
                {#if sc !== undefined}
                  <a class="lc-score" href="/bench" on:click={close} title={$t('live.benchScore')} style="--band:{scoreBand(sc)}">{Math.round(sc)}</a>
                {:else}
                  <span class="lc-score none" title={$t('live.noScore')}></span>
                {/if}
              </div>
              {#if isOpen && isClaudeCode(link) && accErr}<div class="acc-wait lc-err" role="alert">{accErr}</div>{/if}
              {#if isOpen && isClaudeCode(link) && accounts.length}
                <section class="acc" aria-label={$t('live.acc.title')} style="--n:{accCols.length}">
                  <!-- This scroll region must be reachable with the keyboard on small screens. -->
                  <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
                  <div class="acc-scroll" tabindex="0" role="region" aria-label={$t('live.acc.sub')}>
                    <div class="acc-grid acc-cap">
                      <span class="acc-cap-t">{$t('llm.accounts_order')}</span>
                      {#each accCols as c (c)}<span class="acc-cap-c">{colLabel(c, $t)}</span>{/each}
                    </div>
                    <ol class="acc-list">
                      {#each accounts as a, n (a.id)}
                        {@const st = accState(a, link, $t)}
                        <li class="acc-row acc-grid tone-{st.tone}">
                          <span class="acc-rank" title={n === 0 ? $t('live.acc.primary') : ''}>{n + 1}</span>
                          <div class="acc-id" title={[a.email, a.org].filter(Boolean).join(' · ')}>
                            <div class="acc-name"><span>{a.name}</span>{#if a.plan}<em class="acc-plan">{a.plan}</em>{/if}</div>
                            <div class="acc-state" title={st.full}><i></i><span>{st.text}</span></div>
                          </div>
                          {#each accCols as c (c)}
                            {@const w = winOf(a, c)}
                            {#if w}
                              <div class="acc-m" class:hot={w.blocking} style="--b:{barColor(w)}"
                                title="{colLabel(c, $t)}: {w.pct}%{w.resetsAt ? ` · ${new Date(w.resetsAt).toLocaleString()}` : ''}">
                                <div class="acc-m-top"><b>{w.pct}<small>%</small></b><span>{w.resetsAt ? when(w.resetsAt) : $t('live.acc.notRunning')}</span></div>
                                <span class="acc-track"><i style="width:{Math.min(100, Math.max(w.pct, 1.5))}%"></i></span>
                              </div>
                            {:else}
                              <div class="acc-m none">—</div>
                            {/if}
                          {/each}
                          {#if a.error}<div class="acc-err" title={a.error}>⚠ {a.error}</div>{/if}
                        </li>
                      {/each}
                    </ol>
                  </div>
                  <div class="acc-foot">
                    <span>{#if accAt}{$t('live.acc.read', { t: new Date(accAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) })}{/if}</span>
                    <a href="/settings?section=ai&card=providers" on:click={close}>{$t('live.acc.manage')} →</a>
                  </div>
                </section>
              {:else if isOpen && isClaudeCode(link) && accLoading}
                <div class="acc acc-wait">{$t('live.acc.loading')}</div>
              {/if}
              {#if isClaudeCode(link) && link.status === 'auth'}
                <a class="lc-reconnect" href="/settings?section=ai&card=providers" on:click={close}>{$t('agent.failure.reconnect_claude')} →</a>
              {/if}
              {#if link.resetsAt && !isOpen}<div class="lc-reason lc-pad">{$t('live.resetsAt', { t: new Date(link.resetsAt).toLocaleString() })}</div>{/if}

              {#if isOpen}
                <div class="lc-detail" id="lc-detail-{i}">
                  {#if link.model && shortModel(link.model) !== link.model}<div class="lc-id">{link.model}</div>{/if}
                  {#if notice || link.reason}
                    <div class="lc-action">
                      <div>
                        {#if retired || notice}
                          {#if notice?.replacement}<strong>{link.model} → {notice.replacement}</strong>
                          {:else if retired}{$t('llm.live.retired_hint')}
                          {:else}{$t('llm.live.until', { date: notice?.date ?? '' })}{/if}
                        {/if}
                        {#if link.reason}
                          <details>
                            <summary>{retired || notice ? $t('llm.live.technical') : $t('live.d.reason')}</summary>
                            {link.reason}
                          </details>
                        {/if}
                      </div>
                      {#if notice || retired || link.status === 'degraded'}
                        <a href={`/settings?section=ai&card=models&repair=${encodeURIComponent(link.logSlug ?? link.slug)}&model=${encodeURIComponent(link.model)}`} on:click={close}>{$t('llm.live.models')} →</a>
                      {/if}
                    </div>
                  {/if}
                  {#if link.resetsAt}<div class="lc-warn">{$t('live.resetsAt', { t: new Date(link.resetsAt).toLocaleString() })}</div>{/if}
                  {#if busy}
                    <section class="lc-sec">
                      <h4><i class="lc-live-dot"></i>{$t('live.d.inFlight')}</h4>
                      <ul class="lc-flight">
                        <!-- Unkeyed: two parallel calls can share a start and a caller. -->
                        {#each link.inFlight ?? [] as f}
                          <li><span class="lc-caller">{f.caller || $t('live.d.noCaller')}</span><span class="lc-clock">{fmtElapsed(now - f.startedAt)}</span></li>
                        {/each}
                      </ul>
                    </section>
                  {/if}

                  {#if detail?.err}
                    <div class="lc-derr">{$t('live.d.error', { err: detail.err })}</div>
                  {:else if detail?.loading}
                    <div class="lc-dload">{$t('live.d.loading')}</div>
                  {:else if detail}
                    {#if detail.usage && !detail.usage.calls}
                      <div class="lc-quiet">{$t('live.d.today')} · 0 {$t('live.d.calls')}</div>
                    {:else if detail.usage}
                      <section class="lc-sec">
                        <h4>{$t('live.d.today')}</h4>
                        <div class="lc-tiles">
                          <div class="tile" style="--h:#22D3EE"><b>{detail.usage.calls}</b><span>{$t('live.d.calls')}</span></div>
                          <div class="tile" style="--h:{detail.usage.fails ? '#F43F5E' : '#34D399'}"><b>{detail.usage.fails}</b><span>{$t('live.d.fails')}</span></div>
                          <div class="tile" style="--h:#A78BFA"><b>{fmtTokens(detail.usage.inputTokens)}</b><span>{$t('live.d.tokensIn')}</span></div>
                          <div class="tile" style="--h:#F472B6"><b>{fmtTokens(detail.usage.outputTokens)}</b><span>{$t('live.d.tokensOut')}</span></div>
                          <div class="tile" style="--h:#FBBF24"><b>{detail.usage.priced ? fmtCost(detail.usage.costUsd) : '—'}</b><span>{detail.usage.priced ? $t('live.d.cost') : $t('live.d.noCost')}</span></div>
                        </div>
                      </section>
                    {/if}
                    <section class="lc-sec">
                      <h4>{$t('live.d.recent')}</h4>
                      {#if !detail.calls.length}
                        <div class="lc-dload">{$t('live.d.noCalls')}</div>
                      {:else}
                        <ul class="lc-calls">
                          {#each detail.calls as call}
                            <li class:fail={!call.ok}>
                              <span class="ok" aria-label={call.ok ? 'ok' : 'error'}>{call.ok ? '✓' : '✕'}</span>
                              <span class="lc-caller" title={`${call.caller || $t('live.d.noCaller')} · ${call.model}`}>{call.caller || $t('live.d.noCaller')}</span>
                              <span class="num">{call.latencyMs >= 1000 ? `${(call.latencyMs / 1000).toFixed(1)}s` : `${call.latencyMs}ms`}</span>
                              {#if call.ok || call.inputTokens !== undefined}<span class="num tok" title="{call.inputTokens ?? '—'} → {call.outputTokens ?? '—'}">{call.inputTokens !== undefined ? fmtTokens(call.inputTokens) : '—'}→{call.outputTokens !== undefined ? fmtTokens(call.outputTokens) : '—'}</span>{:else}<span></span>{/if}
                              <span class="num ago" title={new Date(call.startedAt).toLocaleString()}>{fmtSince(call.startedAt, now)}</span>
                              {#if !call.ok && (call.errorKind || call.errorMsg) && !(retired && call.errorKind === 'model' && link.reason && call.errorMsg && link.reason.includes(call.errorMsg))}
                                <details class="err"><summary>{$t('llm.live.technical')}</summary>{call.errorMsg ?? call.errorKind}</details>
                              {/if}
                            </li>
                          {/each}
                        </ul>
                      {/if}
                    </section>
                  {/if}

                  <div class="lc-health">
                    <strong>{$t('live.d.provider')} · {link.slug}</strong>
                    {#if link.latencyMs !== undefined}<span>{$t('live.d.latency')} {Math.round(link.latencyMs)} ms</span>{/if}
                    {#if link.lastSuccessAt}<span title={new Date(link.lastSuccessAt).toLocaleString()}>{$t('live.d.lastOk')} {fmtSince(link.lastSuccessAt, now)}</span>{/if}
                    {#if link.failures}<span class="lc-warn">{$t('live.d.failures')} {link.failures}</span>{/if}
                  </div>
                  {#if metered[i]}<ProviderUsage bind:this={usageTables[metered[i]]} slug={metered[i]} color={c} onLeave={close} />{/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        <footer class="lc-foot">
          <a href="/bench" on:click={close}>{$t('live.toBench')} →</a>
          <a href="/settings?section=ai&card=providers" on:click={close}>{$t('llm.connections')} →</a>
          <a href="/settings?section=ai&card=models" on:click={close}>{$t('llm.models_tab')} →</a>
        </footer>
      {/if}
    </div>
  {/if}
</div>

<style>
  .lc-alert { color: #fbbf24; font-size: 11px; margin-left: 5px; }

  /* Claude accounts: a compact table in rotation order — one row per subscription, a column per usage window. */
  .acc { margin: 0 8px 8px 10px; border-radius: 8px; border: 1px solid var(--border); background: color-mix(in srgb, var(--surface-2) 55%, transparent); overflow: hidden; }
  .acc-wait { margin: 0 8px 8px 10px; padding: 8px 10px; font-size: 11px; color: var(--text-3); }
  .lc-routing { white-space: normal; font-size: 11px; color: var(--text-2); line-height: 1.5; overflow-wrap: anywhere; }
  .acc-scroll { overflow: auto; max-height: min(34dvh, 270px); }
  .acc-scroll:focus-visible { outline: 2px solid var(--teal); outline-offset: -2px; }
  .acc-grid { display: grid; min-width: calc(175px + var(--n) * 88px); grid-template-columns: 14px minmax(110px, 1fr) repeat(var(--n), 78px); column-gap: 10px; align-items: center; }
  .acc-cap { position: sticky; top: 0; z-index: 2; background: var(--surface-2); padding: 6px 10px 5px; border-bottom: 1px solid var(--border); font-size: 9.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
  .acc-cap-t { grid-column: 1 / 3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .acc-cap-c { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .acc-list { list-style: none; margin: 0; padding: 0; }
  .acc-row { position: relative; padding: 7px 10px; border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent); background: transparent; transition: background .12s, opacity .12s; }
  .acc-row:first-child { border-top: 0; }
  .acc-row:hover { background: color-mix(in srgb, var(--surface-2) 70%, transparent); }
  .acc-row::before { content: ''; position: absolute; left: 0; top: 6px; bottom: 6px; width: 2px; border-radius: 0 2px 2px 0; background: transparent; }
  .acc-row.tone-on::before { background: #34D399; }
  .acc-row.tone-bad::before { background: #F43F5E; }
  .acc-row.tone-warn::before { background: #FBBF24; }
  .acc-rank { font-size: 11px; font-weight: 700; color: var(--text-3); text-align: center; font-variant-numeric: tabular-nums; }
  .acc-row:first-child .acc-rank { color: #FBBF24; }
  .acc-id { min-width: 0; }
  .acc-name { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; font-weight: 700; color: var(--text-1); }
  .acc-name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acc-plan { flex: none; font-style: normal; font-size: 8.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); padding: 0 4px; border-radius: 3px; border: 1px solid var(--border); line-height: 13px; }
  .acc-state { display: flex; align-items: center; gap: 5px; margin-top: 1px; min-width: 0; font-size: 10.5px; color: var(--text-3); }
  .acc-state span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acc-state i { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); opacity: .6; }
  .tone-on .acc-state { color: #34D399; }
  .tone-on .acc-state i { background: #34D399; opacity: 1; box-shadow: 0 0 0 2px color-mix(in srgb, #34D399 25%, transparent); }
  .tone-bad .acc-state { color: #FB7185; }
  .tone-bad .acc-state i { background: #F43F5E; opacity: 1; }
  .tone-warn .acc-state { color: #FBBF24; }
  .tone-warn .acc-state i { background: #FBBF24; opacity: 1; }
  .acc-m { min-width: 0; }
  .acc-m.none { font-size: 11px; color: var(--text-3); opacity: .5; }
  .acc-m-top { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; margin-bottom: 3px; }
  .acc-m-top b { font-size: 12px; font-weight: 700; color: var(--b); font-variant-numeric: tabular-nums; }
  .acc-m-top b small { font-size: 9px; font-weight: 600; margin-left: 1px; opacity: .8; }
  .acc-m-top span { font-size: 9.5px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .acc-track { display: block; height: 3px; border-radius: 2px; background: color-mix(in srgb, var(--text-3) 22%, transparent); overflow: hidden; }
  .acc-track i { display: block; height: 100%; border-radius: 2px; background: var(--b); transition: width .4s ease; }
  .acc-m.hot .acc-track i { background: repeating-linear-gradient(135deg, var(--b) 0 4px, color-mix(in srgb, var(--b) 55%, #000) 4px 8px); }
  .acc-err { grid-column: 2 / -1; margin-top: 4px; font-size: 10px; color: #FBBF24; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .acc-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 5px 10px 6px; border-top: 1px solid var(--border); font-size: 10px; color: var(--text-3); }
  .acc-foot span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acc-foot a { flex: none; font-weight: 600; color: #22D3EE; text-decoration: none; }
  .acc-foot a:hover { text-decoration: underline; }
  @media (prefers-reduced-motion: reduce) { .acc-row, .acc-track i { transition: none; } }

  .lc-dots { display: inline-flex; gap: 3px; margin-left: 6px; }
  .lc-dots i { width: 6px; height: 6px; border-radius: 50%; box-shadow: 0 0 6px currentColor; }
  .lc-dots i.dim { opacity: .35; box-shadow: none; }
  /* Something is running: every dot breathes, the ones doing the work hardest. */
  .busy .lc-dots i { animation: breathe 1.8s ease-in-out infinite; }
  .busy .lc-dots i.hot { animation-duration: .9s; }
  .lc-dots i:nth-child(2) { animation-delay: .15s; }
  .lc-dots i:nth-child(3) { animation-delay: .3s; }
  .lc-dots i:nth-child(4) { animation-delay: .45s; }
  .lc-pill-count {
    margin-left: 5px; min-width: 15px; height: 15px; padding: 0 4px; border-radius: 999px; display: inline-grid; place-items: center;
    font-size: 9.5px; font-weight: 800; color: #0b1220; background: #22D3EE; box-shadow: 0 0 8px #22D3EE; font-variant-numeric: tabular-nums;
  }
  @keyframes breathe {
    0%, 100% { transform: scale(1); box-shadow: 0 0 4px currentColor; }
    50% { transform: scale(1.35); box-shadow: 0 0 10px currentColor; }
  }

  .lc-pop {
    position: absolute; right: 0; top: calc(100% + 8px); z-index: var(--z-modal, 40); width: 500px; max-width: calc(100vw - 24px);
    max-height: calc(100vh - var(--header-h, 60px) - 24px); display: flex; flex-direction: column;
    border-radius: 12px; overflow: hidden; color: var(--text-1);
    background: var(--surface-1);
    border: 1px solid var(--border);
    box-shadow: 0 20px 44px -16px rgba(0, 0, 0, .65), 0 0 0 1px rgba(255, 255, 255, .02);
  }
  .lc-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px 10px; border-bottom: 1px solid var(--border); flex: none; }
  .lc-title {
    font-size: 13.5px; font-weight: 700; letter-spacing: -.01em; color: var(--text-1);
  }
  .lc-sub { font-size: 11px; color: var(--text-3); margin-top: 1px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .lc-sub-run {
    display: inline-flex; align-items: center; gap: 5px; padding: 1px 7px; border-radius: 999px; font-weight: 700; color: #22D3EE;
    border: 1px solid color-mix(in srgb, #22D3EE 45%, transparent); background: color-mix(in srgb, #22D3EE 12%, transparent);
  }
  .lc-sub-run i, .lc-live-dot { width: 6px; height: 6px; border-radius: 50%; background: #22D3EE; box-shadow: 0 0 6px #22D3EE; animation: blink 1.2s ease-in-out infinite; display: inline-block; }
  @keyframes blink { 50% { opacity: .35; } }
  .lc-refresh { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text-2); cursor: pointer; }
  .lc-refresh svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .lc-refresh:hover:not(:disabled) { color: #22D3EE; border-color: #22D3EE; }
  .lc-refresh:disabled svg { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .lc-empty { padding: 18px; text-align: center; font-size: 12px; color: var(--text-3); }
  .lc-err { color: #F43F5E; }
  .lc-list { overscroll-behavior: contain; list-style: none; margin: 0; padding: 6px; display: flex; flex-direction: column; gap: 2px; overflow-y: auto; min-height: 0; flex: 1 1 auto; }

  .lc-row {
    position: relative; overflow: hidden; border-radius: 9px;
    background: color-mix(in srgb, var(--surface-2) 45%, transparent);
    border: 1px solid var(--border); transition: background .15s, border-color .2s, box-shadow .2s;
    flex: none;
  }
  .lc-row:hover { background: color-mix(in srgb, var(--surface-2) 75%, transparent); }
  .lc-row.open { border-color: color-mix(in srgb, var(--c) 45%, var(--border)); }
  .lc-row.busy { border-color: color-mix(in srgb, var(--c) 40%, var(--border)); }
  /* The work sweep: a light bar running along the top edge while a call is out. */
  .lc-row.busy::before {
    content: ''; position: absolute; left: 0; top: 0; height: 2px; width: 40%; pointer-events: none;
    background: linear-gradient(90deg, transparent, var(--c), transparent); box-shadow: 0 0 8px var(--c);
    animation: sweep 1.6s cubic-bezier(.4, 0, .2, 1) infinite;
  }
  @keyframes sweep { from { transform: translateX(-100%); } to { transform: translateX(250%); } }

  .lc-line { display: flex; align-items: center; gap: 6px; padding-right: 8px; }
  .lc-toggle {
    flex: 1; min-width: 0; display: grid; grid-template-columns: 14px 10px minmax(0, 1fr) auto auto 12px; align-items: center; gap: 8px;
    padding: 5px 4px 5px 8px; background: none; border: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: 10px;
  }
  .lc-rank { font-size: 11px; font-weight: 800; color: var(--text-3); text-align: center; }
  .lc-row:first-child .lc-rank { color: #FBBF24; }
  .lc-dot { position: relative; width: 8px; height: 8px; border-radius: 50%; background: var(--c); box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 18%, transparent); }
  .busy .lc-dot { animation: breathe 1.4s ease-in-out infinite; color: var(--c); }
  .busy .lc-dot::after {
    content: ''; position: absolute; inset: -4px; border-radius: 50%; border: 2px solid var(--c); opacity: 0;
    animation: ring 1.4s ease-out infinite;
  }
  @keyframes ring { 0% { transform: scale(.6); opacity: .8; } 100% { transform: scale(1.7); opacity: 0; } }
  .lc-main { min-width: 0; display: flex; flex-direction: column; }
  .lc-model { font-size: 13px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lc-meta { display: flex; flex-wrap: wrap; gap: 8px; font-size: 10.5px; color: var(--text-3); margin-top: 2px; font-variant-numeric: tabular-nums; }
  .lc-prov { font-weight: 700; color: var(--c); }
  .lc-warn { color: #FBBF24; }
  .lc-reason { font-size: 10.5px; color: #fbbf24; font-style: italic; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lc-pad { padding: 0 12px 8px 42px; margin-top: -4px; }
  .lc-reconnect { display: inline-block; margin: -2px 0 8px 42px; font-size: 11px; font-weight: 600; color: #F43F5E; text-decoration: none; }
  .lc-reconnect:hover { text-decoration: underline; }
  .lc-run {
    display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 6px; white-space: nowrap; font-size: 10px;
    color: var(--c); border: 1px solid color-mix(in srgb, var(--c) 40%, transparent); background: color-mix(in srgb, var(--c) 10%, transparent);
  }
  .lc-run b { font-weight: 800; }
  .lc-clock { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--text-1); }
  .lc-status { grid-column: 5;
    font-size: 9.5px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; padding: 2px 6px; border-radius: 5px; white-space: nowrap;
    color: var(--tone); background: color-mix(in srgb, var(--tone) 12%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 30%, transparent);
  }
  .lc-chev { width: 12px; height: 12px; fill: none; stroke: var(--text-3); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; transition: transform .2s ease-out; }
  .open .lc-chev { transform: rotate(180deg); stroke: var(--c); }
  .lc-score {
    flex: none; min-width: 32px; text-align: center; padding: 3px 6px; border-radius: 6px; font-size: 12px; font-weight: 700; color: var(--band); text-decoration: none;
    background: color-mix(in srgb, var(--band) 14%, transparent); border: 1px solid color-mix(in srgb, var(--band) 35%, transparent); font-variant-numeric: tabular-nums;
  }
  .lc-score:hover { filter: brightness(1.15); }
  .lc-score.none { color: var(--text-3); background: transparent; border: none; box-shadow: none; font-weight: 500; }

  .lc-detail { padding: 2px 10px 10px; border-top: 1px dashed color-mix(in srgb, var(--c) 30%, transparent); animation: open .18s ease-out; }
  @keyframes open { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
  .lc-status.attention { color: #fbbf24; border-color: #fbbf2455; background: #fbbf2410; }
  .lc-action { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; background: #fbbf240b; border-left: 2px solid #fbbf24; padding: 6px 10px; margin-top: 6px; color: var(--text-1); font-size: 12px; overflow-wrap: anywhere; }
  .lc-action a { font-weight: 700; padding: 6px 8px; border-radius: 6px; background: var(--accent, #22d3ee); color: #08171e; text-decoration: none; }
  .lc-detail summary { cursor: pointer; color: var(--text-2); font-size: 11px; padding-block: 3px; }
  .lc-detail details { font-size: 11px; color: var(--text-2); overflow-wrap: anywhere; }
  .lc-id, .lc-health, .lc-quiet { font-size: 11px; color: var(--text-2); margin-top: 7px; overflow-wrap: anywhere; }
  .lc-health { padding-top: 6px; border-top: 1px solid var(--border); display: flex; flex-wrap: wrap; gap: 3px 12px; font-variant-numeric: tabular-nums; }
  .lc-sec { margin-top: 8px; }
  .lc-sec h4 { display: flex; align-items: center; gap: 6px; margin: 0 0 4px; font-size: 9.5px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
  .lc-sec h4::before { content: ''; width: 3px; height: 10px; border-radius: 2px; background: linear-gradient(#22D3EE, #A78BFA); }
  .lc-flight, .lc-calls { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .lc-flight li {
    display: flex; justify-content: space-between; gap: 8px; padding: 4px 8px; border-radius: 7px; font-size: 11.5px;
    background: color-mix(in srgb, var(--c) 12%, transparent); border: 1px solid color-mix(in srgb, var(--c) 35%, transparent);
  }
  .lc-caller { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .lc-tiles { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; }
  .tile { display: flex; flex-direction: column; align-items: center; min-width: 0; padding: 3px 0; }
  .tile + .tile { border-left: 1px solid var(--border); }
  .tile b { font-size: 13px; font-weight: 800; color: var(--h); font-variant-numeric: tabular-nums; }
  .tile span { font-size: 9px; color: var(--text-3); text-transform: uppercase; letter-spacing: .04em; }

  .lc-calls li {
    display: grid; grid-template-columns: 12px minmax(0, 1fr) auto auto auto; gap: 7px; align-items: center;
    padding: 3px 6px; border-radius: 6px; font-size: 11px; background: color-mix(in srgb, var(--surface-2) 55%, transparent);
  }
  .lc-calls li.fail { background: color-mix(in srgb, #F43F5E 10%, transparent); }
  .lc-calls .ok { font-weight: 800; color: #34D399; }
  .lc-calls li.fail .ok { color: #F43F5E; }
  .lc-calls .num { font-variant-numeric: tabular-nums; color: var(--text-2); white-space: nowrap; }
  .lc-calls .tok { color: var(--text-3); }
  .lc-calls .ago { color: var(--text-3); }
  .lc-calls .err { grid-column: 2 / -1; }
  .lc-dload, .lc-derr { font-size: 11px; color: var(--text-3); padding: 6px 2px; }
  .lc-derr { color: #F43F5E; }
  .lc-foot { display: flex; gap: 8px; flex-wrap: wrap; justify-content: space-between; padding: 9px 14px 11px; border-top: 1px solid var(--border); flex: none; }
  .lc-foot a { font-size: 11.5px; font-weight: 700; color: #22D3EE; text-decoration: none; }
  .lc-foot a:last-child { color: var(--text-2); font-weight: 600; }
  .lc-foot a:hover { text-decoration: underline; }
  .lc-refresh:focus-visible, .lc-foot a:focus-visible, .lc-score:focus-visible, .lc-toggle:focus-visible, .lc-reconnect:focus-visible {
    outline: 2px solid #22D3EE; outline-offset: 2px;
  }

  @media (max-width: 640px) {
    .lc-pop { position: fixed; top: var(--header-h, 60px); right: 10px; max-width: calc(100vw - 20px); max-height: calc(100dvh - var(--header-h, 60px) - 12px); }
    .lc-foot { padding: 8px; }
    .lc-toggle { gap: 4px; padding-left: 4px; }
    .lc-run { grid-row: 2; grid-column: 3 / -1; justify-self: start; }
    .lc-meta { gap: 2px 6px; }
    .lc-status { font-size: 9px; padding: 2px 4px; }
  }

  /* No motion: the live state stays readable — solid ring, steady glow, the count and the clock. */
  @media (prefers-reduced-motion: reduce) {
    .lc-refresh:disabled svg, .busy .lc-dots i, .busy .lc-dot, .lc-sub-run i, .lc-live-dot, .lc-detail { animation: none; }
    .lc-row, .lc-chev { transition: none; }
    .lc-row.busy::before { animation: none; width: 100%; transform: none; opacity: .8; }
    .busy .lc-dot::after { animation: none; opacity: .7; transform: scale(1.3); }
  }
</style>
