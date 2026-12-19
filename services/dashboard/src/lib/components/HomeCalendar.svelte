<script lang="ts">
  import { onMount } from 'svelte';
  import { apiFetch } from '$lib/api';
  import { t, dateLocale } from '$lib/i18n';

  type Entry = { id: string; type: string; extra?: string; title: string };
  let events: (Entry & { day: string })[] = [];
  let loading = true;
  let failed = false;
  const controller = new AbortController();

  async function load() {
    loading = true;
    failed = false;
    try {
      const response = await apiFetch('/api/dashboard/calendar?days=30', {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
      }) as { days: Record<string, Entry[]> };
      if (!response?.days || typeof response.days !== 'object') throw Error('Missing calendar');
      events = Object.entries(response.days).sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([day, items]) => items.filter(item =>
          (item.type === 'maintenance' && item.extra === 'home') ||
          (item.type === 'document' && item.id === 'insurance-expiry' && item.extra === 'insurance')
        ).map(item => ({ ...item, day })));
    } catch { failed = true; }
    finally { loading = false; }
  }
  onMount(() => {
    void load();
    return () => controller.abort();
  });
</script>

<section class="ol-page fill">
  <header>
    <h1 class="ol-title">{$t('ui.homeAgenda')}</h1>
    <a href="/extensions" class="ol-btn ghost">{$t('ui.extensions')}</a>
  </header>
  <p class="ol-sub">{$t('ui.homeLimited')}</p>
  <div class="dashboard-body">
    {#if loading}
      <p role="status">{$t('live.loading')}</p>
    {:else if failed}
      <p role="alert">{$t('ui.homeError')}</p>
      <button class="ol-btn" on:click={load}>{$t('action.retry')}</button>
    {:else if !events.length}
      <p class="ol-card">{$t('ui.homeEmpty')}</p>
    {:else}
      {#each events as event}
        <article class="ol-tile" style:--oc={event.type === 'maintenance' ? '#FBBF24' : '#22D3EE'}>
          <time datetime={event.day}>{new Date(event.day + 'T12:00:00').toLocaleDateString($dateLocale, {dateStyle:'medium'})}</time>
          <strong>{event.type === 'maintenance' ? event.title : $t('ui.homeInsurance')}</strong>
        </article>
      {/each}
    {/if}
  </div>
</section>

<style>
  header { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  article { margin-bottom:8px; overflow-wrap:anywhere; }
  time { color:var(--oc); }
</style>
