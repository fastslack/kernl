<script lang="ts">
  /**
   * Send an item to any office, for any project: pick the project (its own offices come first, then every other
   * office) and add a note. The office's lead gets a letter with the item, about that project. `inline` drops the
   * form's own buttons: the draft's main button sends it (DraftDetail); a task uses the buttons here.
   */
  import { officeChoices, officeFor } from './destinations.js';
  import { t } from '$lib/i18n/index.js';
  import { rich, type OutboxProject } from './view.js';

  export let projects: OutboxProject[] = [];
  export let flows: Array<{ id: string; name: string }> = [];
  export let project = '';
  export let flow = '';
  export let note = '';
  export let busy = false;
  /** Offer «Sin proyecto» (a task that belongs to none). */
  export let allowNone = false;
  /** An office not to preselect (the one that asked). */
  export let avoid = '';
  export let inline = false;
  export let submitLabel = '';
  export let onSubmit: () => void = () => {};
  export let onCancel: () => void = () => {};

  $: choices = officeChoices(projects, flows, project);
  // A new project (or the offices arriving) preselects one of its offices; an office the operator picks stays.
  let seen = '\u0000';
  $: {
    const key = `${project}|${flows.length}`;
    if (key !== seen) { seen = key; const next = officeFor(choices, flow, avoid); if (next !== flow) flow = next; }
  }
  $: projectName = projects.find((p) => p.id === project)?.name ?? '';
  $: officeName = [...choices.own, ...choices.rest].find((o) => o.id === flow)?.name ?? '';
  // One sentence per case, so each language orders it its own way; the names are set in bold in the markup.
  $: what = projectName
    ? (note.trim() ? $t('inbox.handoff.what_project_note') : $t('inbox.handoff.what_project'))
    : (note.trim() ? $t('inbox.handoff.what_note') : $t('inbox.handoff.what'));
</script>

<form class="hf" class:inline on:submit|preventDefault={onSubmit} aria-label={$t('inbox.handoff.title')}>
  <div class="grid">
    <label>
      <span>{$t('inbox.project')}</span>
      <select bind:value={project}>
        {#if allowNone}<option value="">{$t('inbox.handoff.no_project')}</option>{/if}
        {#each projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
      </select>
    </label>
    <label>
      <span>{$t('inbox.handoff.office')}</span>
      <select bind:value={flow} required>
        {#if choices.own.length}
          <optgroup label={projectName ? $t('inbox.handoff.offices_of', { project: projectName }) : $t('inbox.handoff.offices_of_project')}>
            {#each choices.own as o (o.id)}<option value={o.id}>{o.name}</option>{/each}
          </optgroup>
        {/if}
        {#if choices.rest.length}
          <optgroup label={choices.own.length ? $t('inbox.handoff.other_offices') : $t('inbox.handoff.offices')}>
            {#each choices.rest as o (o.id)}<option value={o.id}>{o.name}</option>{/each}
          </optgroup>
        {/if}
      </select>
    </label>
  </div>
  <input bind:value={note} placeholder={$t('inbox.handoff.note_placeholder')} aria-label={$t('inbox.handoff.note_label')} />
  <p class="what">
    {#if officeName}{#each rich(what, { office: officeName, project: projectName }) as p}{#if p.b}<b>{p.s}</b>{:else}{p.s}{/if}{/each}
      {#if projectName && !choices.own.some((o) => o.id === flow)}<em>{$t('inbox.handoff.not_own', { project: projectName })}</em>{/if}
    {:else}{$t('inbox.handoff.no_offices')}{/if}
  </p>
  {#if !inline}
    <div class="row-end">
      <button type="button" class="ol-btn ghost sm" on:click={onCancel}>{$t('inbox.back')}</button>
      <button class="ol-btn go sm" disabled={busy || !flow}>{busy ? $t('inbox.handing') : submitLabel || (officeName ? $t('inbox.main.handoff_to', { office: officeName }) : $t('inbox.main.handoff'))}</button>
    </div>
  {/if}
</form>

<style>
  .hf { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: 12px; border: 1px solid color-mix(in srgb, #A78BFA 40%, var(--border)); background: color-mix(in srgb, #A78BFA 7%, var(--surface-2)); }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  label { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  label span { font-size: 10px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: #c4b5fd; }
  select, input { height: 32px; padding: 0 9px; border-radius: 9px; border: 1px solid var(--border-h); background: var(--surface-1); color: var(--text-1); font: inherit; font-size: 13px; min-width: 0; }
  .what { margin: 0; font-size: 12px; color: var(--text-2); line-height: 1.45; }
  .what b { color: var(--text-1); }
  .what em { display: block; font-style: normal; color: #fcd34d; }
  .row-end { display: flex; gap: 6px; justify-content: flex-end; }
  .ol-btn.sm { height: 30px; padding: 0 11px; font-size: 12px; }
  .ol-btn.go { color: #04140C; background: linear-gradient(180deg, #4ADE80, #14B8A6); border-color: #4ADE80; box-shadow: 0 8px 20px -12px #22C55E; }
  select:focus-visible, input:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
  @media (max-width: 700px) { .grid { grid-template-columns: 1fr; } }
</style>
