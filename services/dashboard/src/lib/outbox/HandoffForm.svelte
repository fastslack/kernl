<script lang="ts">
  /**
   * Send an item to any office, for any project: pick the project (its own offices come first, then every other
   * office) and add a note. The office's lead gets a letter with the item, about that project. `inline` drops the
   * form's own buttons: the draft's main button sends it (DraftDetail); a task uses the buttons here.
   */
  import { officeChoices, officeFor, officeRoute, type OfficeFlow } from './destinations.js';
  import type { OutboxItem, OutboxProject } from './view.js';

  export let projects: OutboxProject[] = [];
  export let flows: OfficeFlow[] = [];
  /** The draft being handed over; absent for a task. An office that works from issues takes it through its issue. */
  export let item: OutboxItem | undefined = undefined;
  export let project = '';
  export let flow = '';
  export let note = '';
  export let busy = false;
  /** Offer «Sin proyecto» (a task that belongs to none). */
  export let allowNone = false;
  /** An office not to preselect (the one that asked). */
  export let avoid = '';
  /** The office the draft already reaches by its own card. */
  export let skip = '';
  export let inline = false;
  export let submitLabel = '';
  export let onSubmit: () => void = () => {};
  export let onCancel: () => void = () => {};

  // An office that takes the draft through its issue has its own card: the picker leaves it out.
  $: pickable = skip && project === item?.project_id ? flows.filter((f) => f.id !== skip) : flows;
  $: choices = officeChoices(projects, pickable, project, project === item?.project_id ? skip : '');
  $: routes = Object.fromEntries(flows.map((f) => [f.id, officeRoute(f, projects, project, item)]));
  // A new project (or the offices arriving) preselects one of its offices; an office the operator picks stays.
  let seen = '\u0000';
  $: {
    const key = `${project}|${flows.length}`;
    if (key !== seen) { seen = key; const next = officeFor(choices, flow, avoid, (id) => routes[id] !== 'none'); if (next !== flow) flow = next; }
  }
  $: projectName = projects.find((p) => p.id === project)?.name ?? '';
  $: officeName = [...choices.own, ...choices.rest].find((o) => o.id === flow)?.name ?? '';
</script>

<form class="hf" class:inline on:submit|preventDefault={onSubmit} aria-label="Pasar a una oficina o proyecto">
  <div class="grid">
    <label>
      <span>Proyecto</span>
      <select bind:value={project}>
        {#if allowNone}<option value="">Sin proyecto</option>{/if}
        {#each projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
      </select>
    </label>
    <label>
      <span>Oficina</span>
      <select bind:value={flow} required>
        {#if choices.own.length}
          <optgroup label={`Oficinas de ${projectName || 'el proyecto'}`}>
            {#each choices.own as o (o.id)}<option value={o.id} disabled={routes[o.id] === 'none'}>{o.name}{routes[o.id] === 'none' ? ' (sin líder que lo reciba)' : ''}</option>{/each}
          </optgroup>
        {/if}
        {#if choices.rest.length}
          <optgroup label={choices.own.length ? 'Otras oficinas' : 'Oficinas'}>
            {#each choices.rest as o (o.id)}<option value={o.id} disabled={routes[o.id] === 'none'}>{o.name}{routes[o.id] === 'none' ? ' (sin líder que lo reciba)' : ''}</option>{/each}
          </optgroup>
        {/if}
      </select>
    </label>
  </div>
  <input bind:value={note} placeholder="Qué querés que hagan (opcional): «aplicalo en una branch», «revisá el token»…" aria-label="Nota para la oficina" />
  <p class="what">
    {#if officeName && routes[flow] === 'issue'}<b>{officeName}</b> toma su trabajo de los issues: se aprueba y se abre el issue{note.trim() ? ', con tu nota al final' : ''}.
    {:else if officeName}Le llega a <b>{officeName}</b>{#if projectName}{' '}para <b>{projectName}</b>{/if}, con el pedido completo{note.trim() ? ' y tu nota' : ''}.
      {#if projectName && !choices.own.some((o) => o.id === flow)}<em>Esta oficina no trabaja para {projectName}: lo recibe igual, como un pedido suelto.</em>{/if}
    {:else}No hay oficinas que puedan recibirlo.{/if}
  </p>
  {#if !inline}
    <div class="row-end">
      <button type="button" class="ol-btn ghost sm" on:click={onCancel}>Volver</button>
      <button class="ol-btn go sm" disabled={busy || !flow}>{busy ? 'Pasando…' : submitLabel || (officeName ? `Pasar a ${officeName}` : 'Pasar a la oficina')}</button>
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
