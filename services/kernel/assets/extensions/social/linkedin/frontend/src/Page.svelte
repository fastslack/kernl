<script lang="ts">
  // /linkedin — connect a LinkedIn account and keep an eye on its token.
  //
  // Connecting goes through LinkedIn's consent page with the operator's own
  // LinkedIn app. A member token lasts 60 days and LinkedIn renews it only for
  // approved partner apps, so the expiry leads the page and Reconnect is one
  // click: a dead token silently stops every post, Promo Studio's included.
  import { onMount, onDestroy } from 'svelte';
  import ViewHeader from '$shared/components/ViewHeader.svelte';
  import Panel from '$shared/components/Panel.svelte';
  import Empty from '$shared/components/Empty.svelte';
  import type { ExtPageContext } from '$shared/types';
  import { confirm } from '$shared/feedback';
  import { createI18n, bcp47 } from '$shared/i18n';
  import { dicts } from './i18n/index.js';

  export let ctx: ExtPageContext;

  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  const uiLocale = i18n.locale;
  onDestroy(i18n.destroy);

  // Display label for an API code (post kind, status); an unknown code is shown as is.
  $: codeLabel = (prefix: string, code: string): string => {
    const key = `${prefix}.${code}`;
    const label = $t(key);
    return label === key ? code : label;
  };

  interface Account { id: string; display_name: string; urn: string; status: string; role: string; token_expires_at: string | null; days_left: number | null; has_client: boolean }
  interface Post { id: string; kind: string; text: string; status: string; error: string; post_urn: string; published_at: string | null; created_at: string; from_promo: boolean }

  let accounts: Account[] = [];
  let posts: Post[] = [];
  let loaded = false, busy = false, toast = '';
  let showForm = false;
  let showToken = false;
  let form = { access_token: '', expires_in_days: 60, client_id: '', client_secret: '' };
  interface App { client_id: string; client_secret: string; redirect_uri: string }
  let app: App | null = null;
  let editApp = false;
  let appForm = { client_id: '', client_secret: '', redirect_uri: '' };
  let pasted = '';
  let copied = false;

  const flash = (m: string) => { toast = m; setTimeout(() => (toast = ''), 5000); };

  async function refresh() {
    try {
      const b = await ctx.rpc('linkedin.board', {});
      accounts = b?.accounts ?? [];
      posts = b?.posts ?? [];
    } catch (e: any) { flash(e?.message ?? $t('error.load')); }
    loaded = true;
  }
  async function loadApp() {
    try {
      const r = await ctx.rpc('linkedin.app', {});
      app = r?.app ?? null;
      const def = `${window.location.origin}${r?.callback_path ?? '/auth/linkedin/callback'}`;
      appForm = { client_id: app?.client_id ?? '', client_secret: app?.client_secret ?? '', redirect_uri: app?.redirect_uri || def };
    } catch { app = null; }
  }

  onMount(() => {
    // Back from LinkedIn's consent page.
    const u = new URL(window.location.href);
    const r = u.searchParams.get('linkedin_auth');
    if (r) {
      const err = u.searchParams.get('linkedin_error');
      u.searchParams.delete('linkedin_auth'); u.searchParams.delete('linkedin_error');
      history.replaceState(history.state, '', u.toString());
      flash(r === 'ok' ? $t('toast.connected') : (err || $t('toast.notconnected')));
    }
    void refresh();
    void loadApp();
  });

  async function saveApp() {
    busy = true;
    try {
      const r = await ctx.rpc('linkedin.saveApp', { ...appForm });
      app = r?.app ?? null;
      appForm.client_secret = app?.client_secret ?? '';
      editApp = false;
      flash($t('toast.appsaved'));
    } catch (e: any) { flash(e?.message ?? $t('error.saveapp')); }
    busy = false;
  }

  async function oauth() {
    busy = true;
    try {
      const r = await ctx.rpc('linkedin.authUrl', {});
      if (r?.url) { window.location.href = r.url; return; }
      flash($t('toast.nourl'));
    } catch (e: any) { flash(e?.message ?? $t('error.start')); }
    busy = false;
  }

  async function exchange() {
    busy = true;
    try {
      const a = await ctx.rpc('linkedin.exchange', { reply: pasted });
      flash(a.display_name ? $t('toast.connected.named', { name: a.display_name }) : $t('toast.connected.account'));
      pasted = '';
      showForm = false;
      await refresh();
    } catch (e: any) { flash(e?.message ?? $t('error.connect')); }
    busy = false;
  }

  async function copyRedirect() {
    try { await navigator.clipboard.writeText(appForm.redirect_uri); copied = true; setTimeout(() => (copied = false), 1500); } catch { /* the field is selectable */ }
  }

  async function connect() {
    busy = true;
    try {
      const a = await ctx.rpc('linkedin.connect', { ...form });
      flash(a.display_name ? $t('toast.connected.named', { name: a.display_name }) : $t('toast.connected.account'));
      form = { access_token: '', expires_in_days: 60, client_id: '', client_secret: '' };
      showForm = false;
      await refresh();
    } catch (e: any) { flash(e?.message ?? $t('error.connect')); }
    busy = false;
  }

  async function disconnect(a: Account) {
    if (!(await confirm({ title: a.display_name ? $t('confirm.disconnect.title.named', { name: a.display_name }) : $t('confirm.disconnect.title.account'), body: $t('confirm.disconnect.body'), confirmLabel: $t('confirm.disconnect.ok'), danger: true }))) return;
    busy = true;
    try { await ctx.rpc('linkedin.disconnect', { id: a.id }); await refresh(); }
    catch (e: any) { flash(e?.message ?? $t('error.disconnect')); }
    busy = false;
  }

  const tone = (d: number | null) => (d === null ? 'unknown' : d < 0 ? 'dead' : d < 7 ? 'soon' : 'ok');
  $: expiryText = (d: number | null) =>
    d === null ? $t('expiry.unknown')
      : d < 0 ? $t('expiry.expired')
      : d === 0 ? $t('expiry.today')
      : $t(d === 1 ? 'expiry.days.one' : 'expiry.days.other', { n: d });
  const link = (urn: string) => (urn ? `https://www.linkedin.com/feed/update/${urn}/` : '');
  $: when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(bcp47($uiLocale)) : '');

  $: needsForm = showForm || (loaded && accounts.length === 0);
