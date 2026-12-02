<script lang="ts">
  /**
   * The step timeline of one run, as HISTORY draws it: numbered rows, runs of
   * tool calls folded into one row of chips, agent-to-agent actions as cards,
   * and each row opening into its full payload. LIVE draws the open run with
   * the same component, so both tabs read the same way.
   */
  import { emailCommId } from '$lib/agent-helpers.js';
  import {
    liveStepIcon, liveStepLabel, liveStepSummary, liveStepCategory, liveEventType,
    summarizeToolCall, summarizeToolResult,
  } from '$lib/live-steps.js';
  import { liveEventDetail } from '$lib/live-event-detail.js';
  import {
    stepAsFlowEvent, historyStepDetail, groupHistoryRows, toolChips,
    type HistoryStep, type HistoryRow, type ToolChip,
  } from '$lib/history-steps.js';
  import LiveEventDetail from './LiveEventDetail.svelte';
  import AgentActionBody from './AgentActionBody.svelte';
  import { agentActionOf } from '$lib/agent-actions.js';
  import StepPayload from './StepPayload.svelte';
  import ExtToolRender from '$lib/components/agent/ExtToolRender.svelte';
  import { extToolRenderers, rendererFor, parseToolInput } from '$lib/tool-renderers.js';
  import ToolName from '$lib/components/agent/ToolName.svelte';

  /** The run these steps belong to: keys the open rows, so two runs never share one. */
  export let runId: string;
  /** Stored steps plus event-log entries (carried as flow events), oldest first. */
  export let steps: HistoryStep[] = [];
  /** True while the run is still going: the newest row pulses. */
  export let live = false;
  /** UUID chips inside an output open the entity preview. */
  export let onOutputClick: (e: MouseEvent) => void = () => {};
  /** An email-send step offers a link to the real message. */
  export let onOpenEmail: (commId: string) => void = () => {};
  /** Agent id → name, so an action on another agent names it instead of a short id. */
  export let nameOf: (id: string) => string | undefined = () => undefined;

  // Which step rows are open. Purely visual, keyed by run.
  let openSteps = new Set<string>();
  function stepKey(s: HistoryStep): string {
    return `${runId}:${s.step_number}`;
  }
  function toggleStep(key: string): void {
    if (openSteps.has(key)) openSteps.delete(key); else openSteps.add(key);
    openSteps = new Set(openSteps);
  }
  function rowKey(r: HistoryRow): string {
    if (r.kind === 'tools') return `${runId}:tools:${r.range}`;
    if (r.kind === 'action') return `${runId}:action:${(r.use.call ?? r.use.result)?.step_number ?? 0}`;
    return stepKey(r.step);
  }
  function setAll(rows: HistoryRow[], open: boolean): void {
    const next = new Set([...openSteps].filter(k => !k.startsWith(runId + ':')));
    if (open) for (const r of rows) next.add(rowKey(r));
    openSteps = next;
  }
  /** "mcp__kernel__kernel_career_liveness — 25 calls, 2 failed". */
  function chipTitle(c: ToolChip): string {
    const parts = [c.count === 1 ? '1 call' : `${c.count} calls`];
    if (c.failed > 0) parts.push(`${c.failed} failed`);
    if (c.pending > 0) parts.push(`${c.pending} without result`);
    return `${c.fullName} — ${parts.join(', ')}`;
  }
  function stepCopyText(s: HistoryStep): string {
    if (s.type === 'tool_call') return s.tool_input ?? '';
    if (s.type === 'tool_result') return s.tool_output ?? '';
    return s.content ?? '';
  }

  $: regularSteps = steps.filter(s => !s.is_event);
  $: eventEntries = steps.filter(s => s.is_event);
  $: rows = groupHistoryRows(steps);
  $: allOpen = rows.length > 0 && rows.every(r => openSteps.has(rowKey(r)));
  $: lastKey = rows.length ? rowKey(rows[rows.length - 1]) : '';
