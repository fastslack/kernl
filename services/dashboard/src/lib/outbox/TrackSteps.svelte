<script lang="ts">
  /** Where a sent request is: one lit step per stage, what is happening now, and the way to the issue and its MRs. */
  import { STEPS, issueOf, type Track } from './track.js';
  import { ago } from './view.js';

  export let track: Track;
  export let issue: ReturnType<typeof issueOf> = null;

  const mr = (u: string) => `MR !${/(\d+)\/?$/.exec(u)?.[1] ?? ''}`;
</script>

<div class="tk t-{track.tone}">
  <ol aria-label="Seguimiento">
    {#each STEPS as s, n}
      <li class:past={n < track.step || track.tone === 'done'} class:cur={n === track.step && track.tone !== 'done'} aria-current={n === track.step ? 'step' : undefined}>
        <i aria-hidden="true"></i><span>{s}</span>
      </li>
    {/each}
  </ol>
  <p class="now"><b>{track.now}</b>{#if track.parts}<span>{track.parts}</span>{/if}{#if track.since}<span>{ago(track.since)}</span>{/if}
    <span class="links">
      {#if issue}<a href={issue.url} target="_blank" rel="noreferrer">{track.tone === 'stuck' ? 'Responder en el issue' : 'Ver issue'}</a>{/if}
      {#each track.prs as u (u)}<a href={u} target="_blank" rel="noreferrer">{mr(u)}</a>{/each}
    </span>
  </p>
  {#if track.reason}<p class="why">{track.reason}</p>{/if}
</div>

<style>
  .tk { --c: #22D3EE; display: flex; flex-direction: column; gap: 8px; padding: 11px 12px; border-radius: 12px; background: color-mix(in srgb, var(--c) 8%, var(--surface-2)); border: 1px solid color-mix(in srgb, var(--c) 38%, var(--border)); }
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
  @media (max-width: 700px) { ol { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  @media (prefers-reduced-motion: reduce) { .t-live li.cur i { animation: none; } }
</style>
