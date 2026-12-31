<script lang="ts">
  /**
   * Which mailbox the page is reading. The button names it; the panel lists
   * every mailbox under the project it serves, with its unread mail, and a
   * search box. Arrows move, Enter picks, Escape closes.
   */
  import { onDestroy, onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { t } from '$lib/i18n/index.js';
  import { projectHue } from '$lib/outbox/view.js';
  import { displayName, type SyncEntry } from '$lib/mail-accounts-view.js';
  import { buildSwitcherGroups, searchSwitcher, type SwitcherGroup, type SwitcherProject } from '$lib/mail-switcher-view.js';

  export let value: string = '';
  export let onChange: (accountId: string) => void = () => {};
  export let showAll = true;
  export let storageKey = 'mail.selected_account';
  /** Sync status per mailbox: marks the ones that stopped receiving. */
  export let sync: SyncEntry[] = [];

  interface EmailAccount {
    id: string;
    label: string;
    email: string;
    provider: 'gmail' | 'resend' | 'imap_smtp';
    type: string;
    is_default: number;
  }

  /** The loaded accounts, bindable so the page can say which mailbox each message is in. */
  export let accounts: EmailAccount[] = [];
  /** The last load failed: the list is unknown, which is not the same as empty. */
  export let failed = false;
  let loading = true;
  let open = false;
  let query = '';
  let projects: SwitcherProject[] = [];
  let unread: Record<string, number> = {};
  let unreadAt = 0;
  let button: HTMLButtonElement;
  let panel: HTMLDivElement;
  let search: HTMLInputElement;
  let place = '';

  export async function load() {
    loading = true;
    try {
      const r = await fetch('/api/email-accounts', { headers: { 'Content-Type': 'application/json' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      accounts = await r.json();
      failed = false;
    } catch {
      failed = true;
    } finally {
      loading = false;
    }
    void loadProjects();
  }

  /** Best effort: without projects the list groups by domain. */
  async function loadProjects() {
    try {
      const r = await fetch('/api/projects');
      if (!r.ok) return;
      const list = ((await r.json()).projects ?? []) as Array<{ id: string; name: string; status: string }>;
      projects = await Promise.all(list.filter((p) => p.status !== 'archived').map(async (p) => {
        const d = await fetch(`/api/projects/${p.id}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
        return { id: p.id, name: p.name, links: d?.links ?? [] };
      }));
    } catch { /* keep what was known */ }
  }

  /** One query per mailbox, so only when the panel opens, and one at a time. */
  async function loadUnread() {
    if (Date.now() - unreadAt < 60_000) return;
    unreadAt = Date.now();
    for (const a of accounts) {
      try {
        const r = await fetch(`/api/emails/counts?account_id=${encodeURIComponent(a.id)}`);
        if (r.ok) unread = { ...unread, [a.id]: Number((await r.json()).unread ?? 0) };
      } catch { /* that mailbox shows no number */ }
    }
  }

  /** The panel sits on <body>: the mail list clips whatever leaves it. */
  function onBody(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }
  function position() {
    if (!button) return;
    const r = button.getBoundingClientRect();
    const width = Math.min(720, window.innerWidth - 24);
    const left = Math.max(12, Math.min(r.left, window.innerWidth - width - 12));
    place = `left:${left}px;top:${r.bottom + 6}px;width:${width}px;max-height:${Math.max(240, window.innerHeight - r.bottom - 20)}px`;
  }
  async function toggle() {
    if (open) { close(); return; }
    query = '';
    position();
    open = true;
    void loadUnread();
    await tick();
    search?.focus();
  }
  function close(refocus = false) {
    open = false;
    if (refocus) button?.focus();
  }
  function outside(e: PointerEvent) {
    const at = e.target as Node;
    if (open && !panel?.contains(at) && !button?.contains(at)) close();
  }
  function keys(e: KeyboardEvent) {
    // The page has one-letter shortcuts; none of them applies in here.
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
    if (e.key === 'Tab') return;
    const items = [...panel.querySelectorAll<HTMLButtonElement>('button[data-pick]')];
    if (e.key === 'Enter' && e.target === search) {
      e.preventDefault();
      if (query.trim()) items[0]?.click();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const next = items.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1);
    if (next < 0) search?.focus();
    else items[Math.min(next, items.length - 1)]?.focus();
  }

  function choose(id: string) {
    value = id;
    close(true);
    try { localStorage.setItem(storageKey, id); } catch {}
    onChange(id);
  }

  onMount(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored) value = stored;
    } catch {}
    void load();
    // Capture: a click that something else swallows still closes the panel.
    document.addEventListener('pointerdown', outside, true);
  });
  onDestroy(() => {
    if (typeof document !== 'undefined') document.removeEventListener('pointerdown', outside, true);
  });

  $: groups = buildSwitcherGroups(accounts, projects, sync, unread);
  $: shown = searchSwitcher(groups, query);
  $: totalUnread = Object.values(unread).reduce((n, x) => n + x, 0);
  $: colorOf = (g: SwitcherGroup | undefined) => (g?.kind === 'project' ? projectHue(projects, g.projectId) : 'var(--text-3)');
  $: current = accounts.find((a) => a.id === value);
  $: currentGroups = groups.filter((g) => g.kind === 'project' && g.rows.some((r) => r.id === value));
  $: currentName = current ? displayName(current.label, current.email) : (value === '' ? $t('mail.switcher.all') : $t('mail.switcher.select'));
  $: currentSub = current ? current.email : (value === '' && accounts.length ? $t('mail.switcher.count', { n: accounts.length }) : '');
  const initial = (s: string) => (s.trim()[0] ?? '?').toUpperCase();
</script>

<svelte:window on:resize={() => { if (open) position(); }} />

<div class="switcher">
  <button bind:this={button} class="switcher-btn" class:open on:click={toggle} disabled={loading} aria-haspopup="dialog" aria-expanded={open}>
    {#if current}
      <span class="mark" style="--c:{colorOf(currentGroups[0])}" aria-hidden="true">{initial(currentName)}</span>
    {:else}
      <span class="mark all" aria-hidden="true">✱</span>
    {/if}
    <span class="btn-main">
      <span class="btn-name">{currentName}{#if currentGroups.length}<em style="color:{colorOf(currentGroups[0])}">{currentGroups.map((g) => g.name).join(', ')}</em>{/if}</span>
      {#if currentSub}<span class="btn-sub">{currentSub}</span>{/if}
    </span>
    <span class="btn-arrow" aria-hidden="true">▾</span>
  </button>

  {#if open}
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <div bind:this={panel} use:onBody class="acc-panel" style={place} role="dialog" tabindex="-1" aria-label={$t('mail.switcher.select')} on:keydown={keys}>
      <div class="top">
        <label class="find"><span aria-hidden="true">⌕</span>
          <input bind:this={search} bind:value={query} type="search" placeholder={$t('mail.switcher.search')} aria-label={$t('mail.switcher.search')} />
        </label>
        <button class="manage" on:click={() => { close(); goto('/mail/accounts'); }} title={$t('mail.switcher.manage_hint')} aria-label={$t('mail.switcher.manage')}><span aria-hidden="true">⚙</span><span class="word">{$t('mail.switcher.manage')}</span></button>
      </div>

      <div class="body">
        {#if showAll && !query.trim() && accounts.length}
          <button data-pick class="row all-row" class:selected={value === ''} aria-current={value === '' ? 'true' : undefined} on:click={() => choose('')}>
            <span class="mark all" aria-hidden="true">✱</span>
            <span class="who"><b>{$t('mail.switcher.all')}</b> <span>{$t('mail.switcher.count', { n: accounts.length })}</span></span>
            {#if totalUnread}<span class="n" title={$t('mail.switcher.unread', { n: totalUnread })}>{totalUnread}</span>{/if}
          </button>
        {/if}

        {#if failed && accounts.length === 0}
          <div class="empty" role="alert">{$t('mail.switcher.failed')}</div>
        {:else if accounts.length === 0 && !loading}
          <div class="empty">{$t('mail.switcher.empty')}</div>
        {:else if shown.length === 0}
          <div class="empty">{$t('mail.switcher.no_match', { q: query.trim() })}</div>
        {/if}

        <div class="groups" class:one={shown.length === 1}>
          {#each shown as g (g.key)}
            <section class="group" class:project={g.kind === 'project'} style="--c:{colorOf(g)}">
              <h3><i aria-hidden="true"></i><span>{g.kind === 'other' ? $t('mail.switcher.other') : g.name}</span></h3>
              {#each g.rows as r (r.id)}
                <button data-pick class="row" class:selected={value === r.id} aria-current={value === r.id ? 'true' : undefined} title={r.email} on:click={() => choose(r.id)}>
                  <span class="who"><b>{r.email.split('@')[0]}</b><span>@{r.domain}</span></span>
                  {#if r.isDefault}<span class="tag" title={$t('mail.switcher.default')} aria-label={$t('mail.switcher.default')}>★</span>{/if}
                  {#if r.health.state === 'error'}<span class="bad" title={r.health.detail}>{$t('mail.switcher.broken')}</span>{/if}
                  {#if r.unread}<span class="n" title={$t('mail.switcher.unread', { n: r.unread })}>{r.unread}</span>{/if}
                </button>
              {/each}
            </section>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .switcher { display: inline-block; min-width: 0; }
  .switcher-btn {
    display: flex; align-items: center; gap: 10px; min-width: 220px; max-width: 340px; padding: 5px 10px;
    background: var(--surface-1); border: 1px solid var(--border); border-radius: 10px;
    color: var(--text-1); font: inherit; text-align: left; cursor: pointer;
  }
  .switcher-btn:hover, .switcher-btn.open { border-color: var(--gold); }
  .btn-main { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
  .btn-name { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .btn-name em { margin-left: 7px; font-size: 12px; font-style: normal; font-weight: 600; }
  .btn-sub { font-size: 11.5px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .btn-arrow { color: var(--text-3); font-size: 11px; }

  .mark {
    flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 8px;
    background: color-mix(in srgb, var(--c) 20%, transparent); color: var(--c); font-size: 12.5px; font-weight: 700;
  }
  .mark.all { background: linear-gradient(135deg, #6366f1, #a855f7); color: #fff; }

  .acc-panel {
    position: fixed; z-index: 1000; box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden;
    background: var(--bg); color: var(--text-1); border: 1px solid var(--border); border-radius: 14px;
    box-shadow: 0 18px 50px rgba(0, 0, 0, .45); font-family: var(--font-body);
  }
  .top { flex: none; display: flex; gap: 8px; padding: 10px; border-bottom: 1px solid var(--border); }
  .find { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface-1); }
  .find:focus-within { border-color: var(--gold); }
  .find span { font-size: 18px; color: var(--text-2); }
  .find input { flex: 1; min-width: 0; padding: 0; border: 0; outline: none; background: transparent; color: var(--text-1); font: inherit; font-size: 14px; }
  .manage { flex: none; display: flex; align-items: center; gap: 7px; height: 36px; padding: 0 12px; border: 1px solid var(--border); border-radius: 9px; background: none; color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer; }
  .manage:hover { color: var(--text-1); background: var(--surface-1); }

  .body { min-height: 0; overflow-y: auto; padding: 10px; }
  .groups { columns: 2; column-gap: 10px; }
  .groups.one { columns: 1; }
  .group { break-inside: avoid; margin-bottom: 10px; padding: 8px 6px 6px; border: 1px solid var(--border); border-radius: 11px; }
  .group.project { border-color: color-mix(in srgb, var(--c) 32%, var(--border)); background: color-mix(in srgb, var(--c) 6%, transparent); }
  h3 { display: flex; align-items: center; gap: 8px; margin: 0; padding: 0 8px 5px; font-size: 12.5px; font-weight: 700; color: var(--text-2); }
  .group.project h3 { color: var(--c); }
  h3 i { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
  h3 span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .row {
    display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 4px 8px; box-sizing: border-box;
    border: 1px solid transparent; border-radius: 8px; background: none; color: var(--text-1); font: inherit; text-align: left; cursor: pointer;
  }
  .row:hover, .row:focus-visible { background: color-mix(in srgb, var(--text-1) 8%, transparent); outline: none; }
  .row:focus-visible { border-color: var(--gold); }
  .row.selected { background: color-mix(in srgb, var(--gold) 16%, transparent); border-color: color-mix(in srgb, var(--gold) 55%, transparent); }
  .all-row { margin-bottom: 10px; min-height: 42px; }
  .who { flex: 1; min-width: 0; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .who b { font-weight: 600; }
  .who span { color: var(--text-3); font-size: 13px; }
  .n { flex: none; min-width: 22px; padding: 1px 7px; box-sizing: border-box; border-radius: 99px; background: color-mix(in srgb, var(--text-1) 12%, transparent); font-size: 12px; font-weight: 700; text-align: center; font-variant-numeric: tabular-nums; }
  .tag { flex: none; color: var(--gold); font-size: 13px; }
  .bad { flex: none; padding: 1px 7px; border-radius: 99px; background: rgba(239, 68, 68, .15); color: #ef4444; font-size: 11.5px; font-weight: 600; }
  .empty { padding: 22px 12px; text-align: center; font-size: 13.5px; color: var(--text-2); }

  @media (max-width: 640px) {
    .groups { columns: 1; }
    .manage .word { display: none; }
    .switcher-btn { min-width: 0; max-width: 100%; }
  }
</style>
