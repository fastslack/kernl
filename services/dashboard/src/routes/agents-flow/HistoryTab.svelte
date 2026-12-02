<script lang="ts">
  /**
   * HISTORY tab of the agent drawer — lifetime KPIs over a list of run cards,
   * each expanding into its error, its output and its step timeline.
   *
   * The fetches stay in AgentWorld3D: they key off `selectedAgent` and the
   * world resets them when the selection changes. So everything arrives as a
   * prop and every action is a callback — this component holds no state of
   * its own, which is why expanding a run is `onToggleRun` rather than a
   * local flag.
   */
  import { triggerColor, fmtTokens, fmtRelTime } from '$lib/display-format.js';
  import { formatRunOutput } from '$lib/run-format.js';
  import { plainStepText } from '$lib/live-steps.js';
  import type { HistoryStep } from '$lib/history-steps.js';
  import RunSteps from './RunSteps.svelte';

  /** Lifetime counters for the selected agent, or null while unknown. */
  export let stats: {
    total_runs: number; completed: number; failed: number; success_rate: number;
  } | null = null;

  export let runs: Array<{
    id: string; status: string; steps_count: number; tokens_used: number;
    trigger_type: string; created_at: string; result?: string; error?: string;
  }> = [];
  export let runsLoading = false;

  /** Which card is open. The parent owns it: loadRunSteps() sets it. */
  export let expandedRunId: string | null = null;

  /** Stored steps plus event-log entries (carried as flow events). */
  export let steps: HistoryStep[] = [];
  export let stepsLoading = false;
  export let stepsError: string | null = null;

  /** Which copy button most recently fired, so it can show its tick. */
  export let copiedKey: string | null = null;

  /** Expand or collapse a run — the parent fetches the steps. */
  export let onToggleRun: (runId: string) => void = () => {};
  /** Re-fetch after a step load failed. */
  export let onRetryRun: (runId: string) => void = () => {};
  export let onCopy: (text: string, key: string) => void = () => {};
  /** UUID chips inside an output open the entity preview. */
  export let onOutputClick: (e: MouseEvent) => void = () => {};
  /** An email-send step offers a link to the real message. */
  export let onOpenEmail: (commId: string) => void = () => {};
  /** Agent id → name, so an action on another agent names it instead of a short id. */
  export let nameOf: (id: string) => string | undefined = () => undefined;

</script>

