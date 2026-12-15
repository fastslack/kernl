<script lang="ts">
  // /x-manager — migrated from services/dashboard/src/routes/x-manager/+page.svelte
  // (Fase 2b). All data flows through ctx.rpc with HTTP fallbacks against the
  // twitter module's API routes (rpcOrCall semantics preserved; fallbacks now
  // carry the kernel auth token via ctx.fetchRaw).
  import { onMount, onDestroy } from 'svelte';
  import ViewHeader from '$shared/components/ViewHeader.svelte';
  import KpiCard from '$shared/components/KpiCard.svelte';
  import Panel from '$shared/components/Panel.svelte';
  import Badge from '$shared/components/Badge.svelte';
  import Empty from '$shared/components/Empty.svelte';
  import type { ExtPageContext } from '$shared/types';
  import { toast, confirm, ask, describeError } from '$shared/feedback';
  import { createI18n, bcp47 } from '$shared/i18n';
  import { dicts } from './i18n/index.js';

  export let ctx: ExtPageContext;

  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  const uiLocale = i18n.locale;
  onDestroy(i18n.destroy);

  // Display label for an API code (status, post type); an unknown code is shown as is.
  $: codeLabel = (prefix: string, code: string | undefined | null): string => {
    if (!code) return '';
    const key = `${prefix}.${code}`;
    const label = $t(key);
    return label === key ? code : label;
  };

  // Local copy of the shared fmtTime, in the active language.
  $: fmtTime = (iso: string | undefined | null): string => {
    if (!iso) return '?';
    try {
      return new Date(iso).toLocaleString(bcp47($uiLocale), {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return iso;
    }
  };

  const TABS = ['posts', 'queue', 'mentions', 'accounts', 'metrics'] as const;
  const POST_TYPES = ['tweet', 'reply', 'thread', 'quote'] as const;

  const rpcOrCall = (action: string, params: Record<string, unknown>, fallback: () => Promise<any>) =>
    ctx.rpc(action, params, fallback);

  // ── State ──────────────────────────────────────
  let tw: any = null;
  let loading = true;
  let tab: 'posts' | 'queue' | 'mentions' | 'accounts' | 'metrics' = 'posts';

  // Post editor
  let showEditor = false;
  let editingPost: any = null;
  let editorContent = '';
  let editorType: 'tweet' | 'reply' | 'thread' | 'quote' = 'tweet';
  let editorAccountId = '';
  let editorSchedule = '';
  let editorStatus: 'draft' | 'queued' = 'queued';
  let saving = false;

  // Account editor
  let showAccountEditor = false;
  let editingAccount: any = null;
  let accHandle = '';
  let accDisplayName = '';
  let accApiKey = '';
  let accApiSecret = '';
  let accAccessToken = '';
  let accAccessSecret = '';

  $: secretPlaceholder = (has: boolean | undefined) =>
    editingAccount && has ? $t('account.secret.keep') : 'xxxxxx';

  // Detail panel
  let selectedPost: any = null;

  // Action states
  let publishing = new Set<string>();
  let approving = new Set<string>();
  let syncing = false;

  $: kpis = tw?.kpis ?? {};
  $: accounts = tw?.accounts ?? [];
  $: recentPosts = tw?.recentPosts ?? [];
  $: scheduledPosts = tw?.scheduledPosts ?? [];
  $: recentMentions = tw?.recentMentions ?? [];
  $: latestMetrics = tw?.latestMetrics ?? [];
  $: postsByStatus = tw?.postsByStatus ?? [];
  $: postsByType = tw?.postsByType ?? [];

  // Filtered posts by tab
  $: displayPosts = (() => {
    if (tab === 'queue') return recentPosts.filter((p: any) => p.status === 'queued' || p.status === 'approved');
    return recentPosts;
  })();

  // ── Data loading ───────────────────────────────
  async function reload() {
    try {
      tw = await rpcOrCall('dashboard.twitter', {}, async () => {
        const res = await ctx.fetchRaw('/api/dashboard/twitter');
        return res.json();
      });
    } catch { /* ignore */ }
    loading = false;
  }

  onMount(() => { reload(); });

  // ── Post Actions ───────────────────────────────
  async function approvePost(id: string) {
    approving = new Set([...approving, id]);
    try {
      await rpcOrCall('twitter.posts.approve', { id }, () =>
        ctx.fetchRaw('/api/twitter/posts/approve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        }).then(r => r.json())
      );
      await reload();
    } catch { /* ignore */ }
    approving = new Set([...approving].filter(x => x !== id));
  }

  async function publishPost(id: string) {
    publishing = new Set([...publishing, id]);
    try {
      const data: any = await rpcOrCall('twitter.posts.publish', { id }, () =>
        ctx.fetchRaw('/api/twitter/posts/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        }).then(r => r.json())
      );
      if (!data.ok) toast.error($t('toast.publishfailed'), { detail: data.error || $t('toast.unknownerror') });
      await reload();
    } catch { /* ignore */ }
    publishing = new Set([...publishing].filter(x => x !== id));
  }

  async function deletePost(id: string) {
    if (!(await confirm({ title: $t('confirm.delete.title'), body: $t('confirm.delete.body'), confirmLabel: $t('confirm.delete.ok'), danger: true }))) return;
    try {
      await rpcOrCall('twitter.posts.delete', { id }, () =>
        ctx.fetchRaw('/api/twitter/posts/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        }).then(r => r.json())
      );
      selectedPost = null;
      await reload();
    } catch { /* ignore */ }
  }

  // ── Post Editor ────────────────────────────────
  function openEditor(post?: any) {
    if (post) {
      editingPost = post;
      editorContent = post.content;
      editorType = post.post_type;
      editorAccountId = post.account_id;
      editorSchedule = post.scheduled_at?.slice(0, 16) ?? '';
      editorStatus = post.status === 'queued' ? 'queued' : 'draft';
    } else {
      editingPost = null;
      editorContent = '';
      editorType = 'tweet';
      editorAccountId = accounts[0]?.id ?? '';
      editorSchedule = '';
      editorStatus = 'queued';
    }
    showEditor = true;
  }

  async function savePost() {
    if (!editorContent.trim() || !editorAccountId) return;
    saving = true;
    try {
      if (editingPost) {
        const payload = {
          id: editingPost.id,
          content: editorContent,
          post_type: editorType,
          scheduled_at: editorSchedule || null,
          status: editorStatus,
        };
        await rpcOrCall('twitter.posts.update', payload, () =>
          ctx.fetchRaw('/api/twitter/posts/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          }).then(r => r.json())
        );
      } else {
        const payload = {
          account_id: editorAccountId,
          content: editorContent,
          post_type: editorType,
          status: editorStatus,
          scheduled_at: editorSchedule || undefined,
        };
        await rpcOrCall('twitter.posts.create', payload, () =>
          ctx.fetchRaw('/api/twitter/posts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          }).then(r => r.json())
        );
      }
      showEditor = false;
      await reload();
    } catch { /* ignore */ }
    saving = false;
  }

  // ── Account Editor ─────────────────────────────
  function openAccountEditor(acc?: any) {
    if (acc) {
      editingAccount = acc;
      accHandle = acc.handle;
      accDisplayName = acc.display_name;
      // Credentials come back masked and are never pre-filled: a blank field
      // on update keeps the stored value, a typed one replaces it.
      accApiKey = '';
      accApiSecret = '';
      accAccessToken = '';
      accAccessSecret = '';
    } else {
      editingAccount = null;
      accHandle = '';
      accDisplayName = '';
      accApiKey = '';
      accApiSecret = '';
      accAccessToken = '';
      accAccessSecret = '';
    }
    showAccountEditor = true;
  }

  async function saveAccount() {
    if (!accHandle.trim()) return;
    saving = true;
    try {
      if (editingAccount) {
        const payload = {
          id: editingAccount.id,
          handle: accHandle,
          display_name: accDisplayName,
          api_key: accApiKey,
          api_secret: accApiSecret,
          access_token: accAccessToken,
          access_secret: accAccessSecret,
        };
        await rpcOrCall('twitter.accounts.update', payload, () =>
          ctx.fetchRaw('/api/twitter/accounts/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          }).then(r => r.json())
        );
      } else {
        const payload = {
          handle: accHandle,
          display_name: accDisplayName,
          api_key: accApiKey,
          api_secret: accApiSecret,
          access_token: accAccessToken,
          access_secret: accAccessSecret,
        };
        await rpcOrCall('twitter.accounts.create', payload, () =>
          ctx.fetchRaw('/api/twitter/accounts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          }).then(r => r.json())
        );
      }
      showAccountEditor = false;
      await reload();
    } catch { /* ignore */ }
    saving = false;
  }

  // ── Metrics Sync ───────────────────────────────
  async function syncMetrics(accountId: string) {
    syncing = true;
    try {
      await rpcOrCall('twitter.syncMetrics', { account_id: accountId }, () =>
        ctx.fetchRaw('/api/twitter/sync-metrics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account_id: accountId })
        }).then(r => r.json())
      );
      await reload();
    } catch { /* ignore */ }
    syncing = false;
  }

  async function checkMentions(accountId: string) {
    try {
      const data: any = await rpcOrCall('twitter.checkMentions', { account_id: accountId }, () =>
        ctx.fetchRaw('/api/twitter/check-mentions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account_id: accountId })
        }).then(r => r.json())
      );
      if (data.new_mentions > 0) toast.info($t(data.new_mentions === 1 ? 'toast.mentions.one' : 'toast.mentions.other', { n: data.new_mentions }));
      await reload();
    } catch { /* ignore */ }
  }

  // ── Helpers ────────────────────────────────────
  function statusColor(s: string): string {
    const m: Record<string, string> = {
      draft: 'var(--text-2)', queued: 'var(--gold)', approved: 'var(--green)',
      posted: 'var(--blue)', failed: 'var(--red)',
    };
    return m[s] ?? 'var(--text-2)';
  }

  function charClass(len: number): string {
    if (len > 280) return 'over';
    if (len > 250) return 'warn';
    return 'ok';
  }

  function fmtNum(n: number): string {
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
    if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
    return String(n);
  }

  function fetchPerformance(accountId: string, days = 30) {
    return rpcOrCall('twitter.performance', { account_id: accountId, days }, () =>
      ctx.fetchRaw(`/api/twitter/performance?account_id=${accountId}&days=${days}`).then(r => r.json())
    );
  }
</script>

<ViewHeader title={$t('header.title')} sub={$t('header.sub')}>
  <div class="header-actions">
    <button class="btn-sm" on:click={() => openEditor()}>{$t('header.new')}</button>
    <button class="btn-sm btn-ghost" on:click={reload}>↻</button>
  </div>
</ViewHeader>

{#if loading}
  <Panel cls="anim"><Empty message={$t('loading')} /></Panel>
{:else if !tw || !tw.available && accounts.length === 0}
  <Panel cls="anim"><Empty message={$t('empty.noaccounts.setup')} /></Panel>
{:else}

<!-- KPIs -->
<div class="kpi-row anim">
  <KpiCard label={$t('kpi.accounts')} value={kpis.activeAccounts ?? 0} sub={$t('kpi.accounts.sub', { n: kpis.accounts ?? 0 })} accent="--blue" />
  <KpiCard label={$t('kpi.queued')} value={kpis.queued ?? 0} sub={$t('kpi.queued.sub')} accent="--gold" />
  <KpiCard label={$t('kpi.drafts')} value={kpis.drafts ?? 0} accent="--text-2" />
  <KpiCard label={$t('kpi.posted')} value={kpis.posted ?? 0} sub={$t('kpi.posted.sub', { n: kpis.postedToday ?? 0 })} accent="--green" />
  <KpiCard label={$t('kpi.failed')} value={kpis.failed ?? 0} accent="--red" />
  <KpiCard label={$t('kpi.impressions')} value={fmtNum(kpis.totalImpressions ?? 0)} accent="--purple" />
  <KpiCard label={$t('kpi.likes')} value={fmtNum(kpis.totalLikes ?? 0)} accent="--orange" />
  <KpiCard label={$t('kpi.mentions')} value={kpis.unreadMentions ?? 0} sub={$t('kpi.mentions.sub')} accent="--teal" />
</div>

<!-- Tabs -->
<div class="tab-row anim d1">
  {#each TABS as id}
    <button
      class="tab-btn"
      class:active={tab === id}
      on:click={() => { tab = id; selectedPost = null; }}
    >{$t('tab.' + id, { n: id === 'mentions' ? (kpis.unreadMentions ?? 0) : (kpis.queued ?? 0) })}</button>
  {/each}
</div>

<!-- Content area: list + detail -->
<div class="x-layout anim d2">

  <!-- POSTS TAB -->
  {#if tab === 'posts' || tab === 'queue'}
    <div class="x-list">
      {#if displayPosts.length === 0}
        <div class="empty-list">{$t(tab === 'queue' ? 'empty.queue' : 'empty.posts')}</div>
      {/if}
      {#each displayPosts as post}
        <div
          class="post-card"
          class:selected={selectedPost?.id === post.id}
          on:click={() => selectedPost = post}
        >
          <div class="post-top">
            <span class="post-handle">@{post.account_handle || '?'}</span>
            <Badge text={codeLabel('status', post.status)} variant={post.status} />
            <Badge text={codeLabel('type', post.post_type)} variant="muted" />
            <span class="post-chars" class:over={post.content.length > 280}>{post.content.length}/280</span>
          </div>
          <div class="post-content">{post.content.slice(0, 140)}{post.content.length > 140 ? '...' : ''}</div>
          <div class="post-meta">
            {#if post.scheduled_at}
              <span class="meta-tag">📅 {fmtTime(post.scheduled_at)}</span>
            {/if}
            {#if post.posted_at}
              <span class="meta-tag">✓ {fmtTime(post.posted_at)}</span>
            {/if}
            {#if post.status === 'posted'}
              <span class="meta-tag">❤ {post.metrics_likes}</span>
              <span class="meta-tag">🔄 {post.metrics_retweets}</span>
              <span class="meta-tag">👁 {fmtNum(post.metrics_impressions)}</span>
            {/if}
            <span class="meta-time">{fmtTime(post.created_at)}</span>
          </div>
        </div>
      {/each}
    </div>

    <!-- Detail panel -->
    <div class="x-detail">
      {#if selectedPost}
        <Panel title={$t('detail.title')}>
          <div class="detail-badges">
            <Badge text={codeLabel('status', selectedPost.status)} variant={selectedPost.status} />
            <Badge text={codeLabel('type', selectedPost.post_type)} variant="muted" />
            <span class="post-handle">@{selectedPost.account_handle || '?'}</span>
          </div>

          <div class="detail-content">{selectedPost.content}</div>

          <div class="detail-chars {charClass(selectedPost.content.length)}">
            {$t('detail.chars', { n: selectedPost.content.length })}
          </div>

          {#if selectedPost.scheduled_at}
            <div class="detail-row">📅 {$t('detail.scheduled', { when: fmtTime(selectedPost.scheduled_at) })}</div>
          {/if}
          {#if selectedPost.posted_at}
            <div class="detail-row">✓ {$t('detail.posted', { when: fmtTime(selectedPost.posted_at) })}</div>
          {/if}
          {#if selectedPost.x_post_id}
            <div class="detail-row">🔗 <a href="https://x.com/i/web/status/{selectedPost.x_post_id}" target="_blank" rel="noopener">{$t('detail.view')}</a></div>
          {/if}

          {#if selectedPost.status === 'posted'}
            <div class="metrics-grid">
              <div class="metric"><span class="metric-val">{fmtNum(selectedPost.metrics_impressions)}</span><span class="metric-label">{$t('metric.impressions')}</span></div>
              <div class="metric"><span class="metric-val">{selectedPost.metrics_likes}</span><span class="metric-label">{$t('metric.likes')}</span></div>
              <div class="metric"><span class="metric-val">{selectedPost.metrics_retweets}</span><span class="metric-label">{$t('metric.retweets')}</span></div>
              <div class="metric"><span class="metric-val">{selectedPost.metrics_replies}</span><span class="metric-label">{$t('metric.replies')}</span></div>
            </div>
          {/if}

          {#if selectedPost.error_message}
            <div class="detail-error">{$t('detail.error', { message: selectedPost.error_message })}</div>
          {/if}

          <div class="detail-actions">
            {#if selectedPost.status === 'draft' || selectedPost.status === 'queued'}
              <button class="btn-sm" on:click={() => approvePost(selectedPost.id)}
                disabled={approving.has(selectedPost.id)}>
                {approving.has(selectedPost.id) ? $t('detail.approving') : $t('detail.approve')}
              </button>
            {/if}
            {#if selectedPost.status === 'approved'}
              <button class="btn-sm btn-primary" on:click={() => publishPost(selectedPost.id)}
                disabled={publishing.has(selectedPost.id)}>
                {publishing.has(selectedPost.id) ? $t('detail.publishing') : $t('detail.publish')}
              </button>
            {/if}
            {#if selectedPost.status !== 'posted'}
              <button class="btn-sm btn-ghost" on:click={() => openEditor(selectedPost)}>{$t('detail.edit')}</button>
              <button class="btn-sm btn-danger" on:click={() => deletePost(selectedPost.id)}>{$t('detail.delete')}</button>
            {/if}
          </div>
        </Panel>
      {:else}
        <Panel>
          <div class="empty-detail">
            <div class="empty-icon">𝕏</div>
            <div>{$t('empty.select')}</div>
            <button class="btn-sm" on:click={() => openEditor()} style="margin-top:1rem">{$t('header.new')}</button>
          </div>
        </Panel>
      {/if}

      <!-- Scheduled Posts -->
      {#if scheduledPosts.length > 0}
        <Panel title={$t('panel.scheduled')} dotColor="var(--gold)">
          {#each scheduledPosts as sp}
            <div class="sched-item" on:click={() => selectedPost = sp}>
              <div class="sched-time">📅 {fmtTime(sp.scheduled_at)}</div>
              <div class="sched-content">{sp.content.slice(0, 80)}{sp.content.length > 80 ? '...' : ''}</div>
              <Badge text={codeLabel('status', sp.status)} variant={sp.status} />
            </div>
          {/each}
        </Panel>
      {/if}

      <!-- Posts Breakdown -->
      <Panel title={$t('panel.breakdown')}>
        <div class="breakdown-row">
          {#each postsByStatus as s}
            <div class="breakdown-item">
              <span class="breakdown-dot" style="background:{statusColor(s.status)}"></span>
              <span class="breakdown-label">{codeLabel('status', s.status)}</span>
              <span class="breakdown-count">{s.count}</span>
            </div>
          {/each}
        </div>
        {#if postsByType.length > 0}
          <div class="breakdown-row" style="margin-top:0.5rem">
            {#each postsByType as pt}
              <div class="breakdown-item">
                <span class="breakdown-label">{codeLabel('type', pt.post_type)}</span>
                <span class="breakdown-count">{pt.count}</span>
              </div>
            {/each}
          </div>
        {/if}
      </Panel>
    </div>

  <!-- MENTIONS TAB -->
  {:else if tab === 'mentions'}
    <div class="x-list x-full">
      <div class="list-toolbar">
        {#each accounts.filter((a) => a.status === 'active') as acc}
          <button class="btn-sm btn-ghost" on:click={() => checkMentions(acc.id)}>{$t('mentions.check', { handle: acc.handle })}</button>
        {/each}
      </div>
      {#if recentMentions.length === 0}
        <Empty message={$t('empty.mentions')} />
      {/if}
      {#each recentMentions as m}
        <div class="mention-card">
          <div class="mention-top">
            <span class="mention-author">@{m.author_handle}</span>
            <span class="mention-name">{m.author_name}</span>
            {#if m.replied}<Badge text={$t('mentions.replied')} variant="replied" />{:else}<Badge text={$t('mentions.new')} variant="new" />{/if}
          </div>
          <div class="mention-content">{m.content}</div>
          <div class="mention-meta">
            <span>{fmtTime(m.detected_at)}</span>
            <span>@{m.account_handle}</span>
          </div>
        </div>
      {/each}
    </div>

  <!-- ACCOUNTS TAB -->
  {:else if tab === 'accounts'}
    <div class="x-list x-full">
      <div class="list-toolbar">
        <button class="btn-sm" on:click={() => openAccountEditor()}>{$t('accounts.add')}</button>
      </div>
      {#if accounts.length === 0}
        <Empty message={$t('empty.noaccounts')} />
      {/if}
      {#each accounts as acc}
        <div class="account-card">
          <div class="acc-top">
            <span class="acc-handle">@{acc.handle}</span>
            <span class="acc-name">{acc.display_name || ''}</span>
            <Badge text={codeLabel('status', acc.status)} variant={acc.status} />
          </div>
          <div class="acc-creds">
            <span>{$t(acc.api_key ? 'accounts.apikey.ok' : 'accounts.apikey.missing')}</span>
            <span>{$t(acc.access_token ? 'accounts.token.ok' : 'accounts.token.missing')}</span>
          </div>
          {#each latestMetrics.filter((m) => m.account_id === acc.id) as met}
            <div class="acc-metrics">
              <span>{$t('accounts.followers')} <strong>{fmtNum(met.followers)}</strong></span>
              <span>{$t('accounts.following')} <strong>{fmtNum(met.following)}</strong></span>
              <span>{$t('accounts.tweets')} <strong>{fmtNum(met.tweets_count)}</strong></span>
              <span class="meta-time">{met.snapshot_date}</span>
            </div>
          {/each}
          <div class="acc-actions">
            <button class="btn-sm btn-ghost" on:click={() => openAccountEditor(acc)}>{$t('accounts.edit')}</button>
            <button class="btn-sm btn-ghost" on:click={() => syncMetrics(acc.id)} disabled={syncing}>
              {syncing ? $t('accounts.syncing') : $t('accounts.sync')}
            </button>
            <button class="btn-sm btn-ghost" on:click={() => checkMentions(acc.id)}>{$t('accounts.checkmentions')}</button>
          </div>
        </div>
      {/each}
    </div>

  <!-- METRICS TAB -->
  {:else if tab === 'metrics'}
    <div class="x-list x-full">
      {#each accounts.filter((a) => a.status === 'active') as acc}
        <Panel title="@{acc.handle}" dotColor="var(--blue)">
          {#each latestMetrics.filter((m) => m.account_id === acc.id) as met}
            <div class="metrics-grid big">
              <div class="metric"><span class="metric-val">{fmtNum(met.followers)}</span><span class="metric-label">{$t('metric.followers')}</span></div>
              <div class="metric"><span class="metric-val">{fmtNum(met.following)}</span><span class="metric-label">{$t('metric.following')}</span></div>
              <div class="metric"><span class="metric-val">{fmtNum(met.tweets_count)}</span><span class="metric-label">{$t('metric.tweets')}</span></div>
            </div>
          {/each}

          <!-- Top posts -->
          {#await fetchPerformance(acc.id, 30) then perf}
            <div class="perf-summary">
              <div class="perf-row">
                <span>{$t('perf.posts')} <strong>{perf.total_posts}</strong></span>
                <span>{$t('perf.avglikes')} <strong>{Math.round(perf.avg_likes)}</strong></span>
                <span>{$t('perf.avgrt')} <strong>{Math.round(perf.avg_retweets)}</strong></span>
                <span>{$t('perf.avgimpressions')} <strong>{fmtNum(Math.round(perf.avg_impressions))}</strong></span>
              </div>
              {#if perf.top_posts?.length > 0}
                <div class="top-posts">
                  <div class="top-posts-title">{$t('perf.top')}</div>
                  {#each perf.top_posts as tp}
                    <div class="top-post">
                      <div class="tp-content">{tp.content.slice(0, 100)}{tp.content.length > 100 ? '...' : ''}</div>
                      <div class="tp-metrics">
                        <span>❤ {tp.metrics_likes}</span>
                        <span>🔄 {tp.metrics_retweets}</span>
                        <span>👁 {fmtNum(tp.metrics_impressions)}</span>
                      </div>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {:catch}
            <div class="empty-list">{$t('empty.performance')}</div>
          {/await}

          <div class="acc-actions" style="margin-top:0.5rem">
            <button class="btn-sm btn-ghost" on:click={() => syncMetrics(acc.id)} disabled={syncing}>
              {syncing ? $t('accounts.syncing') : $t('accounts.sync')}
            </button>
          </div>
        </Panel>
      {/each}
    </div>
  {/if}

</div>

{/if}

<!-- ── Post Editor Modal ──────────────────────────── -->
{#if showEditor}
  <div class="modal-bg" on:click|self={() => showEditor = false}>
    <div class="modal">
      <div class="modal-title">{editingPost ? $t('editor.title.edit') : $t('editor.title.new')}</div>

      <div class="field">
        <label>{$t('editor.account')}</label>
        <select bind:value={editorAccountId}>
          {#each accounts as acc}
            <option value={acc.id}>@{acc.handle} ({acc.display_name || acc.handle})</option>
          {/each}
        </select>
      </div>

      <div class="field">
        <label>{$t('editor.type')}</label>
        <div class="radio-row">
          {#each POST_TYPES as pt}
            <label class="radio-label">
              <input type="radio" bind:group={editorType} value={pt} />
              {$t('type.' + pt)}
            </label>
          {/each}
        </div>
      </div>

      <div class="field">
        <label>{$t('editor.content')} <span class="char-count {charClass(editorContent.length)}">{editorContent.length}/280</span></label>
        <textarea
          bind:value={editorContent}
          rows="5"
          placeholder={$t('editor.placeholder')}
          class="editor-textarea"
        ></textarea>
      </div>

      <div class="field-row">
        <div class="field">
          <label>{$t('editor.status')}</label>
          <select bind:value={editorStatus}>
            <option value="draft">{$t('editor.status.draft')}</option>
            <option value="queued">{$t('editor.status.queued')}</option>
          </select>
        </div>
        <div class="field">
          <label>{$t('editor.schedule')}</label>
          <input type="datetime-local" bind:value={editorSchedule} />
        </div>
      </div>

      <div class="modal-actions">
        <button class="btn-sm btn-ghost" on:click={() => showEditor = false}>{$t('action.cancel')}</button>
        <button class="btn-sm btn-primary" on:click={savePost} disabled={saving || !editorContent.trim()}>
          {saving ? $t('action.saving') : editingPost ? $t('action.update') : $t('action.create')}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- ── Account Editor Modal ───────────────────────── -->
{#if showAccountEditor}
  <div class="modal-bg" on:click|self={() => showAccountEditor = false}>
    <div class="modal">
      <div class="modal-title">{editingAccount ? $t('account.title.edit') : $t('account.title.add')}</div>

      <div class="field-row">
        <div class="field">
          <label>{$t('account.handle')}</label>
          <input type="text" bind:value={accHandle} placeholder={$t('account.handle.placeholder')} />
        </div>
        <div class="field">
          <label>{$t('account.displayname')}</label>
          <input type="text" bind:value={accDisplayName} placeholder={$t('account.displayname.placeholder')} />
        </div>
      </div>

      <div class="field-hint">
        {@html $t('account.hint')}
      </div>

      <div class="field-separator">{$t('account.consumer')}</div>

      <div class="field-row">
        <div class="field">
          <label>{$t('account.apikey')}</label>
          <input type="password" bind:value={accApiKey} placeholder={secretPlaceholder(editingAccount?.has_api_key)} />
        </div>
        <div class="field">
          <label>{$t('account.apisecret')}</label>
          <input type="password" bind:value={accApiSecret} placeholder={secretPlaceholder(editingAccount?.has_api_secret)} />
        </div>
      </div>

      <div class="field-separator">{$t('account.access')}</div>

      <div class="field-row">
        <div class="field">
          <label>{$t('account.accesstoken')}</label>
          <input type="password" bind:value={accAccessToken} placeholder={secretPlaceholder(editingAccount?.has_access_token)} />
        </div>
        <div class="field">
          <label>{$t('account.accesssecret')}</label>
          <input type="password" bind:value={accAccessSecret} placeholder={secretPlaceholder(editingAccount?.has_access_secret)} />
        </div>
      </div>

      <div class="modal-actions">
        <button class="btn-sm btn-ghost" on:click={() => showAccountEditor = false}>{$t('action.cancel')}</button>
        <button class="btn-sm btn-primary" on:click={saveAccount} disabled={saving || !accHandle.trim()}>
          {saving ? $t('action.saving') : editingAccount ? $t('action.update') : $t('account.title.add')}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  /* ── Layout ─────────────────────────────────── */
  .header-actions { display: flex; gap: 0.5rem; }

  .tab-row {
    display: flex; gap: 0.25rem; padding: 0 1rem; margin-bottom: 0.5rem;
  }
  .tab-btn {
    padding: 0.4rem 0.8rem; border: 1px solid var(--border); border-radius: 6px;
    background: transparent; color: var(--text-2); font-size: 0.8rem; cursor: pointer;
    transition: all 0.15s;
  }
  .tab-btn:hover { background: var(--bg-2); }
  .tab-btn.active { background: var(--bg-2); color: var(--text-1); border-color: var(--blue); }

  .x-layout {
    display: grid; grid-template-columns: 1fr 340px; gap: 0.75rem;
    padding: 0 1rem; min-height: 50vh;
  }
  .x-list { display: flex; flex-direction: column; gap: 0.5rem; overflow-y: auto; max-height: 70vh; }
  .x-full { grid-column: 1 / -1; }
  .x-detail { display: flex; flex-direction: column; gap: 0.75rem; }

  .list-toolbar { display: flex; gap: 0.5rem; padding: 0.25rem 0; }

  /* ── Post Card ──────────────────────────────── */
  .post-card {
    padding: 0.6rem 0.75rem; border: 1px solid var(--border); border-radius: 8px;
    cursor: pointer; transition: all 0.15s;
  }
  .post-card:hover { background: var(--bg-2); }
  .post-card.selected { border-color: var(--blue); background: var(--bg-2); }

  .post-top { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.3rem; }
  .post-handle { font-weight: 600; font-size: 0.8rem; color: var(--blue); }
  .post-chars { font-size: 0.7rem; color: var(--text-3); margin-left: auto; }
  .post-chars.over { color: var(--red); font-weight: 600; }
  .post-content { font-size: 0.85rem; line-height: 1.35; color: var(--text-1); margin-bottom: 0.3rem; }
  .post-meta { display: flex; gap: 0.5rem; flex-wrap: wrap; font-size: 0.7rem; color: var(--text-3); }
  .meta-tag { display: inline-flex; gap: 0.15rem; }
  .meta-time { margin-left: auto; }

  /* ── Detail Panel ───────────────────────────── */
  .detail-badges { display: flex; gap: 0.5rem; align-items: center; margin-bottom: 0.5rem; }
  .detail-content {
    font-size: 0.95rem; line-height: 1.5; white-space: pre-wrap;
    padding: 0.75rem; background: var(--bg-1); border-radius: 6px; border: 1px solid var(--border);
  }
  .detail-chars { font-size: 0.75rem; margin-top: 0.25rem; }
  .detail-chars.ok { color: var(--green); }
  .detail-chars.warn { color: var(--gold); }
  .detail-chars.over { color: var(--red); }
  .detail-row { font-size: 0.8rem; color: var(--text-2); margin-top: 0.25rem; }
  .detail-row a { color: var(--blue); text-decoration: none; }
  .detail-error { color: var(--red); font-size: 0.8rem; margin-top: 0.5rem; padding: 0.5rem; background: rgba(var(--red-rgb, 220,50,50), 0.1); border-radius: 4px; }
  .detail-actions { display: flex; gap: 0.5rem; margin-top: 0.75rem; flex-wrap: wrap; }

  .empty-detail { text-align: center; padding: 2rem; color: var(--text-3); }
  .empty-icon { font-size: 2.5rem; margin-bottom: 0.5rem; }
  .empty-list { color: var(--text-3); font-size: 0.85rem; padding: 1rem; text-align: center; }

  /* ── Metrics ────────────────────────────────── */
  .metrics-grid {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem;
    margin-top: 0.75rem;
  }
  .metrics-grid.big { grid-template-columns: repeat(3, 1fr); }
  .metric { text-align: center; padding: 0.5rem; background: var(--bg-1); border-radius: 6px; }
  .metric-val { display: block; font-size: 1.2rem; font-weight: 700; color: var(--text-1); }
  .metric-label { font-size: 0.7rem; color: var(--text-3); }

  /* ── Mention Card ───────────────────────────── */
  .mention-card {
    padding: 0.6rem 0.75rem; border: 1px solid var(--border); border-radius: 8px;
  }
  .mention-top { display: flex; gap: 0.5rem; align-items: center; margin-bottom: 0.2rem; }
  .mention-author { font-weight: 600; font-size: 0.85rem; color: var(--blue); }
  .mention-name { font-size: 0.8rem; color: var(--text-2); }
  .mention-content { font-size: 0.85rem; line-height: 1.35; color: var(--text-1); margin-bottom: 0.2rem; }
  .mention-meta { display: flex; gap: 1rem; font-size: 0.7rem; color: var(--text-3); }

  /* ── Account Card ───────────────────────────── */
  .account-card {
    padding: 0.75rem; border: 1px solid var(--border); border-radius: 8px;
  }
  .acc-top { display: flex; gap: 0.5rem; align-items: center; margin-bottom: 0.3rem; }
  .acc-handle { font-weight: 700; font-size: 1rem; color: var(--text-1); }
  .acc-name { font-size: 0.85rem; color: var(--text-2); }
  .acc-creds { font-size: 0.75rem; color: var(--text-3); display: flex; gap: 1rem; margin-bottom: 0.3rem; }
  .acc-metrics { font-size: 0.8rem; display: flex; gap: 1rem; color: var(--text-2); margin-bottom: 0.3rem; }
  .acc-actions { display: flex; gap: 0.5rem; }

  /* ── Scheduled ──────────────────────────────── */
  .sched-item {
    display: flex; align-items: center; gap: 0.5rem; padding: 0.4rem 0;
    border-bottom: 1px solid var(--border); cursor: pointer; font-size: 0.8rem;
  }
  .sched-item:last-child { border-bottom: none; }
  .sched-time { font-size: 0.75rem; color: var(--gold); white-space: nowrap; }
  .sched-content { flex: 1; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* ── Breakdown ──────────────────────────────── */
  .breakdown-row { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .breakdown-item { display: flex; align-items: center; gap: 0.3rem; font-size: 0.8rem; }
  .breakdown-dot { width: 8px; height: 8px; border-radius: 50%; }
  .breakdown-label { color: var(--text-2); }
  .breakdown-count { font-weight: 600; color: var(--text-1); }

  /* ── Performance ────────────────────────────── */
  .perf-summary { margin-top: 0.5rem; }
  .perf-row { display: flex; gap: 1rem; flex-wrap: wrap; font-size: 0.8rem; color: var(--text-2); }
  .top-posts { margin-top: 0.5rem; }
  .top-posts-title { font-size: 0.75rem; font-weight: 600; color: var(--text-2); margin-bottom: 0.3rem; }
  .top-post { padding: 0.3rem 0; border-bottom: 1px solid var(--border); }
  .top-post:last-child { border-bottom: none; }
  .tp-content { font-size: 0.8rem; color: var(--text-1); }
  .tp-metrics { display: flex; gap: 0.75rem; font-size: 0.7rem; color: var(--text-3); margin-top: 0.15rem; }

  /* ── Modal ──────────────────────────────────── */
  .modal-bg {
    position: fixed; inset: 0; background: rgba(0,0,0,0.6); z-index: 100;
    display: flex; align-items: center; justify-content: center;
  }
  .modal {
    background: var(--bg-1); border: 1px solid var(--border); border-radius: 12px;
    padding: 1.25rem; width: 520px; max-width: 95vw; max-height: 90vh; overflow-y: auto;
  }
  .modal-title { font-size: 1rem; font-weight: 700; margin-bottom: 0.75rem; }
  .modal-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }

  .field { margin-bottom: 0.75rem; }
  .field label { display: block; font-size: 0.75rem; color: var(--text-2); margin-bottom: 0.25rem; }
  .field input, .field select, .field textarea {
    width: 100%; padding: 0.5rem; background: var(--bg-0); border: 1px solid var(--border);
    border-radius: 6px; color: var(--text-1); font-size: 0.85rem; font-family: inherit;
  }
  .field textarea { resize: vertical; }
  .field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; }
  .field-hint { font-size: 0.75rem; line-height: 1.5; color: var(--text-2); margin: 0.25rem 0 0.5rem; }
  .field-separator {
    font-size: 0.75rem; font-weight: 600; color: var(--text-3); margin: 0.5rem 0;
    padding-top: 0.5rem; border-top: 1px solid var(--border);
  }

  .radio-row { display: flex; gap: 0.75rem; }
  .radio-label { display: flex; align-items: center; gap: 0.25rem; font-size: 0.8rem; color: var(--text-2); cursor: pointer; }

  .char-count { float: right; font-size: 0.7rem; }
  .char-count.ok { color: var(--green); }
  .char-count.warn { color: var(--gold); }
  .char-count.over { color: var(--red); }

  .editor-textarea { min-height: 100px; }

  /* ── Buttons ────────────────────────────────── */
  .btn-sm {
    padding: 0.35rem 0.7rem; border: 1px solid var(--border); border-radius: 6px;
    background: var(--bg-2); color: var(--text-1); font-size: 0.8rem; cursor: pointer;
    transition: all 0.15s;
  }
  .btn-sm:hover { background: var(--bg-3); }
  .btn-sm:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-primary { background: var(--blue); color: #fff; border-color: var(--blue); }
  .btn-primary:hover { filter: brightness(1.1); }
  .btn-ghost { background: transparent; border-color: transparent; }
  .btn-ghost:hover { background: var(--bg-2); }
  .btn-danger { color: var(--red); border-color: var(--red); background: transparent; }
  .btn-danger:hover { background: rgba(220,50,50,0.1); }
</style>
