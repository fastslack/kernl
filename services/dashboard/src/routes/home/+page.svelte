<!-- Folded into Today: one page for the day, the team and the chosen panels. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  onMount(() => { void goto('/today', { replaceState: true }); });
</script>
