<script lang="ts">
  import { tick, onMount, onDestroy, type ComponentProps } from 'svelte';
  import { goto } from '$app/navigation';
  import { rpcOrCall } from '$lib/ws.js';
  import { listEmailSuggestions, fetchGoogleSyncStatus, apiFetchRaw } from '$lib/api';
  import AccountSwitcher from '$lib/components/AccountSwitcher.svelte';
  import MailSyncBanner from '$lib/components/MailSyncBanner.svelte';
  import MailFetchButton from '$lib/components/MailFetchButton.svelte';
  import EmailBody from '$lib/components/EmailBody.svelte';
  import { bannerFor, nextPollMs, type SyncReport } from '$lib/mail-sync.js';
  import { withAttachmentBlobs } from '$lib/mail-body.js';
  import { ask, undoable } from '$shared/feedback';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import ErrorState from '$shared/components/ErrorState.svelte';
  import DirectoryStrip from '$shared/components/DirectoryStrip.svelte';
  import { t, dateLocale } from '$lib/i18n';

  // ── Types ────────────────────────────────────────
  interface EmailListItem {
    gmail_id: string; thread_id: string; from_email: string; from_name: string;
    to_emails: string; subject: string; snippet: string; date: string;
    is_read: number; is_starred: number; has_attachments: number;
    labels: string; message_count: number; contact_name?: string;
    urgency?: string; attention_needed?: number; ai_summary?: string; draft_comm_id?: string;
    account_id?: string;
  }
  interface EmailDetail extends EmailListItem {
    cc_emails: string; body_text: string; body_html: string | null; size_bytes: number;
    actions: Array<{ id: string; gmail_id: string; action_type: string; value: string; created_at: string }>;
    email_labels: Array<{ id: string; name: string; color: string }>;
    linked_tasks: Array<{ id: string; title: string; status: string }>;
    linked_contacts: Array<{ id: string; name: string; email: string }>;
    attachments?: Array<{ id: string; filename: string; mime_type: string; size_bytes: number; in_body: boolean }>;
  }
  interface AttentionItem {
    gmail_id: string; thread_id: string; from_email: string; from_name: string;
    subject: string; snippet: string; date: string; urgency: string;
    ai_summary: string; draft_comm_id: string; draft_body: string; draft_status: string;
    account_id?: string;
  }
  interface TriageStats { unclassified: number; attention_needed: number; critical: number; high: number; drafts_pending: number }
  interface Counts { inbox: number; unread: number; starred: number; sent: number; drafts: number; trash: number; archived: number; snoozed: number; important: number; attention: number; categories?: Record<Category, { total: number; unread: number }> }
  interface EmailLabel { id: string; name: string; color: string; created_at: string }

  /** Gmail's inbox tabs; Primary is the mail that carries none of the other four. */
  type Category = 'primary' | 'updates' | 'promotions' | 'social' | 'forums';
  const CATEGORY_TABS: { id: Category; icon: string }[] = [
    { id: 'primary', icon: '📥' },
    { id: 'updates', icon: '🔔' },
    { id: 'promotions', icon: '🏷️' },
    { id: 'social', icon: '👥' },
    { id: 'forums', icon: '💬' },
  ];

  type Folder = 'inbox' | 'sent' | 'starred' | 'important' | 'drafts' | 'trash' | 'archived' | 'snoozed' | 'all' | 'attention';

  // ── State ────────────────────────────────────────
  let folder: Folder = 'inbox';
  let category: Category = 'primary';
  let selectedAccountId = '';
  let mailAccounts: NonNullable<ComponentProps<AccountSwitcher>['accounts']> = [];
  let emails: EmailListItem[] = [];
  let total = 0;
  let page = 1;
  let pageSize = 50;
  let query = '';
  let counts: Counts = { inbox: 0, unread: 0, starred: 0, sent: 0, drafts: 0, trash: 0, archived: 0, snoozed: 0, important: 0, attention: 0 };
  let labels: EmailLabel[] = [];
  let selectedId: string | null = null;
  let selectedEmail: EmailDetail | null = null;
  let thread: { thread_id: string; subject: string; messages: EmailDetail[] } | null = null;
  let moreOpen = false;
  let loading = false;
  // Last folder-load failure; stays set (ErrorState mounted) while it retries.
  let loadError: unknown = null;
  // Until the kernel has answered, the numbers are unknown and show a dash: a zero reads as "your mail is gone".
  let countsLoaded = false;
  let countsFailed = false;
  let accountsFailed = false;
  let switcher: AccountSwitcher;
  // Mail removed on screen whose Undo window is still open; a reload must not bring it back.
  const pendingRemoved = new Set<string>();

  // Attention queue state
  let attentionItems: AttentionItem[] = [];
  let triageStats: TriageStats = { unclassified: 0, attention_needed: 0, critical: 0, high: 0, drafts_pending: 0 };
  let editingDraftId: string | null = null;
  let editDraftBody = '';
  let sendingDraft = false;

  // Pending AI-extracted suggestions count (cheap RPC, refreshed on mount only).
  let suggestionsPending: number | null = null;

  // Gmail connection health — drives the reconnect banner when the token is dead.
  let googleSync: { status?: string; needsReauth?: boolean; authUrl?: string } | null = null;
  async function loadGoogleSync() {
    try { googleSync = await fetchGoogleSyncStatus() as typeof googleSync; }
    catch { googleSync = null; }
  }
  // Per-account download status — drives the banner that explains an empty
  // or half-downloaded mailbox. Polled fast while a download is moving; when
  // LifeKernl gains mail, the list reloads so messages appear as they land.
  let syncReport: SyncReport | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStored = -1;
  async function loadSyncStatus() {
    if (syncTimer) clearTimeout(syncTimer);
    let answered = false;
    try {
      const r = await apiFetchRaw('/api/emails/sync-status');
      if (r.ok) { syncReport = await r.json(); answered = true; }
    } catch {
      // keep the last report; the next poll retries
    }
    // The remembered account was deleted: fall back to all accounts rather
    // than filter by an id that matches nothing.
    if (syncReport && selectedAccountId && !syncReport.accounts.some((a) => a.account_id === selectedAccountId)) {
      try { localStorage.removeItem('mail.selected_account'); } catch {}
      onAccountChange('');
      return;
    }
    if (syncReport) {
      const stored = syncReport.accounts
        .filter((a) => !selectedAccountId || a.account_id === selectedAccountId)
        .reduce((n, a) => n + a.stored, 0);
      if (lastStored >= 0 && stored !== lastStored && !loading) { loadFolder(); loadCounts(); }
      lastStored = stored;
    }
    // The kernel is back: whatever failed while it was away loads again.
    if (answered && !loading && (loadError || countsFailed || accountsFailed)) void loadCurrent().then(loadRest);
    syncTimer = setTimeout(loadSyncStatus, !answered ? 10_000 : syncReport ? nextPollMs(syncReport.accounts) : 60_000);
  }
  function loadCurrent() { return folder === 'attention' ? loadAttention() : loadFolder(); }
  /** Everything around the list. */
  function loadRest() {
    if (loadError) return;
    void loadCounts(); void loadLabels(); void loadSuggestionsCount(); void loadGoogleSync();
    if (accountsFailed) void switcher?.load();
    if (folder !== 'attention') void loadAttention();
  }
  async function retry() {
    await loadCurrent();
    if (!loadError) { loadRest(); void loadSyncStatus(); }
  }
  $: selectedSync = syncReport?.accounts.find((a) => a.account_id === selectedAccountId) ?? null;
  $: syncExplainsEmpty = !!selectedSync && !!bannerFor(selectedSync);

  async function loadSuggestionsCount() {
    try {
      const r = await listEmailSuggestions(100) as { total?: number };
      suggestionsPending = r?.total ?? 0;
    } catch {
      // keep the last count
    }
  }

  // ── API helpers ──────────────────────────────────
  function urlToRpcAction(url: string, method: string): string | null {
    const u = url.split('?')[0];
    if (method === 'GET' && u === '/api/emails') return 'emails.list';
    const m = u.match(/^\/api\/emails\/(.+)/);
    if (!m) return null;
    const seg = m[1];
    const actionMap: Record<string, string> = {
      counts: 'emails.counts', labels: 'emails.labels', attention: 'emails.attention',
      'approve-draft': 'emails.approveDraft', 'dismiss-draft': 'emails.dismissDraft',
      'edit-draft': 'emails.editDraft', detail: 'emails.detail', thread: 'emails.thread',
    };
    if (actionMap[seg]) return actionMap[seg];
    return 'emails.' + seg.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  }

  function urlArgs(url: string, opts?: RequestInit): Record<string, unknown> {
    const args: Record<string, unknown> = {};
    const qIdx = url.indexOf('?');
    if (qIdx >= 0) {
      for (const [k, v] of new URLSearchParams(url.slice(qIdx + 1))) args[k] = v;
    }
    if (opts?.body) {
      try { Object.assign(args, JSON.parse(opts.body as string)); } catch {}
    }
    return args;
  }

  async function api(url: string, opts?: RequestInit) {
    const method = opts?.method ?? 'GET';
    const action = urlToRpcAction(url, method);
    const args = urlArgs(url, opts);
    if (action) {
      return rpcOrCall(action, args, async () => {
        const r = await apiFetchRaw(url, opts);
        return r.ok ? r.json() : null;
      });
    }
    const r = await apiFetchRaw(url, opts);
    return r.ok ? r.json() : null;
  }
  function post(url: string, body: unknown) { return api(url, { method: 'POST', body: JSON.stringify(body) }); }

  async function loadFolder() {
    loading = true;
    let qs = `folder=${folder}&page=${page}&pageSize=${pageSize}`;
    // Primary with no categorized mail is the whole inbox, so the filter is
    // safe to send even when the tabs are hidden (IMAP, Gmail without tabs).
    if (folder === 'inbox') qs += `&category=${category}`;
    if (query) qs += `&q=${encodeURIComponent(query)}`;
    if (selectedAccountId) qs += `&account_id=${encodeURIComponent(selectedAccountId)}`;
    // finally: a failed request must not leave the list stuck on "Loading…".
    try {
      const d = await api('/api/emails?' + qs);
      if (!d) throw new Error($t('mail.err.load'));
      const hidden = d.emails.filter((e: EmailListItem) => pendingRemoved.has(e.gmail_id)).length;
      emails = d.emails.filter((e: EmailListItem) => !pendingRemoved.has(e.gmail_id));
      total = Math.max(0, d.total - hidden); page = d.page;
      loadError = null;
    } catch (err) {
      loadError = err;
    } finally {
      loading = false;
    }
  }
  async function loadCounts() {
    const qs = selectedAccountId ? `?account_id=${encodeURIComponent(selectedAccountId)}` : '';
    const d = await api('/api/emails/counts' + qs).catch(() => null);
    countsFailed = !d;
    if (d) { counts = d; countsLoaded = true; }
  }
  function onAccountChange(accountId: string) {
    selectedAccountId = accountId;
    page = 1;
    category = 'primary';
    selectedId = null;
    selectedEmail = null;
    thread = null;
    lastStored = -1;
    if (folder === 'attention') loadAttention(); else loadFolder();
    loadCounts();
    loadSyncStatus();
  }
  async function loadLabels() {
    const d = await api('/api/emails/labels').catch(() => null);
    if (d) labels = d;
  }
  async function loadAttention() {
    const qs = selectedAccountId ? `?account_id=${encodeURIComponent(selectedAccountId)}` : '';
    try {
      const d = await api('/api/emails/attention' + qs);
      if (!d) throw new Error($t('mail.err.load'));
      attentionItems = d.items ?? []; triageStats = d.stats ?? triageStats;
      if (folder === 'attention') loadError = null;
    } catch (err) {
      if (folder === 'attention') loadError = err;
    }
  }
  async function approveDraft(commId: string) {
    sendingDraft = true;
    const d = await post('/api/emails/approve-draft', { comm_id: commId });
    sendingDraft = false;
    if (d?.ok) { loadAttention(); loadCounts(); }
  }
  async function dismissDraft(gmailId: string) {
    await post('/api/emails/dismiss-draft', { gmail_id: gmailId });
    loadAttention(); loadCounts();
  }
  async function saveDraftEdit(commId: string) {
    await post('/api/emails/edit-draft', { comm_id: commId, body: editDraftBody });
    editingDraftId = null;
    loadAttention();
  }

  let detailVersion = 0;
  let detailError = false;
  let requestedId = '';
  let backButton: HTMLButtonElement;
  let returnTo: HTMLElement | null = null;

  async function closeDetail() {
    detailVersion++;
    selectedId = null;
    selectedEmail = null;
    thread = null;
    moreOpen = detailError = false;
    await tick();
    returnTo?.focus({ preventScroll: true });
  }

  async function loadDetail(gmailId: string) {
    const version = ++detailVersion;
    requestedId = gmailId;
    const previous = selectedId;
    moreOpen = detailError = false;
    try {
      const d = await api('/api/emails/detail?gmail_id=' + encodeURIComponent(gmailId));
      if (version !== detailVersion || previous !== selectedId) return;
      if (!d?.gmail_id) throw new Error('Missing email');
      selectedEmail = d;
      selectedId = d.gmail_id;
      thread = null;
    } catch {
      if (version === detailVersion && previous === selectedId) detailError = true;
    }
  }
  async function loadThread() {
    if (!selectedEmail?.thread_id) return;
    const d = await api('/api/emails/thread?thread_id=' + encodeURIComponent(selectedEmail.thread_id));
    if (d) thread = d;
  }

  // ── Actions ──────────────────────────────────────
  async function doAction(endpoint: string, body: Record<string, unknown>, cb?: (d: unknown) => void) {
    const d = await post('/api/emails/' + endpoint, body);
    if (cb) cb(d);
    loadCounts();
    loadFolder();
  }
  function toggleStar(gmailId: string) { doAction('star', { gmail_id: gmailId }, (d: any) => { if (selectedEmail?.gmail_id === gmailId) selectedEmail.is_starred = d?.starred ? 1 : 0; }); }
  function toggleRead(gmailId: string) { doAction('read', { gmail_id: gmailId }); }
  // Take the mail off the list now, offer Undo, and only tell the kernel when it was not undone.
  function removeWithUndo(label: string, endpoint: string, body: Record<string, unknown>, gmailId: string) {
    const idx = emails.findIndex((e) => e.gmail_id === gmailId);
    const removed = idx >= 0 ? emails[idx] : null;
    const prevSelectedId = selectedId, prevSelectedEmail = selectedEmail;
    const ctx = `${folder}|${page}|${query}|${selectedAccountId}|${category}`;
    undoable({
      label,
      apply: () => {
        pendingRemoved.add(gmailId);
        if (removed) { emails = emails.filter((e) => e.gmail_id !== gmailId); total = Math.max(0, total - 1); }
        selectedId = null; selectedEmail = null;
      },
      revert: () => {
        pendingRemoved.delete(gmailId);
        if (ctx === `${folder}|${page}|${query}|${selectedAccountId}|${category}`) {
          if (removed && !emails.some((e) => e.gmail_id === gmailId)) {
            emails = [...emails.slice(0, idx), removed, ...emails.slice(idx)];
            total += 1;
          }
          if (selectedId === null) { selectedId = prevSelectedId; selectedEmail = prevSelectedEmail; }
        } else {
          loadFolder(); loadCounts();
        }
      },
      commit: async () => {
        try {
          const d = await post('/api/emails/' + endpoint, body);
          if (d == null) throw new Error($t('mail.err.action'));
        } finally {
          pendingRemoved.delete(gmailId);
        }
        loadCounts();
        loadFolder();
      },
    });
  }
  function archive(gmailId: string) { removeWithUndo($t('mail.toast.archived'), 'archive', { gmail_id: gmailId }, gmailId); }
  function trash(gmailId: string) { removeWithUndo($t('mail.toast.trashed'), 'trash', { gmail_id: gmailId }, gmailId); }
  function restore(gmailId: string) { doAction('restore', { gmail_id: gmailId }, () => { selectedId = null; selectedEmail = null; }); }
  function markImportant(gmailId: string) { doAction('important', { gmail_id: gmailId }); }
  function snooze(gmailId: string, days: number) { doAction('snooze', { gmail_id: gmailId, until: new Date(Date.now() + days * 86400000).toISOString() }); }
  function blockSender(email: string) {
    let ids: string[] = [];
    undoable({
      label: $t('mail.toast.blocked', { email }),
      apply: () => {
        ids = emails.filter((e) => e.from_email === email).map((e) => e.gmail_id);
        ids.forEach((id) => pendingRemoved.add(id));
        emails = emails.filter((e) => e.from_email !== email);
        total = Math.max(0, total - ids.length);
        if (selectedEmail?.from_email === email) { selectedId = null; selectedEmail = null; }
      },
      revert: () => { ids.forEach((id) => pendingRemoved.delete(id)); loadFolder(); loadCounts(); },
      commit: async () => {
        try {
          const d = await post('/api/emails/block', { email });
          if (d == null) throw new Error($t('mail.err.action'));
        } finally {
          ids.forEach((id) => pendingRemoved.delete(id));
        }
        loadCounts();
        loadFolder();
      },
    });
  }
  async function addNote(gmailId: string) {
    const note = await ask({ title: $t('mail.note.title'), label: $t('mail.note.label') });
    if (note?.trim()) doAction('note', { gmail_id: gmailId, note: note.trim() }, () => loadDetail(gmailId));
  }
  function createTask(gmailId: string) { doAction('action', { gmail_id: gmailId, action: 'create_task' }, () => loadDetail(gmailId)); }
  function createReminder(gmailId: string) { doAction('action', { gmail_id: gmailId, action: 'create_reminder' }); }
  function forwardChannel(gmailId: string) { doAction('action', { gmail_id: gmailId, action: 'forward_channel', params: { channel: 'all' } }); }

  function reply(em: EmailDetail, all = false) {
    const to = em.from_email;
    const subj = em.subject?.startsWith('Re:') ? em.subject : 'Re: ' + em.subject;
    post('/api/dashboard/comms/create', {
      channel: 'email', direction: 'outbound', subject: subj,
      recipients_to: all ? (em.to_emails || to) : to,
      recipients_cc: all ? (em.cc_emails || '') : '',
      gmail_thread_id: em.thread_id || '',
      metadata: JSON.stringify({ reply_to_message_id: em.gmail_id, quoted_text: em.snippet || '' }),
    }).then((d: any) => { if (d?.id) goto('/comms/edit/' + d.id); });
  }
  function forward(em: EmailDetail) {
    const subj = em.subject?.startsWith('Fwd:') ? em.subject : 'Fwd: ' + em.subject;
    const body = '\n\n---------- Forwarded ----------\nFrom: ' + (em.from_name || em.from_email) + '\nDate: ' + em.date + '\nSubject: ' + em.subject + '\n\n' + (em.body_text || em.snippet || '');
    post('/api/dashboard/comms/create', { channel: 'email', direction: 'outbound', subject: subj, body }).then((d: any) => { if (d?.id) goto('/comms/edit/' + d.id); });
  }

  function selectFolder(f: Folder) {
    folder = f; page = 1; selectedId = null; selectedEmail = null; thread = null;
    if (f === 'attention') { loadAttention(); } else { loadFolder(); }
  }
  function selectCategory(c: Category) {
    category = c; page = 1; selectedId = null; selectedEmail = null; thread = null;
    loadFolder();
  }
  // Primary always; the rest only when they hold mail. With nothing but Primary
  // there is nothing to tell apart, and the row stays hidden.
  $: visibleTabs = CATEGORY_TABS.filter((c) => c.id === 'primary' || (counts.categories?.[c.id]?.total ?? 0) > 0);
  $: showTabs = folder === 'inbox' && visibleTabs.length > 1;
  async function selectEmail(gmailId: string, trigger: HTMLElement) {
    returnTo = trigger;
    selectedId = gmailId;
    selectedEmail = null;
    thread = null;
    void loadDetail(gmailId);
    await tick();
    if (backButton?.offsetWidth) backButton.focus();
  }
  function doSearch() { page = 1; loadFolder(); }

  // ── Formatting ───────────────────────────────────
  function fmtSize(n: number): string {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function attachmentUrl(id: string): string {
    return '/api/attachments?id=' + encodeURIComponent(id);
  }

  // Attachment bytes need the auth header, which window.fetch adds and an
  // <img src> or a link cannot send: images are fetched as blobs when the
  // message opens (thumbnails, screenshots inside the body), other files
  // when clicked.
  let blobUrls: Record<string, string> = {};
  let blobsFor = '';
  let attachmentError = '';
  $: if (selectedEmail && selectedEmail.gmail_id !== blobsFor) loadImageBlobs(selectedEmail);
  $: bodyHtml = selectedEmail ? withAttachmentBlobs(selectedEmail.body_html, blobUrls) : null;
  onDestroy(() => { for (const u of Object.values(blobUrls)) URL.revokeObjectURL(u); });

  async function attachmentBlob(id: string): Promise<string | null> {
    try {
      const r = await fetch(attachmentUrl(id));
      return r.ok ? URL.createObjectURL(await r.blob()) : null;
    } catch {
      return null;
    }
  }

  async function loadImageBlobs(email: EmailDetail) {
    blobsFor = email.gmail_id;
    attachmentError = '';
    for (const u of Object.values(blobUrls)) URL.revokeObjectURL(u);
    blobUrls = {};
    for (const att of email.attachments ?? []) {
      if (!att.mime_type.startsWith('image/')) continue;
      const url = await attachmentBlob(att.id);
      if (blobsFor !== email.gmail_id) { if (url) URL.revokeObjectURL(url); return; }
      if (url) blobUrls = { ...blobUrls, [att.id]: url };
    }
  }

  const PREVIEWABLE = /^(image\/|application\/pdf$|text\/plain$)/;

  async function openAttachment(att: NonNullable<EmailDetail['attachments']>[number]) {
    const preview = PREVIEWABLE.test(att.mime_type);
    attachmentError = '';
    // Opened before the await: a tab opened after it counts as a popup.
    const tab = preview && !blobUrls[att.id] ? window.open('', '_blank') : null;
    const url = blobUrls[att.id] ?? await attachmentBlob(att.id);
    if (!url) { tab?.close(); attachmentError = att.id; return; }
    if (!blobUrls[att.id]) blobUrls = { ...blobUrls, [att.id]: url };
    if (tab) { tab.location.href = url; return; }
    const a = document.createElement('a');
    a.href = url;
    if (preview) { a.target = '_blank'; a.rel = 'noopener'; } else a.download = att.filename;
    a.click();
  }

  function fmtDate(d: string): string {
    if (!d) return '';
    try {
      const dt = new Date(d);
      const diff = Math.floor((Date.now() - dt.getTime()) / 86400000);
      if (diff === 0) return dt.toLocaleTimeString($dateLocale, { hour: '2-digit', minute: '2-digit' });
      if (diff === 1) return $t('mail.date.yesterday');
      if (diff < 7) return dt.toLocaleDateString($dateLocale, { weekday: 'short' });
      return dt.toLocaleDateString($dateLocale, { month: 'short', day: 'numeric' });
    } catch { return d.substring(0, 10); }
  }
  function initials(name: string): string {
    if (!name) return '?';
    const p = name.split(' ');
    return p.length > 1 ? (p[0][0] + p[p.length-1][0]).toUpperCase() : name.substring(0, 2).toUpperCase();
  }

  // Which mailbox a message sits in, for the all-accounts view and the reader.
  $: accountById = new Map(mailAccounts.map((a) => [a.id, a]));
  $: currentAccount = accountById.get(selectedAccountId) ?? null;
  $: multiAccount = !selectedAccountId && mailAccounts.length > 1;
  function accountEmail(id?: string): string {
    return (id && accountById.get(id)?.email) || '';
  }
  /** A steady hue per account, so the same mailbox always reads the same color. */
  function accountHue(id?: string): number {
    let h = 0;
    for (const ch of id ?? '') h = (h * 31 + ch.charCodeAt(0)) % 360;
    return h;
  }

  const URGENCIES = ['critical', 'high', 'normal', 'low'];
  $: urgencyLabel = (u?: string) => (u && URGENCIES.includes(u) ? $t('mail.urgency.' + u) : u || '');

  function urgencyColor(u?: string): string {
    switch (u) {
      case 'critical': return '#ef4444';
      case 'high': return '#f97316';
      case 'normal': return '#6b7280';
      case 'low': return '#3b82f6';
      default: return '';
    }
  }

  $: start = (page - 1) * pageSize + 1;
  $: end = Math.min(page * pageSize, total);
  $: notes = selectedEmail?.actions?.filter(a => a.action_type === 'note') ?? [];

  // ── Keyboard shortcuts ───────────────────────────
  function handleKey(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === 'Escape' && selectedId) {
      if (moreOpen) moreOpen = false;
      else void closeDetail();
      return;
    }
    if (!selectedEmail || e.ctrlKey || e.metaKey || e.altKey) return;
    const id = selectedEmail.gmail_id;
    switch (e.key) {
      case 'r': reply(selectedEmail); break;
      case 'a': reply(selectedEmail, true); break;
      case 'f': forward(selectedEmail); break;
      case 's': toggleStar(id); break;
      case 'e': archive(id); break;
      case '#': trash(id); break;
      case 'u': toggleRead(id); break;
    }
  }

  const FOLDER_IDS: Folder[] = ['inbox', 'sent', 'starred', 'important', 'drafts', 'trash', 'archived', 'snoozed', 'all', 'attention'];

  onMount(() => {
    // `/mail?folder=attention` opens straight on that folder (the Social
    // overview links here); anything else falls back to the inbox.
    const wanted = new URLSearchParams(window.location.search).get('folder') as Folder | null;
    if (wanted && FOLDER_IDS.includes(wanted)) folder = wanted;
    // `?account=all` (the header's mail button, whose count spans every
    // account) or `?account=<id>` overrides the remembered account. Runs after
    // the switcher restored it, and is remembered in its place.
    const account = new URLSearchParams(window.location.search).get('account');
    if (account !== null) {
      selectedAccountId = account === 'all' ? '' : account;
      try { localStorage.setItem('mail.selected_account', selectedAccountId); } catch {}
    }
    if (folder !== 'attention') loadFolder();
    loadCounts(); loadLabels(); loadAttention(); loadSuggestionsCount(); loadGoogleSync(); loadSyncStatus();
    document.addEventListener('keydown', handleKey);
  });
  onDestroy(() => {
    // onDestroy also runs when the page renders on the server (the dev
    // server's SSR), where there is no document and onMount never ran.
    if (typeof document !== 'undefined') document.removeEventListener('keydown', handleKey);
    if (syncTimer) clearTimeout(syncTimer);
  });

  // Folders config — each folder has a colour of its own, like an office.
  const FOLDERS: Array<{ id: Folder; color: string; countKey?: keyof Counts }> = [
    { id: 'inbox', color: '#22D3EE', countKey: 'unread' },
    { id: 'attention', color: '#FB923C', countKey: 'attention' },
    { id: 'starred', color: '#FBBF24', countKey: 'starred' },
    { id: 'snoozed', color: '#60A5FA', countKey: 'snoozed' },
    { id: 'sent', color: '#34D399' },
    { id: 'drafts', color: '#A78BFA', countKey: 'drafts' },
    { id: 'important', color: '#F472B6', countKey: 'important' },
  ];
  const FOLDERS2: Array<{ id: Folder; color: string; countKey?: keyof Counts }> = [
    { id: 'archived', color: '#94A3B8', countKey: 'archived' },
    { id: 'trash', color: '#64748B', countKey: 'trash' },
    { id: 'all', color: '#94A3B8' },
  ];
  $: folderColor = [...FOLDERS, ...FOLDERS2].find((f) => f.id === folder)?.color ?? '#22D3EE';
  $: folderLabel = $t(`mail.folder.${folder}`);

  // ── The Oficinas strip: what to open first ──
  $: kpis = [
    { key: 'inbox', n: countsLoaded ? counts.unread : '—', label: $t('mail.kpi.inbox'), color: '#22D3EE', on: folder === 'inbox' },
    { key: 'attention', n: countsLoaded ? counts.attention : '—', label: $t('mail.kpi.attention'), color: counts.attention ? '#FB923C' : '#34D399', live: counts.attention > 0, on: folder === 'attention' },
    { key: 'suggestions', n: suggestionsPending ?? '—', label: $t('mail.kpi.suggestions'), color: '#A78BFA' },
    { key: 'drafts', n: countsLoaded ? counts.drafts : '—', label: $t('mail.kpi.drafts'), color: '#FBBF24', on: folder === 'drafts' },
    { key: 'starred', n: countsLoaded ? counts.starred : '—', label: $t('mail.kpi.starred'), color: '#60A5FA', on: folder === 'starred' },
  ];
  function pickKpi(key: string) {
    if (key === 'suggestions') goto('/mail/suggestions');
    else selectFolder(key as Folder);
  }
  /** Initials and a stable hue for a sender, like the office marks. */
  const hue = (n: string) => { let h = 0; for (const ch of n ?? '') h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
</script>

<div class="mail-page">
<DirectoryStrip eyebrow={$t('mail.strip.eyebrow')} title={folderLabel} {kpis} on:pick={(e) => pickKpi(e.detail.key)}>
  <button slot="aside" class="k-btn k-btn--primary compose-btn" on:click={() => goto('/comms/compose')}><span aria-hidden="true">+</span> {$t('mail.compose')}</button>
</DirectoryStrip>

{#if googleSync?.needsReauth}
  <div class="gmail-reauth-banner">
    <span>{$t('mail.reauth.body')}</span>
    {#if googleSync.authUrl}
      <a class="gmail-reauth-btn" href={googleSync.authUrl}>{$t('mail.reauth.reconnect')}</a>
    {/if}
  </div>
{/if}

<div class="mail-shell" class:reading={!!selectedId}>
  <!-- ── Sidebar ──────────────────────── -->
  <aside class="mail-sidebar">
    <button class="folder-item suggestions-link" style="--fc: #A78BFA" on:click={() => goto('/mail/suggestions')}>
      <span class="folder-icon" aria-hidden="true"></span>
      <span class="folder-label">{$t('mail.sidebar.suggestions')}</span>
      {#if suggestionsPending}
        <span class="folder-count attention-badge">{suggestionsPending}</span>
      {/if}
    </button>

    {#each FOLDERS as f}
      <button class="folder-item" class:active={folder === f.id} style="--fc: {f.color}" on:click={() => selectFolder(f.id)}>
        <span class="folder-icon" aria-hidden="true"></span>
        <span class="folder-label">{$t(`mail.folder.${f.id}`)}</span>
        {#if f.countKey && counts[f.countKey]}
          <span class="folder-count">{counts[f.countKey]}</span>
        {/if}
      </button>
    {/each}

    <div class="folder-sep"></div>

    {#each FOLDERS2 as f}
      <button class="folder-item" class:active={folder === f.id} style="--fc: {f.color}" on:click={() => selectFolder(f.id)}>
        <span class="folder-icon" aria-hidden="true"></span>
        <span class="folder-label">{$t(`mail.folder.${f.id}`)}</span>
        {#if f.countKey && counts[f.countKey]}
          <span class="folder-count">{counts[f.countKey]}</span>
        {/if}
      </button>
    {/each}

    {#if labels.length}
      <div class="folder-sep"></div>
      <div class="labels-header">{$t('mail.sidebar.labels')}</div>
      {#each labels as lb}
        <button class="folder-item" on:click={() => selectFolder('all')}>
          <span class="label-dot" style="background:{lb.color}"></span>
          <span class="folder-label">{lb.name}</span>
        </button>
      {/each}
    {/if}
  </aside>

  <!-- ── Email List ───────────────────── -->
  <div class="mail-list">
    <div class="mail-search">
      <AccountSwitcher bind:this={switcher} bind:failed={accountsFailed} bind:value={selectedAccountId} bind:accounts={mailAccounts} sync={syncReport?.accounts ?? []} onChange={onAccountChange} />
      <label class="mail-q"><span aria-hidden="true">⌕</span><input type="search" placeholder={$t('mail.search')} aria-label={$t('mail.search')} bind:value={query} on:keydown={(e) => e.key === 'Enter' && doSearch()} /></label>
      <MailFetchButton onTick={loadSyncStatus} />
    </div>

    {#if showTabs}
      <div class="category-tabs" role="tablist">
        {#each visibleTabs as ct (ct.id)}
          {@const unreadInTab = counts.categories?.[ct.id]?.unread ?? 0}
          <button
            class="category-tab"
            class:active={category === ct.id}
            role="tab"
            aria-selected={category === ct.id}
            title={$t('mail.cat.tooltip', { label: $t(`mail.cat.${ct.id}`), total: counts.categories?.[ct.id]?.total ?? 0, unread: unreadInTab })}
            on:click={() => selectCategory(ct.id)}
          >
            <span class="category-icon">{ct.icon}</span>
            <span class="category-label">{$t(`mail.cat.${ct.id}`)}</span>
            {#if unreadInTab > 0}<span class="category-unread">{unreadInTab}</span>{/if}
          </button>
        {/each}
      </div>
    {/if}

    <div class="mail-list-header">
      <span class="folder-title">
        <i class="folder-dot" style="--fc: {folderColor}" aria-hidden="true"></i>{folderLabel} <b class="folder-n">{loadError ? '—' : folder === 'attention' ? attentionItems.length : total}</b>
        <span class="folder-scope" title={currentAccount ? currentAccount.label : $t('mail.scope.all_hint')}>
          {#if currentAccount}{$t('mail.scope.in_account', { email: currentAccount.email })}{:else}{$t('mail.scope.in_all')}{/if}
        </span>
      </span>
      <span class="pagination">
        {#if total > 0}{start}–{end}{:else if !loadError}0{/if}
        {#if page > 1}<button on:click={() => { page--; loadFolder(); }}>◀</button>{/if}
        {#if end < total}<button on:click={() => { page++; loadFolder(); }}>▶</button>{/if}
      </span>
    </div>

    {#if folder !== 'attention'}
      <MailSyncBanner report={syncReport} accountId={selectedAccountId} on:select={(e) => onAccountChange(e.detail)} />
    {/if}

    <div class="mail-rows">
      {#if loadError}
        <ErrorState error={loadError} on:retry={retry} />
      {:else if folder === 'attention'}
        <!-- Attention Queue -->
        {#if !attentionItems.length}
          <div class="mail-empty">{$t('mail.empty.attention')}</div>
        {:else}
          {#each attentionItems as item (item.gmail_id)}
            <button
              class="mail-row"
              class:selected={selectedId === item.gmail_id}
              on:click={event => selectEmail(item.gmail_id, event.currentTarget)}
            >
              <span class="mail-mark" style="--h: {hue(item.from_name || item.from_email)}; --u: {item.urgency ? urgencyColor(item.urgency) : 'transparent'}" title={urgencyLabel(item.urgency)} aria-hidden="true">{initials(item.from_name || item.from_email)}</span>
              <div class="mail-row-content">
                <div class="mail-row-top">
                  <span class="mail-from">{item.from_name || item.from_email || $t('mail.unknown_sender')}</span>
                  {#if multiAccount && accountEmail(item.account_id)}
                    <span class="account-tag" style="--acc-hue:{accountHue(item.account_id)}" title={$t('mail.arrived_at', { email: accountEmail(item.account_id) })}>{accountEmail(item.account_id)}</span>
                  {/if}
                  <span class="mail-date">{fmtDate(item.date)}</span>
                </div>
                <div class="mail-subject">{item.subject || $t('mail.no_subject')}</div>
                <div class="mail-snippet">{item.ai_summary || item.snippet || ''}</div>
                {#if item.draft_comm_id && item.draft_status === 'draft'}
                  <div class="draft-actions">
                    <button class="draft-btn approve" on:click|stopPropagation={() => approveDraft(item.draft_comm_id)} disabled={sendingDraft}>
                      {sendingDraft ? $t('mail.draft.sending') : $t('mail.draft.send')}
                    </button>
                    <button class="draft-btn edit" on:click|stopPropagation={() => { editingDraftId = item.draft_comm_id; editDraftBody = item.draft_body; }}>
                      {$t('mail.draft.edit')}
                    </button>
                    <button class="draft-btn dismiss" on:click|stopPropagation={() => dismissDraft(item.gmail_id)}>
                      {$t('mail.draft.dismiss')}
                    </button>
                  </div>
                {/if}
              </div>
            </button>
            {#if editingDraftId === item.draft_comm_id}
              <div class="draft-editor">
                <textarea bind:value={editDraftBody} rows="5"></textarea>
                <div class="draft-editor-actions">
                  <button class="draft-btn approve" on:click={() => saveDraftEdit(item.draft_comm_id)}>{$t('action.save')}</button>
                  <button class="draft-btn dismiss" on:click={() => editingDraftId = null}>{$t('action.cancel')}</button>
                </div>
              </div>
            {/if}
          {/each}
        {/if}
      {:else if loading}
        <Skeleton variant="rows" rows={8} />
      {:else if !emails.length}
        {#if !syncExplainsEmpty}<div class="mail-empty">{$t('mail.empty.folder')}</div>{/if}
      {:else}
        {#each emails as em (em.gmail_id)}
          <div class="mail-entry">
            <button class="star" aria-label={$t('mail.tb.star_title')} aria-pressed={!!em.is_starred}
              class:starred={em.is_starred} on:click={() => toggleStar(em.gmail_id)}>
              {em.is_starred ? '★' : '☆'}
            </button>
          <button class="mail-row" class:selected={selectedId === em.gmail_id} class:unread={!em.is_read}
            on:click={event => selectEmail(em.gmail_id, event.currentTarget)}>
            <span class="mail-mark" style="--h: {hue(em.contact_name || em.from_name || em.from_email)}; --u: {em.urgency ? urgencyColor(em.urgency) : 'transparent'}" title={urgencyLabel(em.urgency)} aria-hidden="true">{initials(em.contact_name || em.from_name || em.from_email)}</span>
            <div class="mail-row-content">
              <div class="mail-row-top">
                <span class="mail-from">{em.contact_name || em.from_name || em.from_email || $t('mail.unknown_sender')}</span>
                {#if multiAccount && accountEmail(em.account_id)}
                  <span class="account-tag" style="--acc-hue:{accountHue(em.account_id)}" title={$t('mail.arrived_at', { email: accountEmail(em.account_id) })}>{accountEmail(em.account_id)}</span>
                {/if}
                <span class="mail-date">{fmtDate(em.date)}</span>
              </div>
              <div class="mail-subject">
                {em.subject || $t('mail.no_subject')}
                {#if em.message_count > 1}<span class="thread-badge">{em.message_count}</span>{/if}
                {#if em.attention_needed === 1}<span class="attention-badge">{$t('mail.badge.needs_reply')}</span>{/if}
              </div>
              <div class="mail-snippet">{em.ai_summary || em.snippet || ''}</div>
            </div>
            {#if em.has_attachments}<span class="attach-icon">📎</span>{/if}
          </button>
          </div>
        {/each}
      {/if}
    </div>
  </div>

  <!-- ── Detail Pane ──────────────────── -->
  <div class="mail-detail">
    {#if selectedId}
      <button class="mail-back" bind:this={backButton} on:click={closeDetail}>← {$t('action.back')}</button>
    {/if}
    {#if selectedId && detailError}
      <div class="detail-empty" role="alert">{$t('mail.err.load')}
        <button class="tb" on:click={() => selectedId && loadDetail(requestedId)}>{$t('action.retry')}</button>
      </div>
    {:else if selectedId && !selectedEmail}
      <div class="detail-empty" role="status">{$t('live.loading')}</div>
    {:else if !selectedEmail}
      <div class="detail-empty">{$t('mail.detail.empty')}</div>
    {:else}
      {@const email = selectedEmail}
      <!-- Toolbar -->
      <div class="detail-toolbar">
        <button class="tb" on:click={() => reply(email)} title={$t('mail.tb.reply_title')}>{$t('mail.tb.reply')}</button>
        <button class="tb" on:click={() => reply(email, true)} title={$t('mail.tb.reply_all_title')}>{$t('mail.tb.reply_all')}</button>
        <button class="tb" on:click={() => forward(email)} title={$t('mail.tb.forward_title')}>{$t('mail.tb.forward')}</button>
        <button class="tb" on:click={() => toggleStar(email.gmail_id)} title={$t('mail.tb.star_title')}>{email.is_starred ? '★' : '☆'}</button>
        <button class="tb" on:click={() => archive(email.gmail_id)} title={$t('mail.tb.archive_title')}>📥</button>
        <button class="tb" on:click={() => trash(email.gmail_id)} title={$t('mail.tb.trash_title')}>🗑</button>

        {#if folder === 'trash' || folder === 'archived'}
          <button class="tb" on:click={() => restore(email.gmail_id)}>{$t('mail.tb.restore')}</button>
        {/if}

        <div class="more-wrap">
          <button class="tb" aria-label={$t('ui.more')} aria-expanded={moreOpen} on:click={() => moreOpen = !moreOpen}>⋯</button>
          {#if moreOpen}
            <div class="more-menu" role="group" aria-label={$t('ui.more')}>
              <button on:click={() => { toggleRead(email.gmail_id); moreOpen = false; }}>{email.is_read ? $t('mail.more.mark_unread') : $t('mail.more.mark_read')}</button>
              <button on:click={() => { markImportant(email.gmail_id); moreOpen = false; }}>{$t('mail.more.important')}</button>
              <button on:click={() => { snooze(email.gmail_id, 1); moreOpen = false; }}>{$t('mail.more.snooze', { n: 1 })}</button>
              <button on:click={() => { snooze(email.gmail_id, 3); moreOpen = false; }}>{$t('mail.more.snooze', { n: 3 })}</button>
              <button on:click={() => { blockSender(email.from_email); moreOpen = false; }}>{$t('mail.more.block')}</button>
              <div class="menu-sep"></div>
              <button on:click={() => { addNote(email.gmail_id); moreOpen = false; }}>{$t('mail.more.add_note')}</button>
              <button on:click={() => { createTask(email.gmail_id); moreOpen = false; }}>{$t('mail.more.create_task')}</button>
              <button on:click={() => { createReminder(email.gmail_id); moreOpen = false; }}>{$t('mail.more.create_reminder')}</button>
              <button on:click={() => { forwardChannel(email.gmail_id); moreOpen = false; }}>{$t('mail.more.send_channels')}</button>
            </div>
          {/if}
        </div>
      </div>

      {#key email.gmail_id}
      <div class="detail-scroll">
      <div class="detail-header">
        <h2 class="detail-subject">{selectedEmail.subject || $t('mail.no_subject')}</h2>
        <div class="detail-from-row">
          <div class="avatar" style="--h: {hue(selectedEmail.from_name || selectedEmail.from_email)}">{initials(selectedEmail.from_name || selectedEmail.from_email)}</div>
          <div class="from-info">
            <div class="from-name">{selectedEmail.from_name || selectedEmail.from_email}</div>
            <div class="from-meta">{selectedEmail.from_email} · {fmtDate(selectedEmail.date)}</div>
            {#if accountEmail(selectedEmail.account_id)}
              <div class="from-meta">{$t('mail.detail.account')} <span class="account-tag" style="--acc-hue:{accountHue(selectedEmail.account_id)}">{accountEmail(selectedEmail.account_id)}</span></div>
            {/if}
          </div>
        </div>
        {#if selectedEmail.to_emails}<div class="detail-recipients">{$t('mail.detail.to', { list: selectedEmail.to_emails })}</div>{/if}
        {#if selectedEmail.cc_emails}<div class="detail-recipients">Cc: {selectedEmail.cc_emails}</div>{/if}

        {#if selectedEmail.email_labels?.length}
          <div class="detail-labels">
            {#each selectedEmail.email_labels as lb}
              <span class="email-label" style="background:{lb.color}22;color:{lb.color};border-color:{lb.color}44">{lb.name}</span>
            {/each}
          </div>
        {/if}
      </div>

      <!-- AI Summary -->
      {#if selectedEmail.ai_summary}
        <div class="ai-summary">
          {#if selectedEmail.urgency}
            <span class="urgency-tag" style="background:{urgencyColor(selectedEmail.urgency)}22;color:{urgencyColor(selectedEmail.urgency)};border-color:{urgencyColor(selectedEmail.urgency)}44">
              {urgencyLabel(selectedEmail.urgency)}
            </span>
          {/if}
          <span class="ai-text">{$t('mail.detail.ai', { text: selectedEmail.ai_summary })}</span>
        </div>
      {/if}

      <!-- Draft Reply Preview -->
      {#if email.draft_comm_id}
        {@const draftId = email.draft_comm_id}
        {#await api('/api/dashboard/comms/get?id=' + encodeURIComponent(draftId)) then draft}
          {#if draft && draft.status === 'draft'}
            <div class="draft-preview">
              <div class="draft-preview-header">{$t('mail.draft.preview_title')}</div>
              <div class="draft-preview-body">{draft.body || $t('mailbody.empty')}</div>
              <div class="draft-preview-actions">
                <button class="draft-btn approve" on:click={() => approveDraft(draftId)} disabled={sendingDraft}>
                  {sendingDraft ? $t('mail.draft.sending') : $t('mail.draft.approve_send')}
                </button>
                <button class="draft-btn edit" on:click={() => { editingDraftId = draftId; editDraftBody = draft.body || ''; }}>
                  {$t('mail.draft.edit_draft')}
                </button>
                <button class="draft-btn dismiss" on:click={() => dismissDraft(email.gmail_id)}>
                  {$t('mail.draft.dismiss')}
                </button>
              </div>
              {#if editingDraftId === draftId}
                <div class="draft-editor">
                  <textarea bind:value={editDraftBody} rows="6"></textarea>
                  <div class="draft-editor-actions">
                    <button class="draft-btn approve" on:click={() => saveDraftEdit(draftId)}>{$t('action.save')}</button>
                    <button class="draft-btn dismiss" on:click={() => editingDraftId = null}>{$t('action.cancel')}</button>
                  </div>
                </div>
              {/if}
            </div>
          {/if}
        {/await}
      {/if}

      <!-- Body -->
      <div class="detail-body">
        {#if selectedEmail.attachments?.length}
          <div class="attachments" aria-label={$t('mail.detail.attachments')}>
            {#each selectedEmail.attachments as att (att.id)}
              <button class="attachment" type="button" title={att.filename} on:click={() => openAttachment(att)}>
                {#if att.mime_type.startsWith('image/') && blobUrls[att.id]}
                  <img class="attachment-thumb" src={blobUrls[att.id]} alt="" />
                {:else}
                  <span class="attachment-icon" aria-hidden="true">{att.mime_type.startsWith('image/') ? '🖼️' : att.mime_type === 'application/pdf' ? '📄' : '📎'}</span>
                {/if}
                <span class="attachment-meta">
                  <span class="attachment-name">{att.filename}</span>
                  <span class="attachment-size">{fmtSize(att.size_bytes)}</span>
                </span>
              </button>
            {/each}
          </div>
          {#if attachmentError}<p class="attachment-error" role="alert">{$t('mail.err.attachment')}</p>{/if}
        {/if}
        <EmailBody html={bodyHtml} text={selectedEmail.body_text || selectedEmail.snippet || ''} />
      </div>

      <!-- Thread -->
      {#if selectedEmail.thread_id}
        <button class="thread-btn" on:click={loadThread}>
          {thread ? $t('mail.detail.thread_reload') : $t('mail.detail.thread_view')}
        </button>
      {/if}
      {#if thread && thread.messages.length > 1}
        <div class="thread-panel">
          <div class="thread-title">{$t('mail.detail.thread_title', { n: thread.messages.length })}</div>
          {#each thread.messages as tm}
            {#if tm.gmail_id !== selectedEmail.gmail_id}
              <button class="thread-msg" on:click={() => loadDetail(tm.gmail_id)}>
                <div class="thread-msg-from">{tm.from_name || tm.from_email} · {fmtDate(tm.date)}</div>
                <div class="thread-msg-snippet">{tm.snippet || ''}</div>
              </button>
            {/if}
          {/each}
        </div>
      {/if}

      <!-- Notes -->
      {#if notes.length}
        <div class="notes-panel">
          <div class="notes-title">{$t('mail.detail.notes')}</div>
          {#each notes as n}
            <div class="note-item">{n.value}</div>
          {/each}
        </div>
      {/if}

      <!-- Linked items -->
      {#if selectedEmail.linked_tasks?.length || selectedEmail.linked_contacts?.length}
        <div class="linked-panel">
          <div class="linked-title">{$t('mail.detail.linked')}</div>
          {#each selectedEmail.linked_tasks ?? [] as task}
            <button class="linked-item" on:click={() => goto('/tasks')}>☑ {task.title} [{task.status}]</button>
          {/each}
          {#each selectedEmail.linked_contacts ?? [] as c}
            <div class="linked-item">👤 {c.name}{c.email ? ` (${c.email})` : ''}</div>
          {/each}
        </div>
      {/if}
      </div>
      {/key}
    {/if}
  </div>
</div>
</div>

<style>
  /* ── Gmail reconnect banner (shown when the sync token is dead) ── */
  .gmail-reauth-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    background: rgba(240, 71, 112, 0.12);
    border: 1px solid var(--red, #f04770);
    color: var(--text-1);
    padding: 10px 16px;
    border-radius: 8px;
    margin: 0 0 10px;
    font-size: 13px;
  }
  .gmail-reauth-btn {
    background: var(--red, #f04770);
    color: #fff;
    padding: 6px 14px;
    border-radius: 6px;
    text-decoration: none;
    white-space: nowrap;
    font-weight: 600;
  }
  .gmail-reauth-btn:hover { filter: brightness(1.1); }

  /* ── Page: the Oficinas strip on top, three panels that share the rest ── */
  .mail-page { display: flex; flex-direction: column; gap: 10px; height: 100%; min-height: 0; padding: 14px 20px 16px; box-sizing: border-box; overflow: hidden; background: var(--bg); }
  .compose-btn { display: inline-flex; align-items: center; gap: 6px; }
  .mail-shell { flex: 1; min-height: 0; display: flex; gap: 10px; overflow: hidden; }
  .mail-sidebar, .mail-list, .mail-detail { border: 1px solid var(--border); border-radius: 12px; background: var(--surface-1); }

  /* ── Sidebar ── */
  .mail-sidebar {
    width: 196px;
    min-width: 196px;
    padding: 8px 6px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .folder-item {
    display: flex;
    align-items: center;
    padding: 6px 10px;
    cursor: pointer;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-2);
    font-size: 13px;
    border-radius: 9px;
    text-align: left;
    width: 100%;
    transition: background .15s, border-color .15s;
  }
  .folder-item:hover { background: color-mix(in srgb, var(--fc, var(--gold)) 8%, transparent); color: var(--text-1); }
  .folder-item.active { color: var(--text-1); font-weight: 700;
    background: linear-gradient(160deg, color-mix(in srgb, var(--fc) 18%, var(--surface-1)), var(--surface-1) 80%); border-color: color-mix(in srgb, var(--fc) 40%, var(--border)); }
  .folder-item:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
  .folder-icon { width: 8px; height: 8px; margin-right: 10px; border-radius: 50%; flex-shrink: 0; background: var(--fc, var(--text-3)); box-shadow: 0 0 8px var(--fc, transparent); }
  .folder-label { flex: 1; }
  .folder-count { font-size: 11px; font-weight: 800; font-variant-numeric: tabular-nums; color: color-mix(in srgb, var(--fc, var(--text-2)) 70%, white); }
  .folder-sep { border-top: 1px solid var(--border); margin: 6px 8px; }
  .labels-header { padding: 4px 14px; font-size: 11px; color: var(--text-3); text-transform: uppercase; letter-spacing: 0.5px; }
  .label-dot { width: 8px; height: 8px; border-radius: 50%; margin-right: 10px; flex-shrink: 0; }

  /* ── Email List ── */
  .mail-list {
    flex: 1;
    min-width: 260px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .mail-search {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .mail-q { flex: 1 1 160px; min-width: 140px; display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px; box-sizing: border-box;
    border: 1px solid var(--border-h, var(--border)); border-radius: 10px; background: var(--bg); }
  .mail-q:focus-within { border-color: var(--gold); }
  .mail-q span { font-size: 18px; color: var(--text-2); }
  .mail-q input { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--text-1); font: inherit; font-size: 13px; padding: 0; }
  .mail-q input:focus { outline: none; }
  .folder-dot { display: inline-block; width: 7px; height: 7px; margin-right: 7px; border-radius: 50%; background: var(--fc); box-shadow: 0 0 8px var(--fc); vertical-align: middle; }
  .folder-n { margin-left: 4px; padding: 0 7px; border-radius: 999px; font-size: 11px; color: color-mix(in srgb, var(--fc, #22D3EE) 75%, white); background: color-mix(in srgb, var(--fc, #22D3EE) 16%, transparent); }
  .mail-list-header {
    padding: 6px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid var(--border);
    font-size: 12px;
    color: var(--text-2);
  }
  .folder-title { font-weight: 600; }
  .folder-scope { font-weight: 400; color: var(--text-3); margin-left: 6px; }
  .account-tag {
    flex-shrink: 1; min-width: 0; max-width: 45%; margin-left: auto;
    font-size: 10px; padding: 0 6px; border-radius: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    color: hsl(var(--acc-hue) 70% 68%); background: hsl(var(--acc-hue) 60% 50% / .12); border: 1px solid hsl(var(--acc-hue) 60% 50% / .3);
  }
  .category-tabs { display: flex; border-bottom: 1px solid var(--border); overflow-x: auto; scrollbar-width: none; }
  .category-tab {
    flex: 1 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 7px 7px 5px;
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    color: var(--text-2);
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .category-tab:hover { background: var(--surface-hover, var(--surface)); color: var(--text); }
  .category-tab.active { color: var(--text); border-bottom-color: var(--primary); font-weight: 600; }
  .category-icon { font-size: 12px; flex-shrink: 0; }
  .category-unread {
    font-size: 10px;
    font-weight: 600;
    padding: 0 5px;
    border-radius: 8px;
    background: var(--primary);
    color: #fff;
    flex-shrink: 0;
  }
  .pagination { display: flex; gap: 4px; align-items: center; }
  .pagination button { background: none; border: none; color: var(--text-2); cursor: pointer; font-size: 13px; padding: 2px 4px; }
  .pagination button:hover { color: var(--text); }
  .mail-rows { flex: 1; overflow-y: auto; }
  .mail-empty { padding: 40px; text-align: center; color: var(--text-3); font-size: 14px; }
  .mail-row {
    display: flex;
    align-items: flex-start;
    padding: 8px 10px;
    cursor: pointer;
    border-bottom: 1px solid var(--border);
    background: transparent;
    border-left: 3px solid transparent;
    text-align: left;
    width: 100%;
    border-right: none;
    border-top: none;
    color: var(--text);
  }
  .mail-row:hover { background: color-mix(in srgb, #22D3EE 5%, var(--surface-2)); }
  .mail-row.selected { background: linear-gradient(90deg, color-mix(in srgb, var(--gold) 12%, var(--surface-1)), var(--surface-1)); border-left-color: var(--gold); }
  .mail-row.unread { border-left-color: #22D3EE; }
  .mail-row.unread.selected { border-left-color: var(--gold); }
  .mail-mark { position: relative; flex: none; display: grid; place-items: center; width: 30px; height: 30px; margin-right: 9px; border-radius: 9px; font: 800 10.5px var(--font-display);
    color: hsl(var(--h) 80% 78%); background: hsl(var(--h) 45% 22% / .75); box-shadow: inset 0 0 0 1px hsl(var(--h) 60% 50% / .35); }
  /* urgency rides on the mark as a glowing corner dot */
  .mail-mark::after { content: ''; position: absolute; top: -2px; right: -2px; width: 8px; height: 8px; border-radius: 50%; background: var(--u); box-shadow: 0 0 6px var(--u); }
  .star { cursor: pointer; margin-right: 6px; margin-top: 2px; color: var(--text-3); font-size: 14px; flex-shrink: 0; background: none; border: none; padding: 0; }
  .star.starred { color: var(--gold, #e8b931); }
  .mail-row-content { flex: 1; min-width: 0; }
  .mail-row-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1px; }
  .mail-from { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mail-row.unread .mail-from { font-weight: 700; }
  .mail-date { font-size: 11px; color: var(--text-3); white-space: nowrap; margin-left: 8px; }
  .mail-subject { font-size: 12px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-bottom: 1px; }
  .mail-row.unread .mail-subject { color: var(--text); font-weight: 600; }
  .thread-badge { font-size: 10px; color: var(--text-3); margin-left: 6px; background: var(--surface); border-radius: 8px; padding: 1px 5px; }
  .mail-snippet { font-size: 11px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .attach-icon { margin-left: 6px; font-size: 12px; color: var(--text-3); margin-top: 2px; }

  /* ── Detail Pane ── */
  .mail-detail {
    width: min(40%, 620px);
    background: var(--surface-1);
    min-width: 300px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .detail-empty { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--text-3); font-size: 14px; }
  .detail-toolbar {
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
    flex-shrink: 0;
  }
  .tb {
    background: none;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 7px;
    color: var(--text-2);
    cursor: pointer;
    font-size: 11px;
  }
  .tb:hover { background: var(--surface); color: var(--text); }
  .more-wrap { position: relative; }
  .more-menu {
    position: absolute;
    top: 100%;
    right: 0;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 4px 0;
    z-index: 100;
    min-width: 160px;
    box-shadow: 0 4px 16px rgba(0,0,0,.3);
  }
  .more-menu button {
    display: block;
    width: 100%;
    padding: 6px 14px;
    font-size: 12px;
    cursor: pointer;
    color: var(--text-2);
    background: none;
    border: none;
    text-align: left;
  }
  .more-menu button:hover { background: var(--surface); }
  .menu-sep { border-top: 1px solid var(--border); margin: 3px 0; }

  .detail-header { padding: 14px 16px; border-bottom: 1px solid var(--border); flex-shrink: 0; }
  .detail-subject { font-size: 16px; font-weight: 700; color: var(--text); margin: 0 0 10px; }
  .detail-from-row { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
  .avatar {
    width: 36px; height: 36px; border-radius: 10px;
    color: hsl(var(--h, 200) 80% 78%); background: hsl(var(--h, 200) 45% 22% / .8);
    box-shadow: 0 0 16px -5px hsl(var(--h, 200) 70% 55%), inset 0 0 0 1px hsl(var(--h, 200) 60% 50% / .4);
    display: flex; align-items: center; justify-content: center;
    font: 800 12.5px var(--font-display); flex-shrink: 0;
  }
  .from-info { flex: 1; }
  .from-name { font-size: 13px; font-weight: 600; color: var(--text); }
  .from-meta { font-size: 11px; color: var(--text-3); }
  .detail-recipients { font-size: 11px; color: var(--text-3); margin-bottom: 2px; }
  .detail-labels { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 8px; }
  .email-label { font-size: 10px; padding: 2px 8px; border-radius: 10px; border: 1px solid; }

  .detail-body {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    font-size: 13px;
    line-height: 1.6;
    color: var(--text);
  }

  .attachments { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .attachment {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 240px;
    padding: 6px 10px 6px 6px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .attachment-error { margin: 0 0 12px; font-size: 13px; color: var(--red, #f87171); }
  .attachment:hover { border-color: var(--border-h, var(--border)); background: var(--surface-hover, var(--surface)); }
  .attachment-thumb { width: 40px; height: 40px; object-fit: cover; border-radius: 4px; flex: none; background: #fff; }
  .attachment-icon { width: 40px; height: 40px; display: grid; place-items: center; font-size: 20px; flex: none; }
  .attachment-meta { display: flex; flex-direction: column; min-width: 0; }
  .attachment-name { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .attachment-size { font-size: 11px; color: var(--text-3); }

  .thread-btn {
    margin: 0 16px 8px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px;
    color: var(--text-2);
    cursor: pointer;
    font-size: 12px;
    text-align: center;
    flex-shrink: 0;
  }
  .thread-btn:hover { background: var(--surface-hover, var(--surface)); }
  .thread-panel { border-top: 1px solid var(--border); padding: 10px 16px; flex-shrink: 0; overflow-y: auto; max-height: 200px; }
  .thread-title { font-size: 12px; font-weight: 600; color: var(--text-2); margin-bottom: 6px; }
  .thread-msg { display: block; width: 100%; padding: 6px 8px; background: var(--surface); border-radius: 6px; margin-bottom: 4px; cursor: pointer; border: none; text-align: left; color: var(--text); }
  .thread-msg:hover { filter: brightness(1.1); }
  .thread-msg-from { font-size: 12px; font-weight: 600; }
  .thread-msg-snippet { font-size: 11px; color: var(--text-3); margin-top: 2px; max-height: 32px; overflow: hidden; }

  .notes-panel, .linked-panel { border-top: 1px solid var(--border); padding: 10px 16px; flex-shrink: 0; }
  .notes-title, .linked-title { font-size: 12px; font-weight: 600; color: var(--text-2); margin-bottom: 6px; }
  .note-item { padding: 5px 8px; background: rgba(228,183,76,.07); border-left: 3px solid var(--gold, #e8b931); border-radius: 4px; margin-bottom: 4px; font-size: 12px; color: var(--text); }
  .linked-item { display: block; font-size: 12px; color: var(--text); padding: 3px 0; background: none; border: none; cursor: pointer; text-align: left; }

  /* ── Urgency & Triage ── */
  .attention-badge { font-size: 9px; color: #f97316; margin-left: 6px; background: rgba(249,115,22,.1); border-radius: 8px; padding: 1px 6px; font-weight: 600; }
  .urgency-tag { font-size: 10px; padding: 2px 8px; border-radius: 10px; border: 1px solid; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; }

  .ai-summary { padding: 8px 16px; background: rgba(59,130,246,.06); border-bottom: 1px solid var(--border); display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .ai-text { font-size: 12px; color: var(--text-2); font-style: italic; }

  /* ── Draft Preview ── */
  .draft-preview { margin: 0 16px 8px; border: 1px solid rgba(34,197,94,.3); border-radius: 8px; overflow: hidden; flex-shrink: 0; }
  .draft-preview-header { padding: 6px 12px; background: rgba(34,197,94,.08); font-size: 11px; font-weight: 600; color: #22c55e; border-bottom: 1px solid rgba(34,197,94,.2); }
  .draft-preview-body { padding: 10px 12px; font-size: 12px; line-height: 1.5; color: var(--text); white-space: pre-wrap; max-height: 150px; overflow-y: auto; }
  .draft-preview-actions { padding: 6px 12px; display: flex; gap: 6px; border-top: 1px solid rgba(34,197,94,.15); }

  .draft-actions { display: flex; gap: 4px; margin-top: 4px; }
  .draft-btn { font-size: 11px; border: 1px solid var(--border); border-radius: 6px; padding: 3px 8px; cursor: pointer; background: none; color: var(--text-2); }
  .draft-btn:hover { background: var(--surface); }
  .draft-btn.approve { color: #22c55e; border-color: #22c55e44; }
  .draft-btn.approve:hover { background: rgba(34,197,94,.1); }
  .draft-btn.edit { color: #3b82f6; border-color: #3b82f644; }
  .draft-btn.edit:hover { background: rgba(59,130,246,.1); }
  .draft-btn.dismiss { color: #ef4444; border-color: #ef444444; }
  .draft-btn.dismiss:hover { background: rgba(239,68,68,.1); }
  .draft-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .draft-editor { padding: 8px 12px; border-top: 1px solid var(--border); }
  .draft-editor textarea { width: 100%; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 8px; color: var(--text); font-size: 12px; resize: vertical; font-family: inherit; }
  .draft-editor textarea:focus { border-color: var(--primary); outline: none; }
  .draft-editor-actions { display: flex; gap: 6px; margin-top: 6px; }

  /* ── Responsive ── */
  @media (max-width: 900px) {
    .mail-sidebar { width: 160px; min-width: 160px; }
    .mail-shell:not(.reading) .mail-detail, .reading .mail-list, .reading .mail-sidebar { display:none; }
    .reading .mail-detail { min-width:0; width:100%; flex:1; min-height:0; }
    .reading .mail-back { display:block; flex:none; text-align:left; min-height:36px; background:var(--surface-2); color:var(--text-1); border:0; padding:6px 12px; cursor:pointer; }
    .mail-page { padding:8px; gap:6px; }
    .mail-page:has(.reading) > :global(.ol-strip) { display:none; }
  }
  @media (max-width:550px) {
    .mail-shell { flex-direction:column; }
    .mail-shell .mail-sidebar { width:100%; flex:0 0 26%; min-height:0; }
    .mail-shell .mail-list { min-width:0; min-height:0; }
  }
  .mail-back { display:none; }
  .mail-entry { display:flex; align-items:center; }
  .mail-entry .star { margin:0; width:32px; min-height:44px; }
  .mail-entry .mail-row { min-width:0; flex:1; padding-left:6px; }
  .detail-scroll { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; overflow-wrap:anywhere; }
  .detail-scroll .detail-body { overflow:visible; }
  .more-menu { max-height:40dvh; overflow:auto; }
  .detail-toolbar { position:relative; }
  .detail-toolbar .more-wrap { position:static; }
  .mail-detail .more-menu { right:6px; }
  @media (max-height:540px) {
    .detail-toolbar { gap:1px; padding:2px; }
    .detail-toolbar .tb { padding:4px; }
  }
</style>
