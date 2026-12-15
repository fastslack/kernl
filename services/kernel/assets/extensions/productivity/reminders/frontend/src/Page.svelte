<script lang="ts">
  // /reminders — migrated from services/dashboard/src/routes/reminders/+page.svelte
  // (Fase 2b). Read-only view over the shell "data" store (dashboard channel);
  // the shell keeps hydrating it for this path.
  import ViewHeader from '$shared/components/ViewHeader.svelte';
  import Panel from '$shared/components/Panel.svelte';
  import KpiCard from '$shared/components/KpiCard.svelte';
  import Badge from '$shared/components/Badge.svelte';
  import Empty from '$shared/components/Empty.svelte';
  import { onDestroy } from 'svelte';
  import type { ExtPageContext } from '$shared/types';
  import { createI18n, bcp47, type Translate } from '$shared/i18n';
  import { dicts } from './i18n/index.js';

  export let ctx: ExtPageContext;

  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  const uiLocale = i18n.locale;
  onDestroy(i18n.destroy);

  // Local port of fmtTime from $shared/utils (browser locale there): same
  // format options, in the active UI language.
  function fmtTime(iso: string | undefined | null, loc: string): string {
    if (!iso) return '?';
    try {
      return new Date(iso).toLocaleString(bcp47(loc), {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return iso;
    }
  }

  // Display label for a status / repeat code; an unknown code is shown as-is.
  function codeLabel(tr: Translate, group: string, code: string): string {
    const key = group + '.' + code;
    const label = tr(key);
    return label === key ? code : label;
  }

  const data = ctx.getStore('data') as any;

  $: d = ($data as any);
  $: reminders = d?.reminders ?? {};
  // API shape: { overdue:[], upcoming24h:[], byStatus:{active,snoozed,...}, firedToday, recurringCount }
  $: overdue = (reminders.overdue ?? []) as any[];
  $: upcoming = (reminders.upcoming24h ?? []) as any[];
  $: activeCount = (reminders.byStatus as Record<string, number>)?.active ?? 0;
  // Combine for "all" display
  $: all = (() => {
    const seen = new Set<string>();
    const result: any[] = [];
    for (const r of [...overdue, ...upcoming]) {
      if (!seen.has(r.id)) { seen.add(r.id); result.push(r); }
    }
    return result;
  })();
</script>

<ViewHeader title={$t('header.title')} sub={$t('header.sub', { n: activeCount })} />

{#if !d}
  <div class="loading-view">{$t('loading')}</div>
{:else}
  <div class="kpi-row anim">
    <KpiCard label={$t('kpi.active')} value={activeCount} accent="--teal" color="var(--teal)" />
    <KpiCard label={$t('kpi.overdue')} value={overdue.length} accent="--red" color={overdue.length > 0 ? 'var(--red)' : 'var(--text-1)'} />
    <KpiCard label={$t('kpi.upcoming')} value={upcoming.length} accent="--gold" color="var(--gold)" />
    <KpiCard label={$t('kpi.fired')} value={reminders.firedToday ?? 0} accent="--blue" />
  </div>

  {#if overdue.length}
    <Panel title={$t('overdue.title', { n: overdue.length })} dotColor="var(--red)" cls="anim d1" style="border-color:var(--red)">
      {#each overdue as r}
        <div class="agenda-item">
          <span class="agenda-time" style="color:var(--red)">{fmtTime(r.trigger_at, $uiLocale)}</span>
          <div class="agenda-content">
            <div class="agenda-title">{r.title}</div>
            {#if r.body}<div style="font-size:11px;color:var(--text-2);margin-top:2px">{r.body}</div>{/if}
            <div class="agenda-meta">
              <Badge text={$t('badge.overdue')} variant="overdue" />
              {#if r.repeat !== 'none'}<Badge text={codeLabel($t, 'repeat', r.repeat)} variant="teal" />{/if}
            </div>
          </div>
        </div>
      {/each}
    </Panel>
  {/if}

  {#if upcoming.length}
    <Panel title={$t('upcoming.title')} dotColor="var(--gold)" cls="anim d2">
      {#each upcoming as r}
        <div class="agenda-item">
          <span class="agenda-time">{fmtTime(r.trigger_at, $uiLocale)}</span>
          <div class="agenda-content">
            <div class="agenda-title">{r.title}</div>
            {#if r.body}<div style="font-size:11px;color:var(--text-2);margin-top:2px">{r.body}</div>{/if}
            <div class="agenda-meta">
              <Badge text={$t('badge.upcoming')} variant="low" />
              {#if r.repeat !== 'none'}<Badge text={codeLabel($t, 'repeat', r.repeat)} variant="teal" />{/if}
            </div>
          </div>
        </div>
      {/each}
    </Panel>
  {/if}

  <Panel title={$t('all.title')} dotColor="var(--text-2)" cls="anim d3">
    {#if !all.length}
      <Empty message={$t('all.empty')} />
    {:else}
      {#each all as r}
        <div class="agenda-item">
          <span class="agenda-time" style={r.status === 'fired' && new Date(r.trigger_at) < new Date() ? 'color:var(--red)' : ''}>{fmtTime(r.trigger_at, $uiLocale)}</span>
          <div class="agenda-content">
            <div class="agenda-title">{r.title}</div>
            <div class="agenda-meta">
              <Badge text={codeLabel($t, 'status', r.status)} variant={r.status} />
              {#if r.repeat !== 'none'}<Badge text={codeLabel($t, 'repeat', r.repeat)} variant="teal" />{/if}
            </div>
          </div>
        </div>
      {/each}
    {/if}
  </Panel>
{/if}
