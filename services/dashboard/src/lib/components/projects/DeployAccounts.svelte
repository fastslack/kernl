<script lang="ts">
  /*
    The project's own accounts for deploys and reads: Cloudflare, Datadog, AWS,
    Google, Meta and the git identity. One row per service; the form opens in place. LifeKernl
    tests an account against its service before saving it, and keeps the
    secrets sealed: the row only shows who it authenticated as and the last
    four characters of each secret.
  */
  import { apiFetchRaw, readApiError } from '$lib/api.js';
  import DatadogConnect from './DatadogConnect.svelte';
  import CloudflareConnect from './CloudflareConnect.svelte';
  import GoogleConnect from './GoogleConnect.svelte';
  import { onMount } from 'svelte';
  import { t } from '$lib/i18n';

  export let projectId: string;
  export let projectName: string;
  /** Which services this block shows (the git identity lives with the code, the rest under deploy). Empty = all. */
  export let only: string[] = [];
  export let except: string[] = [];
  export let title = $t('projects.deploy.title');
  /** Plain text under the title; empty = the default sentence. */
  export let help = '';

  interface Account {
    provider: string; identity: string; config: Record<string, string>; secrets: Record<string, string>;
    last_test_at: string | null; last_test_ok: boolean | null; last_test_error: string;
  }
  /** `labelKey` / `placeholderKey` are dictionary keys; a plain `label` is the service's own term and stays as is. */
  interface Field { key: string; label?: string; labelKey?: string; secret?: boolean; optional?: boolean; placeholder?: string; placeholderKey?: string; multiline?: boolean }

  /** `labelKey` as above; every provider but Google has its help under `projects.deploy.<id>.help`. */
  const PROVIDERS: Array<{ id: string; label?: string; labelKey?: string; fields: Field[]; custom?: boolean }> = [
    { id: 'cloudflare', label: 'Cloudflare',
      fields: [{ key: 'account_id', label: 'Account ID', placeholderKey: 'projects.deploy.ph.chars32' }, { key: 'api_token', label: 'API token', secret: true }] },
    { id: 'datadog', label: 'Datadog',
      fields: [{ key: 'site', labelKey: 'projects.deploy.field.region', optional: true, placeholder: 'datadoghq.com' }, { key: 'api_key', label: 'API key', secret: true }, { key: 'app_key', label: 'Application key', secret: true, optional: true }] },
    { id: 'google', label: 'Google', fields: [] },
    { id: 'meta', label: 'Meta',
      fields: [{ key: 'access_token', labelKey: 'projects.deploy.field.access_token', secret: true, placeholder: 'EAAG…' },
        { key: 'ad_account_ids', labelKey: 'projects.deploy.field.ad_accounts', optional: true, placeholderKey: 'projects.deploy.ph.ad_accounts' },
        { key: 'pixel_id', label: 'Pixel', optional: true, placeholderKey: 'projects.deploy.ph.pixel' },
        { key: 'instagram_id', label: 'Instagram', optional: true, placeholderKey: 'projects.deploy.ph.instagram' }] },
    { id: 'aws', label: 'AWS',
      fields: [{ key: 'region', labelKey: 'projects.deploy.field.region', placeholder: 'eu-west-1' }, { key: 'access_key_id', label: 'Access key ID', placeholder: 'AKIA…' }, { key: 'secret_access_key', label: 'Secret access key', secret: true }] },
    { id: 'git', labelKey: 'projects.deploy.provider.git',
      fields: [{ key: 'name', labelKey: 'projects.deploy.field.name' }, { key: 'email', label: 'Email' }, { key: 'ssh_private_key', labelKey: 'projects.deploy.field.ssh_key', secret: true, optional: true, multiline: true, placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----' }] },
    { id: 'env', labelKey: 'projects.deploy.provider.env', custom: true, fields: [] },
  ];
  $: nameOf = (x: { label?: string; labelKey?: string }) => (x.labelKey ? $t(x.labelKey) : x.label ?? '');
  $: hintOf = (f: Field) => (f.placeholderKey ? $t(f.placeholderKey) : f.placeholder ?? '');

  /** "a <b>b</b> c" as runs, so the markup stays in the template (scoped styles, no {@html}). */
  const rich = (s: string) => {
    const p = s.split(/<(b|code|a)>(.*?)<\/\1>/);
    const out: Array<{ tag: string; text: string }> = [];
    for (let i = 0; i < p.length; i += 3) {
      if (p[i]) out.push({ tag: '', text: p[i] });
      if (p[i + 1]) out.push({ tag: p[i + 1], text: p[i + 2] });
    }
    return out;
  };

  /** The custom environment's rows; a stored variable comes back with an empty value (= keep it). */
  let vars: Array<{ name: string; value: string }> = [];

  let accounts: Account[] = [];
  let open = '';
  let form: Record<string, string> = {};
  let busy = '';
  let error = '';
  let notice = '';

  async function call(path: string, init: RequestInit = {}): Promise<any> {
    const r = await apiFetchRaw(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
    if (!r.ok) throw new Error((await readApiError(r)) ?? `HTTP ${r.status}`);
    return r.json();
  }

  async function load(id: string) {
    try { accounts = (await call(`/api/projects/${id}/accounts`)).accounts ?? []; } catch (e) { error = e instanceof Error ? e.message : String(e); }
  }
  $: if (projectId) { open = ''; error = ''; notice = ''; void load(projectId); }

  const accountOf = (id: string, list: Account[]) => list.find((a) => a.provider === id);

  // Back from Google's consent screen (GoogleConnect sends the browser there and Google sends it back
  // here): open the Google row on what that account can see, and drop the result from the address.
  onMount(() => {
    const u = new URL(window.location.href);
    const result = u.searchParams.get('google_auth');
    if (!result || u.searchParams.get('account') !== 'google') return;
    if (result === 'success') { open = 'google'; notice = $t('projects.deploy.google.connected'); }
    else {
      const why = u.searchParams.get('google_error');
      error = result === 'denied' ? $t('projects.deploy.google.denied') : why ? $t('projects.deploy.google.failed', { error: why }) : $t('projects.deploy.google.failed_retry');
    }
    for (const k of ['google_auth', 'google_error', 'account']) u.searchParams.delete(k);
    history.replaceState(history.state, '', u.toString());
  });

  function edit(id: string) {
    const a = accountOf(id, accounts);
    form = { ...(a?.config ?? {}) };
    vars = id === 'env' ? Object.keys(a?.secrets ?? {}).map((name) => ({ name, value: '' })) : [];
    if (id === 'env' && vars.length === 0) vars = [{ name: '', value: '' }];
    open = open === id ? '' : id;
    error = '';
  }

  async function act(id: string, fn: () => Promise<void>, ok: string) {
    busy = id; error = ''; notice = '';
    try { await fn(); notice = ok; } catch (e) { error = e instanceof Error ? e.message : String(e); } finally { busy = ''; }
  }

  const save = (id: string, values?: Record<string, unknown>) => act(id, async () => {
    const body = values ?? (id === 'env' ? { image: form.image ?? '', variables: vars.filter((v) => v.name.trim()) } : form);
    await call(`/api/projects/${projectId}/accounts/${id}`, { method: 'PUT', body: JSON.stringify(body) });
    open = '';
    await load(projectId);
  }, $t('projects.deploy.notice.saved'));

  const test = (id: string) => act(id, async () => {
    const r = await call(`/api/projects/${projectId}/accounts/${id}/test`, { method: 'POST', body: '{}' });
    await load(projectId);
    if (!r.ok) throw new Error(r.detail);
  }, $t('projects.deploy.notice.working'));

  const remove = (id: string) => act(id, async () => {
    accounts = (await call(`/api/projects/${projectId}/accounts/${id}`, { method: 'DELETE' })).accounts ?? [];
  }, $t('projects.deploy.notice.removed'));

  $: status = (a: Account | undefined, id = ''): { cls: string; text: string } => {
    if (!a) return { cls: 'off', text: $t(id === 'google' ? 'projects.deploy.status.google_off'
      : id === 'meta' ? 'projects.deploy.status.meta_off'
      : 'projects.deploy.status.none') };
    if (a.last_test_ok === false) return { cls: 'bad', text: $t('projects.deploy.status.failed', { error: a.last_test_error }) };
    const secrets = Object.entries(a.secrets).map(([k, v]) => `${k} ${v}`).join(' · ');
    return { cls: 'ok', text: [a.identity, secrets].filter(Boolean).join(' · ') };
  };
</script>

<section class="deploy">
  {#if title}<h3>{title}</h3>{/if}
  {#if help}<p class="help">{help}</p>
  {:else}<p class="help">{#each rich($t('projects.deploy.help', { project: projectName })) as r}{#if r.tag === 'b'}<b>{r.text}</b>{:else}{r.text}{/if}{/each}</p>{/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}
  {#if notice}<p class="ok-note">{notice}</p>{/if}
  <ul class="rows">
    {#each PROVIDERS.filter((x) => (!only.length || only.includes(x.id)) && !except.includes(x.id)) as p (p.id)}
      {@const a = accountOf(p.id, accounts)}
      {@const st = status(a, p.id)}
      <li class:open={open === p.id}>
        <div class="row">
          <span class="name">{nameOf(p)}</span>
          <span class="state {st.cls}" title={st.text}>{st.text}</span>
          <span class="acts">
            {#if a}
              <button class="btn sm" disabled={busy === p.id} on:click={() => test(p.id)}>{$t('projects.test')}</button>
              <button class="btn sm" disabled={busy === p.id} on:click={() => edit(p.id)}>{$t('projects.deploy.change')}</button>
              <button class="btn sm" disabled={busy === p.id} aria-label={$t('projects.deploy.remove_aria', { provider: nameOf(p) })} on:click={() => remove(p.id)}>{$t('projects.res.remove')}</button>
            {:else}
              <button class="btn sm" disabled={busy === p.id} on:click={() => edit(p.id)}>{$t(['datadog', 'google', 'cloudflare', 'meta'].includes(p.id) ? 'projects.connect' : 'projects.deploy.load')}</button>
            {/if}
          </span>
        </div>
        {#if open === p.id && p.id === 'google'}
          <GoogleConnect {projectId} account={a} busy={busy === p.id}
            on:save={(e) => save(p.id, e.detail)} on:cancel={() => (open = '')} on:error={(e) => { error = e.detail; notice = ''; }} />
        {:else if open === p.id && p.id === 'cloudflare'}
          <CloudflareConnect {projectName} accountId={a?.config.account_id ?? ''} savedToken={a?.secrets.api_token ?? ''} busy={busy === p.id}
            on:save={(e) => save(p.id, e.detail)} on:cancel={() => (open = '')} />
        {:else if open === p.id && p.id === 'datadog'}
          <DatadogConnect {projectName} site={a?.config.site ?? ''} saved={a?.secrets ?? {}} busy={busy === p.id}
            on:save={(e) => save(p.id, e.detail)} on:cancel={() => (open = '')} />
        {:else if open === p.id}
          <form class="fields" on:submit|preventDefault={() => save(p.id)}>
            {#if p.custom}
              <div class="field wide">
                <label for="acct-env-image">{$t('projects.deploy.env.image.label')}</label>
                <input id="acct-env-image" bind:value={form.image} placeholder={$t('projects.deploy.env.image.placeholder')} />
              </div>
              {#each vars as v, i}
                <div class="var">
                  <input aria-label={$t('projects.deploy.env.var.name_aria', { n: i + 1 })} bind:value={v.name} placeholder={$t('projects.deploy.env.var.name_placeholder')} spellcheck="false" />
                  <input aria-label={$t('projects.deploy.env.var.value_aria', { n: i + 1 })} type="password" autocomplete="off" bind:value={v.value}
                    placeholder={a?.secrets[v.name] ? $t('projects.saved.m', { mask: a.secrets[v.name] }) : $t('projects.deploy.env.var.value')} />
                  <button type="button" class="btn sm" aria-label={$t('projects.deploy.env.var.remove_aria', { n: i + 1 })} on:click={() => (vars = vars.filter((_, j) => j !== i))}>×</button>
                </div>
              {/each}
              <button type="button" class="btn sm" on:click={() => (vars = [...vars, { name: '', value: '' }])}>{$t('projects.deploy.env.add_var')}</button>
            {/if}
            {#each p.fields as f (f.key)}
              <div class="field" class:wide={f.multiline}>
                <label for="acct-{p.id}-{f.key}">{nameOf(f)}{f.optional ? ` ${$t('projects.optional')}` : ''}</label>
                {#if f.multiline}
                  <textarea id="acct-{p.id}-{f.key}" rows="4" spellcheck="false" bind:value={form[f.key]}
                    placeholder={a?.secrets[f.key] ? $t('projects.deploy.saved_multiline', { mask: a.secrets[f.key] }) : hintOf(f)}></textarea>
                {:else if f.secret}
                  <input id="acct-{p.id}-{f.key}" type="password" autocomplete="off" bind:value={form[f.key]}
                    placeholder={a?.secrets[f.key] ? $t('projects.saved.m', { mask: a.secrets[f.key] }) : hintOf(f)} />
                {:else}
                  <input id="acct-{p.id}-{f.key}" bind:value={form[f.key]} placeholder={hintOf(f)} />
                {/if}
              </div>
            {/each}
            <div class="submit">
              <button class="btn primary" disabled={busy === p.id}>{$t(busy === p.id ? 'projects.testing' : 'projects.deploy.submit')}</button>
              <button type="button" class="btn" on:click={() => (open = '')}>{$t('action.cancel')}</button>
            </div>
          </form>
          <p class="help">{$t(`projects.deploy.${p.id}.help`)}</p>
        {/if}
      </li>
    {/each}
  </ul>
</section>

<style>
  .deploy { margin-top: 0; }
  h3 { margin: 0 0 4px; font-size: 14px; color: var(--text-1); }
  .help { margin: 2px 0 0; font-size: 12px; line-height: 1.4; color: var(--text-2); }
  .help b { color: var(--text-1); font-weight: 600; }
  .rows { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .rows li { border: 1px solid var(--border); border-radius: 10px; background: var(--surface-1); padding: 3px 6px 3px 10px;
    transition: border-color 150ms ease-out, box-shadow 150ms ease-out, background 150ms ease-out; }
  .rows li:hover { border-color: var(--border-h); }
  .rows li.open { padding: 8px 10px 10px; border-color: rgba(34, 211, 238, 0.45);
    background: linear-gradient(160deg, color-mix(in srgb, #22d3ee 6%, var(--surface-1)), var(--surface-1) 60%);
    box-shadow: 0 0 0 1px rgba(34, 211, 238, 0.12), 0 12px 28px -18px rgba(34, 211, 238, 0.6); }
  .rows li.open .name { color: #a5f3fc; }
  .row { display: flex; align-items: center; gap: 8px; min-height: 30px; }
  .name { font-size: 13px; font-weight: 600; width: 84px; flex: none; color: var(--text-1); }
  .state { flex: 1; min-width: 0; font-size: 12.5px; line-height: 1.35; color: var(--text-2); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .state.ok { color: var(--text-1); }
  .state.bad { color: var(--danger, #e5484d); }
  .acts { display: flex; gap: 6px; flex: none; }
  .fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 10px; align-items: end; margin: 8px 0 6px; }
  .field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .field.wide, .fields .var, .fields > .btn, .fields .submit { grid-column: 1 / -1; }
  .fields > .btn { justify-self: start; }
  .field textarea { font-family: var(--font-mono, monospace); font-size: 12px; resize: vertical; }
  .submit { display: flex; gap: 8px; padding-top: 4px; }
  .var { display: flex; gap: 8px; flex-basis: 100%; }
  .var input:first-child { flex: 0 0 40%; font-family: var(--font-mono, monospace); font-size: 12.5px; text-transform: uppercase; }
  .var input:nth-child(2) { flex: 1; }
  .btn { background: var(--surface-2); border: 1px solid color-mix(in srgb, var(--text-1) 14%, transparent); color: var(--text-1); border-radius: 10px; padding: 8px 14px;
    cursor: pointer; font: 500 13.5px/1.2 var(--font-body); min-height: 38px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); transition: background 150ms, border-color 150ms, transform 100ms; }
  .btn:hover:not(:disabled) { background: var(--surface-3); border-color: color-mix(in srgb, var(--text-1) 26%, transparent); }
  .btn:active:not(:disabled) { transform: translateY(1px); }
  .btn:focus-visible { outline: none; box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.35); }
  .btn.sm { min-height: 30px; padding: 4px 10px; font-size: 12.5px; }
  .btn.primary { background: linear-gradient(135deg, #22d3ee, #6366f1); color: #04111f; border-color: transparent; font-weight: 700; box-shadow: 0 8px 18px -10px rgba(34, 211, 238, 0.9); }
  .btn.primary:hover:not(:disabled) { background: linear-gradient(135deg, #67e8f9, #818cf8); }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .err { margin: 8px 0 0; font-size: 12.5px; color: #fecdd3; padding: 8px 12px; border-radius: 10px; background: rgba(244, 63, 94, 0.12); border: 1px solid rgba(244, 63, 94, 0.4); }
  .ok-note { margin: 8px 0 0; font-size: 12.5px; color: #bbf7d0; padding: 8px 12px; border-radius: 10px; background: rgba(52, 211, 153, 0.1); border: 1px solid rgba(52, 211, 153, 0.35); }
  @media (max-width: 640px) {
    .fields { grid-template-columns: 1fr; }
    .row { flex-wrap: wrap; }
    .state { flex-basis: 100%; order: 3; white-space: normal; }
  }
</style>
