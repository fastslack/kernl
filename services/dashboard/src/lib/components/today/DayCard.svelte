<script lang="ts">
  // «My day»: late, today, under way and the next week in one list, each row with what it is, when, and its actions.
  import { createEventDispatcher } from 'svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { t, dateLocale } from '$lib/i18n/index.js';
  import { updateTaskStatus, dismissReminder, snoozeReminder } from '$lib/api.js';
  import { daysTo, type DayItem, type MyDay } from '$lib/my-day';

  export let day: MyDay | null = null;
  export let now = new Date();

  const dispatch = createEventDispatcher<{ change: void }>();
  const SNOOZE = 30;
  const ICON = { task: 'check', reminder: 'clock', event: 'star' } as const;
  const HUE = { overdue: '#F43F5E', today: '#FBBF24', doing: '#22D3EE', next: '#60A5FA' };
  const SHOW = { overdue: 6, today: 12, doing: 4, next: 6 };
  type Section = keyof MyDay;
  const SECTIONS: Section[] = ['today', 'overdue', 'doing', 'next'];

  let open: Partial<Record<Section, boolean>> = {};
  let busy = '';
  let failed = false;
  /** Settled here a moment ago: gone at once, without waiting for the next read. */
  let settled = new Set<string>();

  $: lists = SECTIONS.map((id) => ({ id, rows: (day?.[id] ?? []).filter((i) => !settled.has(i.key)) }));
  $: total = lists.reduce((n, s) => n + s.rows.length, 0);

  $: rel = new Intl.RelativeTimeFormat($dateLocale, { numeric: 'auto' });
  $: when = (i: DayItem, section: Section): string => {
    if (section === 'today') return i.time ?? '';
    if (!i.date) return '';
    const day = section === 'overdue'
      ? rel.format(daysTo(i.date, now), 'day')
      : new Date(`${i.date}T12:00:00`).toLocaleDateString($dateLocale, { weekday: 'short', day: 'numeric', month: 'short' });
    return [day, i.time].filter(Boolean).join(' · ');
  };
  /** A task still to do opens in the Bandeja; one under way is not listed there, so it opens in Tasks. */
  const href = (i: DayItem) => i.kind !== 'task' ? '/planner' : i.doing ? '/tasks' : `/inbox?kind=task&item=${encodeURIComponent(i.id)}`;

  async function act(i: DayItem, run: () => Promise<unknown>, leaves: boolean) {
    if (busy) return;
    busy = i.key; failed = false;
    try {
      await run();
      if (leaves) settled = new Set([...settled, i.key]);
      dispatch('change');
    } catch { failed = true; } finally { busy = ''; }
  }
</script>

