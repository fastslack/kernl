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
  /** The target to start on when the project has no main office, or the item's own way out (targets.ts, pickTarget). */
  export let prefer = '';
  /** The office that asked: not offered first. */
  export let avoid = '';
  /** Where the project's main office is set: linked when it has none. */
  export let homeHref = '';
  export let repo = '';
  export let note = '';
  /** What the note is for, when it is not the plain optional one. */
  export let noteHint = '';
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
      const next = keep ? target : pickTarget(targets, { prefer, avoid, current: project === lastProject ? target : '' });
      lastProject = project;
      if (next !== target) { target = next; const t = targets.find((x) => x.id === next); if (t) onPick(t, true); }
    }
  }
  $: chosen = targets.find((t) => t.id === target);
  $: if (chosen?.repos?.length && !chosen.repos.includes(repo)) repo = chosen.repo && chosen.repos.includes(chosen.repo) ? chosen.repo : chosen.repos.length === 1 ? chosen.repos[0] : '';
  $: if (chosen && !chosen.repos?.length && repo) repo = '';
  $: otherOpen = showOther || !groups.own.length;
  // One line of choices: the project's offices, what is not an office, and the picked one when it is from elsewhere.
  $: line = [...groups.own, ...groups.rest, ...(otherOpen ? [] : groups.other.filter((t) => t.id === target))];
  $: hasHome = targets.some((t) => t.home);
  $: needsRepo = (chosen?.repos?.length ?? 0) > 1 && !repo;
  $: can = !!chosen?.ready && !needsRepo && !busy;
  $: vars = { t: chosen?.name ?? '', p: projectName };
  $: what = !chosen ? '' : chosen.hint ? chosen.hint
    : chosen.via === 'issue' ? fill(d.via_issue, vars)
    : chosen.via === 'repo' ? fill(chosen.unattended ? d.via_repo_unattended : d.via_repo, vars)
    : chosen.via === 'lead' ? fill(projectName ? d.via_lead_project : d.via_lead, vars) : '';
  $: label = !chosen ? d.pick : chosen.via === 'manual' ? (approve ? fill(d.approve_only, vars) : chosen.name) : fill(approve ? d.approve : d.send, vars);
  const tagOf = (t: SendTarget, dict: typeof d) => (t.noLead ? dict.no_lead : !t.ready ? t.why ?? '' : t.unattended ? dict.unattended : t.paused ? dict.paused : '');
  function pick(t: SendTarget) {
    if (!t.ready || busy || t.id === target) return;
    target = t.id;
    onPick(t, false);
  }
  function submit() { if (can) onSend(); }
</script>

