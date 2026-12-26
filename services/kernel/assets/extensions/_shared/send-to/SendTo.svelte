<!--
  «Send to»: the one form that points an item at a project and an office (or a repo of the project). Every place where
  the operator accepts a suggestion or hands something over shows this form, so choosing looks and works the same
  everywhere. It decides nothing about delivery: the page gives the targets (targets.ts) and does the sending.

  `inline` leaves out the buttons, for a page whose own main button sends. `approve` says that sending also approves.
-->
<script lang="ts">
  import { groupTargets, orderTargets, pickTarget, type SendProject, type SendTarget } from './targets.js';
  import { fill, sendToDict } from './i18n.js';

  export let projects: SendProject[] = [];
  export let project = '';
  /** Offer «No project». */
  export let allowNone = false;
  export let targets: SendTarget[] = [];
  export let target = '';
  /** The target to start on, when the page knows a better one than the project's first office. */
  export let prefer = '';
  /** The office that asked: not offered first. */
  export let avoid = '';
  /** The item asks for a change in a site or a repo: a project's development office goes first. */
  export let dev = false;
  export let repo = '';
  export let note = '';
  export let approve = false;
  export let inline = false;
  export let busy = false;
  export let error = '';
  export let locale = 'en';
  /** Number the first nine targets: the page binds those keys. */
  export let keys = false;
  /** A pick, by the operator or by the form when the current target cannot be used (another project, not ready). */
  export let onPick: (t: SendTarget, auto: boolean) => void = () => {};
  export let onSend: () => void = () => {};
  export let onCancel: (() => void) | null = null;

  const uid = Math.random().toString(36).slice(2, 8);
  let showOther = false;
  let projectEl: HTMLSelectElement | undefined;
  export const focusProject = () => projectEl?.focus();

  $: d = sendToDict(locale);
  $: groups = groupTargets(targets);
  $: order = orderTargets(targets).map((t) => t.id);
  $: projectName = projects.find((p) => p.id === project)?.name ?? '';

  // The project changed or its offices arrived: keep the pick if it still makes sense, else take the best one.
  let seen = '';
  let lastProject = project;
  $: {
    const key = `${project}|${prefer}|${targets.map((t) => `${t.id}:${t.ready}`).join()}`;
    if (key !== seen) {
      seen = key;
      // On the same project what is picked stays, even an office that works for another one: only the operator moves it.
      const keep = project === lastProject && targets.some((t) => t.id === target && t.ready);
      // Another project starts on its own office, not on the one picked for the previous project.
      const next = keep ? target : pickTarget(targets, { prefer, avoid, dev, current: project === lastProject ? target : '' });
      lastProject = project;
      if (next !== target) { target = next; const t = targets.find((x) => x.id === next); if (t) onPick(t, true); }
    }
  }
  $: chosen = targets.find((t) => t.id === target);
  $: if (chosen?.repos?.length && !chosen.repos.includes(repo)) repo = chosen.repo && chosen.repos.includes(chosen.repo) ? chosen.repo : chosen.repos.length === 1 ? chosen.repos[0] : '';
  $: if (chosen && !chosen.repos?.length && repo) repo = '';
  $: otherOpen = showOther || !groups.own.length || groups.other.some((t) => t.id === target);
  $: needsRepo = (chosen?.repos?.length ?? 0) > 1 && !repo;
  $: can = !!chosen?.ready && !needsRepo && !busy;
  $: vars = { t: chosen?.name ?? '', p: projectName };
  $: what = !chosen ? '' : chosen.hint ? chosen.hint
    : chosen.via === 'issue' ? fill(d.via_issue, vars)
    : chosen.via === 'repo' ? fill(chosen.unattended ? d.via_repo_unattended : d.via_repo, vars)
    : chosen.via === 'lead' ? fill(projectName ? d.via_lead_project : d.via_lead, vars) : '';
  $: label = !chosen ? d.pick : chosen.via === 'manual' ? (approve ? fill(d.approve_only, vars) : chosen.name) : fill(approve ? d.approve : d.send, vars);
  const tagOf = (t: SendTarget, dict: typeof d) => (t.noLead ? dict.no_lead : !t.ready ? t.why ?? '' : t.unattended ? dict.unattended : t.paused ? dict.paused : '');
  $: sections = [
    { id: 'own', title: projectName ? fill(d.own, vars) : d.own_any, items: groups.own },
    { id: 'rest', title: d.rest, items: groups.rest },
    { id: 'other', title: groups.own.length ? d.other : d.offices, items: groups.other },
  ].filter((s) => s.items.length);

  function pick(t: SendTarget) {
    if (!t.ready || busy || t.id === target) return;
    target = t.id;
    onPick(t, false);
  }
  function submit() { if (can) onSend(); }
