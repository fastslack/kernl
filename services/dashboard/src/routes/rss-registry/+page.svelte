<script lang="ts">
  import { t } from '$lib/i18n';
  import { onMount } from 'svelte';
  import { toast, confirm as confirmDialog, describeError } from '$shared/feedback';
  import { rssRegistry } from '$lib/stores.js';
  import { rpcOrCall } from '$lib/ws.js';
  import { PageShell, StatTile, Card, Btn, PALETTE } from '$shared/components/page/index';
  import Empty from '$shared/components/Empty.svelte';

  interface Feed {
    id: string; name: string; slug: string; description: string;
    feed_url: string; website_url: string;
    category_id: string | null; category_name: string | null; category_icon: string | null;
    language: string; country: string;
    update_frequency: 'realtime' | 'hourly' | 'daily' | 'weekly';
    status: 'active' | 'disabled' | 'error' | 'dead';
    last_check_at: string | null; last_check_ok: number | null;
    last_item_at: string | null;
    item_count: number; error_count: number; error_message: string;
    quality_score: number; tags: string;
  }
  interface Cat { id: string; name: string; icon: string; }

  let feeds: Feed[] = [];
  let cats: Cat[] = [];
  let stats: any = {};
  let search = '';
  let selectedCat = '';
  let selectedStatus: '' | 'active' | 'disabled' | 'error' | 'dead' = '';
  let togglingId: string | null = null;
  let testingId: string | null = null;
  let refreshing = false;
  let testResults: Record<string, { valid: boolean; msg: string; color: string }> = {};

  // Add-feed modal state
  let showAddModal = false;
  let addUrl = '';
  let addPreview: { ok: boolean; title: string; items: any[]; error?: string } | null = null;
  let addPreviewing = false;
  let addCategory = '';
  let addLang = 'en';
  let addFreq: 'hourly' | 'daily' | 'weekly' | 'realtime' = 'hourly';

  $: activeCount = feeds.filter(f => f.status === 'active').length;
  $: errorCount = feeds.filter(f => f.status === 'error' || f.status === 'dead').length;
  $: langs = (() => {
    const s = new Set<string>();
    feeds.forEach(f => { if (f.language) s.add(f.language); });
    return Array.from(s).sort();
  })();

  $: filtered = feeds.filter(f => {
    const q = search.toLowerCase();
    const mq = !q || f.name.toLowerCase().includes(q) ||
               f.description.toLowerCase().includes(q) ||
               (f.tags ?? '').toLowerCase().includes(q);
    const mc = !selectedCat || f.category_id === selectedCat;
    const ms = !selectedStatus || f.status === selectedStatus;
    return mq && mc && ms;
  });

  async function load() {
    try {
      const res = await fetch('/api/registry/rss');
      const data = await res.json();
      feeds = data.feeds ?? [];
      cats = data.categories ?? [];
      stats = data.stats ?? {};
      rssRegistry.set(data);
    } catch (err) {
      console.warn('RSS registry load failed', err);
    }
  }

  async function toggleFeed(feed: Feed) {
    togglingId = feed.id;
    try {
      const d = await rpcOrCall('registry.rss.toggle', { id: feed.id }, async () => {
        const r = await fetch(`/api/registry/rss/${feed.id}/toggle`, { method: 'POST' });
        return r.json();
      });
      if (d.feed) {
        feed.status = d.feed.status;
        feeds = [...feeds];
      }
    } catch (e: any) {
      const d = describeError(e);
      toast.error(d.title, { detail: d.detail, action: { label: 'Retry', run: () => { void toggleFeed(feed); } } });
    } finally {
      togglingId = null;
    }
  }

  async function testFeed(feed: Feed) {
    testingId = feed.id;
    testResults[feed.id] = { valid: false, msg: '…', color: 'var(--text-2)' };
    testResults = { ...testResults };
    try {
      const d = await rpcOrCall('registry.rss.test', { id: feed.id }, async () => {
        const r = await fetch(`/api/registry/rss/${feed.id}/test`, { method: 'POST' });
        return r.json();
      });
      if (d.valid) {
        testResults[feed.id] = { valid: true, msg: `${d.item_count ?? 0} items · ${d.response_time_ms}ms`, color: 'var(--green)' };
      } else {
        testResults[feed.id] = { valid: false, msg: d.error ?? 'failed', color: 'var(--red)' };
      }
    } catch {
      testResults[feed.id] = { valid: false, msg: 'error', color: 'var(--red)' };
    } finally {
      testingId = null;
      testResults = { ...testResults };
      setTimeout(() => { delete testResults[feed.id]; testResults = { ...testResults }; }, 5000);
    }
  }

  async function refreshFeed(feed: Feed) {
    try {
      await fetch(`/api/registry/rss/${feed.id}/refresh`, { method: 'POST' });
      await load();
    } catch (err) {
      const d = describeError(err);
      toast.error('Could not refresh this feed', { detail: d.detail, action: { label: 'Retry', run: () => { void refreshFeed(feed); } } });
    }
  }

  async function refreshAll() {
    if (refreshing) return;
    refreshing = true;
    try {
      await fetch('/api/registry/rss/refresh', { method: 'POST' });
      await load();
    } finally {
      refreshing = false;
    }
  }

  async function deleteFeed(feed: Feed) {
    if (!(await confirmDialog({
      title: `Delete feed "${feed.name}"?`,
      body: 'The feed and all the items collected from it are removed for good.',
      confirmLabel: 'Delete feed',
      danger: true,
    }))) return;
    try {
      await fetch(`/api/registry/rss/${feed.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      const d = describeError(err);
      toast.error('Could not delete this feed', { detail: d.detail });
    }
  }

  // ── Add feed flow ──
  async function previewAddUrl() {
    if (!addUrl.trim()) return;
    addPreviewing = true;
    addPreview = null;
    try {
      const url = `/api/registry/rss/preview?url=${encodeURIComponent(addUrl.trim())}`;
      const r = await fetch(url);
      addPreview = await r.json();
    } catch (err: any) {
      addPreview = { ok: false, title: '', items: [], error: err.message ?? 'failed' };
    } finally {
      addPreviewing = false;
    }
  }

  async function commitAdd() {
    if (!addPreview?.ok) return;
    try {
      const r = await fetch('/api/registry/rss', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: addPreview.title || addUrl,
          feed_url: addUrl.trim(),
          category_id: addCategory || null,
          language: addLang,
          update_frequency: addFreq,
          quality_score: 60,
        }),
      });
      const d = await r.json();
      if (d.feed) {
        showAddModal = false;
        addUrl = ''; addPreview = null; addCategory = '';
        await load();
      } else {
        toast.error('Could not add this feed', { detail: d.error ?? undefined, action: { label: 'Retry', run: () => { void commitAdd(); } } });
      }
    } catch (err: any) {
      const d = describeError(err);
      toast.error('Could not add this feed', { detail: d.detail, action: { label: 'Retry', run: () => { void commitAdd(); } } });
    }
  }

  function statusColor(s: string): string {
    return s === 'active' ? PALETTE.emerald :
           s === 'error' ? PALETTE.orange :
           s === 'dead' ? PALETTE.rose : PALETTE.slate;
  }
  function timeAgo(iso: string | null): string {
    if (!iso) return 'never';
    const t = new Date(iso).getTime();
    if (isNaN(t)) return '';
    const s = Math.max(1, Math.floor((Date.now() - t) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  onMount(load);
</script>

<PageShell title={$t('ui.rss')} sub={$t('ui.rssSub')} flow>
  <svelte:fragment slot="tiles">
    <StatTile color={PALETTE.gold} value={stats.total_feeds ?? feeds.length} label={`${$t('ui.sources')} · ${$t('ui.tracked')}`} />
    <StatTile color={PALETTE.emerald} value={stats.active_feeds ?? activeCount} label={`${$t('ui.active')} · ${$t('ui.enabled')}`} />
    <StatTile color={PALETTE.orange} value={stats.error_feeds ?? errorCount} label={`${$t('ui.withErrors')} · ${$t('ui.attention')}`} alert={(stats.error_feeds ?? errorCount) > 0} />
    <StatTile color={PALETTE.violet} value={stats.total_items ?? 0} label={`${$t('ui.stored')} · ${$t('ui.across')}`} />
    <StatTile color={PALETTE.cyan} value={stats.items_last_24h ?? 0} label={`${$t('ui.last24')} · ${$t('ui.newItems')}`} />
  </svelte:fragment>
  <svelte:fragment slot="actions">
    <Btn on:click={refreshAll} disabled={refreshing}>{refreshing ? 'Refreshing…' : '↻ Refresh all'}</Btn>
    <Btn variant="primary" on:click={() => showAddModal = true}>+ Add feed</Btn>
  </svelte:fragment>

<div class="rss-body">
  <div class="ol-tools">
    <label class="ol-search"><span aria-hidden="true">⌕</span>
      <input type="text" placeholder={$t('ui.searchFeeds')} bind:value={search} />
    </label>
    <select class="ol-select" bind:value={selectedCat} aria-label={$t('ui.category')}>
      <option value="">{$t('ui.allCats')}</option>
      {#each cats as c}
        <option value={c.id}>{c.icon} {c.name}</option>
      {/each}
    </select>
    <select class="ol-select" bind:value={selectedStatus} aria-label={$t('ui.status')}>
      <option value="">{$t('ui.allStatuses')}</option>
      <option value="active">{$t('ui.active')}</option>
      <option value="disabled">{$t('ui.disabled')}</option>
      <option value="error">Error</option>
      <option value="dead">{$t('ui.dead')}</option>
    </select>
  </div>

<Card title="Feeds" count={filtered.length} color={PALETTE.gold} scroll={false}>
  {#if filtered.length === 0}
    <Empty message={$t('ui.noFeeds')} />
  {:else}
    <div class="feeds-table">
      <div class="th">
        <span>{$t('ui.source')}</span>
        <span class="num">{$t('ui.quality')}</span>
        <span>{$t('ui.status')}</span>
        <span>{$t('ui.lastFetch')}</span>
        <span>{$t('ui.items')}</span>
        <span class="actions-col">{$t('ui.actions')}</span>
      </div>
      {#each filtered as feed (feed.id)}
        <div class="tr" class:err={feed.status === 'error' || feed.status === 'dead'}>
          <div class="src">
            <div class="src-line1">
              <span class="src-name">{feed.name}</span>
              {#if feed.language}<span class="lang">{feed.language.toUpperCase()}</span>{/if}
              {#if feed.category_name}
                <span class="cat-tag">{feed.category_icon ?? ''} {feed.category_name}</span>
              {/if}
            </div>
            <div class="src-line2">
              <a class="src-url" href={feed.feed_url} target="_blank" rel="noopener">{feed.feed_url}</a>
              {#if feed.error_message}
                <span class="err-msg" title={feed.error_message}>⚠ {feed.error_message.slice(0, 60)}</span>
              {/if}
            </div>
          </div>
          <div class="num quality">
            <div class="quality-bar"><div class="quality-fill" style="width:{feed.quality_score}%; --q:{feed.quality_score >= 80 ? PALETTE.emerald : feed.quality_score >= 60 ? PALETTE.gold : PALETTE.orange}"></div></div>
            <span class="quality-num">{feed.quality_score}</span>
          </div>
          <div>
            <button class="ol-chip status-pill" style="--c:{statusColor(feed.status)}"
                    disabled={togglingId === feed.id}
                    on:click={() => toggleFeed(feed)}>
              {togglingId === feed.id ? '…' : feed.status}
            </button>
          </div>
          <div class="muted">{timeAgo(feed.last_check_at)}</div>
          <div class="muted">{feed.item_count}</div>
          <div class="actions">
            <button class="action-btn"
                    style="color:{testResults[feed.id]?.color ?? 'var(--text-2)'}"
                    disabled={testingId === feed.id}
                    on:click={() => testFeed(feed)}>
              {testResults[feed.id]?.msg ?? 'Test'}
            </button>
            <button class="action-btn" on:click={() => refreshFeed(feed)} title={$t('ui.fetch')}>↻</button>
            <button class="action-btn danger" on:click={() => deleteFeed(feed)} title={$t('ui.delete')}>×</button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</Card>

<!-- ── Add feed modal ── -->
{#if showAddModal}
  <div class="modal-backdrop" role="presentation" on:click={() => showAddModal = false}></div>
  <div class="modal" role="dialog" aria-modal="true">
    <div class="modal-head ol-mhead">
      <div class="ol-ttl"><p class="ol-eyebrow">{$t('ui.rss')}</p><h2 class="ol-title">{$t('ui.addRss')}</h2></div>
      <button class="x" on:click={() => showAddModal = false}>×</button>
    </div>

    <label class="field">
      <span>{$t('ui.feedUrl')}</span>
      <div class="row-input">
        <input class="ol-input" type="text"
               placeholder="https://example.com/feed.xml"
               bind:value={addUrl}
               on:keydown={(e) => e.key === 'Enter' && previewAddUrl()} />
        <button class="ol-btn" on:click={previewAddUrl} disabled={addPreviewing || !addUrl.trim()}>
          {addPreviewing ? '…' : 'Preview'}
        </button>
      </div>
    </label>

    {#if addPreview}
      {#if !addPreview.ok}
        <div class="preview err">⚠ {addPreview.error ?? 'invalid feed'}</div>
      {:else}
        <div class="preview ok">
          <div class="preview-title">✓ {addPreview.title || 'Untitled feed'}</div>
          <div class="preview-sub">{addPreview.items.length} items found</div>
          <div class="preview-list">
            {#each addPreview.items.slice(0, 5) as it}
              <div class="preview-item">{it.title || '(untitled)'}</div>
            {/each}
          </div>

          <div class="form-grid">
            <label class="field">
              <span>{$t('ui.category')}</span>
              <select class="ol-select" bind:value={addCategory}>
                <option value="">—</option>
                {#each cats as c}
                  <option value={c.id}>{c.icon} {c.name}</option>
                {/each}
              </select>
            </label>
            <label class="field">
              <span>{$t('ui.language')}</span>
              <input class="ol-input" type="text" maxlength="2" bind:value={addLang} />
            </label>
            <label class="field">
              <span>{$t('ui.frequency')}</span>
              <select class="ol-select" bind:value={addFreq}>
                <option value="realtime">{$t('ui.realtime')}</option>
                <option value="hourly">{$t('ui.hourly')}</option>
                <option value="daily">{$t('ui.daily')}</option>
                <option value="weekly">{$t('ui.weekly')}</option>
              </select>
            </label>
          </div>

          <div class="modal-actions">
            <button class="ol-btn ghost" on:click={() => showAddModal = false}>{$t('ui.cancel')}</button>
            <button class="ol-btn" on:click={commitAdd}>{$t('ui.addFeed')}</button>
          </div>
        </div>
      {/if}
    {/if}
  </div>
{/if}
</div>
</PageShell>
<style>
  .rss-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }

  .feeds-table { display: grid; grid-template-columns: minmax(0,1fr) 130px 90px 100px 60px 200px; gap: 0; }
  .th, .tr {
    display: contents;
  }
  .th > span {
    padding: 8px 10px;
    font-size: 10px; text-transform: uppercase; letter-spacing: .5px;
    color: var(--text-3); font-weight: 800; letter-spacing: .08em;
    border-bottom: 1px solid var(--border);
  }
  .th .num { text-align: left; }
  .th .actions-col { text-align: right; }

  .tr > * {
    padding: 12px 10px;
    border-bottom: 1px solid var(--border);
    align-content: center;
    font-size: 12.5px;
  }
  .tr.err > * { background: color-mix(in srgb, #FB923C 5%, transparent); }
  .tr:hover > * { background: color-mix(in srgb, #FBBF24 5%, transparent); }

  .src-line1 { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
  .src-name { font-weight: 600; color: var(--text-1); }
  .lang { font-family: var(--font-mono); font-size: 9px; padding: 1px 5px; border-radius: 4px; background: var(--surface-3); color: var(--text-2); }
  .cat-tag { font-size: 11px; color: var(--text-3); }
  .src-line2 { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 11px; }
  .src-url { color: var(--text-3); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 360px; }
  .src-url:hover { color: var(--gold); }
  .err-msg { color: var(--orange); font-size: 11px; }

  .quality { display: flex; align-items: center; gap: 8px; }
  .quality-bar { flex: 1; height: 5px; background: var(--surface-2); border-radius: 3px; overflow: hidden; }
  .quality-fill { height: 100%; transition: width .3s; background: var(--q); box-shadow: 0 0 8px var(--q); }
  .quality-num { font-family: var(--font-mono); font-size: 11px; color: var(--text-2); width: 24px; text-align: right; }

  .status-pill { cursor: pointer; transition: filter .15s; }
  .status-pill:hover { filter: brightness(1.2); }
  .status-pill:disabled { cursor: wait; }

  .muted { color: var(--text-3); font-family: var(--font-mono); font-size: 11px; }

  .actions { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
  .action-btn {
    background: var(--surface-2); border: 1px solid var(--border-h);
    color: var(--text-2); padding: 4px 10px; border-radius: 8px;
    font-size: 11px; cursor: pointer; transition: all .15s;
    min-width: 44px;
  }
  .action-btn:hover { border-color: color-mix(in srgb, var(--gold) 50%, var(--border-h)); color: var(--text-1); }
  .action-btn.danger:hover { border-color: var(--red); color: var(--red); }
  .action-btn:disabled { opacity: .6; cursor: wait; }

  /* Modal */
  .modal-backdrop {
    position: fixed; inset: 0;
    background: rgba(0,0,0,.65); backdrop-filter: blur(3px);
    z-index: 999;
  }
  .modal {
    position: fixed; top: 8%; left: 50%; transform: translateX(-50%);
    width: min(640px, calc(100vw - 32px));
    max-height: 84vh; overflow-y: auto;
    background: var(--surface-1); border: 1px solid var(--border-h);
    border-radius: 14px; padding: 24px;
    z-index: 1000;
    box-shadow: 0 20px 60px rgba(0,0,0,.6);
    animation: modalIn .2s ease;
  }
  @keyframes modalIn { from { opacity: 0; transform: translate(-50%, 12px); } to { opacity: 1; transform: translate(-50%, 0); } }

  .modal-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
    .x { background: transparent; border: none; color: var(--text-3); font-size: 22px; cursor: pointer; line-height: 1; }
  .x:hover { color: var(--text-1); }

  .field { display: block; margin-bottom: 14px; }
  .field span { display: block; font: 800 10px var(--font-body); text-transform: uppercase; color: var(--text-3); margin-bottom: 6px; letter-spacing: .08em; }
  .field .ol-input, .field .ol-select { width: 100%; }
  .row-input { display: flex; gap: 8px; }
  .row-input .ol-input { flex: 1; }

  .preview { padding: 14px; border-radius: 10px; margin-top: 12px; }
  .preview.err { background: color-mix(in srgb, #F43F5E 10%, var(--surface-1)); border: 1px solid color-mix(in srgb, #F43F5E 35%, transparent); color: #fda4af; }
  .preview.ok { background: color-mix(in srgb, #34D399 6%, var(--surface-1)); border: 1px solid color-mix(in srgb, #34D399 28%, transparent); }
  .preview-title { font-weight: 700; font-size: 14px; margin-bottom: 4px; color: var(--text-1); }
  .preview-sub { color: var(--text-3); font-size: 12px; margin-bottom: 10px; }
  .preview-list { display: flex; flex-direction: column; gap: 4px; margin: 10px 0; }
  .preview-item { font-size: 12px; color: var(--text-2); padding: 4px 8px; background: var(--surface-2); border-radius: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .form-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; margin-top: 14px; }
  .form-grid .field { margin-bottom: 0; }

  .modal-actions { margin-top: 16px; display: flex; gap: 8px; justify-content: flex-end; }
</style>
