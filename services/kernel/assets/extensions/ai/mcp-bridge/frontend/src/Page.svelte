<script lang="ts">
  /**
   * MCP Connections.
   *
   * Two ways in, one box each. A remote server publishes its own auth
   * requirements, so its URL is enough to derive the transport, the scheme and
   * both OAuth endpoints. A local server is a command the kernel runs: the
   * operator pastes the command line or the JSON block its README gives, and
   * the form splits it. Manual fields appear only when a server cannot tell us.
   *
   * The page is a list and its detail: servers on the left, the selected
   * server's tools (and who gets them) on the right.
   */
  import { onMount, onDestroy } from 'svelte';
  import PageShell from '$shared/components/page/PageShell.svelte';
  import StatTile from '$shared/components/page/StatTile.svelte';
  import Card from '$shared/components/page/Card.svelte';
  import Btn from '$shared/components/page/Btn.svelte';
  import { PALETTE } from '$shared/components/page/palette';
  import type { ExtPageContext } from '$shared/types';
  import { parseStdioInput, parseEnvLines, type StdioSpec } from './command';
  import Catalog from './Catalog.svelte';
  import type { CatalogEntry } from './catalog';
  import { createI18n } from '$shared/i18n';
  import { dicts } from './i18n/index.js';

  /** Supplied by the dashboard shell; carries the authenticated RPC bridge. */
  export let ctx: ExtPageContext;

  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  onDestroy(i18n.destroy);

  const rpcPost = (action: string, args: Record<string, unknown> = {}) => ctx.rpc(action, args);

  type Status = 'disabled' | 'connecting' | 'connected' | 'needs_auth' | 'needs_reauth' | 'failed';
  type Filter = 'all' | 'connected' | 'attention';

  interface Server {
    id: string; name: string; transport: 'http' | 'stdio'; url: string | null;
    command: string | null; args: string[] | null; env: Record<string, string> | null;
    auth_mode: string; status: Status; last_error: string | null;
    last_connected_at: string | null; tool_count: number; enabled: boolean;
  }
  interface Tool { name: string; description: string | null }
  interface Agent { id: string; name: string; tool_count: number; unrestricted: boolean }

  let servers: Server[] = [];
  let agents: Agent[] = [];
  let loading = true;
  let busy: Record<string, boolean> = {};
  let pageError = '';
  let filter: Filter = 'all';

  // ── add flow ──
  let adding = false;
  let mode: 'url' | 'cmd' = 'url';
  let name = '';
  let nameTouched = false;
  let addError = '';
  // by URL
  let url = '';
  let probing = false;
  let probe: any = null;
  // by command
  let cmdText = '';
  let envText = '';

  // ── catalog ──
  let catalogOpen = false;
  $: taken = new Set(
    servers.flatMap((s) => [s.name.toLowerCase(), ...(s.url ? [s.url.toLowerCase().replace(/\/$/, '')] : [])]),
  );

  /** A catalog pick only fills the form: the operator still sees it and confirms. */
  function pickFromCatalog(entry: CatalogEntry) {
    catalogOpen = false;
    addError = ''; probe = null;
    name = entry.id; nameTouched = true;
    if (entry.url) {
      startAdd('url');
      url = entry.url; cmdText = ''; envText = '';
      runProbe();
    } else {
      startAdd('cmd');
      url = ''; cmdText = entry.command ?? '';
      envText = (entry.env ?? []).map((k) => `${k}=`).join('\n');
    }
  }

  // ── detail ──
  let selectedId: string | null = null;
  let tools: Tool[] = [];
  let toolsLoading = false;
  let assignment: Record<string, string> = {};
  let granting = false;
  let grantMsg = '';
  let confirmRemove = false;

  /** State is carried by a word and a colour together, never colour alone. */
  // The word is translated at render: $t('status.' + code).
  const STATUS: Record<Status, { color: string }> = {
    connected:    { color: PALETTE.emerald },
    connecting:   { color: PALETTE.sky },
    needs_auth:   { color: PALETTE.gold },
    needs_reauth: { color: PALETTE.gold },
    failed:       { color: PALETTE.rose },
    disabled:     { color: PALETTE.slate },
  };
  const NEEDS_YOU: Status[] = ['needs_auth', 'needs_reauth', 'failed'];

  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  async function load() {
    try {
      const res = await rpcPost('mcp.list', {});
      servers = res?.servers ?? [];
      pageError = '';
    } catch (e: any) {
      pageError = e?.message ?? $t('err.list');
    } finally {
      loading = false;
    }
    if (selectedId && !servers.some((s) => s.id === selectedId)) selectedId = null;
    if (!selectedId && !adding && servers.length) select(servers[0].id);
    // A connection in flight settles on its own: look again shortly.
    if (pollTimer) clearTimeout(pollTimer);
    if (servers.some((s) => s.status === 'connecting')) pollTimer = setTimeout(load, 2000);
  }

  async function loadAgents() {
    try {
      const res = await rpcPost('mcp.agents', {});
      agents = res?.agents ?? [];
    } catch { agents = []; }
  }

  // The OAuth sign-in happens in another tab: refresh when the operator comes back.
  const onFocus = () => { if (!loading) load(); };

  onMount(() => {
    load(); loadAgents();
    window.addEventListener('focus', onFocus);
  });
  onDestroy(() => {
    if (pollTimer) clearTimeout(pollTimer);
    if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
  });

  function since(iso: string | null, tr = $t): string {
    if (!iso) return '';
    const s = Math.floor((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return tr('since.just_now');
    if (s < 3600) return tr('since.minutes', { n: Math.floor(s / 60) });
    if (s < 86400) return tr('since.hours', { n: Math.floor(s / 3600) });
    return tr('since.days', { n: Math.floor(s / 86400) });
  }

  /** What a server runs or where it lives, on one line. */
  function where(s: Server, tr = $t): string {
    if (s.transport === 'http') return s.url ?? '';
    return [s.command ?? '', ...(s.args ?? [])].join(' ').trim() || tr('where.local');
  }
  const initials = (n: string) => n.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || '··';

  // ── derived ──
  $: connected = servers.filter((s) => s.status === 'connected');
  $: attention = servers.filter((s) => NEEDS_YOU.includes(s.status));
  $: toolTotal = connected.reduce((n, s) => n + (s.tool_count ?? 0), 0);
  $: shown = filter === 'connected' ? connected : filter === 'attention' ? attention : servers;
  $: selected = servers.find((s) => s.id === selectedId) ?? null;
  $: grantable = agents.filter((a) => !a.unrestricted);
  $: pending = Object.entries(assignment).filter(([, a]) => a);
  $: subLine = loading
    ? $t('sub.loading')
    : servers.length === 0
      ? $t('sub.empty')
      : [
          $t(servers.length === 1 ? 'sub.servers.one' : 'sub.servers.other', { n: servers.length }),
          $t(connected.length === 1 ? 'sub.connected.one' : 'sub.connected.other', { n: connected.length }),
          $t('sub.tools', { n: toolTotal }),
        ].join(' · ');

  // ── add: by URL ──
  /** Derives a sane prefix from the host: mcp.upwork.com → upwork */
  function suggestName(u: string): string {
    try {
      const host = new URL(u).hostname.replace(/^(www|mcp|api)\./, '');
      return host.split('.')[0].replace(/[^a-z0-9_-]/gi, '') || 'server';
    } catch { return ''; }
  }

  async function runProbe() {
    if (!url.trim() || probing) return;
    addError = ''; probe = null; probing = true;
    try {
      const res = await rpcPost('mcp.discover', { url: url.trim() });
      if (res?.ok) { probe = res; if (!nameTouched) name = suggestName(url); }
      else addError = res?.error ?? $t('err.endpoint');
    } catch (e: any) {
      addError = e?.message ?? $t('err.endpoint');
    } finally { probing = false; }
  }

  // ── add: by command ──
  $: cmdParse = cmdText.trim() ? parseStdioInput(cmdText) : null;
  $: cmdSpec = cmdParse && cmdParse.ok ? cmdParse.spec : null;
  $: cmdEnv = cmdSpec ? { ...cmdSpec.env, ...parseEnvLines(envText) } : {};
  $: if (mode === 'cmd' && cmdSpec && !nameTouched) name = cmdSpec.name;
  const specLine = (spec: StdioSpec) => [spec.command, ...spec.args].join(' ');

  const NAME_OK = /^[a-z0-9][a-z0-9_-]*$/i;
  $: nameTaken = servers.some((s) => s.name.toLowerCase() === name.trim().toLowerCase());
  $: nameError = !name.trim() ? ''
    : !NAME_OK.test(name.trim()) ? $t('name.err.chars')
    : nameTaken ? $t('name.err.taken') : '';
  // A variable left blank would reach the server as an empty key.
  $: missingEnv = mode === 'cmd' ? Object.entries(cmdEnv).filter(([, v]) => !v.trim()).map(([k]) => k) : [];
  $: canAdd = !!name.trim() && !nameError && !busy.add && (mode === 'url' ? !!probe : !!cmdSpec && missingEnv.length === 0);

  function startAdd(m: 'url' | 'cmd' = mode) {
    adding = true; mode = m; addError = '';
  }
  function switchMode(m: 'url' | 'cmd') {
    if (mode === m) return;
    mode = m; addError = '';
    if (!nameTouched) name = '';
  }
  function cancelAdd() {
    adding = false; addError = ''; url = ''; probe = null; cmdText = ''; envText = '';
    name = ''; nameTouched = false;
    if (!selectedId && servers.length) select(servers[0].id);
  }

  async function confirmAdd() {
    if (!canAdd) return;
    busy = { ...busy, add: true }; addError = '';
    try {
      const args = mode === 'url'
        ? {
            name: name.trim(), transport: 'http', url: url.trim(),
            auth_mode: probe.auth_mode,
            authorize_url: probe.authorize_url, token_url: probe.token_url,
          }
        : {
            name: name.trim(), transport: 'stdio',
            command: cmdSpec!.command, args: cmdSpec!.args,
            ...(Object.keys(cmdEnv).length ? { env: cmdEnv } : {}),
          };
      const res = await rpcPost('mcp.add', args);
      cancelAdd();
      await load();
      if (res?.server?.id) select(res.server.id);
    } catch (e: any) {
      addError = e?.message ?? $t('err.add');
    } finally { busy = { ...busy, add: false }; }
  }

  // ── server actions ──
  async function act(id: string, action: 'mcp.connect' | 'mcp.disconnect' | 'mcp.remove') {
    busy = { ...busy, [id]: true }; pageError = '';
    try {
      await rpcPost(action, { server_id: id });
      if (action === 'mcp.remove' && selectedId === id) selectedId = null;
      await load();
    } catch (e: any) {
      pageError = e?.message ?? $t('err.action');
    } finally { busy = { ...busy, [id]: false }; confirmRemove = false; }
  }

  async function signIn(id: string) {
    busy = { ...busy, [id]: true }; pageError = '';
    try {
      const res = await rpcPost('mcp.auth.start', { server_id: id, origin: window.location.origin });
      if (res?.authorization_url) window.open(res.authorization_url, '_blank', 'noopener');
    } catch (e: any) {
      pageError = e?.message ?? $t('err.signin');
    } finally { busy = { ...busy, [id]: false }; }
  }

  async function loadTools(id: string) {
    toolsLoading = true;
    try {
      const res = await rpcPost('mcp.get', { server_id: id });
      if (selectedId === id) tools = res?.tools ?? [];
    } catch { if (selectedId === id) tools = []; }
    finally { toolsLoading = false; }
  }

  function select(id: string) {
    if (adding) cancelAddQuietly();
    if (selectedId === id) return;
    selectedId = id; tools = []; assignment = {}; grantMsg = ''; confirmRemove = false;
  }
  // A server's tools change when it connects or drops: read them again whenever
  // the selected server, its state or its tool count does.
  let toolsKey = '';
  $: {
    const key = selected ? `${selected.id}:${selected.status}:${selected.tool_count}` : '';
    if (key !== toolsKey) {
      toolsKey = key;
      if (selected) loadTools(selected.id);
    }
  }
  /** Leaving the add form for a server keeps what was typed, in case it was a slip. */
  function cancelAddQuietly() { adding = false; addError = ''; }

  function assignAll(agentId: string) {
    assignment = Object.fromEntries(tools.map((x) => [x.name, agentId]));
  }

  async function applyGrants() {
    granting = true; grantMsg = '';
    try {
      const byAgent = new Map<string, string[]>();
      for (const [toolName, agentId] of pending) {
        byAgent.set(agentId, [...(byAgent.get(agentId) ?? []), toolName]);
      }
      const parts: string[] = [];
      for (const [agentId, list] of byAgent) {
        const r = await rpcPost('mcp.grant', { agent_id: agentId, tools: list });
        parts.push(r?.changed ? `${r.agent}: +${r.added.length}` : `${r.agent}: ${r.reason}`);
      }
      grantMsg = parts.join(' · ');
      assignment = {};
      await loadAgents();
    } catch (e: any) {
      grantMsg = e?.message ?? $t('err.grant');
    } finally { granting = false; }
  }
</script>

<PageShell title={$t('title')} eyebrow={$t('eyebrow')} sub={subLine} cols="minmax(0, 1.05fr) minmax(0, 1.2fr)">
  <svelte:fragment slot="tiles">
    <StatTile clickable on={filter === 'all'} color={PALETTE.cyan} value={loading ? '—' : servers.length} label={$t('tile.servers')}
      title={$t('tile.servers.title')} on:click={() => (filter = 'all')} />
    <StatTile clickable on={filter === 'connected'} color={PALETTE.emerald} value={loading ? '—' : connected.length} label={$t('tile.connected')}
      title={$t('tile.connected.title')} on:click={() => (filter = filter === 'connected' ? 'all' : 'connected')} />
    <StatTile clickable on={filter === 'attention'} alert={attention.length > 0} color={PALETTE.gold}
      value={loading ? '—' : attention.length} label={$t('tile.attention')}
      title={$t('tile.attention.title')} on:click={() => (filter = filter === 'attention' ? 'all' : 'attention')} />
    <StatTile color={PALETTE.violet} value={loading ? '—' : toolTotal} label={$t('tile.tools')} title={$t('tile.tools.title')} />
  </svelte:fragment>
  <svelte:fragment slot="actions">
    <Btn title={$t('catalog.btn.title')} on:click={() => (catalogOpen = true)}>{$t('catalog.btn')}</Btn>
    <Btn variant="primary" on:click={() => startAdd()}>{$t('add.btn')}</Btn>
  </svelte:fragment>

  <!-- ── Left: the servers ── -->
  <Card title={$t('tile.servers')} count={loading ? '' : shown.length} color={PALETTE.cyan}>
    {#if pageError}<p class="mc-err" role="alert">{pageError}</p>{/if}
    {#if loading}
      <ul class="ol-list" aria-hidden="true">
        {#each Array(4) as _, i}<li class="mc-skel" style="--i:{i}"></li>{/each}
      </ul>
    {:else if servers.length === 0}
      <div class="mc-empty">
        <strong>{$t('empty.title')}</strong>
        <p>{$t('empty.body')}</p>
        <div class="mc-empty-acts">
          <Btn variant="primary" on:click={() => (catalogOpen = true)}>{$t('empty.catalog')}</Btn>
          <Btn on:click={() => startAdd('url')}>{$t('empty.url')}</Btn>
          <Btn on:click={() => startAdd('cmd')}>{$t('empty.cmd')}</Btn>
        </div>
      </div>
    {:else if shown.length === 0}
      <p class="ol-empty">{$t('filter.none')}</p>
    {:else}
      <ul class="ol-list">
        {#each shown as s (s.id)}
          <li>
            <button type="button" class="ol-row mc-row" class:on={selectedId === s.id && !adding}
              style="--oc: {STATUS[s.status].color}" aria-pressed={selectedId === s.id && !adding} on:click={() => select(s.id)}>
              <span class="ol-mark">{initials(s.name)}</span>
              <span class="ol-row-txt">
                <b>{s.name}</b>
                <small>{where(s, $t)}</small>
              </span>
              <span class="mc-row-end">
                <span class="ol-st" class:live={s.status === 'connecting'} style="--sc: {STATUS[s.status].color}"><i></i>{$t(`status.${s.status}`)}</span>
                <span class="ol-cnt">
                  {#if s.status === 'connected'}<b>{s.tool_count}</b> {$t(s.tool_count === 1 ? 'row.tool.one' : 'row.tool.other')}{:else}{$t(s.transport === 'stdio' ? 'row.local' : 'row.remote')}{/if}
                </span>
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </Card>

  <!-- ── Right: add a server, or the selected one ── -->
  {#if adding}
    <Card title={$t('add.title')} color={PALETTE.gold}>
      <svelte:fragment slot="head">
        <div class="ol-seg mc-seg" role="tablist" aria-label={$t('add.how')}>
          <button type="button" role="tab" class:on={mode === 'url'} aria-selected={mode === 'url'} on:click={() => switchMode('url')}>{$t('mode.url')}</button>
          <button type="button" role="tab" class:on={mode === 'cmd'} aria-selected={mode === 'cmd'} on:click={() => switchMode('cmd')}>{$t('mode.cmd')}</button>
        </div>
      </svelte:fragment>

      <div class="mc-form">
        {#if mode === 'url'}
          <label class="mc-lbl" for="mcp-url">{$t('url.label')}</label>
          <div class="mc-line">
            <input id="mcp-url" class="mc-in mono" bind:value={url} placeholder="https://mcp.context7.com/mcp"
              spellcheck="false" autocomplete="off" on:input={() => (probe = null)}
              on:keydown={(e) => e.key === 'Enter' && runProbe()} />
            <Btn disabled={!url.trim() || probing} on:click={runProbe}>{probing ? $t('url.reading') : $t('url.detect')}</Btn>
          </div>
          <p class="mc-hint">{$t('url.hint')}</p>

          {#if probe}
            <div class="mc-found">
              <strong>{probe.resource_name ?? $t('probe.default_name')}</strong>
              <span class="ol-chip soft" style="--c: {probe.auth_mode === 'none' ? PALETTE.emerald : PALETTE.sky}">
                {probe.auth_mode === 'none' ? $t('probe.no_auth') : 'OAuth 2.1'}
              </span>
              {#if probe.pkce_s256}<span class="ol-chip soft" style="--c: {PALETTE.violet}">PKCE S256</span>{/if}
            </div>
            {#if probe.manual_required}
              <p class="mc-warn">{$t('probe.manual')}</p>
            {/if}
          {/if}
        {:else}
          <label class="mc-lbl" for="mcp-cmd">{$t('cmd.label')}</label>
          <textarea id="mcp-cmd" class="mc-in mono mc-area" rows="4" bind:value={cmdText} spellcheck="false" autocomplete="off"
            placeholder={`npx -y @upstash/context7-mcp\n\n${$t('cmd.placeholder_or')}\n{ "mcpServers": { "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] } } }`}></textarea>
          <p class="mc-hint">{$t('cmd.hint')}</p>

          {#if cmdParse && !cmdParse.ok}
            <p class="mc-err" role="alert">{$t(`err.cmd.${cmdParse.code}`)}</p>
          {/if}
          {#if cmdSpec}
            <div class="mc-found col">
              <span class="mc-k">{$t('cmd.runs')}</span>
              <code class="mc-cmd">{specLine(cmdSpec)}</code>
              {#if Object.keys(cmdEnv).length}
                <span class="mc-k">{$t('cmd.with_vars')}</span>
                <span class="mc-envs">
                  {#each Object.keys(cmdEnv) as k}<span class="ol-chip soft" style="--c: {PALETTE.violet}">{k}</span>{/each}
                </span>
              {/if}
            </div>
          {/if}

          <label class="mc-lbl" for="mcp-env">{$t('env.label')} <span class="mc-opt">{$t('env.opt')}</span></label>
          <textarea id="mcp-env" class="mc-in mono mc-area" rows="2" bind:value={envText} spellcheck="false" autocomplete="off"
            placeholder="API_KEY=…"></textarea>
          {#if missingEnv.length}
            <p class="mc-warn" role="status">{$t('env.missing', { list: missingEnv.join(', ') })}</p>
          {/if}
          <p class="mc-warn">{$t('cmd.warn')}</p>
        {/if}

        {#if mode === 'cmd' ? cmdSpec : probe}
          <label class="mc-lbl" for="mcp-name">{$t('name.label')} <span class="mc-opt mono">{$t('name.prefix', { pattern: `mcp_${name.trim() || '…'}_*` })}</span></label>
          <input id="mcp-name" class="mc-in" bind:value={name} spellcheck="false" autocomplete="off"
            on:input={() => (nameTouched = true)} on:keydown={(e) => e.key === 'Enter' && confirmAdd()} />
          {#if nameError}<p class="mc-err" role="alert">{nameError}</p>{/if}
        {/if}

        {#if addError}<p class="mc-err" role="alert">{addError}</p>{/if}

        <div class="mc-acts">
          <Btn on:click={cancelAdd}>{$t('cancel')}</Btn>
          <Btn variant="primary" disabled={!canAdd} on:click={confirmAdd}>{busy.add ? $t('adding') : $t('add.confirm')}</Btn>
        </div>
      </div>
    </Card>
  {:else if selected}
    <Card color={STATUS[selected.status].color}>
      <svelte:fragment slot="head">
        <div class="ol-mhead mc-head" style="--oc: {STATUS[selected.status].color}">
          <span class="ol-mark lg">{initials(selected.name)}</span>
          <div class="ol-ttl">
            <p class="ol-eyebrow">{selected.transport === 'stdio' ? $t('mode.cmd') : $t('detail.remote')}</p>
            <h2 class="ol-title">{selected.name}</h2>
          </div>
          <span class="ol-st" class:live={selected.status === 'connecting'} style="--sc: {STATUS[selected.status].color}"><i></i>{$t(`status.${selected.status}`)}</span>
        </div>
      </svelte:fragment>
      <svelte:fragment slot="top">
        <div class="mc-facts">
          <code class="mc-cmd">{where(selected, $t)}</code>
          {#if selected.env && Object.keys(selected.env).length}
            <span class="mc-envs">
              {#each Object.keys(selected.env) as k}<span class="ol-chip soft" style="--c: {PALETTE.violet}">{k}</span>{/each}
            </span>
          {/if}
          {#if selected.last_connected_at}<span class="mc-when">{$t('detail.last', { since: since(selected.last_connected_at, $t) })}</span>{/if}
        </div>
        {#if selected.last_error}<p class="mc-err" role="alert">{selected.last_error}</p>{/if}
        <div class="mc-bar">
          {#if selected.status === 'needs_auth' || selected.status === 'needs_reauth'}
            <Btn variant="primary" small disabled={busy[selected.id]} on:click={() => signIn(selected.id)}>{$t('action.sign_in')}</Btn>
          {:else if selected.status === 'failed' || selected.status === 'disabled'}
            <Btn variant="primary" small disabled={busy[selected.id]} on:click={() => act(selected.id, 'mcp.connect')}>
              {selected.status === 'failed' ? $t('action.retry') : $t('action.connect')}
            </Btn>
          {:else if selected.status === 'connected'}
            <Btn small disabled={busy[selected.id]} on:click={() => act(selected.id, 'mcp.disconnect')}>{$t('action.disconnect')}</Btn>
          {/if}
          <span class="mc-grow"></span>
          {#if confirmRemove}
            <span class="mc-when">{$t('remove.ask', { name: selected.name })}</span>
            <Btn small on:click={() => (confirmRemove = false)}>{$t('remove.no')}</Btn>
            <Btn variant="danger" small disabled={busy[selected.id]} on:click={() => act(selected.id, 'mcp.remove')}>{$t('remove.yes')}</Btn>
          {:else}
            <Btn variant="danger" small disabled={busy[selected.id]} on:click={() => (confirmRemove = true)}>{$t('action.remove')}</Btn>
          {/if}
        </div>
        {#if tools.length}
          <div class="mc-thead">
            <h3 class="ol-h">Tools <small>{tools.length}</small></h3>
            {#if grantable.length}
              <label class="mc-all">{$t('tools.all_to')}
                <select class="mc-in mc-sel" on:change={(e) => assignAll(e.currentTarget.value)} aria-label={$t('tools.all_to.aria')}>
                  <option value="">—</option>
                  {#each grantable as a (a.id)}<option value={a.id}>{a.name}</option>{/each}
                </select>
              </label>
            {/if}
          </div>
        {/if}
      </svelte:fragment>

      {#if toolsLoading && tools.length === 0}
        <p class="ol-empty">{$t('tools.loading')}</p>
      {:else if tools.length === 0}
        <p class="ol-empty">
          {selected.status === 'connected' ? $t('tools.none_published') : $t('tools.when_connected')}
        </p>
      {:else}
        <ul class="mc-tools">
          {#each tools as tool (tool.name)}
            <li>
              <div class="mc-tool">
                <code>{tool.name}</code>
                {#if tool.description}<p>{tool.description}</p>{/if}
              </div>
              {#if grantable.length}
                <select class="mc-in mc-sel" bind:value={assignment[tool.name]} aria-label={$t('tools.assign.aria', { tool: tool.name })}>
                  <option value="">—</option>
                  {#each grantable as a (a.id)}<option value={a.id}>{a.name}</option>{/each}
                </select>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}

      {#if tools.length}
        <div class="mc-grant">
          <span class="mc-when" role="status">
            {grantMsg || (grantable.length ? $t('grant.pick') : $t('grant.all_have'))}
          </span>
          {#if grantable.length}
            <Btn variant="primary" small disabled={pending.length === 0 || granting} on:click={applyGrants}>
              {granting ? $t('grant.applying') : $t('grant.assign', { n: pending.length })}
            </Btn>
          {/if}
        </div>
      {/if}
    </Card>
  {:else}
    <Card title={$t('add.how')} color={PALETTE.violet}>
      <div class="mc-how">
        <button type="button" class="ol-tile" style="--oc: {PALETTE.gold}" on:click={() => (catalogOpen = true)}>
          <span class="ol-name">{$t('how.catalog.title')}</span>
          <span class="mc-how-txt">{$t('how.catalog.body')}</span>
        </button>
        <button type="button" class="ol-tile" style="--oc: {PALETTE.sky}" on:click={() => startAdd('url')}>
          <span class="ol-name">{$t('mode.url')}</span>
          <span class="mc-how-txt">{$t('how.url.body')}</span>
        </button>
        <button type="button" class="ol-tile" style="--oc: {PALETTE.violet}" on:click={() => startAdd('cmd')}>
          <span class="ol-name">{$t('mode.cmd')}</span>
          <span class="mc-how-txt">{$t('how.cmd.body')}</span>
        </button>
      </div>
    </Card>
  {/if}
</PageShell>

<Catalog open={catalogOpen} {taken} t={$t} on:close={() => (catalogOpen = false)} on:pick={(e) => pickFromCatalog(e.detail)} />

<style>
  /* The office look draws the frame; this file only sizes what a person reads and types. */
  .mono { font-family: var(--font-mono); }

  /* ── server rows: taller than the stock row, two lines of context ── */
  .mc-row { padding: 10px 12px; gap: 12px; }
  .mc-row :global(.ol-mark) { width: 34px; height: 34px; border-radius: 10px; font-size: 12px; }
  .mc-row :global(.ol-row-txt b) { font-size: 15px; }
  .mc-row :global(.ol-row-txt small) { font-size: 12px; font-family: var(--font-mono); }
  .mc-row-end { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
  .mc-row :global(.ol-st) { font-size: 12px; }

  .mc-skel {
    height: 56px; border-radius: 10px; list-style: none;
    background: linear-gradient(90deg, var(--surface-2) 0%, color-mix(in srgb, var(--gold) 10%, var(--surface-3)) 50%, var(--surface-2) 100%);
    background-size: 300% 100%; animation: mcShimmer 1.4s ease-in-out infinite; animation-delay: calc(var(--i, 0) * 90ms);
  }
  @keyframes mcShimmer { 0% { background-position: 100% 0; } 100% { background-position: -100% 0; } }

  .mc-empty { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 36px 24px; text-align: center; }
  .mc-empty strong { font: 700 17px/1.2 var(--font-display); }
  .mc-empty p { margin: 0; max-width: 46ch; font-size: 14.5px; line-height: 1.5; color: var(--text-2); }
  .mc-empty-acts { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 8px; }

  /* ── add form ── */
  .mc-seg { margin-left: auto; }
  .mc-form { display: flex; flex-direction: column; gap: 8px; padding: 4px 2px 2px; }
  .mc-lbl { margin-top: 6px; font: 700 12.5px var(--font-body); color: var(--text-2); }
  .mc-opt { margin-left: 6px; font-weight: 500; font-size: 11.5px; color: var(--text-3); }
  .mc-line { display: flex; gap: 8px; align-items: center; }
  .mc-in {
    box-sizing: border-box; width: 100%; min-width: 0; min-height: 38px; padding: 8px 11px; border-radius: 10px;
    border: 1px solid var(--border-h); background: var(--surface-1); color: var(--text-1); font: inherit; font-size: 14px;
  }
  .mc-in.mono { font-family: var(--font-mono); font-size: 13px; }
  .mc-in::placeholder { color: var(--text-3); }
  .mc-in:focus-visible { outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 22%, transparent); }
  .mc-area { resize: vertical; line-height: 1.5; }
  .mc-hint { margin: 0; font-size: 13px; line-height: 1.45; color: var(--text-3); }
  .mc-warn { margin: 0; font-size: 13px; line-height: 1.45; color: color-mix(in srgb, var(--gold) 70%, white); }
  .mc-err { margin: 0; font-size: 13.5px; line-height: 1.45; color: #fda4af; }

  .mc-found {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 10px;
    background: color-mix(in srgb, var(--gold) 6%, var(--surface-2)); border: 1px solid color-mix(in srgb, var(--gold) 22%, var(--border));
  }
  .mc-found.col { flex-direction: column; align-items: stretch; gap: 5px; }
  .mc-found strong { font: 700 15px var(--font-display); }
  .mc-k { font: 700 10.5px var(--font-body); text-transform: uppercase; letter-spacing: .08em; color: var(--text-3); }
  .mc-cmd { font-family: var(--font-mono); font-size: 13px; line-height: 1.5; color: var(--text-1); overflow-wrap: anywhere; }
  .mc-envs { display: flex; flex-wrap: wrap; gap: 5px; }
  .mc-acts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }

  /* ── selected server ── */
  .mc-head { flex: 1; min-width: 0; }
  .mc-head :global(.ol-st) { font-size: 12.5px; }
  .mc-facts { display: flex; flex-direction: column; gap: 6px; padding: 9px 11px; border-radius: 10px; background: var(--surface-2); }
  .mc-when { font-size: 12.5px; color: var(--text-3); }
  .mc-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .mc-grow { flex: 1; }
  .mc-thead { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 4px; }
  .mc-all { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; color: var(--text-2); white-space: nowrap; }
  .mc-sel { flex: none; width: auto; max-width: 190px; min-height: 32px; padding: 4px 8px; font-size: 13px; }

  .mc-tools { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .mc-tools li { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 9px 4px; border-bottom: 1px solid var(--border); }
  .mc-tools li:last-child { border-bottom: 0; }
  .mc-tool { flex: 1; min-width: 0; }
  .mc-tool code { font-family: var(--font-mono); font-size: 13.5px; font-weight: 600; color: var(--text-1); overflow-wrap: anywhere; }
  /* Descriptions are read, not scanned: system font at reading size. */
  .mc-tool p {
    margin: 3px 0 0; font: 400 14.5px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif; color: var(--text-2);
    display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
  }
  .mc-grant { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 9px; margin-top: auto; border-top: 1px solid var(--border); position: sticky; bottom: 0; background: var(--surface-1); }

  .mc-how { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
  .mc-how :global(.ol-tile) { padding: 14px; gap: 7px; }
  .mc-how :global(.ol-name) { font-size: 16px; white-space: normal; }
  .mc-how-txt { font-size: 14px; line-height: 1.5; color: var(--text-2); }

  @media (max-width: 700px) {
    .mc-how { grid-template-columns: minmax(0, 1fr); }
    .mc-row-end { display: none; }
    .mc-tools li { flex-direction: column; align-items: stretch; }
    .mc-sel { max-width: none; width: 100%; }
  }
  @media (prefers-reduced-motion: reduce) { .mc-skel { animation: none; } }
</style>
