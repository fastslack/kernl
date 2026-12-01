<script lang="ts">
  /**
   * LIVE tab of the agent drawer — what the agent is doing right now: a hero
   * card for the newest event, then the whole current run drawn exactly as
   * HISTORY draws a run (RunSteps).
   *
   * The hero follows the socket's events (`events`, sliced to the current run
   * by the panel), so it moves the instant a step lands. The timeline comes
   * from the stored run (`steps`): the panel reads it when the tab opens —
   * so it shows what the agent already did before the panel was opened —
   * and again as the run goes on.
   */
  import { wsConnected, type AgentFlowEvent } from '$lib/stores.js';
  import CopyTextBtn from '$lib/components/CopyTextBtn.svelte';
  import { fmtClock } from '$lib/display-format.js';
  import {
    liveStepIcon, liveStepLabel, liveEventType, liveEventSummary, fallbackEnds,
    liveStepSummary, liveStepCategory, liveStepTags, liveDisplayRows, liveCallParts,
  } from '$lib/live-steps.js';
  import { agentActionOf, type AgentAction } from '$lib/agent-actions.js';
  import { t } from '$lib/i18n/index.js';
  import AgentActionBody from './AgentActionBody.svelte';
  import { resultFailed, type HistoryStep } from '$lib/history-steps.js';
  import ToolName from '$lib/components/agent/ToolName.svelte';
  import RunSteps from './RunSteps.svelte';
  import { tick } from 'svelte';

  /** Name of the selected agent, for the hero header. */
  export let agentName = '';

  /** Events of the current run only — the panel filters prior runs out. */
  export let events: AgentFlowEvent[] = [];
  /** The current run as stored, oldest first — the timeline. */
  export let steps: HistoryStep[] = [];
  /** The run `steps` belong to. */
  export let runId: string | null = null;
  /** True while the run is still going. */
  export let running = false;
  /** True until the first read of the run comes back. */
  export let stepsLoading = false;
  /** True when the panel reads the run over HTTP because the socket is down. */
  export let polling = false;

  /** UUID chips inside an expanded step open the entity preview. */
  export let onOutputClick: (e: MouseEvent) => void = () => {};
  /** A tool_result carrying an email id offers a link to the real message. */
  export let onOpenEmail: (commId: string) => void = () => {};
  /** Agent id → name, so an action on another agent names it instead of a short id. */
  export let nameOf: (id: string) => string | undefined = () => undefined;

  // ── Acting on another agent ───────────────────────────────────────
  // A message to a colleague, an edit, a run, a meeting: the hero names it.
  function actionOf(row: { e: AgentFlowEvent; result?: { e: AgentFlowEvent } }): AgentAction | null {
    if (liveEventType(row.e) !== 'tool_call') return null;
    const res = row.result;
    return agentActionOf(
      String(row.e.data.tool_name ?? ''),
      String(row.e.data.content_preview ?? ''),
      res ? {
        preview: String(res.e.data.content_preview ?? ''),
        failed: resultFailed(res.e.data.is_error, String(res.e.data.content_preview ?? '')),
      } : undefined,
      nameOf,
    );
  }

  $: liveHeadEvent = events[0] ?? null;
  $: modelSwitches = events.filter((e) => ['fallback_used', 'provider_fallback', 'model_fallback'].includes(liveEventType(e)));

  // The hero names the action when the newest event is one (its call, or the
  // result that just came back for it).
  $: heroAction = (() => {
    const first = liveDisplayRows(events)[0];
    if (!first || first.kind !== 'event') return null;
    if (first.i !== 0 && first.result?.i !== 0) return null;
    return actionOf(first);
  })();

  // ── Following the run ─────────────────────────────────────────────
  // A new run opens at its last step, and every step that arrives scrolls
  // smoothly into view — unless the reader scrolled up to read something,
  // which holds the view where it is until they come back to the bottom.
  let bodyEl: HTMLDivElement | null = null;
  let stick = true;
  let autoUntil = 0;
  let followedCount = 0;
  let followedRun: string | null = null;
  const NEAR_BOTTOM = 80;
  function onBodyScroll(): void {
    // Our own smooth scroll passes through mid-way positions: not the reader.
    if (!bodyEl || performance.now() < autoUntil) return;
    stick = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < NEAR_BOTTOM;
  }
  async function toBottom(): Promise<void> {
    await tick();
    if (!bodyEl) return;
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    autoUntil = performance.now() + 900;
    bodyEl.scrollTo({ top: bodyEl.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
  }
  $: if (bodyEl && (steps.length !== followedCount || runId !== followedRun)) {
    if (runId !== followedRun) stick = true;
    followedCount = steps.length;
    followedRun = runId;
    if (stick && steps.length) void toBottom();
  }
</script>

<div class="ip-body live-body" bind:this={bodyEl} on:scroll={onBodyScroll}>
  {#if modelSwitches.length}
    {@const change = modelSwitches[0]}
    {@const ends = fallbackEnds(change.data)}
    <div class="llm-fallback-notice" role="status">
      <span class="llm-tag limited" title={String(change.data.reason ?? change.data.error ?? '')}>{ends.from} · limitado</span>
      <span aria-hidden="true">→</span>
      <span class="llm-tag active">{ends.to}</span>
    </div>
  {/if}
  {#if !liveHeadEvent || !modelSwitches.includes(liveHeadEvent)}
  <div class="ol-card live-hero" style="--oc:#34D399">
    <div class="live-hero-head">
      <span class="ol-st live live-badge" style="--sc:#34D399"><i></i>LIVE</span>
      <span class="ol-name live-hero-name">{agentName}</span>
    </div>
    {#if liveHeadEvent}
      {@const hType = liveEventType(liveHeadEvent)}
      {@const hCat = liveStepCategory(liveHeadEvent)}
      <div class="live-now live-cat-{hCat}">
        <div class="live-now-icon-wrap">
          <span class="live-now-icon">{liveStepIcon(hType)}</span>
          <span class="live-now-halo"></span>
        </div>
        <div class="live-now-body copy-wrap">
          <CopyTextBtn text={String(liveHeadEvent.data.content_preview ?? '') || liveEventSummary(liveHeadEvent)} title="Copy event content" />
          {#if heroAction}
            <div class="live-now-lbl live-now-action">{heroAction.icon} {$t('agent.action.kind_label')}</div>
            <div class="live-now-action-body"><AgentActionBody action={heroAction} compact /></div>
          {:else}
            <div class="live-now-lbl">{liveStepLabel(hType)}</div>
            {#if hType === 'tool_call' && liveHeadEvent.data.tool_name}
              {@const hc = liveCallParts(String(liveHeadEvent.data.tool_name), String(liveHeadEvent.data.content_preview ?? ''))}
              <ToolName name={String(liveHeadEvent.data.tool_name)} chipClass="live-tool" />
              {#if hc.text || hc.args.length}
                <div class="live-now-summary">{#each hc.args as a (a.k)}<span class="live-arg"><span class="live-arg-k">{a.k}</span>{a.v}</span>{/each}{hc.text}</div>
              {/if}
            {:else}
              {@const hTags = liveStepTags(liveHeadEvent)}
              <div class="live-now-summary">{liveStepSummary(liveHeadEvent)}</div>
              {#if hTags.length}
                <div class="live-now-tags">{#each hTags as tg, ti (ti)}<span class="live-tag" class:good={tg.tone === 'good'} class:bad={tg.tone === 'bad'} class:warn={tg.tone === 'warn'}>{#if tg.k}<span class="live-tag-k">{tg.k}</span>{/if}{tg.v}</span>{/each}</div>
              {/if}
            {/if}
          {/if}
        </div>
        <div class="live-now-clock">{fmtClock(liveHeadEvent.ts)}</div>
      </div>
    {:else}
      <div class="live-now live-waiting">
        <div class="live-now-icon-wrap">
          <span class="live-now-icon">✨</span>
          <span class="live-now-halo"></span>
        </div>
        <div class="live-now-body">
          {#if polling}
            <div class="live-now-lbl">{$t('live.polling.lbl')}</div>
            <div class="live-now-txt">{$t('live.polling.txt')}</div>
          {:else if $wsConnected}
            <div class="live-now-lbl">warming up</div>
            <div class="live-now-txt">Agent just started — waiting for the first step…</div>
          {:else}
            <!-- Steps only arrive over the live socket; without it this would wait forever. -->
            <div class="live-now-lbl">{$t('live.offline.lbl')}</div>
            <div class="live-now-txt">{$t('live.offline.txt')}</div>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  {/if}

  {#if stepsLoading && steps.length === 0}
    <div class="ol-empty ip-empty">Loading the run…</div>
  {:else if steps.length && runId}
    <RunSteps {runId} {steps} live={running} {onOutputClick} {onOpenEmail} {nameOf} />
  {:else}
    <div class="ol-empty ip-empty">No steps yet — they show up here as the agent works.</div>
  {/if}
</div>

<style>
  .llm-fallback-notice { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; font-size: 12px; }
  .llm-tag { padding: 5px 9px; border: 1px solid; border-radius: 6px; font-weight: 600; overflow-wrap: anywhere; }
  .llm-tag.limited { color: #fcd574; border-color: #b5852866; background: #fbbf2412; }
  .llm-tag.active { color: #86efac; border-color: #4ade8066; background: #4ade8012; }

  /* The hero card's styles. The timeline's live in RunSteps, shared with
     HISTORY. `.ip-body` is copied because the parent keeps its own for the
     other tabs; `.copy-wrap` is `:global` in the parent. */

  .ip-body{
    flex:1;overflow-y:auto;overflow-x:hidden;
    padding:12px 14px 20px;
    scrollbar-width:thin;scrollbar-color:rgba(120,130,160,.25) transparent;
  }
  .ip-body::-webkit-scrollbar{width:6px}
  .ip-body::-webkit-scrollbar-thumb{background:rgba(120,130,160,.2);border-radius:3px}
  .ip-body::-webkit-scrollbar-thumb:hover{background:rgba(120,130,160,.35)}

  .ip-empty{padding:16px 12px;font-size:12px}


  /* ── LIVE tab ── */
  .live-body{padding-top:4px}
  .live-hero{margin:0 0 10px;gap:8px;position:relative;overflow:hidden}
  .live-hero-head{display:flex;align-items:center;gap:10px;position:relative;z-index:1}
  .live-badge{letter-spacing:.12em}
  .live-hero-name{font-size:13px}

  .live-now{
    display:flex;align-items:flex-start;gap:14px;position:relative;z-index:1;
    padding:10px 12px;border-radius:10px;
    background:rgba(255,255,255,.02);border:1px solid rgba(120,130,160,.12);
  }
  .live-waiting{opacity:.75}
  .live-now-icon-wrap{position:relative;width:40px;height:40px;flex-shrink:0}
  .live-now-icon{
    position:relative;z-index:2;
    width:40px;height:40px;display:inline-flex;align-items:center;justify-content:center;
    background:linear-gradient(135deg, rgba(239,93,110,.25), rgba(239,93,110,.1));
    border:1px solid rgba(239,93,110,.4);
    border-radius:50%;font-size:18px;
  }
  .live-now-halo{
    position:absolute;inset:-4px;border-radius:50%;
    border:2px solid rgba(239,93,110,.45);
    animation:live-halo 1.6s ease-out infinite;
  }
  @keyframes live-halo{
    0%{transform:scale(.9);opacity:.8}
    100%{transform:scale(1.7);opacity:0}
  }
  .live-now-body{flex:1;min-width:0}
  .live-now-lbl{
    font:700 9px 'Syne',sans-serif;letter-spacing:1.2px;text-transform:uppercase;
    color:#ff7a8a;margin-bottom:3px;
  }
  .live-now-txt{
    font:500 12px/1.5 'Manrope',sans-serif;color:#e5e8f0;
    word-break:break-word;overflow-wrap:anywhere;white-space:pre-wrap;
    max-height:480px;overflow-y:auto;padding-right:4px;
    scrollbar-width:thin;scrollbar-color:rgba(120,130,160,.25) transparent;
  }
  .live-tool{
    font:600 10px 'JetBrains Mono',monospace;
    background:rgba(251,191,36,.14);color:#fbbf24;
    padding:1px 6px;border-radius:3px;margin-right:6px;
  }
  .live-now-clock{
    flex-shrink:0;font:500 9px 'JetBrains Mono',monospace;color:#6a6f82;
  }

  /* Plain-language summary line under the LIVE hero icon — same idea as
     .live-step-text but bigger because it's the headline action. */
  .live-now-summary{
    margin-top:4px;color:#e0e3ee;
    font:500 13px/1.45 'Manrope',sans-serif;
    word-break:break-word;
  }

  /* ── Totals row inside the timeline header — current run elapsed + tok */
  /* Short facts of the head step and the scalar arguments of a call. */
  .live-tag{
    flex-shrink:0;display:inline-flex;align-items:center;gap:4px;margin-top:1px;
    padding:1px 7px;border-radius:999px;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis;
    font:600 9.5px 'JetBrains Mono',monospace;
    color:#c8cee0;background:rgba(120,130,160,.12);border:1px solid rgba(120,130,160,.18);
  }
  .live-tag-k{color:#6f7590;font-weight:500}
  .live-tag.good{color:#5fdba0;background:rgba(95,219,160,.12);border-color:rgba(95,219,160,.3)}
  .live-tag.bad{color:#ef8090;background:rgba(239,93,110,.14);border-color:rgba(239,93,110,.3)}
  .live-tag.warn{color:#f5c76a;background:rgba(240,180,76,.12);border-color:rgba(240,180,76,.3)}
  .live-now-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
  .live-arg{
    display:inline-block;margin:0 4px 1px 0;padding:0 5px;border-radius:3px;
    font:500 9.5px/1.6 'JetBrains Mono',monospace;color:#c0c5d8;
    background:rgba(120,130,160,.10);border:1px solid rgba(120,130,160,.12);
    max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:baseline;
  }
  .live-arg-k{color:#6f7590;margin-right:4px}

  .live-now-action{color:#f0b44c}
  .live-now-action-body{display:flex;gap:10px;margin-top:4px}
</style>
