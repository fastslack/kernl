<script lang="ts">
  import { t } from '$lib/i18n';
  import { createEventDispatcher } from 'svelte';

  export let open = false;
  export let commands: Array<{ label: string; action: () => void }> = [];

  const dispatch = createEventDispatcher<{
    close: void;
    select: { command: { label: string; action: () => void } };
  }>();

  let query = '';
  let cmdInput: HTMLInputElement;
  let selectedIndex = 0;

  $: filtered = query
    ? commands.filter(c => c.label.toLowerCase().includes(query.toLowerCase()))
    : commands;

  // Reset selection when filter changes
  $: if (filtered) selectedIndex = 0;

  // Focus input when opened
  $: if (open) {
    query = '';
    selectedIndex = 0;
    setTimeout(() => cmdInput?.focus(), 50);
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
      selectedIndex = Math.min(selectedIndex + 1, filtered.length - 1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIndex = Math.max(selectedIndex - 1, 0);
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
  class:open
  on:click|self={close}
  role="presentation"
>
  <div class="cmd-modal" role="dialog" aria-modal="true" aria-label={$t('ui.commands')}>
    <input
      bind:this={cmdInput}
      bind:value={query}
      class="cmd-input"
      placeholder={$t('ui.searchCommands')} aria-label={$t('ui.searchCommands')}
      autocomplete="off"
      on:keydown={handleKeydown}
    />
    <div class="cmd-results">
      {#each filtered as cmd, i}
        <button type="button" style="width:100%;background-color:transparent;border:0;color:inherit;text-align:left;font:inherit"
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
