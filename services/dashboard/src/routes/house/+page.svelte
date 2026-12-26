<script lang="ts">
  import { t } from '$lib/i18n';
  import { onMount } from 'svelte';
  import { house } from '$lib/stores.js';
  import { PageShell, StatTile, Card, PALETTE } from '$shared/components/page/index';
  import Empty from '$shared/components/Empty.svelte';
  import HomeCalendar from '$lib/components/HomeCalendar.svelte';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import { fmtTime, formatCents } from '$shared/utils';

  $: hd = ($house as any);
  // The store is fed by a channel push that may never come (module absent):
  // show the skeleton for a bounded time, then fall back to the empty state.
  let waited = false;
  onMount(() => { const t = setTimeout(() => (waited = true), 4000); return () => clearTimeout(t); });
  // API shape: { available, overdueMaintenance:[], upcomingMaintenance:[], activeProjects:[],
  //              openIncidents:[], expiringWarranties:[], ytdSpendCents, applianceCount, vendorCount }
  $: maintenance = (hd?.overdueMaintenance ?? []) as any[];
  $: projects = (hd?.activeProjects ?? []) as any[];
  $: incidents = (hd?.openIncidents ?? []) as any[];
  $: warranties = (hd?.expiringWarranties ?? []) as any[];
  $: hasAny = maintenance.length || incidents.length || projects.length || warranties.length
    || (hd?.applianceCount ?? 0) > 0;

  // A priority or severity as a chip color (what Badge's variants used to mean).
  function levelColor(level: string | undefined): string {
    if (level === 'overdue' || level === 'emergency' || level === 'critical') return PALETTE.rose;
    if (level === 'high' || level === 'urgent') return PALETTE.orange;
    if (level === 'medium') return PALETTE.gold;
    return PALETTE.slate;
  }
</script>

{#if (!hd && waited) || hd?.available === false}
  <HomeCalendar />
{:else}
<PageShell title={$t('ui.house')} sub={$t('ui.houseSub')} flow>
  <svelte:fragment slot="tiles">
    {#if hd || waited}
      <StatTile color={maintenance.length > 0 ? PALETTE.rose : PALETTE.slate} value={maintenance.length} label={$t('ui.maintenance')} alert={maintenance.length > 0} />
      <StatTile color={PALETTE.sky} value={projects.length} label={$t('ui.activeProjects')} />
      <StatTile color={incidents.length > 0 ? PALETTE.orange : PALETTE.slate} value={incidents.length} label={$t('ui.incidents')} />
      <StatTile color={warranties.length > 0 ? PALETTE.gold : PALETTE.slate} value={warranties.length} label={$t('ui.warranties')} />
      <StatTile color={PALETTE.violet} value={formatCents(hd?.ytdSpendCents ?? 0)} label={$t('ui.spend')} />
      <StatTile color={PALETTE.cyan} value={hd?.applianceCount ?? 0} label={`${$t('ui.appliances')} · ${hd?.vendorCount ?? 0} vendors`} />
    {/if}
  </svelte:fragment>

  {#if !hd && !waited}
    <Skeleton variant="cards" rows={6} />
  {:else if !hasAny}
    <Card scroll={false}>
      <Empty
        icon="🏠"
        title={$t('ui.homeTitle')}
        hint={$t('ui.homeHint')}
      />
    </Card>
  {:else}
    <div class="ol-cards">
      {#if maintenance.length}
        <Card title={$t('ui.maintenance')} color={PALETTE.rose} count={maintenance.length} scroll={false}>
          <ul class="ol-list">
            {#each maintenance as m}
              <li class="ol-row" style="--oc: {PALETTE.rose}">
                <span class="ol-row-txt"><b>{m.name}</b>
                  <small>{#if m.next_due}Due: {fmtTime(m.next_due)}{/if}{#if m.next_due && m.estimated_cost_cents} · {/if}{#if m.estimated_cost_cents}{formatCents(m.estimated_cost_cents)}{/if}</small></span>
                <span class="ol-chip" style="--c: {levelColor(m.priority ?? 'medium')}">{m.priority ?? 'medium'}</span>
              </li>
            {/each}
          </ul>
        </Card>
      {/if}

      {#if incidents.length}
        <Card title={$t('ui.incidents')} color={PALETTE.orange} count={incidents.length} scroll={false}>
          <ul class="ol-list">
            {#each incidents as inc}
              <li class="ol-row" style="--oc: {PALETTE.orange}">
                <span class="ol-row-txt"><b>{inc.title}</b>{#if inc.date_reported}<small>{fmtTime(inc.date_reported)}</small>{/if}</span>
                <span class="ol-chip" style="--c: {levelColor(inc.severity)}">{inc.severity}</span>
                <span class="ol-chip">{inc.status}</span>
              </li>
            {/each}
          </ul>
        </Card>
      {/if}

      {#if projects.length}
        <Card title={$t('ui.activeProjects')} color={PALETTE.sky} count={projects.length} scroll={false}>
          <ul class="ol-list">
            {#each projects as p}
              <li class="ol-row" style="--oc: {PALETTE.sky}">
                <span class="ol-row-txt"><b>{p.title}</b>
                  <small>{#if p.budget_cents}Budget: {formatCents(p.budget_cents)}{/if}{#if p.budget_cents && p.actual_cents} · {/if}{#if p.actual_cents}Actual: {formatCents(p.actual_cents)}{/if}</small></span>
                <span class="ol-chip">{p.status}</span>
              </li>
            {/each}
          </ul>
        </Card>
      {/if}

      {#if warranties.length}
        <Card title={$t('ui.warranties90')} color={PALETTE.gold} count={warranties.length} scroll={false}>
          <ul class="ol-list">
            {#each warranties as w}
              <li class="ol-row" style="--oc: {PALETTE.gold}">
                <span class="ol-row-txt"><b>{w.name}</b><small>Expires: {fmtTime(w.warranty_expiry)}</small></span>
              </li>
            {/each}
          </ul>
        </Card>
      {/if}
    </div>
  {/if}
</PageShell>
{/if}
