<script lang="ts">
  /*
    Connecting a project to Datadog in three steps, without knowing what a
    "site" is: pick the address Datadog opens on, open its key page from here,
    paste. Datadog has no consent screen for an app like LifeKernl (that is only
    for its registered partners), so the buttons take the user to the exact
    page where each key is made. LifeKernl tests both before saving, and finds the
    region by itself when the wrong one was picked.
  */
  import { createEventDispatcher } from 'svelte';
  import { t } from '$lib/i18n';

  export let projectName: string;
  export let site = '';
  /** The stored keys, masked ("…abcd"); empty when none is saved. */
  export let saved: Record<string, string> = {};
  export let busy = false;

  const dispatch = createEventDispatcher<{ save: Record<string, string>; cancel: void }>();

  // `site` is what the API wants; `app` is what the user sees in the browser's address bar; `where` names it (`projects.dd.region.<where>`).
  const REGIONS = [
    { site: 'datadoghq.com', app: 'app.datadoghq.com', where: 'us1' },
    { site: 'us3.datadoghq.com', app: 'us3.datadoghq.com', where: 'us3' },
    { site: 'us5.datadoghq.com', app: 'us5.datadoghq.com', where: 'us5' },
    { site: 'datadoghq.eu', app: 'app.datadoghq.eu', where: 'eu' },
    { site: 'uk1.datadoghq.com', app: 'uk1.datadoghq.com', where: 'uk' },
    { site: 'ap1.datadoghq.com', app: 'ap1.datadoghq.com', where: 'jp' },
    { site: 'ap2.datadoghq.com', app: 'ap2.datadoghq.com', where: 'au' },
    { site: 'ddog-gov.com', app: 'app.ddog-gov.com', where: 'gov' },
    { site: 'us2.ddog-gov.com', app: 'us2.ddog-gov.com', where: 'gov2' },
  ];

  let region = REGIONS.find((r) => r.site === site) ?? REGIONS[0];
  let apiKey = '';
  let appKey = '';
  let wantsReads = !!saved.app_key;

  $: keyName = `LifeKernl · ${projectName}`;
  $: apiKeysUrl = `https://${region.app}/organization-settings/api-keys`;
  $: appKeysUrl = `https://${region.app}/organization-settings/application-keys`;
  // Only a clearly cut paste is flagged here; whether the key is good is Datadog's call, at Connect.
  const tooShort = (k: string) => !!k.trim() && k.trim().length < 16;
  $: apiKeyShape = tooShort(apiKey) ? $t('projects.dd.key_cut') : '';
  $: appKeyShape = tooShort(appKey) ? $t('projects.dd.key_cut') : '';
  $: ready = (!!apiKey.trim() || !!saved.api_key) && !apiKeyShape && !appKeyShape;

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

  function submit() {
    dispatch('save', { site: region.site, api_key: apiKey.trim(), app_key: wantsReads ? appKey.trim() : '' });
  }

  async function copyName() {
    try { await navigator.clipboard.writeText(keyName); } catch { /* the name is on screen anyway */ }
  }
</script>