</script>

<form class="st" on:submit|preventDefault={submit} aria-label={d.title}>
  {#if projects.length}
    <label class="f">
      <span>{d.project}</span>
      <select bind:this={projectEl} bind:value={project} disabled={busy}>
        {#if allowNone || !project}<option value="">{d.no_project}</option>{/if}
        {#each projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
      </select>
    </label>
  {/if}

  {#if targets.length}
    <div class="list" role="radiogroup" aria-label={d.title}>
      {#each sections as s (s.id)}
        {#if s.id === 'other' && groups.own.length}
          <button type="button" class="more" aria-expanded={otherOpen} on:click={() => (showOther = !otherOpen)} disabled={otherOpen && !showOther}>
            {fill(d.show_other, { n: s.items.length })}<i aria-hidden="true">{otherOpen ? '−' : '+'}</i>
          </button>
        {:else}
          <span class="sec">{s.title}</span>
        {/if}
        {#if s.id !== 'other' || otherOpen}
          {#each s.items as t (t.id)}
            <button type="button" role="radio" class="opt" aria-checked={t.id === target} class:on={t.id === target} disabled={!t.ready || busy} style="--h: {t.hue ?? '#22D3EE'}" on:click={() => pick(t)}>
              <i class="dot" aria-hidden="true"></i>
              <span class="n">{t.name}{#if tagOf(t, d)}<small class:warn={t.unattended}>{tagOf(t, d)}</small>{/if}</span>
              {#if keys && t.ready && order.indexOf(t.id) < 9}<kbd aria-hidden="true">{order.indexOf(t.id) + 1}</kbd>{/if}
            </button>
          {/each}
        {/if}
      {/each}
    </div>
  {/if}

  {#if (chosen?.repos?.length ?? 0) > 1}
    <label class="f">
      <span>{d.repo}</span>
      <select bind:value={repo} disabled={busy} required>
        <option value="" disabled>…</option>
        {#each chosen?.repos ?? [] as r (r)}<option value={r}>{r}</option>{/each}
      </select>
    </label>
  {/if}

  {#if chosen && chosen.via !== 'manual'}
    <label class="f" for="st-note-{uid}"><span>{d.note_label}</span>
      <textarea id="st-note-{uid}" rows="2" bind:value={note} placeholder={d.note} disabled={busy}></textarea>
    </label>
  {/if}

  <p class="what" aria-live="polite">
    {#if chosen}{what}{#if projectName && !chosen.own && chosen.via === 'lead'}<em>{fill(d.not_own, vars)}</em>{/if}
    {:else if !targets.some((t) => t.ready)}{d.empty}{/if}
  </p>
  {#if error}<p class="err" role="alert">{#each error.split(/(https?:\/\/\S+)/) as part, i}{#if i % 2}<a href={part} target="_blank" rel="noopener noreferrer">{part}</a>{:else}{part}{/if}{/each}</p>{/if}

  {#if !inline}
    <div class="row">
      <button class="go" disabled={!can}>{busy ? d.sending : label}</button>
      {#if onCancel}<button type="button" class="ghost" on:click={onCancel} disabled={busy}>{d.cancel}</button>{/if}
    </div>
  {/if}
</form>

<style>
  .st { display: grid; gap: 9px; padding: 12px; border-radius: 12px; text-align: left; border: 1px solid color-mix(in srgb, #22D3EE 32%, var(--border, #252a3a));
    background: color-mix(in srgb, #22D3EE 4%, var(--surface-1, #10131f)); font-family: var(--font-body, inherit); }
  .f { display: grid; gap: 4px; min-width: 0; }
  .f > span, .sec, .more { font: 700 10.5px var(--font-display, inherit); letter-spacing: .07em; text-transform: uppercase; color: var(--text-2, #a5abc0); }
  select, textarea { width: 100%; box-sizing: border-box; min-width: 0; padding: 7px 9px; border-radius: 9px; border: 1px solid var(--border-h, #353b50);
    background: var(--surface-2, #171b29); color: var(--text-1, #eef1fb); font: 500 13px var(--font-body, inherit); }
  select { min-height: 34px; }
  textarea { resize: vertical; min-height: 50px; line-height: 1.45; }
  .list { display: grid; gap: 3px; max-height: 300px; overflow: auto; }
  .sec { padding: 3px 0 1px; }
  .more { display: flex; justify-content: space-between; align-items: center; min-height: 30px; padding: 3px 9px 3px 0; border: 0; background: none; text-align: left; cursor: pointer; }
  .more i { font-style: normal; font-size: 15px; }
  .more:disabled { cursor: default; } .more:disabled i { visibility: hidden; }
  .more:hover:not(:disabled) { color: var(--text-1, #eef1fb); }
  .opt { display: flex; align-items: center; gap: 9px; min-height: 36px; padding: 6px 9px; border-radius: 9px; border: 1px solid transparent; background: none;
    color: var(--text-1, #eef1fb); font: 600 13px var(--font-body, inherit); text-align: left; cursor: pointer; }
  .opt:hover:not(:disabled) { background: var(--surface-2, #171b29); }
  .opt.on { border-color: color-mix(in srgb, var(--h) 60%, transparent); background: color-mix(in srgb, var(--h) 12%, var(--surface-2, #171b29)); }
  .opt:disabled { opacity: .55; cursor: not-allowed; }
  .dot { flex: none; width: 13px; height: 13px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--h) 65%, var(--border-h, #353b50)); box-sizing: border-box; }
  .on .dot { border-color: var(--h); background: radial-gradient(circle, var(--h) 0 3px, transparent 3.5px); }
  .n { flex: 1; min-width: 0; line-height: 1.3; overflow-wrap: anywhere; }
  .n small { display: block; font-size: 11.5px; font-weight: 500; color: var(--text-2, #a5abc0); }
  .n small.warn { color: #fcd34d; }
  kbd { font: 700 9.5px var(--font-mono, monospace); color: var(--text-3, #7a8099); border: 1px solid currentColor; border-radius: 4px; padding: 0 3px; }
  .what { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--text-2, #a5abc0); overflow-wrap: anywhere; }
  .what:empty { display: none; }
  .what em { display: block; font-style: normal; color: #fcd34d; }
  .err { margin: 0; font-size: 12.5px; line-height: 1.45; color: #fda4af; overflow-wrap: anywhere; } .err a { color: inherit; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; }
  .go { flex: 1; min-height: 38px; padding: 6px 12px; border-radius: 9px; cursor: pointer; color: #1a1306; font: 700 13px var(--font-display, inherit);
    background: linear-gradient(180deg, #F5C451, var(--gold, #D4A84B)); border: 1px solid color-mix(in srgb, var(--gold, #D4A84B) 70%, white); }
  .go:disabled { opacity: .5; cursor: default; }
  .ghost { min-height: 38px; padding: 0 12px; border-radius: 9px; border: 1px solid var(--border-h, #353b50); background: none; color: var(--text-1, #eef1fb); font: 600 12.5px var(--font-display, inherit); cursor: pointer; }
  button:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid var(--gold, #D4A84B); outline-offset: 1px; }
</style>