<form class="st" on:submit|preventDefault={submit} aria-label={d.title}>
  {#if projects.length}
    <label class="l" for="st-project-{uid}">{d.project}</label>
    <div class="c">
      <select id="st-project-{uid}" bind:this={projectEl} bind:value={project} disabled={busy}>
        {#if allowNone || !project}<option value="">{d.no_project}</option>{/if}
        {#each projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
      </select>
      {#if homeHref && project && targets.length && !hasHome}<a href={homeHref}>{fill(d.set_home, vars)}</a>{/if}
    </div>
  {/if}

  {#if targets.length}
    <span class="l" id="st-to-{uid}">{d.title}</span>
    <div class="c" role="radiogroup" aria-labelledby="st-to-{uid}">
      {#each otherOpen ? [...line, ...groups.other] : line as t (t.id)}
        {@const tag = tagOf(t, d)}
        <button type="button" role="radio" class="opt" aria-checked={t.id === target} class:on={t.id === target} disabled={!t.ready || busy} style="--h: {t.hue ?? '#22D3EE'}"
          title={[t.name, t.home ? fill(d.home, vars) : '', tag].filter(Boolean).join(' · ')} on:click={() => pick(t)}>
          {#if t.home}<svg viewBox="0 0 24 24" width="13" height="13" role="img" aria-label={fill(d.home, vars)}><path d="M12 3 2.5 11H5v9h5v-6h4v6h5v-9h2.5z" fill="currentColor" /></svg>
          {:else}<i class="dot" aria-hidden="true"></i>{/if}
          <span class="n">{t.name}</span>
          {#if tag}<small class:warn={t.unattended}>{tag}</small>{/if}
          {#if keys && t.ready && order.indexOf(t.id) < 9}<kbd aria-hidden="true">{order.indexOf(t.id) + 1}</kbd>{/if}
        </button>
      {/each}
      {#if groups.own.length && groups.other.length}
        <button type="button" class="more" aria-expanded={otherOpen} on:click={() => (showOther = !showOther)}>{showOther ? d.less : fill(d.show_other, { n: groups.other.length })}</button>
      {/if}
    </div>
  {/if}

  {#if (chosen?.repos?.length ?? 0) > 1}
    <label class="l" for="st-repo-{uid}">{d.repo}</label>
    <div class="c">
      <select id="st-repo-{uid}" bind:value={repo} disabled={busy} required>
        <option value="" disabled>…</option>
        {#each chosen?.repos ?? [] as r (r)}<option value={r}>{r}</option>{/each}
      </select>
    </div>
  {/if}

  {#if chosen && chosen.via !== 'manual'}
    <label class="l" for="st-note-{uid}">{d.note_label}</label>
    <textarea id="st-note-{uid}" rows="1" bind:value={note} placeholder={noteHint || d.note} disabled={busy}></textarea>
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
  /* One grid for the whole form: the labels in a column, the controls in the other, every line 24px high. */
  .st { --line: 24px; display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 10px; padding: 6px 8px; border-radius: 8px; text-align: left;
    border: 1px solid color-mix(in srgb, #22D3EE 26%, var(--border, #252a3a)); background: color-mix(in srgb, #22D3EE 4%, var(--surface-1, #10131f)); font: 500 11.5px/16px var(--font-body, inherit); }
  .l { font-size: 11.5px; line-height: var(--line); color: var(--text-2, #a5abc0); white-space: nowrap; }
  .c { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; max-height: 136px; overflow: auto; }
  .c a { font-size: 11.5px; color: #93c5fd; }
  select, textarea { box-sizing: border-box; min-width: 0; max-width: 100%; border-radius: 6px; border: 1px solid var(--border-h, #353b50);
    background: var(--surface-2, #171b29); color: var(--text-1, #eef1fb); font: inherit; }
  select { height: var(--line); min-height: 0; padding-block: 0; }
  textarea { width: 100%; height: var(--line); min-height: var(--line); max-height: 140px; padding: 3px 8px; resize: vertical; }
  @supports (field-sizing: content) { textarea { height: auto; field-sizing: content; resize: none; } }
  .opt, .more { box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; height: var(--line); max-width: 100%; padding: 0 7px; border-radius: 6px; font: inherit; cursor: pointer; }
  .opt { border: 1px solid var(--border-h, #353b50); background: var(--surface-2, #171b29); color: var(--text-1, #eef1fb); font: 600 12px var(--font-display, inherit); }
  .opt:hover:not(:disabled) { border-color: color-mix(in srgb, var(--h) 60%, var(--border-h, #353b50)); }
  .opt.on { font-weight: 800; border-color: var(--h); background: color-mix(in srgb, var(--h) 20%, var(--surface-2, #171b29)); }
  .opt:disabled { opacity: .55; cursor: not-allowed; }
  .opt svg { flex: none; color: color-mix(in srgb, var(--h) 75%, white); }
  .dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--h); }
  .n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .opt small { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; font-weight: 500; color: var(--text-2, #a5abc0); }
  .opt small.warn { color: #fcd34d; }
  .more { border: 1px dashed var(--border-h, #353b50); background: none; color: var(--text-2, #a5abc0); }
  .more:hover { color: var(--text-1, #eef1fb); }
  kbd { font: 500 10px var(--font-mono, monospace); color: var(--text-2, #a5abc0); }
  .what, .err, .row { grid-column: 1 / -1; margin: 0; }
  .what { font-size: 11px; color: var(--text-2, #a5abc0); overflow-wrap: anywhere; }
  .what:empty { display: none; }
  .what em { display: block; font-style: normal; color: #fcd34d; }
  .err { font-size: 11.5px; color: #fda4af; overflow-wrap: anywhere; } .err a { color: inherit; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; }
  .go { flex: 1; min-height: 26px; padding: 3px 12px; border-radius: 7px; cursor: pointer; color: #1a1306; font: 700 12px var(--font-display, inherit);
    background: linear-gradient(180deg, #F5C451, var(--gold, #D4A84B)); border: 1px solid color-mix(in srgb, var(--gold, #D4A84B) 70%, white); }
  .go:disabled { opacity: .5; cursor: default; }
  .ghost { min-height: 26px; padding: 0 12px; border-radius: 7px; border: 1px solid var(--border-h, #353b50); background: none; color: var(--text-1, #eef1fb); font: 600 12px var(--font-display, inherit); cursor: pointer; }
  button:focus-visible, select:focus-visible, textarea:focus-visible, a:focus-visible { outline: 2px solid var(--gold, #D4A84B); outline-offset: -1px; }
  @media (pointer: coarse) { .st { --line: 40px; } kbd { display: none; } textarea { padding-block: 10px; } .go, .ghost { min-height: 42px; } }
</style>
