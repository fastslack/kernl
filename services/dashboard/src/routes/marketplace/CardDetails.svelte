<script lang="ts">
  export let item: { id: string; type: string; tags: string };
  export let themes: { item_id: string; preview_colors?: string }[];

  function parseTags(tags: string): string[] {
    try { return JSON.parse(tags); } catch { return []; }
  }

  $: tags = parseTags(item.tags);
</script>

<!-- Tags -->
{#if tags.length > 0}
  <div class="mp-card-tags">
    {#each tags.slice(0, 5) as tag, i (i)}
      <span class="badge badge-teal" style="font-size:9px">{tag}</span>
    {/each}
  </div>
{/if}

<!-- Theme swatch -->
{#if item.type === 'theme'}
  {@const themeRow = themes.find(t => t.item_id === item.id)}
  {#if themeRow}
    {@const previewColors = JSON.parse(themeRow.preview_colors ?? '[]')}
    <div class="mp-swatch-strip">
      {#each previewColors as color, i (i)}
        <div class="mp-swatch-mini" style="background:{color}"></div>
      {/each}
    </div>
  {/if}
{/if}

<style>
  .mp-card-tags {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }

  /* ── Swatches ─────────────────────────────── */
  .mp-swatch-strip {
    display: flex;
    gap: 2px;
    margin-top: 4px;
    height: 6px;
    border-radius: 3px;
    overflow: hidden;
  }
  .mp-swatch-mini {
    flex: 1;
    min-width: 0;
  }
</style>
