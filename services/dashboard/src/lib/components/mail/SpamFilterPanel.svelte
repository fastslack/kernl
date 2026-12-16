<script lang="ts">
  import { onMount } from 'svelte';
  import { readApiError } from '$lib/api.js';
  import { t } from '$lib/i18n/index.js';

  /** Per-account spam filter: what triage does with the mail it calls spam. */
  export let accountId: string;

  type Mode = 'off' | 'dry_run' | 'move';
  type Action = 'moved' | 'would_move' | 'move_failed' | 'restored' | 'dismissed';
  interface Settings { mode: Mode; min_confidence: number; folder: string }
  interface Entry {
    id: string; subject: string; from: string; date: string;
    spam: { action: Action; confidence: number; reason: string; at: string; folder?: string; error?: string };
  }

  const ACTIONS: Action[] = ['moved', 'would_move', 'move_failed', 'restored', 'dismissed'];
  $: actionLabel = (action: Action) => (ACTIONS.includes(action) ? $t(`mailacc.spam.action.${action}`) : action);

  /** "3m ago" / "in 2h" in the active language. */
  $: relTime = (iso?: string): string => {
    if (!iso) return '—';
    const at = new Date(iso).getTime();
    if (isNaN(at)) return iso;
    const d = Date.now() - at;
    if (d < 0) {
      const f = -d;
      if (f < 60_000) return $t('mailacc.rel.in_s', { n: Math.round(f / 1000) });
      if (f < 3_600_000) return $t('mailacc.rel.in_m', { n: Math.round(f / 60_000) });
      return $t('mailacc.rel.in_h', { n: Math.round(f / 3_600_000) });
    }
    if (d < 60_000) return $t('mailacc.rel.s_ago', { n: Math.round(d / 1000) });
    if (d < 3_600_000) return $t('mailacc.rel.m_ago', { n: Math.round(d / 60_000) });
    if (d < 86_400_000) return $t('mailacc.rel.h_ago', { n: Math.round(d / 3_600_000) });
    return $t('mailacc.rel.d_ago', { n: Math.round(d / 86_400_000) });
  };

  let settings: Settings = { mode: 'off', min_confidence: 0.85, folder: '' };
  let entries: Entry[] = [];
  let loading = true;
  let saving = false;
  let busyId = '';
  let error = '';

  async function load() {
    loading = true;
    error = '';
    try {
      const q = encodeURIComponent(accountId);
      const [s, l] = await Promise.all([
        fetch(`/api/email-accounts/spam-settings?account_id=${q}`),
        fetch(`/api/emails/spam-log?account_id=${q}&limit=20`),
      ]);
      if (s.ok) settings = await s.json();
      else error = (await readApiError(s)) || $t('mailacc.spam.err.read');
      if (l.ok) entries = await l.json();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  async function save() {
    saving = true;
    error = '';
    try {
      const r = await fetch('/api/email-accounts/spam-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_id: accountId, ...settings }),
      });
      if (r.ok) settings = await r.json();
      else error = (await readApiError(r)) || $t('mailacc.spam.err.save');
    } finally {
      saving = false;
    }
  }

  async function act(e: Entry, what: 'restore' | 'move') {
    busyId = e.id;
    error = '';
    try {
      const r = await fetch(`/api/emails/spam/${what}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: e.id }),
      });
      if (!r.ok) error = (await readApiError(r)) || (what === 'restore' ? $t('mailacc.spam.err.restore') : $t('mailacc.spam.err.move'));
      else {
        const rec = await r.json();
        entries = entries.map((x) => (x.id === e.id ? { ...x, spam: { ...x.spam, ...rec } } : x));
      }
    } finally {
      busyId = '';
    }
  }

  onMount(load);
</script>

<section class="spam" aria-label={$t('mailacc.spam.title')}>
  <header>
    <h4>{$t('mailacc.spam.title')}</h4>
    <p>{$t('mailacc.spam.lede')}</p>
  </header>

  {#if loading}
    <p class="muted">{$t('mailacc.spam.loading')}</p>
  {:else}
    <div class="controls">
      <label>
        <span>{$t('mailacc.spam.mode')}</span>
        <select bind:value={settings.mode} on:change={save} disabled={saving}>
          <option value="off">{$t('mailacc.spam.mode.off')}</option>
          <option value="dry_run">{$t('mailacc.spam.mode.dry_run')}</option>
          <option value="move">{$t('mailacc.spam.mode.move')}</option>
        </select>
      </label>
      <label>
        <span>{$t('mailacc.spam.confidence')}</span>
        <select bind:value={settings.min_confidence} on:change={save} disabled={saving || settings.mode === 'off'}>
          <option value={0.95}>{$t('mailacc.spam.sure', { n: 95 })}</option>
          <option value={0.9}>{$t('mailacc.spam.sure', { n: 90 })}</option>
          <option value={0.85}>{$t('mailacc.spam.sure', { n: 85 })}</option>
          <option value={0.75}>{$t('mailacc.spam.sure', { n: 75 })}</option>
        </select>
      </label>
      <label class="grow">
        <span>{$t('mailacc.spam.folder')}</span>
        <input type="text" bind:value={settings.folder} on:change={save} disabled={saving || settings.mode === 'off'}
               placeholder={$t('mailacc.spam.folder_ph')} />
      </label>
    </div>
    {#if settings.mode === 'move'}
      <p class="note">{$t('mailacc.spam.move_note')}</p>
    {/if}

    {#if error}<p class="err">{error}</p>{/if}

    {#if entries.length}
      <ul class="log">
        {#each entries as e (e.id)}
          <li class="a-{e.spam.action}">
            <span class="badge">{actionLabel(e.spam.action)}</span>
            <span class="what">
              <b>{e.subject || $t('mailacc.spam.no_subject')}</b>
              <small>{e.from} · {Math.round((e.spam.confidence ?? 0) * 100)}%{e.spam.reason ? ` · ${e.spam.reason}` : ''}{e.spam.error ? ` · ${e.spam.error}` : ''}</small>
            </span>
            <span class="when">{e.spam.at ? relTime(e.spam.at) : ''}</span>
            <span class="btns">
              {#if e.spam.action === 'would_move' || e.spam.action === 'move_failed'}
                <button class="tertiary" disabled={busyId === e.id} on:click|stopPropagation={() => act(e, 'move')}>{$t('mailacc.spam.btn.move')}</button>
              {/if}
              {#if e.spam.action === 'moved' || e.spam.action === 'would_move' || e.spam.action === 'move_failed'}
                <button class="tertiary" disabled={busyId === e.id} on:click|stopPropagation={() => act(e, 'restore')}>{$t('mailacc.spam.btn.not_spam')}</button>
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    {:else if settings.mode !== 'off'}
      <p class="muted">{$t('mailacc.spam.none')}</p>
    {/if}
  {/if}
</section>

<style>
  .spam { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border); }
  header h4 { margin: 0; font-size: 13px; color: var(--text-1); }
  header p { margin: 2px 0 10px; font-size: 12px; color: var(--text-3); }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
  .controls label { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--text-2); }
  .controls label.grow { flex: 1 1 180px; }
  .controls select, .controls input {
    background: var(--bg); border: 1px solid var(--border); border-radius: 6px;
    padding: 5px 8px; color: var(--text-1); font-size: 12.5px; font-family: inherit;
  }
  .controls select:focus, .controls input:focus { border-color: var(--gold); outline: none; }
  .controls select:disabled, .controls input:disabled { opacity: .55; }
  .note { margin: 8px 0 0; font-size: 11.5px; color: var(--text-3); }
  .muted { font-size: 12px; color: var(--text-3); margin: 10px 0 0; }
  .err { font-size: 12px; color: #f87171; margin: 8px 0 0; }
  .log { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .log li {
    display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 10px; align-items: center;
    padding: 6px 8px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg);
  }
  .badge { font-size: 10.5px; font-weight: 600; padding: 2px 7px; border-radius: 999px; white-space: nowrap; background: var(--surface-1); color: var(--text-2); border: 1px solid var(--border); }
  .a-moved .badge { color: #f59e0b; border-color: rgba(245,158,11,.45); }
  .a-would_move .badge { color: #60a5fa; border-color: rgba(96,165,250,.45); }
  .a-move_failed .badge { color: #f87171; border-color: rgba(239,68,68,.45); }
  .a-restored .badge, .a-dismissed .badge { color: #4ade80; border-color: rgba(74,222,128,.4); }
  .what { display: flex; flex-direction: column; min-width: 0; }
  .what b { font-size: 12.5px; color: var(--text-1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .what small { font-size: 11px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .when { font-size: 11px; color: var(--text-3); white-space: nowrap; }
  .btns { display: flex; gap: 6px; }
  button.tertiary { background: none; color: var(--text-2); border: 1px solid var(--border); border-radius: 6px; padding: 4px 9px; cursor: pointer; font-size: 11.5px; white-space: nowrap; }
  button.tertiary:hover:not(:disabled) { background: var(--surface-1); color: var(--text-1); }
  button.tertiary:disabled { opacity: .5; cursor: default; }
  @media (max-width: 640px) {
    .log li { grid-template-columns: minmax(0, 1fr); }
  }
</style>
