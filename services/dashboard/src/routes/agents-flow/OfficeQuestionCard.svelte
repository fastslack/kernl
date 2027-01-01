<!--
  OfficeQuestionCard — one question an agent pinned for the operator: who asks,
  what, the chief's reason for escalating it, the four options and a free
  answer. Rendered in the chief's office twice (the "needs you" strip and the
  Questions tab), so it is one component; the writes stay with the panel,
  which owns the list, and arrive here as callbacks.
-->
<script lang="ts">
  import Title from '$lib/inbox/Title.svelte';
  import { titleParts } from '$lib/inbox/title.js';
  import { t, settledLocale } from '$lib/i18n/index.js';
  import { questionTexts, textKey, wantText } from '$lib/office/question-texts.js';
  import { parseDescription } from '$lib/settings-links';
  import { fmtRelTime } from '$lib/display-format.js';
  import { firstUrlIn, urlForOption } from '$lib/agent-helpers.js';
  import { onDestroy } from 'svelte';
  import { agentFlowEvents } from '$lib/stores.js';
  import { opinionStepLabel } from '$lib/opinion-progress.js';
  import { opinionChoice } from '$lib/office/opinion-send.js';
  import type { AgeBucket } from '$lib/office/question-age.js';
  import { isTakeLabel } from '$lib/office/question-batches.js';
  import type { PendingQuestion, QuestionOpinion } from './world-types.js';

  export let q: PendingQuestion;
  export let agentName: string;
  export let color: string;
  export let busy = false;
  /** Resolves false when the kernel refused the answer: the card says so instead of doing nothing. */
  export let onAnswer: (q: PendingQuestion, idx: number, opt: { label: string; value?: string; url?: string }) => Promise<boolean> | void;
  export let onDismiss: (q: PendingQuestion) => void;
  export let onFree: (q: PendingQuestion, text: string) => Promise<boolean>;
  /** "Lo veo yo": the work is the operator's; the question moves to "Te toca". */
  export let onTake: (q: PendingQuestion) => Promise<boolean> | void = () => {};
  /** "Listo": the operator did the work (optional note). */
  export let onDone: (q: PendingQuestion, note: string) => Promise<boolean> | void = () => {};
  /** Every question open right now: what the opinion's "also settles" may point at. */
  export let others: PendingQuestion[] = [];
  export let nameOf: (agentId: string) => string = (id) => id.slice(0, 8);
  /** Sends the opinion's answer to the checked "also settles" questions, each with its own choice. */
  export let onAlso: (items: Array<{ q: PendingQuestion; choice: Record<string, unknown> }>) => Promise<void> | void = () => {};

  /** How long it has waited (question-age.ts), when the list groups by age: drives the accent and the fold. */
  export let age: AgeBucket | null = null;
  /** "hace 9 s", "19 días": the wait, already worded; empty = the plain relative time. */
  export let waitLabel = '';
  /** Absolute time the wait started, for the tooltip. */
  export let waitTitle = '';

  // Read in the operator's language; everything that is sent goes by the original.
  let original = false;
  $: wantText(q, $settledLocale, true);
  $: textOf = (of: PendingQuestion) => { const x = $questionTexts[textKey(of, $settledLocale)]; return x && x !== 'loading' ? x : null; };
  $: loadingText = $questionTexts[textKey(q, $settledLocale)] === 'loading';
  $: own = textOf(q);
  $: words = original ? null : own;
  $: asked = words?.question ?? q.question;
  $: labelOf = (i: number): string => words?.options[i] ?? q.options[i]?.label ?? '';

  let free = '';
  let doneNote = '';
  /** A stale card starts folded to one line; opening it shows every action. */
  let expanded = false;
  $: collapsed = age === 'stale' && !expanded;
  $: owed = q.status === 'owed';
  // Owed: every option stays in sight, the chosen one marked; picking another changes the choice. -1 = "I'll handle it".
  $: chosenIdx = owed ? q.selected_index ?? -1 : -1;
  // The asker already offers the take button as one of its options: it is not drawn a second time.
  $: hasTakeOption = q.options.some((o) => isTakeLabel(o.label));
  $: guardEscalated = !!q.chief_note?.startsWith('escalada: la respuesta dejaba trabajo al operador');
  // What the chief would have answered: the text after "propuesta del Chief:".
  $: chiefProposal = guardEscalated ? (q.chief_note?.split('propuesta del Chief:')[1] ?? '').trim() : '';
  $: ctxUrl = firstUrlIn(q.context);
  /** The one gold button is the AI's pick; with no opinion every option reads the same, so none is pushed. */
  $: mainIdx = pick ?? -1;

  async function submitFree(): Promise<void> {
    const text = free.trim();
    if (!text || busy) return;
    sendFailed = false;
    if (await onFree(q, text)) free = '';
    else sendFailed = true;
  }

  // The AI's own take, offered as a fifth option. Asking starts the kernel's
  // read-only investigator (it reads the issue, the MR, the code and git) and
  // answers nothing; taking it sends the opinion. The opinion is kept on the
  // question, so it comes back after a reload.
  type OpinionStatus = '' | 'running' | 'ready' | 'failed';
  interface OpinionState { status: OpinionStatus; run_id: string; opinion: QuestionOpinion | null; reason?: string; detail?: string }
  let opStatus: OpinionStatus = q.opinion_status ?? '';
  let runId = q.opinion_run_id ?? '';
  let opinion: QuestionOpinion | null = q.opinion_status === 'ready' ? q.opinion ?? null : null;
  let opinionError = '';
  /** Why there is no opinion, as the kernel classified it: drives the sentence shown. */
  let opinionReason: 'no_answer' | 'unavailable' | '' = '';
  let starting = false;
  let copied = false;
  if (q.opinion_status === 'failed') failedFrom(q.opinion_error ?? '');

  $: opinionLoading = starting || opStatus === 'running';
  $: pick = opinion?.matches_option ?? null;
  $: evidence = opinion?.evidence ?? [];
  // Only the ones still open: an answered one drops out of the list by itself.
  $: also = (opinion?.also_answers ?? [])
    .map((a) => ({ a, other: others.find((o) => o.id === a.question_id && o.id !== q.id) }))
    .filter((x): x is { a: typeof x.a; other: PendingQuestion } => !!x.other);
  let alsoOff: Record<string, boolean> = {};
  let alsoSending = false;
  $: alsoChecked = also.filter((x) => !alsoOff[x.other.id]);
  async function sendAlso(): Promise<void> {
    if (alsoSending || alsoChecked.length === 0) return;
    alsoSending = true;
    try {
      await onAlso(alsoChecked.map(({ a, other }) => ({
        q: other,
        choice: a.option !== null && other.options[a.option] ? { kind: 'option', index: a.option } : { kind: 'free', text: a.answer },
      })));
    } finally {
      alsoSending = false;
    }
  }

  function failedFrom(raw: string): void {
    const [reason, ...rest] = raw.split(': ');
    opinionReason = reason === 'unavailable' ? 'unavailable' : 'no_answer';
    opinionError = rest.join(': ') || raw || 'failed';
  }

  function apply(st: OpinionState): void {
    opStatus = st.status;
    runId = st.run_id;
    if (st.status === 'ready') { opinion = st.opinion; opinionError = ''; opinionReason = ''; }
    else if (st.status === 'failed') { opinion = null; opinionReason = st.reason === 'unavailable' ? 'unavailable' : 'no_answer'; opinionError = st.detail || 'failed'; }
  }

  async function askOpinion(): Promise<void> {
    if (opinionLoading) return;
    starting = true;
    opinion = null;
    opinionError = '';
    opinionReason = '';
    try {
      const res = await fetch(`/api/agents/questions/${q.id}/opinion`, { method: 'POST' });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.state) {
        opinionReason = body?.reason === 'no_answer' ? 'no_answer' : 'unavailable';
        throw new Error(body?.detail ?? body?.error ?? `HTTP ${res.status}`);
      }
      apply(body.state);
    } catch (e) {
      // The raw text is for "see details"; the card says what happened and what to do.
      opinionError = e instanceof Error ? e.message : String(e);
      if (!opinionReason) opinionReason = 'unavailable';
      opStatus = 'failed';
    } finally {
      starting = false;
    }
  }

  async function refresh(): Promise<void> {
    try {
      const res = await fetch(`/api/agents/questions/${q.id}/opinion`);
      const body = await res.json().catch(() => null);
      if (res.ok && body?.state) apply(body.state);
    } catch { /* the next tick tries again */ }
  }

  // While it runs: its steps arrive on the agents.flow socket (newest first);
  // its end does too, and a slow poll covers a socket that missed it.
  $: liveSteps = opStatus === 'running' && runId
    ? $agentFlowEvents.filter((e) => e.event === 'agent:flow:step' && e.data.run_id === runId && e.data.type === 'tool_call')
    : [];
  $: stepLabel = liveSteps.length ? opinionStepLabel(liveSteps[0].data.tool_name, liveSteps[0].data.content_preview) : null;
  $: endedLive = opStatus === 'running' && !!runId && $agentFlowEvents.some((e) =>
    (e.event === 'agent:flow:run_completed' && e.data.run_id === runId) ||
    (e.event === 'agent:flow:question_opinion' && e.data.question_id === q.id));
  $: if (endedLive) void refresh();
  let poll: ReturnType<typeof setInterval> | null = null;
  $: if (opStatus === 'running' && !poll) poll = setInterval(refresh, 10_000);
  $: if (opStatus !== 'running' && poll) { clearInterval(poll); poll = null; }
  onDestroy(() => { if (poll) clearInterval(poll); });

  /** Set when an answer from this card did not land; cleared on the next try. */
  let sendFailed = false;
  async function sent(r: Promise<boolean> | boolean | void): Promise<void> {
    sendFailed = false;
    if ((await r) === false) sendFailed = true;
  }

  function takeOpinion(): void {
    if (!opinion || busy) return;
    const c = opinionChoice(q, opinion);
    void sent(c.kind === 'option' ? onAnswer(q, c.index, q.options[c.index]) : onFree(q, c.text));
  }

  async function copyAnswer(): Promise<void> {
    if (!opinion) return;
    try {
      await navigator.clipboard.writeText(opinion.answer);
      copied = true;
      setTimeout(() => { copied = false; }, 1500);
    } catch { /* clipboard blocked: the text is on screen to select */ }
  }
  /** What is asked, when the question repeats its ticket after the title. */
  // A question of several lines: the first one is the title, the rest reads below it as written (a publish's changes).
  $: lines = asked.trim().split('\n');
  $: ask = [titleParts(lines[0]).ask, lines.slice(1).join('\n').trim()].filter(Boolean).join('\n');
