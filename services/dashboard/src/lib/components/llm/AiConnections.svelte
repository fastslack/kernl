<script lang="ts">
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { t, locale } from '$lib/i18n/index.js';
  import { confirm } from '$shared/feedback';
  import ProviderGrid from './ProviderGrid.svelte';
  import ProviderConnect from './ProviderConnect.svelte';
  import ClaudeSignIn from './ClaudeSignIn.svelte';
  import EmbeddingsNote from './EmbeddingsNote.svelte';
  import { modelsStatus, modelsRefreshing, modelsError, modelsSupported, loadModelsStatus, refreshModels, fmtModelsAt } from '$lib/llm-models-refresh.js';
  import {
    addClaudeAccount, connectionRows, disconnectProvider, errorView, fetchCatalog, fetchClaudeAccounts,
    fetchLiveModels, moveLink, removeClaudeAccount, removeLinkAt, saveChain, testProvider, timeAgo, updateClaudeAccount,
    type CatalogResponse, type ChainLink, type ClaudeLoginStatus,
  } from '$lib/llm-connect.js';
  import {
    accountIdent, accountState, isClaudeConnected, accountTitle, formatUntil, withClaudeAccounts,
    type ClaudeAccount, type ConnectionLine,
  } from '$lib/claude-accounts.js';

  /** Slug from `?connect=` — opens the dialog on that provider. */
  export let repairProvider = '';
  export let repairModel = '';
  let handledRepair = '';
  export let modelsOnly = false;
  export let initialConnect = '';

  const dispatch = createEventDispatcher<{ advanced: void; models: void; connections: void }>();

  let catalog: CatalogResponse | null = null;
  let loadError = '';
  let testing: Record<string, boolean> = {};
  let confirmRemove = '';
  let connectDialog: HTMLDialogElement;
  let chainDialog: HTMLDialogElement;
  let dialogSlug = '';
  let draftChain: ChainLink[] = [];
  let chainSaving = false;

  let editing = -1;
  let makePrimary = false;
  let request = 0;
  let chainError = '';
  let sessionError = '';
  let modelDialog: HTMLDialogElement;
  let modelSlug = '';
  let modelOptions: string[] = [];
  let modelPick = '';
  let modelLoading = false;
  let modelError = '';
  let modelSaving = false;
  let removingModel = -1;

  // Claude Code accounts: extra rows of the list. `accountsSupported` stays false on a kernel without the
  // routes (404), which keeps today's single row and hides "Otra cuenta de Claude Code".
  const POLL_MS = 30_000;
  let accounts: ClaudeAccount[] = [];
  let accountsSupported = false;
  let accountsError = '';
  let now = Date.now();
  let accBusy = false;
  let menuFor = '';
  let renaming = '';
  let renameValue = '';
  let confirmAccount = '';
  /** Per-account message under its row (a refused removal, a failed rename). */
  let rowError: Record<string, string> = {};
  let signInId = '';
  let duplicate: NonNullable<ClaudeLoginStatus['duplicateOf']> | null = null;
  let addError = '';
  let timer: ReturnType<typeof setInterval> | null = null;
  // Bumped by every mutation: a poll that started before one must not overwrite the fresher list.
  let seq = 0;

  $: providers = catalog?.providers ?? [];
  $: claudeConnected = isClaudeConnected(providers);
  $: connected = connectionRows(providers, []);
  $: rows = withClaudeAccounts(connected, accounts);
  $: chain = catalog?.chain ?? [];
  $: canAddAccount = accountsSupported && claudeConnected;
  $: signInAccount = accounts.find((a) => a.id === signInId) ?? null;
  $: dialogProvider = providers.find((p) => p.slug === dialogSlug) ?? null;

  // Reactive declarations, so the rows re-render when the language changes.
  $: accName = (a: ClaudeAccount, index: number): string => {
    const label = a.label.trim();
    return label || $t('llm.acc.unnamed', { n: index + 1 });
  };
  $: lineName = (l: ConnectionLine): string => {
    if (!l.account) return l.provider.name;
    if (!l.extra && !l.account.label.trim()) return l.provider.name;
    return $t('llm.acc.row_name', { name: accName(l.account, l.index) });
  };
  $: stateText = (a: ClaudeAccount, at: number): string => {
    const s = accountState(a, at);
    if (s.kind === 'disconnected') return $t('llm.acc.disconnected');
    if (s.kind === 'down') return $t('llm.acc.down');
    if (s.kind === 'ok') return $t('llm.acc.ok');
    const when = formatUntil(s.until, at, $locale);
    return s.model ? $t('llm.acc.limit_model', { model: s.model, when }) : $t('llm.acc.limit_all', { when });
  };
  $: signInName = signInAccount ? accName(signInAccount, accounts.indexOf(signInAccount)) : '';

  async function load(): Promise<void> {
    try {
      catalog = await fetchCatalog();
      loadError = '';
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
      return;
    }
    // From the catalog just fetched: the `$:` copy only catches up on the next flush.
    await refreshAccounts(isClaudeConnected(catalog.providers));
  }

  let polling = false;
  async function refreshAccounts(connected: boolean): Promise<void> {
    if (!connected) { accounts = []; accountsSupported = false; accountsError = ''; return; }
    if (polling && !signInId) return;
    polling = true;
    const mine = seq;
    try {
      const r = await fetchClaudeAccounts();
      if (mine !== seq) return;
      accounts = r.accounts;
      accountsSupported = r.supported;
      accountsError = '';
    } catch (e) {
      if (mine !== seq) return;
      accountsError = e instanceof Error ? e.message : String(e);
    } finally {
      polling = false;
    }
    now = Date.now();
  }

  /** Runs one account mutation; the kernel answers with the fresh list. */
  async function act(id: string, run: () => Promise<{ accounts: ClaudeAccount[] }>): Promise<boolean> {
    menuFor = '';
    rowError = { ...rowError, [id]: '' };
    accBusy = true;
    seq++;
    try {
      accounts = (await run()).accounts;
      window.dispatchEvent(new Event('kernl:llm-order'));
      seq++;
      now = Date.now();
      void load();
      return true;
    } catch (e) {
      rowError = { ...rowError, [id]: e instanceof Error ? e.message : String(e) };
      return false;
    } finally {
      accBusy = false;
    }
  }

  /** "Otra cuenta de Claude Code" in the connect dialog: create the account, then sign it in right there. */
  async function addAccount(): Promise<void> {
    if (accBusy) return;
    addError = '';
    accBusy = true;
    try {
      const before = new Set(accounts.map((a) => a.id));
      seq++;
      accounts = (await addClaudeAccount()).accounts;
      seq++;
      const fresh = accounts.find((a) => !before.has(a.id));
      if (fresh) await openSignIn(fresh.id);
    } catch (e) {
      addError = e instanceof Error ? e.message : String(e);
    } finally {
      accBusy = false;
    }
  }

  async function openSignIn(id: string): Promise<void> {
    menuFor = '';
    duplicate = null;
    addError = '';
    dialogSlug = '';
    sessionError = '';
    signInId = id;
    await tick();
    if (!connectDialog.open) connectDialog.showModal();
  }

  async function signedIn(status?: ClaudeLoginStatus): Promise<void> {
    window.dispatchEvent(new Event('kernl:llm-order'));
    const target = signInId;
    if (!target) return;
    seq++;
    await load();
    if (target !== signInId) return;
    if (status?.duplicateOf) {
      duplicate = status.duplicateOf;
      return;
    }
    const fresh = accounts.find((a) => a.id === target);
    if (accountsError || loadError || !fresh?.connected || fresh.down) {
      sessionError = accountsError || loadError || $t('llm.session_pending');
      return;
    }
    closeConnect();
  }

  function onSelect(slug: string): void {
    if (slug === 'claude-code' && canAddAccount) void addAccount();
    else dialogSlug = slug;
  }

  function startRename(a: ClaudeAccount): void {
    menuFor = '';
    confirmAccount = '';
    renaming = a.id;
    renameValue = a.label;
  }

  async function saveRename(id: string): Promise<void> {
    const label = renameValue.trim();
    // Closed only once the kernel accepted it; a refusal keeps the typed text.
    if (await act(id, () => updateClaudeAccount(id, { label }))) renaming = '';
  }

  function toggleMenu(id: string): void {
    confirmAccount = '';
    menuFor = menuFor === id ? '' : id;
  }

  function onWindowClick(e: MouseEvent): void {
    if (menuFor && !(e.target as Element | null)?.closest?.('[data-acc-menu]')) menuFor = '';
  }

  function onWindowKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && menuFor) menuFor = '';
  }

  const focusOnMount = (node: HTMLInputElement) => { node.focus(); node.select(); };

  async function openConnect(slug = ''): Promise<void> {
    dialogSlug = slug;
    await tick();
    if (!connectDialog.open) connectDialog.showModal();
  }

  function closeConnect(): void {
    if (connectDialog.open) connectDialog.close();
    dialogSlug = '';
    signInId = '';
    duplicate = null;
    addError = '';
  }

  async function onConnected(): Promise<void> {
    window.dispatchEvent(new Event('kernl:llm-order'));
    closeConnect();
    await load();
  }

  async function test(slug: string): Promise<void> {
    testing = { ...testing, [slug]: true };
    try { await testProvider(slug); } catch { /* the row shows the stored verdict */ }
    testing = { ...testing, [slug]: false };
    await load();
  }

  async function remove(slug: string): Promise<void> {
    confirmRemove = '';
    try {
      await disconnectProvider(slug);
      window.dispatchEvent(new Event('kernl:llm-order'));
    } finally { await load(); }
  }

  function openChain(): void {
    chainError = '';
    draftChain = (catalog?.chain ?? []).map((l) => ({ ...l }));
    chainDialog.showModal();
  }

  async function persistOrder(links: ChainLink[]): Promise<void> {
    await saveChain(links);
    window.dispatchEvent(new Event('kernl:llm-order'));
  }

  async function saveDraftChain(): Promise<void> {
    chainSaving = true;
    try {
      await persistOrder(draftChain);
      chainDialog.close();
      await load();
    } catch (e) {
      chainError = e instanceof Error ? e.message : String(e);
    } finally {
      chainSaving = false;
    }
  }

  const nameOf = (slug: string) => providers.find((p) => p.slug === slug)?.name ?? slug;

  function modelOf(link: ChainLink): string {
    return link.model || providers.find((p) => p.slug === link.provider)?.model || '—';
  }

  $: notices = catalog?.retirements ?? [];
  $: target = notices.find(n => n.provider === chain[editing]?.provider && n.model === modelOf(chain[editing]));
  $: if (modelsOnly && repairProvider && repairModel && connected.length && modelDialog) {
    const key = JSON.stringify([repairProvider, repairModel]);
    const index = chain.findIndex(l => l.provider === repairProvider && modelOf(l) === repairModel);
    if (index >= 0 && key !== handledRepair) {
      handledRepair = key;
      openModel(index);
    }
  }

  async function listModels(slug: string): Promise<void> {
    const mine = ++request;
    modelSlug = slug;
    modelOptions = [];
    modelPick = '';
    modelError = '';
    modelLoading = true;
    try {
      const live = await fetchLiveModels(slug);
      if (mine !== request) return;
      const used = new Set(chain.filter((l, i) => i !== editing && l.provider === slug).map(modelOf));
      const current = chain[editing]?.provider === slug ? modelOf(chain[editing]) : '';
      const alert = notices.find(n => n.provider === slug && n.model === current);
      const repairing = alert || (current && repairModel === current && repairProvider === slug);
      const choices = repairing ? live.filter(id => id !== current) : [current, ...live];
      modelOptions = [...new Set(choices)].filter(m => !!m && m !== '—' && !used.has(m)
        && !notices.some(n => n.retired && n.provider === slug && n.model === m));
      modelPick = repairing
        ? modelOptions.find(m => m === alert?.replacement) ?? ''
        : modelOptions[0] ?? '';
    } catch (e) {
      if (mine === request) modelError = e instanceof Error ? e.message : String(e);
    } finally {
      if (mine === request) modelLoading = false;
    }
  }

  function openModel(index = -1): void {
    editing = index;
    makePrimary = false;
    const slug = chain[index]?.provider;
    const selected = connected.find((p) => p.slug === slug) ?? connected[0];
    if (!selected) return;
    void listModels(selected.slug);
    modelDialog.showModal();
  }

  async function saveModel(): Promise<void> {
    if (!modelPick || modelSaving || modelLoading) return;
    modelSaving = true;
    modelError = '';
    try {
      const links = [...chain];
      const choice = { provider: modelSlug, model: modelPick };
      if (editing >= 0) links.splice(editing, 1);
      if (makePrimary) links.unshift(choice);
      else links.splice(editing < 0 ? links.length : editing, 0, choice);
      await persistOrder(links);
      modelDialog.close();
      await load();
    } catch (e) {
      modelError = e instanceof Error ? e.message : String(e);
    } finally {
      modelSaving = false;
    }
  }

  async function removeModel(index: number): Promise<void> {
    if (chain.length === 1 && !(await confirm({ title: $t('llm.confirm_auto') }))) return;
    removingModel = index;
    chainError = '';
    try {
      await persistOrder(removeLinkAt(chain, index));
      await load();
    } catch (e) {
      chainError = e instanceof Error ? e.message : String(e);
    } finally { removingModel = -1; }
  }

  /** Connected providers' model counts, from the last listing (manual or the 6-hourly one). */
  $: modelRows = $modelsStatus?.providers.length
    ? $modelsStatus.providers
    : Object.entries($modelsStatus?.catalog ?? {}).map(([slug, c]) => ({ slug, count: c.available, ok: true } as { slug: string; count: number; ok: boolean; error?: string; source?: string }));

  onMount(async () => {
    void loadModelsStatus();
    // Before the first await, so a view destroyed meanwhile still clears it.
    timer = setInterval(() => void refreshAccounts(isClaudeConnected(catalog?.providers ?? [])), POLL_MS);
    await load();
    if (!modelsOnly && initialConnect && providers.some((p) => p.slug === initialConnect)) void openConnect(initialConnect);
  });
  onDestroy(() => { if (timer) clearInterval(timer); });
