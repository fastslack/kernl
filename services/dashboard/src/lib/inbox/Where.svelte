<script lang="ts">
  // «Proyecto X · Repo y · Va a Z»: each with its word, because a project and an office can share a name.
  import { t } from '$lib/i18n';
  import type { Opener } from '$lib/outbox/open.js';
  import type { Where } from './where.js';
  export let where: Where;
  export let open: Opener;
  /** The project's colour. */
  export let hue = '#22D3EE';
  /** In the detail, a size up. */
  export let big = false;
</script>

<div class="wh" class:big style="--h:{hue}">
  {#if where.project}
    <button type="button" class="p" title={$t('inbox.open.project')} on:click={() => open.project(where.project?.id)}><i>{$t('inbox.where.project')}</i><b>{where.project.name}</b></button>
  {:else}
    <span class="none">{$t('inbox.where.no_project')}</span>
  {/if}
  {#if where.repo}<span><i>{$t('inbox.where.repo')}</i><b>{where.repo}</b></span>{/if}
  {#if where.office}
    <button type="button" class:to={where.office.role === 'to'} title={$t('inbox.open.office')} on:click={() => open.office(where.office?.id ?? '')}><i>{$t(`inbox.where.office_${where.office.role}`)}</i><b>{where.office.name}</b></button>
  {/if}
</div>

<style>
  .wh { display: flex; flex-wrap: wrap; gap: 4px 6px; min-width: 0; font-size: 12px; line-height: 1.3; }
  .wh > * { display: inline-flex; align-items: baseline; gap: 5px; max-width: 100%; padding: 2px 7px; border-radius: 6px; font: inherit; color: var(--text-1);
    border: 1px solid color-mix(in srgb, var(--text-1) 13%, transparent); background: color-mix(in srgb, var(--text-1) 5%, transparent); }
  button { position: relative; z-index: 1; cursor: pointer; }
  button:hover { border-color: color-mix(in srgb, var(--text-1) 40%, transparent); }
  button:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
  i { flex: none; font-style: normal; font-size: 11px; color: var(--text-2); }
  b { min-width: 0; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .wh > .p { border-color: color-mix(in srgb, var(--h) 45%, transparent); background: color-mix(in srgb, var(--h) 14%, transparent); }
  .wh > .to { border-color: color-mix(in srgb, var(--gold) 40%, transparent); background: color-mix(in srgb, var(--gold) 10%, transparent); }
  .wh > .none { color: var(--text-2); border-style: dashed; background: none; }
  .big { font-size: 14px; gap: 6px 8px; }
  .big > * { padding: 5px 10px; border-radius: 8px; }
  .big i { font-size: 12px; }
</style>