</script>

<div class="ol-h ip-steps-h">
  Steps <span class="ip-sec-c">{regularSteps.length}</span>
  {#if eventEntries.length}<span class="ip-sec-c ip-sec-c-ev">+ {eventEntries.length} events</span>{/if}
  <button type="button" class="hs-toggle-all" on:click={() => setAll(rows, !allOpen)}>
    {allOpen ? 'Collapse all' : 'Expand all'}
  </button>
</div>
<ol class="hs-steps">
  {#each rows as row (rowKey(row))}
  {#if row.kind === 'tools'}
    {@const gkey = rowKey(row)}
    {@const gOpen = openSteps.has(gkey)}
    {@const failed = row.uses.filter(u => !u.ok).length}
    <li class="hs-step hs-group live-cat-tool" class:hs-open={gOpen} class:hs-group-fail={failed > 0} class:hs-now={live && gkey === lastKey}>
      <span class="hs-dot"></span>
      <button type="button" class="hs-row hs-group-row" aria-expanded={gOpen}
              title={gOpen ? 'Hide tool calls' : 'Show every tool call with its input and output'}
              on:click={() => toggleStep(gkey)}>
        <span class="hs-num">{row.range}</span>
        <span class="hs-icon" aria-hidden="true">🔧</span>
        <span class="hs-type">{row.uses.length === 1 ? 'tool' : `${row.uses.length} tools`}</span>
        <span class="hs-chips">
          {#each toolChips(row.uses) as c, ci (ci)}
            {#if ci > 0}<span class="hs-chip-sep" aria-hidden="true">→</span>{/if}
            <span class="hs-chip" class:bad={c.failed > 0 && c.pending === 0} class:pending={c.pending > 0}
                  title={chipTitle(c)}>
              <span class="hs-chip-st" aria-label={c.pending > 0 ? 'no result' : c.failed > 0 ? 'failed' : 'succeeded'}>{c.pending > 0 ? '…' : c.failed > 0 ? '✗' : '✓'}</span>
              <ToolName name={c.fullName} chipClass="hs-chip-name" />
              {#if c.count > 1}
                <span class="hs-chip-count">×{c.count}{#if c.failed > 0}<span class="hs-chip-count-bad"> · {c.failed} ✗</span>{/if}</span>
              {/if}
            </span>
          {/each}
        </span>
        {#if failed > 0}<span class="hs-fail-count">{failed} failed</span>{/if}
        <span class="hs-chev" aria-hidden="true">{gOpen ? '▾' : '▸'}</span>
      </button>
      {#if gOpen}
        <ol class="hs-uses">
          {#each row.uses as u, ui (ui)}
            {@const callTxt = u.call ? summarizeToolCall(u.fullName, u.call.tool_input ?? '') : ''}
            {@const resTxt = u.result ? summarizeToolResult(u.fullName, u.result.tool_output ?? '') : ''}
            {@const mail = u.result ? emailCommId(u.fullName, u.result.tool_output ?? '') : null}
            <li class="hs-use" class:bad={!u.ok}>
              <div class="hs-use-head">
                <span class="hs-chip-st">{!u.result ? '…' : u.ok ? '✓' : '✗'}</span>
                <code class="hs-tool" title={u.fullName}>{u.name}</code>
                <span class="hs-use-sum">{resTxt || callTxt || (u.result ? 'No output' : live ? 'Running…' : 'No result recorded')}</span>
                {#if mail}<button class="email-view-link" on:click|stopPropagation={() => onOpenEmail(mail)}>📧 Ver email</button>{/if}
              </div>
              <div class="hs-use-body">
                {#if rendererFor(u.fullName, $extToolRenderers)}
                  <!-- A tool an extension draws itself (lib/tool-renderers.ts), above the raw payloads. -->
                  <ExtToolRender info={rendererFor(u.fullName, $extToolRenderers)} input={{
                    tool_name: u.fullName, phase: u.result ? 'result' : 'call', input: parseToolInput(u.call?.tool_input ?? null),
                    text: u.result?.tool_output ?? '', is_error: !u.ok, surface: live ? 'live' : 'history',
                  }} />
                {/if}
                {#if u.call}
                  <StepPayload detail={historyStepDetail(u.call)} copyText={u.call.tool_input ?? ''} {onOutputClick} />
                {/if}
                {#if u.result}
                  <StepPayload detail={historyStepDetail(u.result)} copyText={u.result.tool_output ?? ''} {onOutputClick} />
                {:else if live}
                  <p class="hs-pending-note">Still running — the result shows up here when it comes back.</p>
                {:else}
                  <p class="hs-pending-note">No result was recorded — the run ended before this call returned.</p>
                {/if}
              </div>
            </li>
          {/each}
        </ol>
      {/if}
    </li>
  {:else if row.kind === 'action'}
    {@const u = row.use}
    {@const akey = rowKey(row)}
    {@const aOpen = openSteps.has(akey)}
    {@const act = agentActionOf(u.fullName, u.call?.tool_input ?? '', u.result ? { preview: String(u.result.tool_output ?? ''), failed: !u.ok } : undefined, nameOf)}
    {#if act}
    <li class="hs-step hs-action hs-action-{act.outcome}" class:hs-open={aOpen} class:hs-now={live && akey === lastKey}>
      <span class="hs-dot"></span>
      <button type="button" class="hs-row hs-action-row" aria-expanded={aOpen}
              title={aOpen ? 'Hide details' : 'Show details'} on:click={() => toggleStep(akey)}>
        <span class="hs-num">{(u.call ?? u.result)?.step_number ?? ''}</span>
        <AgentActionBody action={act} />
        <span class="hs-chev" aria-hidden="true">{aOpen ? '▾' : '▸'}</span>
      </button>
      {#if aOpen}
        <div class="hs-use-body">
          {#if u.call}
            <StepPayload detail={historyStepDetail(u.call)} copyText={u.call.tool_input ?? ''} {onOutputClick} />
          {/if}
          {#if u.result}
            <StepPayload detail={historyStepDetail(u.result)} copyText={u.result.tool_output ?? ''} {onOutputClick} />
          {:else if live}
            <p class="hs-pending-note">Still running — the result shows up here when it comes back.</p>
          {:else}
            <p class="hs-pending-note">No result was recorded — the run ended before this call returned.</p>
          {/if}
        </div>
      {/if}
    </li>
    {/if}
  {:else}
    {@const step = row.step}
    {@const fe = step.event ?? stepAsFlowEvent(step)}
    {@const etype = liveEventType(fe)}
    {@const cat = liveStepCategory(fe)}
    {@const key = stepKey(step)}
    {@const isOpen = openSteps.has(key)}
    {@const detail = step.event ? liveEventDetail(step.event) : null}
    {@const hasDetail = step.event ? detail !== null : true}
    {@const mailId = emailCommId(step.tool_name, step.tool_output ?? step.content)}
    <li class="hs-step live-cat-{cat} hs-type-{etype}" class:hs-open={isOpen} class:hs-event={step.is_event} class:hs-now={live && key === lastKey}>
      <span class="hs-dot"></span>
      <button
        type="button"
        class="hs-row"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? isOpen : undefined}
        title={hasDetail ? (isOpen ? 'Hide details' : 'Show details') : ''}
        on:click={() => hasDetail && toggleStep(key)}
      >
        <span class="hs-num">{step.step_number}</span>
        <span class="hs-icon" aria-hidden="true">{liveStepIcon(etype)}</span>
        <span class="hs-type">{liveStepLabel(etype)}</span>
        {#if step.tool_name}<ToolName name={step.tool_name} chipClass="hs-tool" />{/if}
        <span class="hs-text">{liveStepSummary(fe)}</span>
        {#if hasDetail}<span class="hs-chev" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>{/if}
      </button>
      {#if mailId}
        <button class="email-view-link" on:click|stopPropagation={() => onOpenEmail(mailId)} title="Ver el email enviado (de/para/asunto/cuerpo)">📧 Ver email</button>
      {/if}
      {#if isOpen && detail}
        <LiveEventDetail {detail} {onOutputClick} />
      {:else if isOpen && !step.event}
        <div class="hs-detail">
          <StepPayload detail={historyStepDetail(step)} copyText={stepCopyText(step)} {onOutputClick} />
        </div>
      {/if}
    </li>
  {/if}
  {/each}
</ol>

<style>
  /* Moved from HistoryTab with the markup: LIVE now draws its run with it too. */
  .ip-sec-c{
    font:600 9px 'JetBrains Mono',monospace;
    padding:1px 6px;border-radius:4px;
    background:rgba(120,130,160,.15);color:#a0a5b8;
    letter-spacing:0;text-transform:none;
  }
  .ip-steps-h{margin-bottom:6px;gap:6px}
  .ip-sec-c-ev{color:#d4a84b;margin-left:2px}
  .hs-toggle-all{
    margin-left:auto;padding:3px 9px;border-radius:4px;cursor:pointer;
    font:600 9.5px 'Manrope',sans-serif;letter-spacing:.3px;text-transform:none;
    color:#a8b0c8;background:rgba(120,130,160,.08);border:1px solid rgba(120,130,160,.18);
    transition:background .12s,color .12s;
  }
  .hs-toggle-all:hover{background:rgba(120,130,160,.16);color:#e0e3ee}
  .hs-toggle-all:focus-visible,.hs-row:focus-visible{outline:2px solid rgba(106,160,255,.7);outline-offset:1px}

  .hs-steps{
    list-style:none;margin:0;padding:0 0 0 20px;position:relative;
    display:flex;flex-direction:column;gap:2px;
  }
  .hs-steps::before{
    content:'';position:absolute;left:7px;top:10px;bottom:10px;width:1px;
    background:linear-gradient(180deg, rgba(120,130,160,.3) 0%, rgba(120,130,160,.05) 100%);
  }
  .hs-step{position:relative;padding:2px 0 2px 4px}
  .hs-dot{
    position:absolute;left:-17px;top:11px;width:9px;height:9px;border-radius:50%;
    background:#3a3f52;border:2px solid #0b0d14;z-index:1;
  }
  /* The step the run is on right now. */
  .hs-now .hs-dot{
    box-shadow:0 0 0 4px rgba(239,93,110,.18), 0 0 14px rgba(239,93,110,.55);
    animation:hs-pulse 1.2s ease-in-out infinite;
  }
  @keyframes hs-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}
  @media (prefers-reduced-motion: reduce){ .hs-now .hs-dot{animation:none} }
  .hs-row{
    width:100%;display:flex;align-items:center;gap:8px;min-width:0;
    padding:6px 10px;border-radius:7px;border:1px solid transparent;
    background:transparent;color:inherit;text-align:left;cursor:pointer;
    font:500 10.5px 'JetBrains Mono',monospace;
    transition:background .12s,border-color .12s;
  }
  .hs-row:disabled{cursor:default}
  .hs-row:hover:not(:disabled){background:rgba(255,255,255,.025);border-color:rgba(120,130,160,.15)}
  .hs-open .hs-row{
    background:rgba(255,255,255,.03);border-color:rgba(120,130,160,.18);
    border-bottom-left-radius:0;border-bottom-right-radius:0;
  }
  .hs-num{color:#5a5f78;min-width:16px;text-align:right;font-variant-numeric:tabular-nums;flex-shrink:0}
  .hs-icon{font-size:11px;flex-shrink:0}
  .hs-type{
    text-transform:uppercase;letter-spacing:.6px;font-size:9px;font-weight:700;flex-shrink:0;
    padding:1px 6px;border-radius:3px;background:rgba(120,130,160,.12);color:#a0a5b8;
  }
  .hs-tool{
    font:600 10px 'JetBrains Mono',monospace;color:#d0b87a;flex-shrink:1;min-width:0;
    max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    padding:1px 5px;border-radius:3px;background:rgba(208,184,122,.10);
  }
  .hs-text{
    flex:1;min-width:0;color:#d6dae8;font:400 11.5px/1.45 'Manrope',sans-serif;
    display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;
    overflow:hidden;word-break:break-word;
  }
  .hs-open .hs-text{-webkit-line-clamp:unset;line-clamp:none;display:block}
  .hs-chev{color:#6a6f82;font-size:11px;width:14px;text-align:center;flex-shrink:0}
  .hs-open .hs-chev{color:#a0a5b8}
  .hs-event .hs-row{background:rgba(212,168,75,.03)}

  .hs-detail{
    position:relative;margin:0 0 4px;padding:10px 12px;
    border:1px solid rgba(120,130,160,.18);border-top:none;border-radius:0 0 7px 7px;
    background:rgba(8,10,18,.7);animation:hs-in .16s ease-out;
  }
  @keyframes hs-in{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
  @media (prefers-reduced-motion: reduce){ .hs-detail{animation:none} }

  /* Folded run of tool steps: one row, one chip per tool, opens into each call. */
  .hs-group-row{align-items:center}
  .hs-chips{flex:1;min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:4px 4px}
  .hs-chip{
    display:inline-flex;align-items:center;gap:4px;max-width:100%;
    padding:2px 7px;border-radius:999px;
    font:600 10px 'JetBrains Mono',monospace;color:#d8dbe8;
    background:rgba(95,219,160,.08);border:1px solid rgba(95,219,160,.22);
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  }
  .hs-chip.bad{background:rgba(239,93,110,.10);border-color:rgba(239,93,110,.4);color:#f6c3ca}
  .hs-chip.pending{background:rgba(120,130,160,.08);border-color:rgba(120,130,160,.25);color:#a8b0c8}
  .hs-chip-st{font-weight:800;color:#5fdba0}
  .bad .hs-chip-st,.hs-use.bad .hs-chip-st{color:#ef5d6e}
  .pending .hs-chip-st{color:#9aa3c0}
  .hs-chip-sep{color:#4f5570;font-size:10px}
  .hs-chip-count{
    flex-shrink:0;padding:0 5px;border-radius:999px;
    font:700 9px 'JetBrains Mono',monospace;font-variant-numeric:tabular-nums;
    color:#5fdba0;background:rgba(95,219,160,.14);
  }
  .hs-chip.bad .hs-chip-count{color:#f6c3ca;background:rgba(239,93,110,.18)}
  .hs-chip.pending .hs-chip-count{color:#a8b0c8;background:rgba(120,130,160,.16)}
  .hs-chip-count-bad{color:#ef5d6e}
  .hs-fail-count{
    flex-shrink:0;font:700 9px 'Manrope',sans-serif;letter-spacing:.4px;text-transform:uppercase;
    color:#ef8090;padding:1px 6px;border-radius:3px;background:rgba(239,93,110,.12);
  }
  .hs-group-fail .hs-dot{background:#ef5d6e}

  .hs-uses{
    list-style:none;margin:0 0 4px;padding:8px 10px 10px;display:flex;flex-direction:column;gap:8px;
    border:1px solid rgba(120,130,160,.18);border-top:none;border-radius:0 0 7px 7px;
    background:rgba(8,10,18,.7);animation:hs-in .16s ease-out;
  }
  @media (prefers-reduced-motion: reduce){ .hs-uses{animation:none} }
  .hs-use{border-left:2px solid rgba(95,219,160,.35);padding-left:10px}
  .hs-use.bad{border-left-color:rgba(239,93,110,.6)}
  .hs-use-head{display:flex;align-items:center;gap:8px;min-width:0;margin-bottom:6px}
  .hs-use-head .hs-tool{max-width:45%}
  .hs-use-sum{flex:1;min-width:0;font:400 11.5px/1.4 'Manrope',sans-serif;color:#c8cde0;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .hs-use-body{display:flex;flex-direction:column;gap:6px}
  .hs-pending-note{margin:0;font:italic 400 11.5px 'Manrope',sans-serif;color:#7d839c}

  /* Category colours — one palette for every tab. */
  .live-cat-shell  .hs-dot{background:#fbbf24} .live-cat-shell  .hs-type{background:rgba(251,191,36,.14);color:#fbbf24}
  .live-cat-fs     .hs-dot{background:#6aa0ff} .live-cat-fs     .hs-type{background:rgba(106,160,255,.14);color:#6aa0ff}
  .live-cat-web    .hs-dot{background:#4dd6e0} .live-cat-web    .hs-type{background:rgba(77,214,224,.14);color:#4dd6e0}
  .live-cat-kernel .hs-dot{background:#5fdba0} .live-cat-kernel .hs-type{background:rgba(95,219,160,.14);color:#5fdba0}
  .live-cat-mcp    .hs-dot{background:#c693ff} .live-cat-mcp    .hs-type{background:rgba(198,147,255,.14);color:#c693ff}
  .live-cat-think  .hs-dot{background:#a78bfa} .live-cat-think  .hs-type{background:rgba(167,139,250,.14);color:#a78bfa}
  .live-cat-final  .hs-dot{background:#78dc8c} .live-cat-final  .hs-type{background:rgba(120,220,140,.14);color:#78dc8c}
  .live-cat-error  .hs-dot{background:#ef5d6e} .live-cat-error  .hs-type{background:rgba(239,93,110,.16);color:#ef8090}
  .live-cat-tool   .hs-dot{background:#d0b87a} .live-cat-tool   .hs-type{background:rgba(208,184,122,.14);color:#d0b87a}
  .live-cat-meta   .hs-dot{background:#9aa3c0}
  .hs-type-auto_eval .hs-dot{background:#f59e0b} .hs-type-auto_eval .hs-type{color:#f59e0b;background:rgba(245,158,11,.12)}
  .hs-type-learning_created .hs-dot{background:#d4a84b} .hs-type-learning_created .hs-type{color:#d4a84b;background:rgba(212,168,75,.12)}
  .hs-type-run_started .hs-dot{background:#3dd68c}
  .hs-type-run_completed .hs-dot{background:#78dc8c}

  /* ── Sent-email link ── */
  .email-view-link{
    display:inline-flex; align-items:center; gap:3px; margin-left:6px;
    padding:1px 7px; font:600 10px 'Manrope',sans-serif; cursor:pointer;
    color:#9fd0ff; background:rgba(91,141,239,.12); border:1px solid rgba(91,141,239,.45);
    border-radius:999px; white-space:nowrap;
  }
  .email-view-link:hover{ background:rgba(91,141,239,.28); color:#fff; }

  /* An agent acting on another agent: a card with its recipient and outcome. */
  .hs-action{--act:#f0b44c}
  .hs-action-failed{--act:#ef5d6e}
  .hs-action .hs-dot{background:var(--act);box-shadow:0 0 0 3px color-mix(in srgb, var(--act) 22%, transparent)}
  .hs-action .hs-action-row{
    align-items:flex-start;gap:10px;margin:3px 0;padding:9px 11px 10px;
    background:color-mix(in srgb, var(--act) 7%, transparent);
    border:1px solid color-mix(in srgb, var(--act) 30%, transparent);
    border-left:3px solid var(--act);
  }
  .hs-action .hs-action-row:hover{
    background:color-mix(in srgb, var(--act) 11%, transparent);
    border-color:color-mix(in srgb, var(--act) 45%, transparent);
    border-left-color:var(--act);
  }
  .hs-action .hs-num{padding-top:2px}
</style>
