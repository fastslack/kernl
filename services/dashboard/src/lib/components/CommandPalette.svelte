<script lang="ts">
  import { t } from '$lib/i18n';
  import { createEventDispatcher, tick } from 'svelte';

  export let open = false;
  export let commands: Array<{ label: string; action: () => void }> = [];

  const dispatch = createEventDispatcher<{
    close: void;
    select: { command: { label: string; action: () => void } };
  }>();

  let query = '';
  let cmdInput: HTMLInputElement;
  let selectedIndex = 0;
  let results: HTMLDivElement;

  $: filtered = query
    ? commands.filter(c => c.label.toLowerCase().includes(query.toLowerCase()))
    : commands;

  async function highlight(index: number) {
    selectedIndex = Math.max(0, Math.min(index, filtered.length - 1));
    await tick();
    results?.children[selectedIndex]?.scrollIntoView({ block: 'nearest' });
  }

  // Focus input when opened
  $: if (open) {
    query = '';
    void highlight(0);
    void tick().then(() => { if (open) cmdInput?.focus(); });
  }

  function close() {
    dispatch('close');
  }

  function selectItem(cmd: { label: string; action: () => void }) {
    dispatch('select', { command: cmd });
    close();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      void highlight(selectedIndex + 1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      void highlight(selectedIndex - 1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[selectedIndex]) selectItem(filtered[selectedIndex]);
      return;
    }
  }
</script>

<div
  class="cmd-overlay"
  class:open inert={!open}
  on:click|self={close}
  role="presentation"
>
  <div class="cmd-modal" role="dialog" aria-modal="true" aria-label={$t('ui.commands')}>
    <input
      bind:this={cmdInput}
      bind:value={query}
      on:input={() => highlight(0)}
      class="cmd-input"
      placeholder={$t('ui.searchCommands')} aria-label={$t('ui.searchCommands')}
      autocomplete="off"
      on:keydown={handleKeydown}
    />
    <div class="cmd-results" bind:this={results}>
      {#each filtered as cmd, i}
        <button type="button"
          class="cmd-item"
          class:cmd-item-selected={i === selectedIndex}
          on:click={() => selectItem(cmd)}
          on:keydown={e => { if (e.key === 'Escape') close(); }}
        >
          <span class="cmd-item-icon">→</span>
          <span>{cmd.label}</span>
        </button>
      {/each}
    </div>
  </div>
</div>