</script>

<div class="ol-card bq-card" style:--oc={color} class:bq-fresh={age === 'fresh'} class:bq-week={age === 'week'} class:bq-stale={age === 'stale'}
     class:bq-folded={collapsed}>
  <div class="bq-head">
    <span class="ol-mark bq-mark" aria-hidden="true">{agentName.slice(0, 2).toUpperCase()}</span>
    <span class="bq-from">{agentName}</span>
    {#if q.project?.name}<span class="bq-project" title={q.project.name}>· {q.project.name}</span>{/if}
    {#if age === 'fresh'}<span class="ol-chip bq-pill" style="--c:#6ee7a8"><i aria-hidden="true"></i>{$t('office.q_age.new_badge')}</span>{/if}
    {#if age && owed}<span class="ol-chip bq-pill" style="--c:#f0b874"><i aria-hidden="true"></i>{$t('office.q_age.owed_badge')}</span>{/if}
    {#if age === 'stale'}
      <span class="ol-chip soft bq-pill bq-pill-old" style="--c:#8b90af" title={waitTitle}>{$t('office.q_age.old_badge', { d: waitLabel })}</span>
    {:else}
      <span class="bq-time" class:bq-time-fresh={age === 'fresh'} title={waitTitle}>
        {waitLabel ? $t('office.q_age.ago', { d: waitLabel }) : fmtRelTime(owed && q.owed_at ? q.owed_at : q.created_at)}
      </span>
    {/if}
    {#if age === 'stale'}
      <button class="ol-btn ghost bq-fold" type="button" aria-expanded={expanded} on:click={() => (expanded = !expanded)}>
        {expanded ? $t('office.q_age.collapse') : $t('office.q_age.expand')}
      </button>
    {/if}
    <button class="bq-dismiss" title={$t('office.chief.q_dismiss')} aria-label={$t('office.chief.q_dismiss')}
            on:click={() => onDismiss(q)} disabled={busy}>×</button>
  </div>
  {#if collapsed}
    <button class="bq-question bq-question-folded" type="button" on:click={() => (expanded = true)}
            title={$t('office.q_age.expand')}>{words?.question ?? q.question}</button>
  {:else}
  <div class="bq-question"><Title title={lines[0]} /></div>
  {#if ask}<p class="bq-ask">{ask}</p>{/if}
  {#if loadingText}
    <div class="bq-lang" role="status">{$t('office.chief.q_translating')}</div>
  {:else if own}
    <button class="bq-lang bq-lang-btn" type="button" on:click={() => (original = !original)}>{$t(original ? 'office.chief.q_translation' : 'office.chief.q_original')}</button>
  {/if}
  {#if owed}
    {#if chosenIdx < 0}<div class="bq-chose">{$t('office.chief.you_chose', { opt: q.selected_option ?? '' })}</div>{/if}
    <div class="bq-owed-help">{$t('office.chief.owed_help')}</div>
  {/if}
  {#if guardEscalated}
    <div class="bq-chief-note">
      {$t('office.chief.escalated_guard')}{#if chiefProposal} — {$t('office.chief.chief_proposal')}: {chiefProposal}{/if}
    </div>
  {:else if q.chief_note}
    <div class="bq-chief-note">{$t('office.chief.q_escalated')}: {words?.note || q.chief_note}</div>
  {/if}
  {#if q.context}
    <details class="bq-context">
      <summary>{$t('office.chief.q_context')}</summary>
      <div class="bq-context-body">{words?.context || q.context}</div>
    </details>
  {/if}
  {#if ctxUrl}
    <a class="ol-chip soft bq-direct-link" style="--c:#3dd6c8" href={ctxUrl} target="_blank" rel="noopener noreferrer" title={ctxUrl}>
      <i aria-hidden="true"></i>🔗 {new URL(ctxUrl).host}
    </a>
  {/if}
  <div class="bq-options">
    {#each q.options as opt, i (i)}
      {@const optUrl = urlForOption(q, opt)}
      <button class="ol-btn bq-option" class:ghost={i !== mainIdx} class:bq-option-link={!!optUrl} class:bq-option-pick={pick === i}
              class:bq-option-chosen={chosenIdx === i} aria-pressed={owed ? chosenIdx === i : undefined}
              on:click={() => sent(!opt.task && isTakeLabel(opt.label) ? onTake(q) : onAnswer(q, i, opt))}
              disabled={busy || chosenIdx === i}
              title={pick === i && opinion?.reasoning ? opinion.reasoning : optUrl ? `Opens ${optUrl}` : labelOf(i)}>
        <span class="bq-option-idx">{i + 1}</span>
        <span class="bq-option-lbl">{labelOf(i)}</span>
        {#if chosenIdx === i}<span class="bq-chosen-tag">✓ {$t('office.chief.chosen_tag')}</span>{/if}
        {#if pick === i}<span class="bq-pick-tag">{opinion?.extends_option ? '+' : ''}{$t('office.chief.q_opinion_pick')}</span>{/if}
        {#if optUrl}<span class="bq-option-linkico" aria-hidden="true">↗</span>{/if}
      </button>
    {/each}

    {#if !owed}
      {#if !hasTakeOption}
        <button class="ol-btn ghost bq-option bq-take" type="button" on:click={() => onTake(q)} disabled={busy}>
          <span class="bq-option-lbl">{$t('office.chief.take_it')}</span>
        </button>
      {/if}
    {:else}
      <div class="bq-done-row">
        <input class="bq-free-input" placeholder={$t('office.chief.done_note')} bind:value={doneNote} disabled={busy}
               aria-label={$t('office.chief.done_note')} />
        <button class="ol-btn ghost bq-option bq-done" type="button" on:click={() => sent(onDone(q, doneNote))} disabled={busy}>
          <span class="bq-option-lbl">{$t('office.chief.done')}</span>
        </button>
      </div>
    {/if}

    {#if sendFailed && !busy}
      <div class="bq-opinion-err" role="alert"><p>{$t('office.chief.q_send_failed')}</p></div>
    {/if}

    {#if opinion}
      <div class="bq-opinion" aria-live="polite">
        <div class="bq-opinion-head">
          <span class="bq-option-idx bq-ai-idx">{pick !== null ? pick + 1 : q.options.length + 1}</span>
          <span class="bq-opinion-title">
            {pick === null ? $t('office.chief.q_opinion_label')
              : opinion.extends_option ? $t('office.chief.q_opinion_extends', { n: pick + 1 })
              : $t('office.chief.q_opinion_matches', { n: pick + 1 })}
          </span>
          <span class="bq-verified" class:bq-verified-no={evidence.length === 0}>
            {evidence.length ? $t('office.chief.q_opinion_verified', { n: evidence.length }) : $t('office.chief.q_opinion_not_verified')}
          </span>
        </div>
        <p class="bq-opinion-answer">{opinion.answer}</p>
        {#if opinion.reasoning}<p class="bq-opinion-why">{opinion.reasoning}</p>{/if}
        {#if opinion.needs_human?.length}
          <div class="bq-op-human">
            <span class="bq-op-label">{$t('office.chief.q_opinion_needs_human')}</span>
            <ul>{#each opinion.needs_human as h (h)}<li>{#each parseDescription(h) as tk}{#if tk.kind === 'link'}<a href={tk.href} target="_blank" rel="noopener noreferrer">{tk.text}</a>{:else}{tk.text}{/if}{/each}</li>{/each}</ul>
          </div>
        {/if}
        {#if also.length}
          <div class="bq-op-also">
            <span class="bq-op-label">{$t('office.chief.also_title', { n: String(also.length) })}</span>
            {#each also as { a, other } (other.id)}
              <label class="bq-also-row" title={a.why}>
                <input type="checkbox" checked={!alsoOff[other.id]}
                       on:change={(e) => (alsoOff = { ...alsoOff, [other.id]: !e.currentTarget.checked })} />
                <span class="bq-also-q"><b>{nameOf(other.from_agent_id)}</b> · {(textOf(other)?.question ?? other.question).split('\n')[0]}</span>
                <span class="bq-also-a">→ {a.option !== null && other.options[a.option] ? textOf(other)?.options[a.option] ?? other.options[a.option].label : `${$t('office.chief.also_free')}: ${a.answer}`}</span>
              </label>
            {/each}
            <button class="ol-btn ghost bq-sm bq-also-send" type="button" on:click={sendAlso}
                    disabled={alsoSending || alsoChecked.length === 0 || busy}>
              {alsoSending ? '…' : $t('office.chief.also_send', { n: String(alsoChecked.length) })}
            </button>
          </div>
        {/if}
        {#if evidence.length || opinion.unverified?.length}
          <details class="bq-op-evidence">
            <summary>{$t('office.chief.q_opinion_evidence', { n: evidence.length })}{#if opinion.unverified?.length} · ⚠ {opinion.unverified.length}{/if}</summary>
            {#if evidence.length}<ul>{#each evidence as ev (ev)}<li>{ev}</li>{/each}</ul>{/if}
            {#if opinion.unverified?.length}
              <span class="bq-op-label bq-op-warn">{$t('office.chief.q_opinion_unverified')}</span>
              <ul class="bq-op-warn">{#each opinion.unverified as u (u)}<li>{u}</li>{/each}</ul>
            {/if}
          </details>
        {/if}
        <div class="bq-opinion-actions">
          <button class="ol-btn ghost bq-sm" type="button" on:click={copyAnswer}>{copied ? $t('office.chief.q_opinion_copied') : $t('office.chief.q_opinion_copy')}</button>
          <button class="ol-btn ghost bq-sm" type="button" on:click={askOpinion} disabled={opinionLoading || busy}>
            {opinionLoading ? $t('office.chief.q_opinion_loading') : $t('office.chief.q_opinion_retry')}
          </button>
          <button class="ol-btn bq-sm bq-opinion-send" type="button" on:click={takeOpinion} disabled={busy || opinionLoading}>{$t('office.chief.q_opinion_send')}</button>
        </div>
      </div>
    {:else}
      <button class="bq-ask-ai" type="button" on:click={askOpinion} disabled={opinionLoading || busy}>
        <span class="bq-option-idx bq-ai-idx">{q.options.length + 1}</span>
        {#if opinionLoading}
          <span class="bq-spin" aria-hidden="true"></span>
          <span class="bq-step">{stepLabel ? $t(stepLabel.key, stepLabel.params) : $t('office.chief.q_opinion_loading')}</span>
          {#if liveSteps.length}<span class="bq-step-n">{$t('office.chief.q_opinion_steps', { n: liveSteps.length })}</span>{/if}
        {:else}
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>
          {$t('office.chief.q_opinion_ask')}
        {/if}
      </button>
      {#if opinionError && !opinionLoading}
        <div class="bq-opinion-err" role="alert">
          <p>{$t(opinionReason === 'no_answer' ? 'office.chief.q_opinion_no_answer' : 'office.chief.q_opinion_unavailable')}</p>
          <div class="bq-opinion-err-actions">
            <button type="button" class="ol-btn ghost bq-sm" on:click={askOpinion} disabled={opinionLoading || busy}>{$t('office.chief.q_opinion_try_again')}</button>
            {#if opinionReason === 'unavailable'}<a class="bq-opinion-link" href="/settings?section=ai&card=providers">{$t('office.chief.q_opinion_open_ai')}</a>{/if}
            <details class="bq-opinion-detail">
              <summary>{$t('office.chief.q_opinion_details')}</summary>
              <pre>{opinionError}</pre>
            </details>
          </div>
        </div>
      {/if}
    {/if}
  </div>
  <form class="bq-free" on:submit|preventDefault={submitFree}>
    <input class="bq-free-input" placeholder={$t('office.chief.q_other')} bind:value={free} disabled={busy}
           aria-label={$t('office.chief.q_other')} />
    <button class="ol-btn ghost bq-sm bq-free-send" type="submit" disabled={busy || !free.trim()}>{$t('office.chief.q_send')}</button>
  </form>
  {/if}
</div>

<style>
  /* The card, chips, buttons and the office mark are the office look (ol-card / ol-chip / ol-btn / ol-mark);
     what is left here is the card's own anatomy: age accents, the options grid and the AI's opinion. */
  .bq-card{ gap:6px; padding:10px 12px; border-left:3px solid color-mix(in srgb, var(--oc) 70%, transparent); }
  .bq-head{ display:flex; align-items:center; gap:8px; min-width:0; font:600 10.5px var(--font-body); color:var(--text-2); }
  .bq-mark{ width:24px; height:24px; border-radius:7px; font-size:9.5px; }
  .bq-from{ font:700 12.5px var(--font-display); color:var(--text-1); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  /* Which project the question is about: an office like Growth asks for several. */
  .bq-project{ color:#f5c86b; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .bq-pill{ height:18px; padding:0 7px; font-size:8.5px; }
  .bq-time{ margin-left:auto; color:var(--text-3); font-size:10px; white-space:nowrap; font-variant-numeric:tabular-nums; }
  .bq-pill-old{ margin-left:auto; }
  .bq-time-fresh{ color:#6ee7a8; }
  /* Age (question-age.ts): fresh ones loud, a week old quieter, stale ones folded. */
  .bq-card.bq-fresh{ border-color:color-mix(in srgb, #6ee7a8 45%, var(--border)); border-left-color:#6ee7a8; box-shadow:0 8px 22px -14px #6ee7a8; }
  .bq-card.bq-week{ border-left-color:color-mix(in srgb, var(--oc) 40%, transparent); }
  .bq-card.bq-stale{ border-left-color:#5a5f7d; filter:saturate(.6); transition:opacity .15s ease, filter .15s ease; }
  .bq-card.bq-folded{ opacity:.72; gap:3px; padding:7px 12px; }
  .bq-card.bq-folded:hover, .bq-card.bq-folded:focus-within{ opacity:1; filter:none; }
  .bq-fold{ height:22px; padding:0 8px; font-size:10.5px; }
  .bq-question-folded{
    display:block; width:100%; text-align:left; background:none; border:none; padding:0; margin:0; cursor:pointer;
    font:500 12px/1.4 var(--font-body); color:var(--text-2);
    white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
  }
  .bq-question-folded:hover{ color:var(--text-1); }
  .bq-dismiss{ background:transparent; border:none; color:var(--text-3); font-size:16px; cursor:pointer; padding:0 3px; line-height:1; }
  .bq-dismiss:hover{ color:#ef5d6e; }
  .bq-question{ font:600 13px/1.45 var(--font-body); color:var(--text-1); word-break:break-word; }
  .bq-ask{ margin:0; font:500 12.5px/1.45 var(--font-body); color:var(--text-1); overflow-wrap:anywhere; white-space:pre-wrap; }
  .bq-lang{ justify-self:start; align-self:flex-start; font:600 11.5px var(--font-body); color:var(--text-3); }
  .bq-lang-btn{ background:none; border:none; padding:0; text-decoration:underline; cursor:pointer; }
  .bq-lang-btn:hover, .bq-lang-btn:focus-visible{ color:var(--text-1); }
  .bq-context summary{ cursor:pointer; color:var(--text-3); font:600 10.5px var(--font-body); list-style:none; }
  .bq-context summary::-webkit-details-marker{ display:none; }
  .bq-context summary::before{ content:'▸ '; }
  .bq-context[open] summary::before{ content:'▾ '; }
  .bq-context-body{
    margin-top:6px; padding:8px 10px; background:color-mix(in srgb, var(--surface-1) 60%, #000); border:1px solid var(--border);
    border-radius:8px; font:500 11px/1.5 'JetBrains Mono',monospace; color:var(--text-2);
    white-space:pre-wrap; word-break:break-word; max-height:160px; overflow-y:auto;
  }
  .bq-direct-link{ align-self:flex-start; max-width:100%; overflow:hidden; text-overflow:ellipsis; text-decoration:none; }
  .bq-direct-link:hover{ border-color:#3dd6c8; }

  /* Options: the AI's pick gold, the rest ghost; labels wrap. Two to a row at most. */
  .bq-options{ display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, max(240px, 34%)), 1fr)); gap:5px; }
  .bq-option{ height:auto; min-height:34px; padding:6px 10px; white-space:normal; text-align:left; font-size:11.5px; line-height:1.35; }
  .bq-option-idx{
    flex-shrink:0; width:20px; height:20px; border-radius:6px; display:inline-flex; align-items:center; justify-content:center;
    font:800 10px var(--font-display); color:var(--gold); background:color-mix(in srgb, var(--surface-1) 55%, #000);
  }
  .bq-option:not(.ghost) .bq-option-idx{ color:#1a1306; background:rgba(255,255,255,.35); }
  .bq-option-lbl{ flex:1; min-width:0; word-break:break-word; }
  .bq-option-link.ghost{ border-color:color-mix(in srgb, #3dd6c8 40%, var(--border-h)); }
  .bq-option-linkico{ flex-shrink:0; color:#3dd6c8; font-weight:800; transition:transform .12s; }
  .bq-option:not(.ghost) .bq-option-linkico{ color:inherit; }
  .bq-option-link:hover:not(:disabled) .bq-option-linkico{ transform:translate(2px,-2px); }
  .bq-option-pick{ box-shadow:0 0 0 2px #a78bfa, 0 8px 20px -12px #a78bfa; }
  .bq-pick-tag{ flex-shrink:0; font:800 8.5px var(--font-body); letter-spacing:.05em; color:#1a1430; background:#a78bfa; padding:2px 6px; border-radius:999px; text-transform:uppercase; }
  .bq-option-chosen, .bq-option-chosen:disabled{ opacity:1; cursor:default; color:var(--text-1); border-color:#7ee0a1; background:rgba(126,224,161,.12); }
  .bq-chosen-tag{ flex-shrink:0; font:800 9px var(--font-body); letter-spacing:.05em; color:#7ee0a1; text-transform:uppercase; }
  .bq-owed-help{ font:500 12px/1.45 var(--font-body); color:var(--text-2); }
  .bq-take{ border-style:dashed; color:var(--gold); }
  .bq-done-row{ grid-column:1 / -1; display:flex; gap:5px; }
  .bq-done{ flex-shrink:0; width:auto; color:#7ee0a1; border-color:color-mix(in srgb, #7ee0a1 45%, var(--border-h)); }
  .bq-sm{ height:28px; padding:0 10px; font-size:11.5px; }

  /* The AI's opinion: a violet fifth slot under the chief's four options. */
  .bq-ask-ai, .bq-opinion{ grid-column:1 / -1; }
  .bq-ask-ai{
    display:flex; align-items:center; gap:8px; min-height:32px; padding:6px 10px;
    background:rgba(167,139,250,.06); color:#c4b5fd;
    border:1px dashed rgba(167,139,250,.45); border-radius:10px;
    font:600 11.5px var(--font-body); cursor:pointer; text-align:left; transition:background .12s, color .12s;
  }
  .bq-ask-ai:hover:not(:disabled){ background:rgba(167,139,250,.14); border-style:solid; color:#e4dcff; }
  .bq-ask-ai:disabled{ cursor:progress; }
  .bq-ask-ai:focus-visible{ outline:2px solid var(--gold); outline-offset:2px; }
  .bq-ai-idx{ color:#a78bfa !important; }
  .bq-spin{ width:11px; height:11px; border-radius:50%; border:2px solid rgba(167,139,250,.3); border-top-color:#a78bfa; animation:bq-spin .8s linear infinite; }
  @keyframes bq-spin{ to{ transform:rotate(360deg); } }
  .bq-opinion{
    padding:9px 10px; border-radius:10px;
    background:linear-gradient(160deg, rgba(167,139,250,.16), rgba(167,139,250,.04) 70%);
    border:1px solid rgba(167,139,250,.45);
  }
  .bq-opinion-head{ display:flex; align-items:center; gap:8px; }
  .bq-opinion-title{ font:700 11.5px var(--font-body); color:#e4dcff; }
  .bq-opinion-answer{ margin:7px 0 0; font:600 12px/1.5 var(--font-body); color:#f1edff; word-break:break-word; white-space:pre-wrap; }
  .bq-opinion-why{ margin:5px 0 0; font:500 10.5px/1.5 var(--font-body); color:#a9a3c9; word-break:break-word; }
  .bq-opinion-actions{ display:flex; justify-content:flex-end; gap:6px; margin-top:8px; }
  .bq-opinion-send{ color:#1a1430; background:linear-gradient(180deg, #c4b5fd, #a78bfa); border-color:#a78bfa; box-shadow:0 8px 20px -12px #a78bfa; }
  .bq-opinion-err{ grid-column:1 / -1; margin:0; font:500 11px var(--font-body); color:#e8b04b; display:flex; flex-direction:column; gap:6px; }
  .bq-opinion-err p{ margin:0; }
  .bq-opinion-err-actions{ display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
  .bq-opinion-link{ color:#9fb4e8; font-size:11px; text-decoration:none; }
  .bq-opinion-link:hover{ text-decoration:underline; }
  .bq-opinion-detail{ color:var(--text-3); font-size:10.5px; }
  .bq-opinion-detail summary{ cursor:pointer; }
  .bq-opinion-detail pre{ margin:4px 0 0; max-height:90px; overflow:auto; white-space:pre-wrap; font:500 10px 'JetBrains Mono',monospace; color:var(--text-3); }
  .bq-verified{ margin-left:auto; flex-shrink:0; display:inline-flex; align-items:center; gap:5px; font:800 9px var(--font-body); text-transform:uppercase; letter-spacing:.05em; color:#7ee0a1; background:rgba(126,224,161,.12); border:1px solid rgba(126,224,161,.35); padding:2px 7px; border-radius:999px; }
  .bq-verified::before{ content:''; width:6px; height:6px; border-radius:50%; background:currentColor; box-shadow:0 0 8px currentColor; }
  .bq-verified-no{ color:#e8b04b; background:rgba(232,176,75,.1); border-color:rgba(232,176,75,.35); }
  .bq-op-label{ display:block; font:800 9.5px var(--font-body); text-transform:uppercase; letter-spacing:.06em; color:#c4b5fd; margin:6px 0 2px; }
  .bq-op-human{ margin-top:6px; padding:5px 8px; border-left:2px solid #e8b04b; background:rgba(232,176,75,.08); border-radius:6px; }
  .bq-op-human .bq-op-label{ color:#e8b04b; margin-top:0; }
  .bq-op-human a{ color:#f2c879; text-decoration:underline; word-break:break-all; }
  .bq-op-human ul, .bq-op-evidence ul{ margin:0; padding-left:16px; font:500 10.5px/1.45 var(--font-body); color:#cbc5e6; }
  .bq-op-evidence{ margin-top:6px; }
  .bq-op-evidence summary{ cursor:pointer; font:600 10.5px var(--font-body); color:#a9a3c9; }
  .bq-op-evidence ul{ margin-top:4px; max-height:140px; overflow-y:auto; }
  .bq-op-warn{ color:#e8b04b !important; }
  .bq-op-also{ margin-top:6px; padding:5px 8px; border-left:2px solid #a78bfa; background:rgba(167,139,250,.07); border-radius:6px; display:flex; flex-direction:column; gap:3px; }
  .bq-op-also .bq-op-label{ margin-top:0; }
  .bq-also-row{ display:grid; grid-template-columns:auto 1fr; gap:2px 6px; align-items:start; cursor:pointer; font:500 10.5px/1.4 var(--font-body); color:#cbc5e6; }
  .bq-also-row input{ margin:2px 0 0; accent-color:#a78bfa; grid-row:span 2; }
  .bq-also-q{ overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .bq-also-q b{ color:#e4dcff; font-weight:700; }
  .bq-also-a{ color:#a9a3c9; word-break:break-word; }
  .bq-also-send{ align-self:flex-end; margin-top:3px; }
  .bq-step{ flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .bq-step-n{ flex-shrink:0; font:700 9.5px var(--font-body); color:#8f86b8; font-variant-numeric:tabular-nums; }
  @media (prefers-reduced-motion: reduce){ .bq-spin{ animation:none; } }
  .bq-chief-note{ font:500 11px/1.4 var(--font-body); color:#f0b86e; background:color-mix(in srgb, var(--gold) 10%, transparent); border-left:2px solid var(--gold); padding:5px 8px; border-radius:6px; }
  .bq-chose{ font:700 11.5px var(--font-body); color:#7ee0a1; }
  .bq-free{ display:flex; gap:5px; }
  .bq-free-input{ flex:1; min-width:0; height:28px; padding:0 9px; background:var(--surface-1); color:var(--text-1); border:1px solid var(--border-h); border-radius:8px; font:500 11.5px var(--font-body); }
  .bq-free-input:focus{ outline:none; border-color:var(--gold); }
  .bq-free-input::placeholder{ color:var(--text-3); }
</style>