</script>

<ViewHeader title="LinkedIn" sub={$t('header.sub')} />

{#each accounts as a (a.id)}
  {#if tone(a.days_left) !== 'ok'}
    <Panel cls="anim">
      <p class="li-warn t-{tone(a.days_left)}">
        <strong>{a.display_name || 'LinkedIn'}</strong>: {expiryText(a.days_left)}.
        {@html $t('warn.reconnect')}
      </p>
    </Panel>
  {/if}
{/each}

{#if needsForm}
  <Panel title={$t('connect.title')} dotColor="var(--teal)" cls="anim">
    {#if !app || editApp}
      <ol class="li-steps">
        <li>{@html $t('connect.step1')}</li>
        <li>{@html $t('connect.step2')}</li>
        <li>{@html $t('connect.step3')}</li>
      </ol>
      <div class="li-grid">
        <label class="li-lbl" for="li-redirect">{$t('connect.redirect')}</label>
        <div class="li-row">
          <input id="li-redirect" class="li-inp mono" autocomplete="off" bind:value={appForm.redirect_uri} />
          <button class="li-btn tiny" type="button" on:click={copyRedirect}>{copied ? $t('connect.copied') : $t('connect.copy')}</button>
        </div>
        <label class="li-lbl" for="li-cid">{$t('connect.clientid')}</label>
        <input id="li-cid" class="li-inp mono" autocomplete="off" bind:value={appForm.client_id} placeholder={$t('connect.clientid.placeholder')} />
        <label class="li-lbl" for="li-sec">{$t('connect.secret')}</label>
        <input id="li-sec" class="li-inp mono" type="password" autocomplete="off" bind:value={appForm.client_secret} placeholder={$t('connect.secret.placeholder')} />
      </div>
      <p class="li-hint">{$t('connect.https')}</p>
      <div class="li-form">
        <span class="li-spacer"></span>
        {#if app}<button class="li-btn" on:click={() => (editApp = false)}>{$t('action.cancel')}</button>{/if}
        <button class="li-btn primary" disabled={busy || !appForm.client_id.trim() || !appForm.redirect_uri.trim()} on:click={saveApp}>{busy ? $t('connect.saving') : $t('connect.saveapp')}</button>
      </div>
    {:else}
      <p class="li-hint first">
        {@html $t('connect.consent')}
      </p>
      <div class="li-form">
        <button class="li-btn tiny" on:click={() => (editApp = true)}>{$t('connect.app', { id: app.client_id })}</button>
        <span class="li-spacer"></span>
        {#if accounts.length}<button class="li-btn" on:click={() => (showForm = false)}>{$t('action.cancel')}</button>{/if}
        <button class="li-btn primary" disabled={busy} on:click={oauth}>{busy ? $t('connect.opening') : $t('connect.oauth')}</button>
      </div>
      <details class="li-more">
        <summary>{$t('connect.noreturn')}</summary>
        <p class="li-hint">{@html $t('connect.paste')}</p>
        <div class="li-form">
          <input class="li-inp mono grow" autocomplete="off" bind:value={pasted} placeholder="https://…/auth/linkedin/callback?code=…&state=…" />
          <button class="li-btn" disabled={busy || !pasted.trim()} on:click={exchange}>{$t('connect.connect')}</button>
        </div>
      </details>
    {/if}
    <details class="li-more" bind:open={showToken}>
      <summary>{$t('connect.token.summary')}</summary>
      <p class="li-hint">{@html $t('connect.token.hint')}</p>
      <div class="li-grid">
        <label class="li-lbl" for="li-token">{$t('connect.token.label')}</label>
        <input id="li-token" class="li-inp mono" type="password" autocomplete="off" bind:value={form.access_token} placeholder={$t('connect.token.placeholder')} />
        <label class="li-lbl" for="li-days">{$t('connect.token.days')}</label>
        <input id="li-days" class="li-inp" type="number" min="1" max="365" bind:value={form.expires_in_days} />
      </div>
      <div class="li-form">
        <span class="li-spacer"></span>
        <button class="li-btn" disabled={busy || !form.access_token.trim()} on:click={connect}>{busy ? $t('connect.checking') : $t('connect.token.submit')}</button>
      </div>
    </details>
  </Panel>
{/if}

<div class="li-actions">
  {#if accounts.length && !showForm}<button class="li-btn" on:click={() => (showForm = true)}>{$t('action.reconnect')}</button>{/if}
  <span class="li-spacer"></span>
  {#if toast}<span class="li-toast">{toast}</span>{/if}
</div>

{#if accounts.length}
  <Panel title={$t('accounts.title')} dotColor="var(--teal)">
    {#each accounts as a (a.id)}
      <div class="li-acct">
        <div>
          <strong>{a.display_name || a.urn}</strong>
          <span class="li-state t-{tone(a.days_left)}">{expiryText(a.days_left)}</span>
        </div>
        <button class="li-btn tiny" disabled={busy} on:click={() => disconnect(a)}>{$t('action.disconnect')}</button>
      </div>
    {/each}
  </Panel>
{/if}

<Panel title={$t('posts.title')} dotColor="var(--purple, #a78bfa)">
  {#if !posts.length}
    <Empty message={accounts.length ? $t('posts.empty') : $t('posts.empty.noaccount')} />
  {:else}
    {#each posts as p (p.id)}
      <div class="li-post">
        <div class="li-meta">
          <span class="li-kind">{codeLabel('kind', p.kind)}</span>
          <span class="li-status s-{p.status}">{codeLabel('status', p.status)}</span>
          {#if p.from_promo}<span class="li-kind">{$t('posts.promo')}</span>{/if}
          <span class="li-when">{when(p.published_at || p.created_at)}</span>
          {#if p.post_urn}<a class="li-link" href={link(p.post_urn)} target="_blank" rel="noopener">{$t('posts.open')}</a>{/if}
        </div>
        <div class="li-text">{p.text}</div>
        {#if p.error}<div class="li-err">{p.error}</div>{/if}
      </div>
    {/each}
  {/if}
</Panel>

<style>
  .li-actions { display: flex; align-items: center; gap: 8px; margin: 8px 0 12px; flex-wrap: wrap; }
  .li-spacer { flex: 1; }
  .li-toast { font-size: 12px; padding: 3px 8px; border-radius: 6px; background: var(--panel-2, #1b2030); }
  .li-btn {
    background: var(--panel-2, #1b2030); color: inherit; border: 1px solid var(--border, #2a3145);
    border-radius: 7px; padding: 6px 11px; font-size: 13px; cursor: pointer;
  }
  .li-btn:hover { border-color: var(--teal, #2dd4bf); }
  .li-btn.primary { background: var(--teal, #2dd4bf); color: #04121a; border-color: transparent; font-weight: 600; }
  .li-btn.tiny { padding: 3px 9px; font-size: 12px; }
  .li-btn:disabled { opacity: 0.5; cursor: default; }
  .li-steps { margin: 0 0 6px; padding-left: 18px; font-size: 12.5px; line-height: 1.6; opacity: 0.85; }
  .li-grid { display: grid; grid-template-columns: max-content 1fr; gap: 8px 10px; align-items: center; margin-top: 10px; }
  @media (max-width: 560px) { .li-grid { grid-template-columns: 1fr; } }
  .li-lbl { font-size: 12.5px; font-weight: 600; opacity: 0.85; }
  .li-opt { font-weight: 400; opacity: 0.6; font-size: 11px; }
  .li-inp {
    background: var(--panel, #141826); color: inherit; border: 1px solid var(--border, #2a3145);
    border-radius: 7px; padding: 6px 9px; font-size: 13px; min-width: 0;
  }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .li-hint { font-size: 12px; opacity: 0.6; margin: 10px 0 0; line-height: 1.45; }
  .li-form { display: flex; gap: 8px; margin-top: 10px; }
  .li-row { display: flex; gap: 6px; min-width: 0; }
  .li-row .li-inp { flex: 1; }
  .grow { flex: 1; }
  .li-hint.first { margin-top: 0; }
  .li-more { margin-top: 12px; font-size: 12.5px; }
  .li-more summary { cursor: pointer; opacity: 0.75; }
  .li-warn { font-size: 13px; margin: 0; line-height: 1.5; }
  .t-soon { color: #f59e0b; }
  .t-dead { color: #f87171; }
  .t-unknown { color: #f59e0b; }
  .li-acct { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; }
  .li-state { display: block; font-size: 12px; opacity: 0.8; margin-top: 2px; }
  .li-state.t-ok { opacity: 0.6; }
  .li-post { padding: 8px 0; border-top: 1px solid var(--border, #2a3145); }
  .li-post:first-child { border-top: 0; }
  .li-meta { display: flex; gap: 8px; align-items: center; font-size: 11.5px; flex-wrap: wrap; }
  .li-kind { padding: 1px 6px; border-radius: 5px; background: var(--panel-2, #1b2030); opacity: 0.85; }
  .li-status { font-weight: 600; }
  .s-published { color: var(--teal, #2dd4bf); }
  .s-failed { color: #f87171; }
  .li-when { opacity: 0.6; }
  .li-link { margin-left: auto; color: var(--teal, #2dd4bf); text-decoration: none; }
  .li-text { font-size: 13px; margin-top: 4px; white-space: pre-wrap; line-height: 1.4; }
  .li-err { font-size: 12px; color: #f87171; margin-top: 4px; }
</style>
