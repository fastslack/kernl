<script lang="ts">
  /** Where a sent request is: one lit step per stage, what is happening now, and the way to the issue and its MRs. */
  import { STEPS, issueOf, type Track } from './track.js';
  import { ago } from './view.js';
  import { t } from '$lib/i18n/index.js';

  export let track: Track | null = null;
  /** Who has it, by name, and what they are doing this second. */
  export let holder: { name: string; running: boolean; since: string } | null = null;
  export let step = '';
  /** Under a row that already says the state and has the answer button: no box, only what the row leaves out. */
  export let compact = false;
  export let onAgent: (() => void) | null = null;
  /** Set when the office waits on the operator: opens its question. */
  export let onAnswer: (() => void) | null = null;
  export let issue: ReturnType<typeof issueOf> = null;

  const mr = (u: string) => `MR !${/(\d+)\/?$/.exec(u)?.[1] ?? ''}`;
</script>

<div class="tk t-{track?.tone ?? 'live'}" class:compact>
  {#if track}
  <ol aria-label={$t('inbox.track.label')}>
    {#each STEPS as s, n}
      <li class:past={n < track.step || track.tone === 'done'} class:cur={n === track.step && track.tone !== 'done'} aria-current={n === track.step ? 'step' : undefined}>
        <i aria-hidden="true"></i><span>{$t(s)}</span>
      </li>
    {/each}
  </ol>
  {#if !compact || issue || track.prs.length}
  <p class="now">{#if !compact}<b>{track.now}</b>{#if track.parts}<span>{track.parts}</span>{/if}{#if track.since}<span>{ago(track.since, $t)}</span>{/if}{/if}
    <span class="links">
      {#if issue}<a href={issue.url} target="_blank" rel="noreferrer">{$t('inbox.track.see_issue')}</a>{/if}
      {#each track.prs as u (u)}<a href={u} target="_blank" rel="noreferrer">{mr(u)}</a>{/each}
    </span>
  </p>
  {/if}
  {#if track.reason}<p class="why">{track.reason}</p>{/if}
  {/if}
  {#if holder || (onAnswer && !compact)}
    <div class="who">
      {#if holder}
        <button type="button" class="ag" on:click={() => onAgent?.()} title={$t('inbox.open.agent')}>
          <i class:on={holder.running} aria-hidden="true"></i><b>{holder.name}</b>
          <span>{holder.running ? $t('inbox.track.holder.running') : track ? $t('inbox.track.holder.last') : $t('inbox.track.holder.inbox')}</span>
        </button>
        {#if holder.running && step}{#key step}<span class="step" aria-live="polite">{step}</span>{/key}{/if}
      {/if}
      {#if onAnswer && !compact}<button type="button" class="ol-btn go sm ans" on:click={onAnswer}>{$t('inbox.track.answer')}</button>{/if}
    </div>
  {/if}
</div>

<style>
  .tk { --c: #22D3EE; display: flex; flex-direction: column; gap: 8px; padding: 11px 12px; border-radius: 12px; background: color-mix(in srgb, var(--c) 8%, var(--surface-2)); border: 1px solid color-mix(in srgb, var(--c) 38%, var(--border)); }
  .tk.compact { padding: 0; border: 0; background: none; } .compact .links { margin-left: 0; }
  .t-wait { --c: #FBBF24; } .t-stuck { --c: #F43F5E; } .t-done { --c: #34D399; } .t-closed { --c: #94A3B8; }
  ol { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 4px; }
  li { display: flex; flex-direction: column; gap: 5px; font-size: 11px; line-height: 1.25; color: var(--text-3); }
  li i { height: 5px; border-radius: 999px; background: var(--border-h); }
  li.past { color: var(--text-2); } li.past i { background: color-mix(in srgb, var(--c) 60%, transparent); }
  li.cur { color: var(--text-1); font-weight: 700; } li.cur i { background: var(--c); box-shadow: 0 0 10px var(--c); }
  .t-live li.cur i { animation: tk 1.6s ease-in-out infinite; }
  @keyframes tk { 50% { opacity: .45; } }
  p { margin: 0; font-size: 12.5px; line-height: 1.45; }
  .now { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; color: var(--text-3); }
  .now b { color: color-mix(in srgb, var(--c) 65%, white); }
  .links { margin-left: auto; display: flex; flex-wrap: wrap; gap: 10px; }
  a { color: #93c5fd; text-decoration: none; } a:hover { text-decoration: underline; }
  a:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
  .why { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 120px; overflow: auto; color: var(--text-1); }
  .who { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .ag { flex: none; display: inline-flex; align-items: center; gap: 7px; height: 28px; padding: 0 11px; border-radius: 999px; cursor: pointer; font: inherit; font-size: 12px; color: var(--text-2);
    background: color-mix(in srgb, #A78BFA 14%, var(--surface-2)); border: 1px solid color-mix(in srgb, #A78BFA 45%, transparent); transition: border-color .12s, background .12s; }
  .ag b { color: #ddd6fe; } .ag:hover { border-color: #A78BFA; background: color-mix(in srgb, #A78BFA 24%, var(--surface-2)); }
  .ag:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
  .ag i { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); } .ag i.on { background: #34D399; box-shadow: 0 0 9px #34D399; animation: tk 1.3s ease-in-out infinite; }
  .step { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--text-2); animation: st .18s ease-out; }
  @keyframes st { from { opacity: 0; transform: translateY(3px); } }
  .ans { margin-left: auto; }
  @media (max-width: 700px) { ol { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  @media (prefers-reduced-motion: reduce) { .t-live li.cur i, .ag i.on, .step { animation: none; } }
</style>