<div class="ip-body">
  <!-- KPIs — moved here from Overview. A count over the agent's whole
       run history belongs next to the series it summarizes, not
       leading a panel that otherwise talks about right now. -->
  {#if stats}
    <div class="ol-kpis ip-kpis">
      <div class="ol-kpi" style="--c:#22D3EE"><b>{stats.total_runs}</b><small>Total runs</small></div>
      <div class="ol-kpi" style="--c:#34D399"><b>{stats.completed}</b><small>Completed</small></div>
      <div class="ol-kpi" class:alert={stats.failed > 0} style="--c:#F43F5E"><b>{stats.failed}</b><small>Failed</small></div>
      <div class="ol-kpi" style="--c:#FBBF24"><b>{Math.round(stats.success_rate)}<span class="ip-kpi-unit">%</span></b><small>Success</small></div>
    </div>
  {/if}

  {#if runsLoading}
    <div class="ol-empty">Loading runs…</div>
  {:else if runs.length === 0}
    <div class="ol-empty ip-empty">No runs yet. Hit <b>Run now</b> to start one.</div>
  {:else}
    <div class="ol-list ip-runs">
      {#each runs as run (run.id)}
        <div class="ip-run-card" style="--oc:{run.status === 'completed' ? '#34D399' : run.status === 'failed' ? '#F43F5E' : run.status === 'running' ? '#22D3EE' : '#94A3B8'}" class:expanded={expandedRunId === run.id} class:run-fail={run.status === 'failed'} class:run-ok={run.status === 'completed'} class:run-live={run.status === 'running'}>
          <button class="ol-row ip-run-head" class:on={expandedRunId === run.id} on:click={() => onToggleRun(run.id)}>
            <span class="ol-st ip-run-status" class:live={run.status === 'running'} style="--sc:var(--oc)" class:ok={run.status === 'completed'} class:fail={run.status === 'failed'} class:running={run.status === 'running'}>
              <i></i>{run.status === 'completed' ? '✓' : run.status === 'failed' ? '✗' : '●'}
            </span>
            <span class="ol-chip ip-run-trigger" style="--c:{triggerColor(run.trigger_type)}">{run.trigger_type}</span>
            <span class="ip-run-steps">{run.steps_count} steps</span>
            <span class="ip-run-tokens">{fmtTokens(run.tokens_used)} tok</span>
            <span class="ip-run-time" title={run.created_at}>{fmtRelTime(run.created_at)}</span>
            <span class="ip-run-caret" class:open={expandedRunId === run.id}>▾</span>
          </button>

          {#if run.error && expandedRunId !== run.id}
            <div class="ip-run-err-pre">
              <span class="ip-run-err-lbl">error</span>
              <span class="ip-run-err-txt">{run.error.slice(0, 160)}{run.error.length > 160 ? '…' : ''}</span>
            </div>
          {/if}
          {#if run.result && expandedRunId !== run.id}
            {@const prev = plainStepText(run.result)}
            <div class="ip-run-prev">{prev.slice(0, 200)}{prev.length > 200 ? '…' : ''}</div>
          {/if}

          {#if expandedRunId === run.id}
            <div class="ip-run-body">
              <div class="ip-run-meta-row">
                <span class="ip-run-meta-item">run <code>{run.id.slice(0, 8)}</code>
                  <button class="ip-copy-inline" title="copy run id" on:click={() => onCopy(run.id, 'run-' + run.id)}>{copiedKey === 'run-' + run.id ? '✓' : '⧉'}</button>
                </span>
                <span class="ip-run-meta-item">{new Date(run.created_at).toLocaleString()}</span>
              </div>

              {#if run.error}
                <div class="ol-card ip-err-box" style="--oc:#F43F5E">
                  <div class="ip-err-head">
                    <span class="ol-h ip-err-lbl">⚠ error</span>
                    <button class="ol-btn danger ip-icon-btn" title="copy error" on:click={() => onCopy(run.error ?? '', 'err-' + run.id)}>{copiedKey === 'err-' + run.id ? '✓ copied' : '⧉ copy'}</button>
                  </div>
                  <pre class="ip-err-txt">{run.error}</pre>
                </div>
              {/if}

              {#if run.result}
                <div class="ol-card ip-out-box" style="--oc:#22D3EE">
                  <div class="ip-out-head">
                    <span class="ol-h ip-out-lbl">📤 agent output (handoff)</span>
                    <button class="ol-btn ghost ip-icon-btn" title="copy output" on:click={() => onCopy(run.result ?? '', 'out-' + run.id)}>{copiedKey === 'out-' + run.id ? '✓ copied' : '⧉ copy'}</button>
                  </div>
                  <div class="ip-out-md" on:click={onOutputClick} role="presentation">
                    {@html formatRunOutput(run.result)}
                  </div>
                </div>
              {/if}

              {#if stepsLoading}
                <div class="ol-empty ip-loading">Loading steps…</div>
              {:else if stepsError}
                <div class="ip-loading ip-error">
                  ⚠ Failed to load steps: {stepsError}
                  <button class="ol-btn ghost ip-icon-btn" on:click={() => onRetryRun(run.id)}>retry</button>
                </div>
              {:else if steps.length > 0}
                <RunSteps runId={run.id} {steps} live={run.status === 'running'} {onOutputClick} {onOpenEmail} {nameOf} />
              {:else}
                <div class="ip-loading ip-empty-steps">
                  No steps recorded for this run.
                  {#if run.status === 'failed'}<br/><span class="ip-loading-dim">The run errored before producing any steps.</span>{/if}
                  {#if run.status === 'running'}<br/><span class="ip-loading-dim">Still running — refresh in a moment.</span>{/if}
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  /* Moved from AgentWorld3D — the run cards, the step timeline, the KPI grid,
     the icon buttons and `@keyframes led-pulse` had no reader outside this tab.

     Copied, because the parent still needs its own: `.ip-body` (the LIVE,
     SKILLS and extension tabs use it), `.ip-loading` / `.ip-empty` / `.ip-empty b`,
     the base `.ip-out-md` (its `:global` children stay in the parent and reach
     the rendered markdown from there), `.ip-sec-c` (the LIVE tab prints it too)
     and `.email-view-link` (the LIVE tab has the same chip). */

  /* ── Body (scrollable) ────────── */
  .ip-body{
    flex:1;overflow-y:auto;overflow-x:hidden;
    padding:12px 14px 20px;
    scrollbar-width:thin;scrollbar-color:rgba(120,130,160,.25) transparent;
  }
  .ip-body::-webkit-scrollbar{width:6px}
  .ip-body::-webkit-scrollbar-thumb{background:rgba(120,130,160,.2);border-radius:3px}
  .ip-body::-webkit-scrollbar-thumb:hover{background:rgba(120,130,160,.35)}

  @keyframes led-pulse{50%{opacity:.55}}

  /* ── KPI strip (ol-kpis) ── */
  .ip-kpis{margin-bottom:10px;gap:6px}
  .ip-kpis .ol-kpi{padding:5px 10px}
  .ip-kpis .ol-kpi b{font-size:18px}
  .ip-kpi-unit{font-size:12px;opacity:.7;margin-left:1px}

  .ip-out-md{
    font:400 12.5px/1.6 'Manrope',sans-serif;color:#d0d4e0;
    padding:14px 18px;border-radius:6px;background:rgba(0,0,0,.22);
    word-break:break-word;overflow-wrap:anywhere;max-height:380px;overflow-y:auto;
    scrollbar-width:thin;scrollbar-color:rgba(120,130,160,.25) transparent;
  }

  /* Small ol-btn for the per-block copy / retry. */
  .ip-icon-btn{height:24px;padding:0 9px;font-size:10.5px;gap:4px}
  .ip-copy-inline{
    background:transparent;border:none;
    color:#6a6f82;cursor:pointer;
    font:400 11px monospace;line-height:1;padding:1px 4px;border-radius:3px;
    transition:color .12s;margin-left:4px;
  }
  .ip-copy-inline:hover{color:#d8dae3;background:rgba(120,130,160,.1)}

  /* ═══════════════════════════════════════════════════════════════
     HISTORY TAB — run cards with expandable timeline
     ═══════════════════════════════════════════════════════════════ */
  /* Each run: an ol-row head tinted by its state, its preview and body below. */
  .ip-runs{gap:4px}
  .ip-run-card{border-radius:10px;min-width:0}
  .ip-run-card.expanded{background:color-mix(in srgb, var(--oc) 4%, transparent);box-shadow:0 0 0 1px color-mix(in srgb, var(--oc) 30%, transparent)}
  .ip-run-head{gap:8px;padding:6px 10px;color:var(--text-2)}
  .ip-run-status{min-width:28px}
  .ip-run-trigger{height:19px;padding:0 7px;font-size:9px}
  .ip-run-steps{font:500 10px var(--font-mono, monospace);color:var(--text-2)}
  .ip-run-tokens{font:500 10px var(--font-mono, monospace);color:var(--text-3)}
  .ip-run-time{margin-left:auto;font:500 10.5px var(--font-body);color:var(--text-3);text-align:right;white-space:nowrap}
  .ip-run-caret{
    color:#6a6f82;transition:transform .2s;font-size:11px;
  }
  .ip-run-caret.open{transform:rotate(180deg);color:var(--oc)}

  .ip-run-err-pre{
    display:flex;gap:8px;align-items:baseline;
    padding:3px 10px 6px;
    font:500 11px var(--font-body);
  }
  .ip-run-err-lbl{
    font:600 9px 'JetBrains Mono',monospace;
    color:#ef5d6e;text-transform:uppercase;letter-spacing:.5px;
    padding:2px 6px;border-radius:4px;
    background:rgba(239,93,110,.12);
  }
  .ip-run-err-txt{color:#ef8090;word-break:break-word;line-height:1.4;flex:1}
  .ip-run-prev{
    padding:3px 10px 6px;
    font:400 11.5px/1.45 var(--font-body);
    color:var(--text-3);word-break:break-word;
  }

  .ip-run-body{
    padding:10px;
  }
  .ip-run-meta-row{
    display:flex;gap:12px;flex-wrap:wrap;align-items:center;
    padding-bottom:10px;margin-bottom:12px;
    border-bottom:1px dashed rgba(120,130,160,.12);
  }
  .ip-run-meta-item{
    font:500 10px 'JetBrains Mono',monospace;color:#8a8fa8;
    display:inline-flex;align-items:center;gap:4px;
  }
  .ip-run-meta-item code{color:#d8dae3;background:rgba(0,0,0,.3);padding:1px 6px;border-radius:3px}

  /* Error + output blocks: ol-cards */
  .ip-err-box, .ip-out-box{gap:6px;padding:8px 10px;margin-bottom:8px}
  .ip-err-head, .ip-out-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
  .ip-err-txt{
    margin:0;padding:0;
    font:400 11px/1.55 var(--font-mono, monospace);
    color:#ff9ba8;white-space:pre-wrap;word-break:break-word;
    max-height:240px;overflow-y:auto;
  }

  /* Misc */
  .ip-loading,.ip-empty{
    font:500 12px var(--font-body);color:var(--text-3);
    text-align:center;padding:16px 12px;
  }
  .ip-empty b{color:var(--text-1);font-weight:700}
  .ip-error{color:#fda4af;display:flex;flex-direction:column;gap:8px;align-items:center}
  .ip-empty-steps{color:var(--text-3)}
  .ip-loading-dim{color:var(--text-3);font-size:10px;opacity:.8}

</style>
