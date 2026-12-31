<script lang="ts">
  // The project, the repo and the office, each with its own mark and type: a project and an office can share a name.
  import { t } from '$lib/i18n';
  import type { Opener } from '$lib/outbox/open.js';
  import type { Where } from './where.js';
  export let where: Where;
  export let open: Opener;
  /** The project's colour. */
  export let hue = '#22D3EE';
  $: officeWord = where.office ? $t(`inbox.where.office_${where.office.role}`) : '';
</script>

<div class="wh" style="--h:{hue}">
  {#if where.project}
    <button type="button" class="p" title="{$t('inbox.where.project')}: {where.project.name}" on:click={() => open.project(where.project?.id)}><i class="sq" aria-hidden="true"></i><span class="sr">{$t('inbox.where.project')}</span><b>{where.project.name}</b></button>
  {:else}
    <span class="none">{$t('inbox.where.no_project')}</span>
  {/if}
  {#if where.repo}<span class="r" title="{$t('inbox.where.repo')}: {where.repo}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2.5" /><circle cx="6" cy="19" r="2.5" /><circle cx="18" cy="8" r="2.5" /><path d="M6 7.5v9M18 10.5c0 4-6 3-11 6" /></svg><span class="sr">{$t('inbox.where.repo')}</span><b>{where.repo}</b></span>{/if}
  {#if where.office}
    <button type="button" class="o" class:to={where.office.role === 'to'} title="{officeWord}: {where.office.name}" on:click={() => open.office(where.office?.id ?? '')}><svg viewBox="0 0 24 24" aria-hidden="true">{#if where.office.role === 'to'}<path d="M4 12h15M13 6l6 6-6 6" />{:else}<path d="M5 21V4h9v17M14 10h5v11M3 21h18M8 8h3M8 12h3M8 16h3" />{/if}</svg><span class="sr">{officeWord}</span><b>{where.office.name}</b></button>
  {/if}
</div>

<style>
  .wh { display: flex; flex-wrap: wrap; align-items: center; gap: 0 11px; min-width: 0; font-size: 11.5px; line-height: 16px; }
  .wh > * { position: relative; display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 0; border: 0; background: none; font: inherit; color: var(--text-1); }
  button { z-index: 1; cursor: pointer; }
  button:hover b { text-decoration: underline; text-underline-offset: 2px; }
  button:focus-visible { outline: 2px solid var(--gold); outline-offset: -1px; border-radius: 3px; }
  b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  svg { flex: none; width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; opacity: .75; }
  .sq { flex: none; width: 8px; height: 8px; border-radius: 2px; background: var(--h); }
  .p b, .o b { font-family: var(--font-display); font-weight: 700; }
  .p { color: color-mix(in srgb, var(--h) 70%, var(--text-1)); }
  .r { color: var(--text-2); } .r b { font: 500 11px/16px var(--font-mono); letter-spacing: -.02em; }
  .o { color: var(--text-2); }
  .to { color: color-mix(in srgb, var(--gold) 85%, var(--text-1)); } .to svg { opacity: 1; }
  .none { color: var(--text-3); }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