</script>

<svelte:window on:click={onWindowClick} on:keydown={onWindowKey} />

<div class="ai" id={modelsOnly ? "card-models" : "card-providers"}>
  {#if loadError}
    <p class="ai-error" role="alert">{loadError}</p>
  {:else if !catalog}
    <p class="ai-muted">{$t('settings.loading')}</p>
  {:else}
    {#if modelsOnly}
      <EmbeddingsNote />
    {/if}

    {#if !modelsOnly && catalog.claudeCodeTransition === 'legacy-token'}
      <p class="ai-notice" role="note">{$t('llm.cc_transition')}</p>
    {/if}

    <section class="ai-list" aria-labelledby="ai-conn-title">
      <header class="ai-list-head">
        <h2 id="ai-conn-title">{$t(modelsOnly ? 'llm.models_tab' : 'llm.connections')}</h2>
        <span class="ai-head-actions">
          {#if modelsOnly}
            {#if chain.length > 1}<button type="button" class="ai-btn ghost" disabled={removingModel >= 0} on:click={openChain}>{$t('llm.reorder')}</button>{/if}
            <button type="button" class="ai-btn ghost" on:click={() => dispatch('advanced')}>{$t('llm.advanced')}</button>
          {#if $modelsSupported}
            <button type="button" class="ai-btn ghost ai-refresh" disabled={$modelsRefreshing} title={$t('llm.models_refresh_hint')}
                    on:click={() => refreshModels()}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5" /></svg>
              {$modelsRefreshing ? $t('llm.models_refreshing') : $t('llm.models_refresh')}
            </button>
          {/if}
            <button type="button" class="ai-btn primary" disabled={!connected.length || removingModel >= 0} on:click={() => openModel()}>+ {$t('llm.add_choice')}</button>
          {:else}
            <button type="button" class="ai-btn ghost" on:click={() => dispatch('models')}>{$t('llm.models_tab')} →</button>
            <button type="button" class="ai-btn primary" on:click={() => openConnect('')}>+ {$t('llm.connect_provider')}</button>
          {/if}
        </span>
      </header>
      <p class="ai-muted explainer">{$t(modelsOnly ? 'llm.priority_hint' : 'llm.access_hint')}</p>
      {#if modelsOnly && $modelsSupported && (modelRows.length || $modelsError)}
        <div class="ai-models" role="status" aria-live="polite">
          <span class="ai-k">{$t('llm.models_title')}</span>
          {#each modelRows as m (m.slug)}
            <span class="ai-mchip" class:err={!m.ok} title={m.error ?? ''}>
              {nameOf(m.slug)} <b>{m.ok ? m.count : '⚠'}</b>
              {#if m.source && m.source !== 'api'}<small>{$t(`llm.models_src.${m.source}`)}</small>{/if}
            </span>
          {/each}
          {#if $modelsStatus?.at}<span class="ai-muted ai-models-at">{$t('llm.models_read', { t: fmtModelsAt($modelsStatus.at) })}</span>{/if}
          {#if $modelsStatus?.added.length}
            <span class="ai-models-new" title={$modelsStatus.added.map((a) => `${a.slug}/${a.model}`).join('\n')}>
              {$t('llm.models_added', { n: $modelsStatus.added.length })}: {$modelsStatus.added.slice(0, 5).map((a) => a.model).join(', ')}{$modelsStatus.added.length > 5 ? '…' : ''}
            </span>
          {/if}
          {#if $modelsError}<span class="ai-models-new err">{$modelsError}</span>{/if}
        </div>
      {/if}

      {#if modelsOnly}
        {#if chainError && !chainDialog?.open}<p class="ai-error" role="alert">{chainError}</p>{/if}
        <ol class="ai-rows" aria-label={$t('llm.model_order')}>
          {#each chain as link, i (link.provider + ':' + i)}
            {@const notice = notices.find(n => n.provider === link.provider && n.model === modelOf(link))}
            <li class="ai-item model-row">
              <span class="ai-n">{i + 1}</span>
              <span class="ai-chip">{i ? $t('llm.backup_chip', { n: i }) : $t('llm.acc.primary')}</span>
              <span class="ai-name">{nameOf(link.provider)}</span>
              <span class="ai-model" title={modelOf(link)}>{modelOf(link)}
                {#if notice}<small class="retirement">{$t(notice.retired ? 'llm.live.past' : 'llm.live.until', { date: notice.date })}</small>{/if}
              </span>
              <span class="ai-row-actions">
                <button type="button" class="ai-btn" class:ghost={!notice} class:primary={!!notice} disabled={!connected.length || removingModel >= 0} on:click={() => openModel(i)}>{$t(notice ? 'llm.live.models' : 'llm.edit')}</button>
                <button type="button" class="ai-btn ghost" disabled={removingModel >= 0} on:click={() => removeModel(i)}>{$t('llm.remove')}</button>
              </span>
            </li>
          {:else}
            <li class="ai-empty">{$t(connected.length ? 'llm.auto_order' : 'llm.connect_first')}</li>
          {/each}
        </ol>
        <div class="ai-row-actions explainer">
          <button type="button" class="ai-btn ghost" on:click={() => dispatch('connections')}>← {$t('llm.connections')}</button>
        </div>
      {:else if rows.length === 0}
        <div class="ai-empty">
          <p>{$t('llm.empty_title')}</p>
          <div class="ai-row-actions">
            <button type="button" class="ai-btn primary" on:click={() => openConnect('nvidia')}>{$t('llm.empty_cta')}</button>
            <button type="button" class="ai-btn ghost" on:click={() => openConnect('')}>{$t('llm.see_all')}</button>
          </div>
        </div>
      {:else}
        <ul class="ai-rows">
          {#each rows as l (l.key)}
            {@const r = l.provider}
            {@const a = l.account}
            {@const last = l.extra ? null : r.lastTest}
            {@const st = a ? accountState(a, now) : null}
            {@const showState = !!a}
            {@const id = a?.id ?? r.slug}
            <li class="ai-item">
              <div class="ai-row">
                {#if a && showState && st}
                  <span class="ai-dot {st.kind}" aria-hidden="true"></span>
                {:else}
                  <span class="ai-dot" class:ok={last?.ok} class:err={last && !last.ok} aria-hidden="true"></span>
                {/if}
                <img src={r.logo} alt="" width="22" height="22" />

                {#if a && renaming === a.id}
                  <form class="ai-rename" on:submit|preventDefault={() => saveRename(a.id)}>
                    <input class="ai-input" bind:value={renameValue} maxlength="80" use:focusOnMount
                           aria-label={$t('llm.acc.rename_label')}
                           on:keydown={(e) => { if (e.key === 'Escape') renaming = ''; }} />
                    <button type="submit" class="ai-btn primary" disabled={accBusy}>{$t('llm.save')}</button>
                    <button type="button" class="ai-btn ghost" on:click={() => (renaming = '')}>{$t('llm.cancel')}</button>
                  </form>
                {:else}
                  <span class="ai-name" class:ai-name-acc={!!a}>
                    <span class="ai-name-row">
                      <span class="ai-name-t" title={lineName(l)}>{lineName(l)}</span>
                      {#if l.multi && !l.extra}<span class="ai-chip" title={$t('llm.acc.primary_hint')}>#1</span>{/if}
                    </span>
                    <!-- Which subscription this row is: the email is what tells two accounts apart. -->
                    {#if a}
                      {#if accountIdent(a)}<span class="ai-email" title={accountIdent(a)}>{accountIdent(a)}</span>
                      {:else}<span class="ai-email none">{$t('llm.acc.no_email')}</span>{/if}
                    {/if}
                  </span>
                  <span class="ai-meta" class:ai-state={showState} class:limited={st?.kind === 'limited'} class:down={st?.kind === 'down'}
                        role="status" aria-live="polite">
                    {#if showState && a}{stateText(a, now)}
                    {:else if testing[r.slug]}{$t('llm.state.testing')}
                    {:else if last}
                      {$t('llm.tested', { ago: $t(timeAgo(last.at).key, { n: timeAgo(last.at).n }) })}
                      {#if last.ok} · {last.latencyMs} ms{:else} · {$t(errorView(last.code).messageKey, { name: r.name, url: r.baseUrl })}{/if}
                    {:else}{$t('llm.never_tested')}{/if}
                  </span>
                  <span class="ai-row-actions" data-acc-menu>
                    {#if a && confirmAccount === a.id}
                      <span class="ai-confirm">{$t('llm.acc.remove_confirm', { name: accName(a, l.index) })}</span>
                      <button type="button" class="ai-btn ghost" on:click={() => (confirmAccount = '')}>{$t('llm.cancel')}</button>
                      <button type="button" class="ai-btn danger" disabled={accBusy}
                              on:click={async () => { const aid = a.id; confirmAccount = ''; await act(aid, () => removeClaudeAccount(aid)); }}>{$t('llm.remove')}</button>
                    {:else if !l.extra && confirmRemove === r.slug}
                      <span class="ai-confirm">{$t('llm.remove_confirm', { name: r.name })}</span>
                      <button type="button" class="ai-btn ghost" on:click={() => (confirmRemove = '')}>{$t('llm.cancel')}</button>
                      <button type="button" class="ai-btn danger" on:click={() => remove(r.slug)}>{$t('llm.remove')}</button>
                    {:else}
                      {#if a}
                        <button type="button" class="ai-btn" class:primary={a.down || !a.connected} disabled={accBusy} on:click={() => openSignIn(a.id)}>{$t(a.connected ? 'llm.acc.reconnect' : 'llm.acc.connect')}</button>
                      {:else}
                        <button type="button" class="ai-btn ghost" disabled={testing[r.slug]} on:click={() => test(r.slug)}>{$t('llm.test')}</button>
                        <button type="button" class="ai-btn ghost" on:click={() => openConnect(r.slug)}>{$t('llm.edit')}</button>
                      {/if}
                      {#if a && l.multi}
                        <button type="button" class="ai-more" aria-haspopup="menu" aria-expanded={menuFor === a.id}
                                aria-label={$t('llm.acc.menu', { name: lineName(l) })} on:click={() => toggleMenu(a.id)}>⋯</button>
                        {#if menuFor === a.id}
                          <ul class="ai-menu" role="menu">
                            <li role="none"><button type="button" role="menuitem" on:click={() => startRename(a)}>{$t('llm.acc.rename')}</button></li>
                            <li role="none"><button type="button" role="menuitem" disabled={l.index === 0 || accBusy} on:click={() => act(a.id, () => updateClaudeAccount(a.id, { move: 'up' }))}>{$t('llm.move_up')}</button></li>
                            <li role="none"><button type="button" role="menuitem" disabled={l.index === accounts.length - 1 || accBusy} on:click={() => act(a.id, () => updateClaudeAccount(a.id, { move: 'down' }))}>{$t('llm.move_down')}</button></li>
                            {#if !l.extra}
                              <li role="none"><button type="button" role="menuitem" on:click={() => { menuFor = ''; confirmRemove = ''; confirmAccount = a.id; }}>{$t('llm.acc.remove_account')}</button></li>
                              <li role="none"><button type="button" role="menuitem" class="danger" on:click={() => { menuFor = ''; confirmAccount = ''; confirmRemove = r.slug; }}>{$t('llm.acc.remove_provider')}</button></li>
                            {/if}
                          </ul>
                        {/if}
                      {/if}
                      {#if l.extra && a}
                        <button type="button" class="ai-btn ghost" on:click={() => { menuFor = ''; confirmAccount = a.id; }}>{$t('llm.remove')}</button>
                      {:else if !l.multi}
                        <button type="button" class="ai-btn ghost" on:click={() => (confirmRemove = r.slug)}>{$t('llm.remove')}</button>
                      {/if}
                    {/if}
                  </span>
                {/if}
              </div>
              {#if rowError[id]}<p class="ai-rowerr" role="alert">{rowError[id]}</p>{/if}
              {#if accountsError && r.slug === 'claude-code' && !l.extra}<p class="ai-rowmuted">{accountsError}</p>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</div>

<dialog class="ai-dialog" bind:this={connectDialog} aria-labelledby="ai-dialog-title" on:close={() => { dialogSlug = ''; signInId = ''; duplicate = null; addError = ''; }}>
  <header class="ai-dialog-head">
    <h2 id="ai-dialog-title">{signInId ? $t('llm.acc.signin_title', { name: signInName }) : dialogProvider ? dialogProvider.name : $t('llm.title')}</h2>
    <button type="button" class="ai-btn ghost" on:click={closeConnect}>{$t('llm.close')}</button>
  </header>
  {#if signInId}
    {#if signInAccount?.identity?.email}<p class="ai-muted">{signInAccount.identity.email}</p>{/if}
    {#if sessionError}<p class="ai-error" role="alert">{sessionError}</p>{/if}
    {#if duplicate}
      <p class="ai-notice" role="alert">{$t('llm.acc.duplicate', { label: duplicate.label, email: duplicate.email })}</p>
    {/if}
    {#key signInId}
      <ClaudeSignIn accountId={signInId} onDone={signedIn} />
    {/key}
  {:else if dialogProvider}
    {#key dialogProvider.slug}
      <ProviderConnect
        connectionOnly
        provider={dialogProvider}
        loginCommand={catalog?.claudeCodeLoginCommand ?? 'claude'}
        browserLogin={catalog?.claudeCodeBrowserLogin ?? false}
        pasteLogin={catalog?.claudeCodePasteLogin ?? false}
        on:back={() => (dialogSlug = '')}
        on:connected={onConnected}
      />
    {/key}
  {:else if catalog}
    {#if addError}<p class="ai-error" role="alert">{addError}</p>{/if}
    <ProviderGrid providers={catalog.providers} anotherClaude={canAddAccount} on:select={(e) => onSelect(e.detail)} />
  {/if}
</dialog>

<dialog class="ai-dialog narrow" bind:this={chainDialog} aria-labelledby="ai-chain-title">
  <header class="ai-dialog-head">
    <h2 id="ai-chain-title">{$t('llm.chain_title')}</h2>
  </header>
  <p class="ai-muted">{$t('llm.chain_hint')}</p>
  {#if chainError}<p class="ai-error" role="alert">{chainError}</p>{/if}
  <ol class="ai-chain">
    {#each draftChain as link, i (link.provider + i)}
      <li>
        <span class="ai-n">{i + 1}</span>
        <span class="ai-name">{nameOf(link.provider)}</span>
        <span class="ai-model">{modelOf(link)}</span>
        <button type="button" class="ai-btn ghost" aria-label={$t('llm.move_up')} disabled={i === 0} on:click={() => (draftChain = moveLink(draftChain, i, -1))}>↑</button>
        <button type="button" class="ai-btn ghost" aria-label={$t('llm.move_down')} disabled={i === draftChain.length - 1} on:click={() => (draftChain = moveLink(draftChain, i, 1))}>↓</button>
      </li>
    {/each}
  </ol>
  <footer class="ai-row-actions end">
    <button type="button" class="ai-btn ghost" on:click={() => chainDialog.close()}>{$t('llm.cancel')}</button>
    <button type="button" class="ai-btn primary" disabled={chainSaving} on:click={saveDraftChain}>{$t('llm.save')}</button>
  </footer>
</dialog>

<dialog class="ai-dialog narrow" bind:this={modelDialog} aria-labelledby="ai-model-title">
  <header class="ai-dialog-head">
    <h2 id="ai-model-title">{$t(editing < 0 ? 'llm.add_choice' : 'llm.change_model')}</h2>
  </header>
  {#if target}
    <div class="retirement">{target.model} · {$t(target.retired ? 'llm.live.past' : 'llm.live.until', { date: target.date })}</div>
  {/if}
  <label class="ai-field">
    <span class="ai-k">{$t('llm.provider_label')}</span>
    <select class="ai-input" value={modelSlug} disabled={modelSaving} on:change={(e) => listModels(e.currentTarget.value)}>
      {#each connected as p (p.slug)}<option value={p.slug}>{p.name}</option>{/each}
    </select>
  </label>
  {#if modelLoading}
    <p class="ai-muted">{$t('llm.loading_models')}</p>
  {:else if modelOptions.length}
    <label class="ai-field">
      <span class="ai-k">{$t('llm.model_label')}</span>
      <select class="ai-input" bind:value={modelPick}>
        {#if !modelPick}<option value="" disabled>{$t('llm.live.choose')}</option>{/if}
        {#each modelOptions as m (m)}<option value={m}>{m}</option>{/each}
      </select>
    </label>
  {:else if !modelError}
    <p class="ai-muted">{$t('llm.no_more_models')}</p>
  {/if}
  {#if modelSlug === 'claude-code'}<p class="ai-muted choice-note">{$t('llm.rotation')}</p>{/if}
  {#if editing !== 0 && chain.length}
    <label class="priority-choice"><input type="checkbox" bind:checked={makePrimary} disabled={modelSaving} /> {$t('llm.make_primary')}</label>
    {#if editing < 0}<p class="ai-muted">{$t('llm.placement')}</p>{/if}
  {/if}
  {#if modelError}<p class="ai-error" role="alert">{modelError}</p>{/if}
  <footer class="ai-row-actions end">
    <button type="button" class="ai-btn ghost" on:click={() => modelDialog.close()}>{$t('llm.cancel')}</button>
    <button type="button" class="ai-btn primary" disabled={!modelPick || modelSaving || modelLoading} on:click={saveModel}>{$t(editing < 0 ? 'llm.add' : 'llm.save')}</button>
  </footer>
</dialog>

<style>
  .ai { flex: 1 1 auto; overflow: auto; display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .ai-k { font-size: 12px; color: var(--text-2); }
  .retirement { display: block; font: 500 12px/1.5 var(--font-sans, sans-serif); color: #fbbf24; white-space: normal; }
  .ai-model { font-family: var(--font-mono); font-size: 12px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ai-field { display: grid; gap: 6px; margin-top: 12px; }
  .ai-muted { margin: 0; font-size: 13px; color: var(--text-2); }
  .ai-error { margin: 0; color: var(--red); }
  .ai-notice { margin: 0; padding: 8px 12px; border-radius: var(--radius-sm); border: 1px solid color-mix(in srgb, var(--orange) 40%, var(--border)); color: var(--orange); font-size: 13px; }
  .ai-list { flex: 1 1 auto; min-block-size: 185px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); display: flex; flex-direction: column; }
  .ai-list-head { flex-wrap: wrap; gap: 6px; display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid var(--border); }
  .ai-head-actions { flex-wrap: wrap; display: inline-flex; gap: 8px; align-items: center; }
  .ai-refresh { display: inline-flex; align-items: center; gap: 6px; }
  .ai-refresh svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .ai-refresh:disabled svg { animation: ai-spin 1s linear infinite; }
  @keyframes ai-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .ai-refresh:disabled svg { animation: none; } }
  .ai-models { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 8px 14px; border-bottom: 1px solid var(--border); font-size: 12px; }
  .ai-mchip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text-2); }
  .ai-mchip b { color: var(--text-1); }
  .ai-mchip small { font-size: 10.5px; color: var(--text-3); }
  .ai-mchip.err { border-color: rgba(244, 63, 94, .45); }
  .ai-mchip.err b { color: #FB7185; }
  .ai-models-at { font-size: 12px; }
  .ai-models-new { flex-basis: 100%; color: #34D399; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ai-models-new.err { color: #FB7185; }
  .ai-list-head h2 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text-1); }
  .explainer { padding: 8px 14px; border-bottom: 1px solid var(--border); }
  .model-row { display: grid; grid-template-columns: 22px 100px minmax(110px, 1fr) minmax(0, 2fr) auto; align-items: center; gap: 10px; padding: 10px 14px; }
  .model-row .ai-chip { justify-self: start; }
  .ai-rows { overflow: auto; overscroll-behavior: contain; flex: 1; min-height: 86px; list-style: none; margin: 0; padding: 0; }
  .ai-item { border-bottom: 1px solid var(--border); }
  .ai-item:last-child { border-bottom: 0; }
  .ai-row {
    display: grid; grid-template-columns: 10px 22px minmax(120px, 1fr) minmax(140px, 1.2fr) auto;
    align-items: center; gap: 10px; min-height: 44px; padding: 4px 14px;
  }
  .ai-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .ai-name-t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ai-name-acc { flex-direction: column; align-items: flex-start; gap: 1px; }
  .ai-name-row { display: flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; }
  .ai-email { font-size: 12px; font-weight: 500; color: #22D3EE; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ai-email.none { color: var(--text-3); font-style: italic; }
  .ai-chip {
    flex: none; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
    color: var(--gold); border: 1px solid color-mix(in srgb, var(--gold) 65%, transparent);
    background: color-mix(in srgb, var(--gold) 10%, transparent);
  }
  .ai-meta.ai-state { font-weight: 600; color: var(--green); }
  .ai-meta.ai-state.limited { color: var(--orange); }
  .ai-meta.ai-state.down { color: var(--red); }
  .ai-rowerr { margin: 0; padding: 0 14px 6px 56px; font-size: 12px; color: var(--red); }
  .ai-rowmuted { margin: 0; padding: 0 14px 6px 56px; font-size: 12px; color: var(--text-2); }
  .ai-rename { grid-column: 3 / -1; display: flex; gap: 6px; align-items: center; }
  .ai-input {
    flex: 1; min-width: 0; min-height: 34px; padding: 6px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm);
    background: var(--surface-1); color: var(--text-1); font-size: 13px;
  }
  .ai-input:focus-visible { outline: 2px solid var(--teal); outline-offset: 1px; }
  .ai-more {
    width: 34px; height: 34px; border-radius: var(--radius-sm); border: 1px solid transparent; background: transparent;
    color: var(--text-1); font-size: 18px; line-height: 1; cursor: pointer; transition: border-color 150ms ease-out;
  }
  .ai-more:hover, .ai-more[aria-expanded='true'] { border-color: var(--border-h); }
  .ai-more:focus-visible { outline: 2px solid var(--teal); outline-offset: 2px; }
  .ai-menu {
    position: absolute; top: 100%; right: 0; z-index: 20; min-width: 170px; margin: 2px 0 0; padding: 4px; list-style: none;
    border: 1px solid var(--border-h); border-radius: var(--radius-sm); background: var(--surface-1); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }
  .ai-menu button {
    display: block; width: 100%; min-height: 34px; padding: 6px 10px; border: 0; border-radius: 4px; background: transparent;
    color: var(--text-1); font-size: 13px; text-align: left; cursor: pointer;
  }
  .ai-menu button:hover:not(:disabled), .ai-menu button:focus-visible { background: var(--surface-3); outline: none; }
  .ai-menu button.danger { color: var(--red); }
  .ai-menu button:disabled { opacity: 0.4; cursor: not-allowed; }
  .ai-row img { border-radius: 5px; }
  .ai-name { font-size: 14px; font-weight: 600; color: var(--text-1); }
  .ai-meta { font-size: 12px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ai-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); }
  .ai-dot.ok { background: var(--green); }
  .ai-dot.err { background: var(--red); }
  .ai-dot.limited { background: var(--orange); }
  .ai-dot.down { background: var(--red); }
  .ai-dot.disconnected { background: var(--text-3); }
  .ai-row-actions { position: relative; display: flex; gap: 6px; align-items: center; justify-content: flex-end; flex-wrap: wrap; }
  .ai-row-actions.end { margin-top: 12px; }
  .ai-confirm { font-size: 12px; color: var(--text-1); }
  .ai-empty { padding: 20px 14px; display: grid; gap: 10px; justify-items: start; color: var(--text-1); }
  .ai-empty p { margin: 0; }
  .ai-btn {
    min-height: 34px; padding: 6px 12px; border-radius: var(--radius-sm); font-size: 13px; font-weight: 600; cursor: pointer;
    transition: border-color 150ms ease-out, background 150ms ease-out;
  }
  .ai-btn:focus-visible { outline: 2px solid var(--teal); outline-offset: 2px; }
  .ai-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .ai-btn.ghost { border: 1px solid var(--border); background: transparent; color: var(--text-1); }
  .ai-btn.ghost:hover:not(:disabled) { border-color: var(--border-h); }
  .ai-btn.primary { border: 1px solid var(--teal); background: var(--teal); color: #06201d; }
  .ai-btn.danger { border: 1px solid var(--red); background: transparent; color: var(--red); }
  .ai-dialog {
    /* A modal <dialog> centres itself through `margin: auto`, which the app's
       global reset zeroes — without this it opens pinned to the top-left. */
    margin: auto;
    width: min(980px, calc(100vw - 32px)); max-height: calc(100dvh - 48px); padding: 16px; overflow: auto;
    border: 1px solid var(--border-h); border-radius: var(--radius); background: var(--surface-1); color: var(--text-1);
  }
  .ai-dialog.narrow { width: min(520px, calc(100vw - 32px)); }
  .ai-dialog::backdrop { background: rgba(0, 0, 0, 0.55); }
  .ai-dialog-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
  .choice-note { margin-top: 12px; }
  .priority-choice { display: flex; align-items: center; gap: 6px; margin: 12px 0 4px; font-size: 13px; cursor: pointer; }
  .priority-choice input { accent-color: var(--teal); }
  .ai-field select { width: 100%; }
  .ai-dialog-head h2 { margin: 0; font-size: 16px; }
  .ai-chain { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; }
  .ai-chain li { display: grid; grid-template-columns: 22px 1fr minmax(0, 1fr) auto auto; gap: 8px; align-items: center; }
  .ai-n { font-size: 12px; color: var(--teal); font-weight: 700; }
  @media (max-width: 900px) {
    .ai-row { grid-template-columns: 10px 22px minmax(0,1fr); gap: 6px; }
    .ai-row .ai-meta { grid-column: 3; white-space: normal; }
    .model-row { grid-template-columns: 18px auto minmax(0,1fr); gap: 6px; }
    .model-row .ai-model, .model-row .ai-row-actions { grid-column: 2 / -1; }
    .ai-models { max-height: 60px; overflow: auto; }
    .ai-list { min-block-size: 310px; }
    .ai-row .ai-row-actions { grid-column: 1 / -1; }
    .ai-chain li { grid-template-columns: 18px minmax(0, 1fr) auto auto; }
    .ai-chain .ai-model { grid-column: 2; grid-row: 2; }
    .ai-chain .ai-name { grid-column: 2; grid-row: 1; }
    .ai-rename { grid-column: 3 / -1; }
  }
  @media (prefers-reduced-motion: reduce) { .ai-btn, .ai-more { transition: none; } }
</style>