<form class="dd" on:submit|preventDefault={submit}>
  <ol class="steps">
    <li>
      <span class="num">1</span>
      <div class="body">
        <span class="title">{$t('projects.dd.step1.title')}</span>
        <span class="sub">{$t('projects.dd.step1.sub')}</span>
        <div class="regions" role="radiogroup" aria-label={$t('projects.dd.step1.aria')}>
          {#each REGIONS as r (r.site)}
            <button type="button" class="region" class:on={region === r} role="radio" aria-checked={region === r} title={$t(`projects.dd.region.${r.where}`)} on:click={() => (region = r)}>
              {r.app}
            </button>
          {/each}
        </div>
      </div>
    </li>

    <li>
      <span class="num">2</span>
      <div class="body">
        <span class="title">{$t('projects.dd.step2.title')}</span>
        <span class="sub">
          {#each rich($t('projects.dd.step2.sub', { name: keyName })) as r}{#if r.tag === 'b'}<b>{r.text}</b>{:else if r.tag === 'a'}<button type="button" class="name" title={$t('projects.dd.copy_name')} on:click={copyName}>{r.text}</button>{:else}{r.text}{/if}{/each}
        </span>
        <div class="pair">
          <a class="btn open" href={apiKeysUrl} target="_blank" rel="noopener noreferrer">{$t('projects.dd.open_api')}</a>
          <input type="password" autocomplete="off" spellcheck="false" aria-label="API key" bind:value={apiKey}
            placeholder={saved.api_key ? $t('projects.saved.f', { mask: saved.api_key }) : $t('projects.dd.paste_api')} />
        </div>
        {#if apiKeyShape}<span class="warn">{apiKeyShape}</span>{/if}
      </div>
    </li>

    <li>
      <span class="num">3</span>
      <div class="body">
        <label class="check">
          <input type="checkbox" bind:checked={wantsReads} />
          <span class="title">{$t('projects.dd.reads.title')} <span class="opt">{$t('projects.dd.reads.opt')}</span></span>
        </label>
        {#if wantsReads}
          <span class="sub">
            {#each rich($t('projects.dd.reads.sub')) as r}{#if r.tag === 'b'}<b>{r.text}</b>{:else if r.tag === 'code'}<code>{r.text}</code>{:else}{r.text}{/if}{/each}
          </span>
          <div class="pair">
            <a class="btn open" href={appKeysUrl} target="_blank" rel="noopener noreferrer">{$t('projects.dd.open_app')}</a>
            <input type="password" autocomplete="off" spellcheck="false" aria-label="Application key" bind:value={appKey}
              placeholder={saved.app_key ? $t('projects.saved.f', { mask: saved.app_key }) : $t('projects.dd.paste_app')} />
          </div>
          {#if appKeyShape}<span class="warn">{appKeyShape}</span>{/if}
        {/if}
      </div>
    </li>
  </ol>

  <div class="submit">
    <button class="btn primary" disabled={busy || !ready}>{$t(busy ? 'projects.connecting' : 'projects.dd.submit')}</button>
    <button type="button" class="btn" on:click={() => dispatch('cancel')}>{$t('action.cancel')}</button>
    <span class="hint">{$t('projects.dd.hint')}</span>
  </div>
</form>

<style>
  .dd { margin: 10px 0 6px; display: flex; flex-direction: column; gap: 12px; }
  .steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 14px; }
  .steps li + li { padding-top: 14px; border-top: 1px dashed color-mix(in srgb, var(--text-1) 10%, transparent); }
  .steps li { display: flex; gap: 10px; align-items: flex-start; }
  .num {
    flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center;
    font-size: 12px; font-weight: 800; color: #04111f; background: linear-gradient(135deg, #22d3ee, #6366f1);
    box-shadow: 0 0 0 3px color-mix(in srgb, #22d3ee 18%, transparent);
  }
  .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .title { font-size: 13px; font-weight: 600; color: var(--text-1); }
  .opt { font-weight: 400; color: var(--text-3); }
  .sub { font-size: 12.5px; line-height: 1.55; color: var(--text-2); }
  .sub b { color: var(--text-1); font-weight: 600; }
  .sub code { font-size: 12px; padding: 1px 5px; border-radius: 5px; background: var(--surface-2); color: var(--text-1); }
  .name {
    font: inherit; font-size: 12px; padding: 1px 6px; border-radius: 5px; cursor: copy;
    background: var(--surface-2); border: 1px dashed var(--border-h); color: var(--text-1);
  }
  .regions { display: flex; flex-wrap: wrap; gap: 6px; }
  .region {
    font: inherit; font-size: 12px; font-family: var(--font-mono, monospace); padding: 4px 9px; border-radius: 8px; cursor: pointer;
    background: var(--surface-2); border: 1px solid var(--border); color: var(--text-2);
  }
  .region:hover { border-color: var(--border-h); color: var(--text-1); }
  .region.on { border-color: var(--primary, var(--border-h)); color: var(--text-1); background: var(--surface-3); font-weight: 600; }
  .pair { display: flex; gap: 8px; flex-wrap: wrap; }
  .pair input { flex: 1 1 220px; min-width: 0; font-family: var(--font-mono, monospace); font-size: 12.5px; }
  .check { display: flex; gap: 8px; align-items: center; cursor: pointer; }
  .warn { font-size: 12px; color: var(--warning, #f5a524); }
  .submit { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .hint { font-size: 12px; color: var(--text-3); }
  .btn { background: var(--surface-2); border: 1px solid color-mix(in srgb, var(--text-1) 14%, transparent); color: var(--text-1); border-radius: 10px; padding: 8px 14px;
    cursor: pointer; font: 500 13.5px/1.2 var(--font-body); min-height: 38px; text-decoration: none; display: inline-flex; align-items: center;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); transition: background 150ms, border-color 150ms, transform 100ms; }
  .btn:hover:not(:disabled) { background: var(--surface-3); border-color: color-mix(in srgb, var(--text-1) 26%, transparent); }
  .btn:active:not(:disabled) { transform: translateY(1px); }
  .btn.open { flex: none; font-size: 12.5px; }
  .btn.primary { background: linear-gradient(135deg, #22d3ee, #6366f1); color: #04111f; border-color: transparent; font-weight: 700; box-shadow: 0 8px 18px -10px rgba(34, 211, 238, 0.9); }
  .btn.primary:hover:not(:disabled) { background: linear-gradient(135deg, #67e8f9, #818cf8); }
  .btn:disabled { opacity: 0.45; cursor: default; }
</style>