<section class="ol-card day" style="--oc:#FBBF24">
  <h2 class="ol-h"><Icon name="sun" /> {$t('home.day.title')} <a href="/planner">{$t('home.day.agenda')} <Icon name="chev-r" size={13} /></a></h2>
  {#if failed}<p class="ol-banner" role="alert">{$t('home.day.failed')}</p>{/if}
  <div class="scroll">
    {#if !day}
      {#each Array(6) as _, i}<div class="sk" style="--i:{i}" aria-hidden="true"></div>{/each}
    {:else if !total}
      <p class="none">{$t('home.day.clear')}</p>
    {:else}
      {#each lists as s (s.id)}
        {#if s.rows.length || s.id === 'today'}
          <div class="sec" style="--sc:{HUE[s.id]}">
            <h3>{$t(`home.day.${s.id}`)} {#if s.rows.length}<em>{s.rows.length}</em>{/if}</h3>
            {#if !s.rows.length}<p class="none">{$t('home.day.empty')}</p>{/if}
            <ul>
              {#each open[s.id] ? s.rows : s.rows.slice(0, SHOW[s.id]) as i (i.key)}
                <li class:busy={busy === i.key}>
                  <a href={href(i)} title={i.title}>
                    <span class="ic" title={$t(`home.day.kind.${i.kind}`)}><Icon name={ICON[i.kind]} size={14} label={$t(`home.day.kind.${i.kind}`)} /></span>
                    <span class="tx">
                      <b>{i.title}</b>
                      <small>
                        {#if when(i, s.id)}<span class="wh">{when(i, s.id)}</span>{/if}
                        {#if i.priority === 'urgent' || i.priority === 'high'}<span class="pr {i.priority}">{$t(`home.day.prio.${i.priority}`)}</span>{/if}
                        {#if i.doing && s.id !== 'doing'}<span class="dg">{$t('home.day.in_progress')}</span>{/if}
                      </small>
                    </span>
                  </a>
                  {#if i.kind === 'task'}
                    {#if !i.doing}<button title={$t('home.day.start')} aria-label="{$t('home.day.start')}: {i.title}" disabled={!!busy} on:click={() => act(i, () => updateTaskStatus(i.id, 'in_progress'), false)}><Icon name="play" size={13} /></button>{/if}
                    <button class="ok" title={$t('home.day.done')} aria-label="{$t('home.day.done')}: {i.title}" disabled={!!busy} on:click={() => act(i, () => updateTaskStatus(i.id, 'done'), true)}><Icon name="check" size={14} /></button>
                  {:else if i.kind === 'reminder'}
                    <button title={$t('home.day.snooze', { n: SNOOZE })} aria-label="{$t('home.day.snooze', { n: SNOOZE })}: {i.title}" disabled={!!busy} on:click={() => act(i, () => snoozeReminder(i.id, SNOOZE), false)}><Icon name="clock" size={14} /></button>
                    <button class="ok" title={$t('home.day.dismiss')} aria-label="{$t('home.day.dismiss')}: {i.title}" disabled={!!busy} on:click={() => act(i, () => dismissReminder(i.id), true)}><Icon name="check" size={14} /></button>
                  {/if}
                </li>
              {/each}
            </ul>
            {#if s.rows.length > SHOW[s.id]}
              <button class="more" on:click={() => (open = { ...open, [s.id]: !open[s.id] })}>{open[s.id] ? $t('home.day.less') : $t('home.day.more', { n: s.rows.length - SHOW[s.id] })}</button>
            {/if}
          </div>
        {/if}
      {/each}
    {/if}
  </div>
</section>

<style>
  .day { min-height: 0; padding: 12px 8px 8px 14px; gap: 8px; }
  h2 { flex: none; margin: 0 6px 0 0; color: color-mix(in srgb, var(--oc) 75%, white); font-size: 12px; }
  h2 a { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; color: #67e8f9; font: 600 12px var(--font-body); letter-spacing: 0; text-transform: none; text-decoration: none; }
  h2 a:hover { text-decoration: underline; }
  .scroll { margin-top: 2px; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; padding-right: 6px; }
  .sec + .sec { margin-top: 14px; }
  h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; font: 700 13px/1.3 var(--font-display); color: color-mix(in srgb, var(--sc) 70%, white); }
  h3 em { font: 700 11px var(--font-mono); padding: 2px 7px; border-radius: 6px; background: color-mix(in srgb, var(--sc) 18%, transparent); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: center; gap: 5px; border-radius: 9px; border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent); transition: background .15s, opacity .15s; }
  li:hover { background: color-mix(in srgb, var(--sc) 8%, transparent); }
  li.busy { opacity: .5; }
  li a { flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 10px; padding: 7px 4px; color: var(--text-1); text-decoration: none; border-radius: 9px; }
  .ic { flex: none; display: grid; place-items: center; width: 24px; height: 24px; margin-top: 1px; border-radius: 7px; color: color-mix(in srgb, var(--sc) 75%, white); background: color-mix(in srgb, var(--sc) 14%, transparent); }
  .tx { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .tx b { font: 600 13.5px/1.35 var(--font-body); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .tx small { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; font-size: 12px; color: var(--text-2); }
  .tx small:empty { display: none; }
  .wh { color: color-mix(in srgb, var(--sc) 45%, var(--text-2)); }
  .pr, .dg { padding: 0 6px; border-radius: 5px; font-weight: 700; font-size: 11px; line-height: 17px; }
  .pr.urgent { color: #fecdd3; background: color-mix(in srgb, #F43F5E 24%, transparent); }
  .pr.high { color: #fed7aa; background: color-mix(in srgb, #FB923C 20%, transparent); }
  .dg { color: #a5f3fc; background: color-mix(in srgb, #22D3EE 16%, transparent); }
  li button { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; cursor: pointer; color: var(--text-2); background: var(--surface-2); border: 1px solid var(--border); transition: color .15s, border-color .15s; }
  li button:hover:not(:disabled) { color: #67e8f9; border-color: #22D3EE; }
  li button.ok:hover:not(:disabled) { color: #6ee7b7; border-color: #34D399; }
  li button:disabled { opacity: .45; cursor: default; }
  .more { margin: 4px 0 0 34px; padding: 4px 0; border: 0; background: none; cursor: pointer; font: 600 12.5px var(--font-body); color: #67e8f9; }
  .more:hover { text-decoration: underline; }
  .none { margin: 2px 0 6px; font-size: 13px; color: var(--text-2); }
  .sk { height: 40px; margin-bottom: 7px; border-radius: 9px; background: var(--surface-2); opacity: calc(1 - var(--i) * .14); }
</style>
