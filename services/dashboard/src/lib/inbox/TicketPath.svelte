<script lang="ts">
  /** The states of one ticket, first to last: when each began, how long it lasted, and what happened in it. */
  import { t, dateLocale } from '$lib/i18n/index.js';
  import { eventName, lasted, stateName, stepsOf, toneOf, type TicketFull } from './resolved.js';

  export let ticket: TicketFull;
  /** Also the engine's own log, as it wrote it. */
  export let technical = false;
  /** The time now, for a ticket still open: its last state is still running. */
  export let now = 0;

  $: steps = stepsOf(ticket.events, now);
  $: longest = Math.max(1, ...steps.map((s) => s.ms ?? 0));
  const day = (iso: string, loc: string) => new Date(iso).toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long' });
  const hour = (iso: string, loc: string) => new Date(iso).toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
</script>

{#if !steps.length}
  <p class="none">{$t('inbox.resolved.no_events')}</p>
{:else}
  {#if ticket.more_events}<p class="none">{$t('inbox.resolved.cut')}</p>{/if}
  <ol>
    {#each steps as s, i}
      {@const notes = s.notes.filter((n) => technical || !n.technical)}
      {#if i === 0 || day(steps[i - 1].at, $dateLocale) !== day(s.at, $dateLocale)}<li class="day">{day(s.at, $dateLocale)}</li>{/if}
      <li class="st t-{toneOf(s.state)}" class:running={s.running}>
        <time datetime={s.at}>{hour(s.at, $dateLocale)}</time>
        <i aria-hidden="true"></i>
        <div>
          <p class="name"><b>{s.state ? stateName(s.state, $t) : $t('inbox.resolved.st.arrived')}</b>
            {#if s.ms !== null}<span class="len" aria-hidden="true"><span style="width:{Math.max(2, (s.ms / longest) * 100)}%"></span></span><small>{lasted(s.ms, $t)}{s.running ? ` · ${$t('inbox.progress.running')}` : ''}</small>{/if}</p>
          {#each notes as n}
            <p class="note"><b>{eventName(n.kind, $t)}</b>{#if n.times > 1}<small>×{n.times}</small>{/if}<small>{hour(n.at, $dateLocale)}</small>
              {#if technical}<code>{n.text}</code>{:else if n.said}<q>{n.said}</q>{/if}</p>
          {/each}
        </div>
      </li>
    {/each}
  </ol>
{/if}

<style>
  .none { margin: 6px 12px; font-size: 12px; color: var(--text-2); }
  ol { list-style: none; margin: 0; padding: 0 12px 10px; }
  .day { padding: 6px 0 2px; font: 800 13px var(--font-display); color: var(--text-1); } .day::first-letter { text-transform: uppercase; }
  .st { --c: #22D3EE; position: relative; display: grid; grid-template-columns: 68px 12px minmax(0, 1fr); gap: 10px; padding: 1px 0; }
  .t-done { --c: #34D399; } .t-stuck { --c: #F43F5E; } .t-wait { --c: #FBBF24; } .t-closed { --c: #94A3B8; }
  .st > i { position: relative; width: 9px; height: 9px; margin: 5px 1px 0; border-radius: 50%; background: var(--c); }
  .st:not(:last-child) > i::after { content: ''; position: absolute; left: 4px; top: 9px; width: 1px; height: 500vh; background: var(--border-h); }
  .st { overflow: hidden; }
  time { font: 500 11px/19px var(--font-mono, monospace); color: var(--text-3); font-variant-numeric: tabular-nums; }
  .name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0; font-size: 12px; line-height: 19px; color: var(--text-1); }
  .name b { font: 700 12.5px/19px var(--font-display); min-width: 190px; } small { font-size: 11px; color: var(--text-2); font-variant-numeric: tabular-nums; }
  .len { width: 90px; height: 5px; border-radius: 9px; background: var(--surface-2); overflow: hidden; } .len span { display: block; height: 100%; border-radius: 9px; background: var(--c); }
  .note { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; margin: 2px 0; padding-left: 8px; border-left: 2px solid var(--border-h); font-size: 11.5px; line-height: 16px; color: var(--text-2); }
  .note b { font-weight: 600; } q, code { flex-basis: 100%; overflow-wrap: anywhere; } q { quotes: none; color: var(--text-1); } code { font: 12px/1.5 var(--font-mono, monospace); white-space: pre-wrap; }
  .running > i { box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 28%, transparent); }
  @media (max-width: 900px) { ol { padding: 4px 12px 18px; } .st { grid-template-columns: 62px 11px minmax(0, 1fr); gap: 9px; } .name b { min-width: 0; } }
</style>
