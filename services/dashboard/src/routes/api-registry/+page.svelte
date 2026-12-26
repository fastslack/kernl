<script lang="ts">
  import { t } from '$lib/i18n';
  import { apiRegistry } from '$lib/stores.js';
  import { rpcOrCall } from '$lib/ws.js';
  import { PageShell, StatTile, Card, Btn, PALETTE } from '$shared/components/page/index';
  import Empty from '$shared/components/Empty.svelte';

  $: data = ($apiRegistry as any);
  $: cats = (data?.categories ?? []) as any[];
  $: apis = (data?.apis ?? []) as any[];
  $: stats = data?.stats ?? {};

  let search = '';
  let selectedCat = '';

  $: filtered = apis.filter((api: any) => {
    const q = search.toLowerCase();
    const matchQ = !q || api.name?.toLowerCase().includes(q) || api.description?.toLowerCase().includes(q) || (api.tags ?? '').toLowerCase().includes(q);
    const matchCat = !selectedCat || api.category_id === selectedCat;
    return matchQ && matchCat;
  });

  let testingId: string | null = null;
  let testResults: Record<string, { ok: boolean; msg: string }> = {};

  async function testApi(api: any) {
    testingId = api.id;
    testResults[api.id] = { ok: false, msg: 'Testing...' };
    testResults = { ...testResults };
    try {
      const d = await rpcOrCall('registry.apis.test', { id: api.id }, async () => {
        const res = await fetch(`/api/registry/apis/${api.id}/test`, { method: 'POST' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      });
      if (d.ok) {
        testResults[api.id] = { ok: true, msg: `OK ${d.latencyMs ?? ''}ms` };
      } else {
        testResults[api.id] = { ok: false, msg: 'Failed' };
      }
    } catch (e: any) {
      testResults[api.id] = { ok: false, msg: 'Error' };
    } finally {
      testingId = null;
      testResults = { ...testResults };
      // Clear after 3s
      setTimeout(() => {
        delete testResults[api.id];
        testResults = { ...testResults };
      }, 3000);
    }
  }
</script>

<PageShell title={$t('ui.api')} sub={$t('ui.apiSub')} flow>
  <svelte:fragment slot="tiles">
    {#if data}
      <StatTile color={PALETTE.cyan} value={stats.totalApis ?? apis.length} label={`${$t('ui.totalApi')} · ${$t('ui.available')}`} />
      <StatTile color={PALETTE.violet} value={stats.totalCategories ?? cats.length} label={`${$t('ui.categories')} · ${$t('ui.typesLower')}`} />
      <StatTile color={PALETTE.emerald} value={stats.withKeys ?? 0} label={`${$t('ui.keys')} · ${$t('ui.configured')}`} />
      <StatTile color={PALETTE.gold} value={stats.freeApis ?? 0} label={`${$t('ui.freeApi')} · ${$t('ui.noAuth')}`} />
    {/if}
  </svelte:fragment>

  {#if !data}
    <Card scroll={false}><Empty message={$t('ui.apiMissing')} /></Card>
  {:else}
    <div class="ar-body">
      <div class="ol-tools">
        <label class="ol-search"><span aria-hidden="true">⌕</span>
          <input type="text" placeholder={$t('ui.searchApi')} bind:value={search} />
        </label>
        <select class="ol-select" bind:value={selectedCat} aria-label={$t('ui.category')}>
          <option value="">{$t('ui.allCategories')}</option>
          {#each cats as c}
            <option value={c.id}>{c.name}</option>
          {/each}
        </select>
        <span class="ol-count">{filtered.length} / {apis.length}</span>
      </div>

      {#if filtered.length === 0}
        <Card scroll={false}><Empty message="No APIs found." /></Card>
      {:else}
        <div class="ol-grid ar-grid">
          {#each filtered as api}
            <div class="ol-tile" style="--oc: {api.hasKey ? PALETTE.emerald : api.is_free ? PALETTE.gold : PALETTE.cyan}">
              <div class="ol-row1">
                <span class="ar-name"><span class="ol-name">{api.name}</span><small>{api.category_name ?? 'Uncategorized'}</small></span>
                <span class="ar-badges">
                  {#if api.hasKey}<span class="ol-chip" style="--c: {PALETTE.emerald}">{$t('ui.key')}</span>{/if}
                  {#if api.is_free}<span class="ol-chip" style="--c: {PALETTE.gold}">{$t('ui.freeTag')}</span>{/if}
                  <span class="ol-chip">{api.auth_type ?? 'none'}</span>
                </span>
              </div>

              {#if api.description}
                <p class="ar-desc">{api.description.length > 120 ? api.description.slice(0, 120) + '...' : api.description}</p>
              {/if}

              <div class="ol-row2 ar-foot">
                <span class="ar-tags">
                  {#each (api.tags ?? '').split(',').filter(Boolean).slice(0, 3) as tag}
                    <span class="ol-chip soft">{tag.trim()}</span>
                  {/each}
                </span>
                <span class="ar-acts">
                  {#if api.docs_url}
                    <a class="ol-clear" href={api.docs_url} target="_blank" rel="noopener">{$t('ui.docs')}</a>
                  {/if}
                  <span class="ar-test" class:ok={testResults[api.id]?.ok} class:bad={!testResults[api.id]?.ok && !!testResults[api.id]?.msg}>
                    <Btn small disabled={testingId === api.id} on:click={() => testApi(api)}>{testResults[api.id]?.msg ?? 'Test'}</Btn>
                  </span>
                </span>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</PageShell>

<style>
  .ar-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .ar-grid { grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
  .ar-name { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .ar-name small { font-size: 11px; color: var(--text-3); }
  .ar-badges { display: flex; gap: 4px; flex: none; }
  .ar-desc { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--text-2); max-height: 38px; overflow: hidden; }
  .ar-foot { margin-top: auto; padding-top: 7px; border-top: 1px solid var(--border); }
  .ar-tags, .ar-acts { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; min-width: 0; }
  .ar-test.ok :global(.ol-btn) { color: var(--green); }
  .ar-test.bad :global(.ol-btn) { color: var(--red); }
</style>
