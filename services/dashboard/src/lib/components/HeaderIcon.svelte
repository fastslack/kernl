<script lang="ts" context="module">
  /** A header badge never grows past three characters: 4414 unread reads as "99+". */
  export function badgeText(n: number): string {
    return n > 99 ? '99+' : String(n);
  }
</script>

<script lang="ts">
  /*
    The header's status icons, drawn as one stroke family (currentColor, so they
    follow the theme) instead of emoji that each platform paints its own way.
  */
  export let name: 'tasks' | 'mail' | 'outbox' | 'bell' | 'agents' | 'pulse' | 'globe' | 'chart' | 'bolt' | 'users';
  export let size = 17;
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  {#if name === 'tasks'}
    <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
    <path d="M8 12.2l2.8 2.8L16.2 9.3" />
  {:else if name === 'mail'}
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="M3.8 6.5l8.2 6.2 8.2-6.2" />
  {:else if name === 'outbox'}
    <path d="M12 14.5V3.8" />
    <path d="M7.8 8l4.2-4.2L16.2 8" />
    <path d="M4 13.5v4.2A2.3 2.3 0 0 0 6.3 20h11.4a2.3 2.3 0 0 0 2.3-2.3v-4.2" />
  {:else if name === 'bell'}
    <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z" />
    <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
  {:else if name === 'agents'}
    <rect x="4.5" y="7" width="15" height="11" rx="3.5" />
    <path d="M12 3.5V7" /><circle cx="12" cy="3" r=".6" />
    <circle cx="9.3" cy="12.2" r="1.2" /><circle cx="14.7" cy="12.2" r="1.2" />
    <path d="M2.5 11.5v3M21.5 11.5v3" />
  {:else if name === 'pulse'}
    <path d="M3 12h3.8l2.4-5.5 4.2 11 2.4-5.5H21" />
  {:else if name === 'globe'}
    <circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17" /><path d="M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5s1.2-6.1 3.8-8.5z" />
  {:else if name === 'chart'}
    <path d="M4 20V4" /><path d="M4 20h16" /><path d="M7.5 15l3.5-4 3 2.5 4.5-6" />
  {:else if name === 'bolt'}
    <path d="M13 3L5.5 13.5h5.5L10 21l8-10.5h-5.5z" />
  {:else if name === 'users'}
    <circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" />
    <path d="M15.5 5.6a3 3 0 0 1 0 5.8" /><path d="M17.5 14.8c1.7.6 2.8 2.2 3.1 4.7" />
  {/if}
</svg>
