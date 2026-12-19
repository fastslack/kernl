<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  onMount(() => {
    let choice = '';
    try { choice = localStorage.getItem('kernl.start') ?? ''; } catch { /* private browsing */ }
    const fallback = matchMedia('(max-width: 900px)').matches ? '/ai-overview' : '/today';
    void goto(['/today', '/inbox', '/agents-flow', '/ai-overview'].includes(choice) ? choice : fallback, { replaceState: true });
  });
</script>
