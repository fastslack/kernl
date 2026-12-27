<script lang="ts">
  import { t } from '$lib/i18n';
  /*
    /friends — the instances this LifeKernl shares with.

    The page is built around one idea: your npub is the thing you hand to
    someone, and their npub is the thing you paste back. Everything else —
    which transport won, whether they are online — is status, not action, so
    it stays quiet until it matters.
  */
  import { onMount } from 'svelte';
  import { confirm as confirmDialog } from '$shared/feedback';
  import { apiFetchRaw, readApiError } from '$lib/api.js';
  import { PageShell, StatTile, Card, PALETTE } from '$shared/components/page/index';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import TorCard from './TorCard.svelte';

  interface Friend {
    npub: string;
    petname: string;
    trust: 'pending' | 'trusted' | 'revoked';
    note: string;
    last_seen_at: string | null;
    last_reach: string;
    last_error: string;
    manual_url: string;
    created_at: string;
  }
  interface Reach { kind: 'lan' | 'direct' | 'onion'; url: string; prio: number }
  interface Descriptor { name: string; npub: string; reach: Reach[] }

  let selfNpub = '';
  let descriptor: Descriptor | null = null;
  let friends: Friend[] = [];
  let loading = true;
  let error = '';
  let copied = false;

  let newNpub = '';
  let newPetname = '';
  let adding = false;

  /** npub -> address being typed, for rows whose address editor is open. */
  let addrDraft: Record<string, string> = {};
  let addrOpen: Record<string, boolean> = {};
  let addrBusy: Record<string, boolean> = {};

  /** npub -> live probe result, so a row can show what actually answered. */
  let probes: Record<string, { busy: boolean; via?: string; reachable?: boolean; error?: string }> = {};

  async function call(path: string, init: RequestInit = {}): Promise<any> {
    const r = await apiFetchRaw(path, init);
    if (!r.ok) throw new Error((await readApiError(r)) ?? `HTTP ${r.status}`);
    return r.json();
  }

  async function load() {
    loading = true;
    try {
      const [me, list] = await Promise.all([
        call('/api/peering/whoami'),
        call('/api/peering/friends'),
      ]);
      selfNpub = me.npub ?? '';
      descriptor = me.descriptor ?? null;
      friends = list.friends ?? [];
      error = '';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    load();
    loadTor();
    return () => clearTimeout(torPoll);
  });

  // ── Tor: reachable from any network ─────────────────────────
  interface OnionService { id: string; label: string; description: string; enabled: boolean; locked: boolean }
  interface TorStatus {
    enabled: boolean;
    state: 'off' | 'missing' | 'starting' | 'up' | 'error';
    progress: number;
    onion: string;
    error: string;
    external: boolean;
    services?: OnionService[];
  }
  let svcBusy: Record<string, boolean> = {};

  /** Publish or withdraw one service on the onion. Everything else stays 404. */
  async function setService(svc: OnionService) {
    svcBusy = { ...svcBusy, [svc.id]: true };
    try {
      tor = await call(`/api/peering/tor/services/${encodeURIComponent(svc.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !svc.enabled }),
      });
      error = '';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      await loadTor();
    } finally {
      svcBusy = { ...svcBusy, [svc.id]: false };
    }
  }
  let tor: TorStatus | null = null;
  let torBusy = false;
  let torCopied = false;
  let torPoll: ReturnType<typeof setTimeout> | undefined;

  async function loadTor() {
    try {
      tor = await call('/api/peering/tor');
    } catch {
      tor = null; // an older kernel without the switch: hide the row
    }
    scheduleTorPoll();
  }

  /** While tor connects the progress moves every few seconds; follow it. */
  function scheduleTorPoll() {
    clearTimeout(torPoll);
    if (tor?.state === 'starting') torPoll = setTimeout(loadTor, 1500);
    else if (tor?.state === 'up' && !descriptor?.reach?.some((r) => r.kind === 'onion')) load();
  }

  async function setTor(on: boolean) {
    torBusy = true;
    try {
      tor = await call('/api/peering/tor', { method: 'PUT', body: JSON.stringify({ enabled: on }) });
      error = '';
      await load(); // the reach chips change with it
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      await loadTor();
    } finally {
      torBusy = false;
    }
    scheduleTorPoll();
  }

  async function copyOnion() {
    if (!tor?.onion) return;
    try {
      await navigator.clipboard.writeText(tor.onion);
      torCopied = true;
      setTimeout(() => (torCopied = false), 1600);
    } catch {
      error = 'could not reach the clipboard — select the address and copy it by hand';
    }
  }

  async function copySelf() {
    try {
      await navigator.clipboard.writeText(selfNpub);
      copied = true;
      setTimeout(() => (copied = false), 1600);
    } catch {
      error = 'could not reach the clipboard — select the key and copy it by hand';
    }
  }

  async function addFriend() {
    const npub = newNpub.trim();
    if (!npub) return;
    adding = true;
    try {
      const res = await call('/api/peering/friends', {
        method: 'POST',
        body: JSON.stringify({ npub, petname: newPetname.trim() }),
      });
      friends = res.friends ?? friends;
      newNpub = '';
      newPetname = '';
      error = '';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      adding = false;
    }
  }

  async function setTrust(f: Friend, trust: Friend['trust']) {
    try {
      const res = await call(`/api/peering/friends/${encodeURIComponent(f.npub)}`, {
        method: 'PUT',
        body: JSON.stringify({ trust }),
      });
      friends = res.friends ?? friends;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  /** Save (or clear) the hand-typed address, then probe it straight away. */
  async function saveAddress(f: Friend) {
    addrBusy = { ...addrBusy, [f.npub]: true };
    try {
      const res = await call(`/api/peering/friends/${encodeURIComponent(f.npub)}`, {
        method: 'PUT',
        body: JSON.stringify({ address: addrDraft[f.npub] ?? '' }),
      });
      friends = res.friends ?? friends;
      addrOpen = { ...addrOpen, [f.npub]: false };
      error = '';
      await probe(f);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      addrBusy = { ...addrBusy, [f.npub]: false };
    }
  }

  function openAddress(f: Friend) {
    addrDraft = { ...addrDraft, [f.npub]: f.manual_url.replace(/^http:\/\//, '') };
    addrOpen = { ...addrOpen, [f.npub]: true };
  }

  /** "192.168.0.136:3088" for a LAN entry — what you read out to a friend. */
  function hostOf(url: string): string {
    try { return new URL(url).host; } catch { return url; }
  }

  async function remove(f: Friend) {
    if (!(await confirmDialog({
      title: `Remove ${f.petname || short(f.npub)}?`,
      body: 'You stop being connected with this friend. Their directories stay on your side.',
      confirmLabel: 'Remove friend',
      danger: true,
    }))) return;
    try {
      const res = await call(`/api/peering/friends/${encodeURIComponent(f.npub)}`, { method: 'DELETE' });
      friends = res.friends ?? friends;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  async function probe(f: Friend) {
    probes = { ...probes, [f.npub]: { busy: true } };
    try {
      const res = await call(`/api/peering/friends/${encodeURIComponent(f.npub)}/probe`, { method: 'POST' });
      probes = { ...probes, [f.npub]: { busy: false, ...res } };
      await load();
    } catch (e) {
      probes = { ...probes, [f.npub]: { busy: false, reachable: false, error: e instanceof Error ? e.message : String(e) } };
    }
  }

  function short(npub: string): string {
    return npub.length > 22 ? `${npub.slice(0, 12)}…${npub.slice(-6)}` : npub;
  }

  function ago(iso: string | null): string {
    if (!iso) return 'never';
    const ms = Date.now() - Date.parse(iso);
    if (!Number.isFinite(ms)) return 'never';
    const min = Math.floor(ms / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min}m ago`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }

  /** The transport that answered, or the one recorded from last time. */
  function via(f: Friend): string {
    const p = probes[f.npub];
    if (p?.via) return p.via;
    if (f.last_reach.includes('.onion')) return 'onion';
    if (f.last_reach.includes('.local') || /^https?:\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(f.last_reach)) return 'lan';
    if (f.last_reach) return 'direct';
    return '';
  }

  $: trustedCount = friends.filter((f) => f.trust === 'trusted').length;
  $: pending = friends.filter((f) => f.trust === 'pending');
  const TRUST_COLOR = { trusted: PALETTE.emerald, pending: PALETTE.orange, revoked: PALETTE.rose } as const;
</script>

<PageShell
  title={$t('ui.friends')}
  sub="{friends.length} instance{friends.length === 1 ? '' : 's'} · {trustedCount} trusted"
  flow
>
  <svelte:fragment slot="tiles">
    <StatTile color={PALETTE.sky} value={friends.length} label="Instances" />
    <StatTile color={PALETTE.emerald} value={trustedCount} label="Trusted" />
    <StatTile color={PALETTE.orange} value={pending.length} label="Waiting for you" alert={pending.length > 0} />
  </svelte:fragment>
<div class="fr-body">

{#if error}
  <p class="ol-banner" role="alert">{error}</p>
{/if}

<!-- ── Your identity: the string you hand to someone ───────────── -->
<section class="ol-card identity" style="--oc: {PALETTE.cyan}">
  <div class="id-head">
    <span class="ol-eyebrow">this instance</span>
    {#if descriptor?.name}<span class="id-name">{descriptor.name}</span>{/if}
  </div>

  <button class="key" on:click={copySelf} title={$t('ui.copyNpub')}>
    <code>{selfNpub || '—'}</code>
    <span class="copy">{copied ? 'copied' : 'copy'}</span>
  </button>

  <div class="id-foot">
    <p class="hint">
      Give this key to someone running LifeKernl and paste theirs below. Adding is deliberate on
      both sides — nobody can reach you by asking.
    </p>
    {#if descriptor?.reach?.length}
      <div class="reach">
        {#each descriptor.reach as r (r.url)}
          <span class="ol-chip soft" style="--c: {r.kind === 'onion' ? PALETTE.violet : PALETTE.cyan}" title={r.url}>{r.kind === 'lan' ? `lan · ${hostOf(r.url)}` : r.kind}</span>
        {/each}
      </div>
    {:else}
      <span class="ol-chip soft" style="--c: {PALETTE.orange}">no reachable address</span>
    {/if}
  </div>

  {#if tor}
    <TorCard
      {tor}
      busy={torBusy}
      copied={torCopied}
      {svcBusy}
      onToggle={setTor}
      onCopy={copyOnion}
      onService={setService}
    />
  {/if}
</section>

<!-- ── Add ─────────────────────────────────────────────────────── -->
<Card title={$t('ui.instances')} color={PALETTE.emerald} scroll={false}>
  <form class="add" on:submit|preventDefault={addFriend}>
    <input class="ol-input mono grow" bind:value={newNpub} placeholder="npub1…" spellcheck="false" />
    <input class="ol-input" bind:value={newPetname} placeholder={$t('ui.optionalName')} />
    <button class="ol-btn" type="submit" disabled={adding || !newNpub.trim()}>{$t('ui.add')}</button>
  </form>
  {#if pending.length}
    <p class="hint">
      {pending.length} instance{pending.length === 1 ? '' : 's'} waiting for you to trust
      {pending.length === 1 ? 'it' : 'them'}. Nothing is shared until you do.
    </p>
  {/if}
  <p class="hint">{$t('ui.friendsNotice')}</p>
</Card>

<!-- ── The list ────────────────────────────────────────────────── -->
{#if loading}
  <Card scroll={false}><Skeleton variant="rows" rows={4} /></Card>
{:else if friends.length === 0}
  <Card scroll={false}>
    <div class="empty">
      <p class="empty-title">{$t('ui.noInstances')}</p>
      <p class="hint">
        Two LifeKernls become friends by exchanging keys: they paste yours, you paste theirs.
        After that they can reach each other over the local network, a direct URL, or Tor —
        whichever works — without either of you opening a port.
      </p>
    </div>
  </Card>
{:else}
  <div class="list">
    {#each friends as f (f.npub)}
      {@const p = probes[f.npub]}
      <article class="ol-card row" style="--oc: {TRUST_COLOR[f.trust] ?? PALETTE.slate}" class:revoked={f.trust === 'revoked'}>
        <span class="ol-st" class:live={p?.reachable} style="--sc: {TRUST_COLOR[f.trust] ?? PALETTE.slate}"><i></i></span>

        <div class="who">
          <span class="petname">{f.petname || 'unnamed'}</span>
          <code class="npub" title={f.npub}>{short(f.npub)}</code>
        </div>

        <div class="state">
          <span class="ol-chip" style="--c: {TRUST_COLOR[f.trust] ?? PALETTE.slate}">{f.trust}</span>
          {#if via(f)}<span class="ol-chip soft" style="--c: {via(f) === 'onion' ? PALETTE.violet : PALETTE.cyan}">{via(f)}</span>{/if}
          <span class="seen">{p?.busy ? 'probing…' : ago(f.last_seen_at)}</span>
        </div>

        <div class="actions">
          <button class="ol-btn ghost sm" on:click={() => probe(f)} disabled={p?.busy}>{$t('ui.probe')}</button>
          {#if f.trust === 'trusted'}
            <button class="ol-btn ghost sm" on:click={() => setTrust(f, 'revoked')}>{$t('ui.revoke')}</button>
          {:else}
            <button class="ol-btn sm" on:click={() => setTrust(f, 'trusted')}>{$t('ui.trust')}</button>
          {/if}
          <button class="ol-btn danger sm" on:click={() => remove(f)}>{$t('ui.remove')}</button>
        </div>

        {#if (p && !p.busy && p.reachable === false) || (f.last_error && f.trust === 'trusted')}
          <p class="row-err" title={p?.error ?? f.last_error}>
            Can't reach this instance right now. If it is on your network, enter its address
            below — it is shown on that machine's Friends page, next to <b>lan</b>.
          </p>
        {/if}

        {#if addrOpen[f.npub]}
          <form class="addr" on:submit|preventDefault={() => saveAddress(f)}>
            <label class="addr-label" for="addr-{f.npub}">{$t('ui.network')}</label>
            <input
              id="addr-{f.npub}"
              class="ol-input mono"
              bind:value={addrDraft[f.npub]}
              placeholder="192.168.0.9:3086"
              spellcheck="false"
            />
            <button class="ol-btn sm" type="submit" disabled={addrBusy[f.npub]}>{addrBusy[f.npub] ? 'Saving…' : 'Save & probe'}</button>
            <button class="ol-btn ghost sm" type="button" on:click={() => (addrOpen = { ...addrOpen, [f.npub]: false })}>{$t('ui.cancel')}</button>
            <p class="addr-help">Leave it empty to go back to finding it automatically.</p>
          </form>
        {:else if f.manual_url}
          <p class="addr-set">
            Address set by hand: <code>{hostOf(f.manual_url)}</code>
            <button class="link" on:click={() => openAddress(f)}>change</button>
          </p>
        {:else if (p && !p.busy && p.reachable === false) || (f.last_error && f.trust === 'trusted')}
          <p class="addr-set"><button class="link" on:click={() => openAddress(f)}>{$t('ui.enterAddress')}</button></p>
        {/if}
      </article>
    {/each}
  </div>
{/if}
</div>
</PageShell>
<style>
  .fr-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }

  /* ── Identity: the key you hand to someone ─────────────────── */
  .identity { padding: 16px 18px; }
  .id-head { display: flex; align-items: baseline; gap: 10px; }
  .id-name { font: 700 18px var(--font-display); color: var(--text-1); }
  .key {
    display: flex; align-items: center; gap: 14px; width: 100%; padding: 13px 15px; cursor: pointer; text-align: left;
    background: color-mix(in srgb, var(--surface-1) 60%, #000); border: 1px solid var(--border-h); border-radius: 10px; transition: border-color .15s;
  }
  .key:hover { border-color: var(--gold); }
  .key code { flex: 1; font-family: var(--font-mono); font-size: 13px; line-height: 1.5; color: #67e8f9; word-break: break-all; }
  .copy { flex: none; font: 800 10px var(--font-body); letter-spacing: .1em; text-transform: uppercase; color: var(--text-3); }
  .key:hover .copy { color: var(--gold); }
  .id-foot { display: flex; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
  .id-foot .hint { flex: 1; min-width: 260px; margin: 0; }
  .reach { display: flex; gap: 6px; flex-wrap: wrap; }

  /* ── List ─────────────────────────────────────────────────── */
  .list { display: flex; flex-direction: column; gap: 8px; }
  .row { display: grid; grid-template-columns: auto minmax(160px, 1fr) auto auto; align-items: center; gap: 10px 14px; }
  .row.revoked { opacity: .55; }
  .row-err { grid-column: 1 / -1; margin: 0; font-size: 12.5px; line-height: 1.5; color: #fdba74; }
  .addr { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .addr-label { font-size: 12.5px; color: var(--text-2); }
  .addr .ol-input { width: 220px; }
  .addr-help { flex-basis: 100%; margin: 0; font-size: 12px; color: var(--text-3); }
  .addr-set { grid-column: 1 / -1; margin: 0; font-size: 12.5px; color: var(--text-2); }
  .addr-set code { font-family: var(--font-mono); color: #67e8f9; }
  .link { margin-left: 6px; padding: 0; background: none; border: 0; cursor: pointer; color: #93c5fd; font-size: 12.5px; text-decoration: underline; }
  .who { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .petname { font: 700 14px var(--font-display); color: var(--text-1); }
  .npub { font-family: var(--font-mono); font-size: 11px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .state { display: flex; align-items: center; gap: 8px; }
  .seen { font-size: 11px; color: var(--text-3); font-variant-numeric: tabular-nums; }
  .actions { display: flex; gap: 6px; }
  .ol-btn.sm { height: 28px; padding: 0 11px; font-size: 11.5px; }

  /* ── Add ──────────────────────────────────────────────────── */
  .add { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .ol-input.grow { flex: 1; min-width: 280px; }

  .hint { color: var(--text-2); font-size: 12.5px; line-height: 1.6; margin: 0; }
  .empty-title { margin: 0 0 6px; font: 700 15px var(--font-display); color: var(--text-1); }

  @media (max-width: 720px) {
    .row { grid-template-columns: auto 1fr; }
    .state, .actions { grid-column: 1 / -1; }
  }
</style>
