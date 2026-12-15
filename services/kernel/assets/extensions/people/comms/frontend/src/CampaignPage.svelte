<script lang="ts">
  // /comms/campaign/:id — migrated from
  // services/dashboard/src/routes/comms/campaign/[id]/+page.svelte (Fase 2b).
  // The id comes from the Root sub-router (pathname), not $page.params.
  import ViewHeader from '$shared/components/ViewHeader.svelte';
  import Panel from '$shared/components/Panel.svelte';
  import Badge from '$shared/components/Badge.svelte';
  import Empty from '$shared/components/Empty.svelte';
  import { onDestroy } from 'svelte';
  import { createI18n } from '$shared/i18n';
  import { dicts, codeLabel, fmtTime } from './i18n/index.js';
  import type { ExtPageContext } from '$shared/types';
  import { jsonApi } from '$shared/api';

  export let ctx: ExtPageContext;
  export let id: string;

  const i18n = createI18n({ initial: ctx.locale, dicts, events: ctx.events });
  const t = i18n.t;
  const uiLocale = i18n.locale;
  onDestroy(i18n.destroy);

  const goto = (path: string) => ctx.navigate(path);
  const api = jsonApi((p, i) => ctx.fetchRaw(p, i), { statusMessage: () => $t('campaign.notfound'), bodyError: false });

  $: campaignId = id;

  let campaign: any = null;
  let recipients: any[] = [];
  let loading = true;
  let error = '';

  $: if (campaignId) loadCampaign();

  async function loadCampaign() {
    loading = true; error = '';
    try {
      const data = await ctx.rpc('comms.campaign', { id: campaignId }, () =>
        api.getJson('/api/dashboard/comms/campaign?id=' + encodeURIComponent(campaignId))) as any;
      // The operation answers { ...campaign, campaign, recipients } — one row
      // per campaign_recipients entry, each linked to the message it produced
      // (comm_id) once sent.
      campaign = data.campaign;
      recipients = data.recipients ?? [];
    } catch (e: any) { error = e.message; }
    finally { loading = false; }
  }
</script>

<ViewHeader title={$t('campaign.title')} sub={campaign?.name ?? campaignId}>
  <button class="header-btn" on:click={() => goto('/comms')}>{$t('nav.back')}</button>
</ViewHeader>

{#if loading}
  <div class="loading-view">{$t('campaign.loading')}</div>
{:else if error}
  <Panel cls="anim"><div class="empty">{$t('common.error', { message: error })}</div></Panel>
{:else}
  {#if campaign}
    <div class="kpi-row anim">
      <div class="kpi"><div class="kpi-label">{$t('campaign.kpi.total')}</div><div class="kpi-value">{recipients.length}</div></div>
      <div class="kpi"><div class="kpi-label">{$t('campaign.kpi.sent')}</div><div class="kpi-value" style="color:var(--green)">{recipients.filter(r => r.status === 'sent').length}</div></div>
      <div class="kpi"><div class="kpi-label">{$t('campaign.kpi.failed')}</div><div class="kpi-value" style="color:var(--red)">{recipients.filter(r => r.status === 'failed').length}</div></div>
      <div class="kpi"><div class="kpi-label">{$t('campaign.kpi.pending')}</div><div class="kpi-value" style="color:var(--gold)">{recipients.filter(r => r.status === 'pending').length}</div></div>
    </div>
  {/if}

  {#if !recipients.length}
    <Panel cls="anim"><Empty message={$t('campaign.empty')} /></Panel>
  {:else}
    {#each recipients as r}
      <!-- A recipient opens the message it produced, once there is one. -->
      <div class="panel anim" style="margin-bottom:8px;cursor:{r.comm_id ? 'pointer' : 'default'}" on:click={() => r.comm_id && goto('/comms/edit/' + r.comm_id)} role="button" tabindex="0" on:keypress={() => {}}>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:500">{r.name || r.email}</div>
            <div style="font-size:11px;color:var(--text-3)">{r.name ? r.email : ''}{r.error_message ? (r.name ? ' · ' : '') + r.error_message : ''}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            <Badge text={codeLabel($t, 'status.', r.status)} variant={r.status} />
            <span style="font-size:11px;color:var(--text-3)">{fmtTime(r.sent_at ?? r.created_at, $uiLocale)}</span>
          </div>
        </div>
      </div>
    {/each}
  {/if}
{/if}
