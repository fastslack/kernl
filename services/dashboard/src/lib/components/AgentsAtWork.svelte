<script lang="ts">
  /*
    Header box «agents at work»: the agents running right now, live. Each row is the agent (its office's colour),
    what it is on and for how long; a click opens the office in 3D with the camera on it (AgentWindow).
  */
  import { onDestroy, onMount } from 'svelte';
  import { t } from '$lib/i18n';
  import { apiFetch } from '$lib/api';
  import HeaderIcon, { badgeText } from './HeaderIcon.svelte';
  import AgentWindow from './AgentWindow.svelte';
  import { agentsAtWork, elapsed, type ActiveRun } from '$lib/header-boxes.js';

  let open = false;
  let runs: ActiveRun[] = [];
  let watching: ActiveRun | null = null;
  let now = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let gone = false;

  async function poll() {
    clearTimeout(timer);
    try { runs = agentsAtWork(await apiFetch('/api/agents/runs/active')); } catch { /* the kernel is restarting: keep the last list */ }
    if (!gone) timer = setTimeout(poll, open || watching ? 4000 : document.hidden ? 60_000 : 15_000);
  }
  onMount(() => { void poll(); clock = setInterval(() => { if (open || watching) now = Date.now(); }, 1000); });
  onDestroy(() => { gone = true; clearTimeout(timer); clearInterval(clock); });

  function toggle() { open = !open; now = Date.now(); if (open) void poll(); }
  function watch(r: ActiveRun) { watching = r; open = false; }
  // The window keeps the latest data of the agent it shows (its focus moves while it works).
  $: live = watching ? runs.find((r) => r.agent_id === watching?.agent_id) ?? null : null;

  function clickOutside(node: HTMLElement, onOutside: () => void) {
    const handle = (ev: MouseEvent) => { if (!node.contains(ev.target as Node)) onOutside(); };
    document.addEventListener('mousedown', handle, true);
    return { destroy() { document.removeEventListener('mousedown', handle, true); } };
  }
  const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
</script>

<svelte:window on:keydown={(e) => { if (open && e.key === 'Escape') open = false; }} />

<div class="aw" use:clickOutside={() => (open = false)}>
  <button class="header-icon-btn" class:working={runs.length > 0} on:click={toggle} aria-expanded={open}
    title={runs.length ? $t('work.btnN', { n: runs.length }) : $t('work.btn')} aria-label={runs.length ? $t('work.btnN', { n: runs.length }) : $t('work.btn')}>
    <HeaderIcon name="agents" />
    {#if runs.length}<span class="cnt">{badgeText(runs.length)}</span>{/if}
  </button>

  {#if open}
    <div class="pop" role="dialog" aria-label={$t('work.title')}>
      <header>
        <span class="dot" class:on={runs.length > 0} aria-hidden="true"></span>
        <b>{$t('work.title')}</b>
        {#if runs.length}<em>{runs.length}</em>{/if}
        <a class="go" href="/agents-flow" on:click={() => (open = false)}>{$t('work.office')} →</a>
      </header>
      {#if runs.length}
        <ul>
          {#each runs as r (r.id)}
            <li style="--c: {r.color || '#22d3ee'}">
              <button on:click={() => watch(r)} title={`${$t('work.watch')} · ${r.goal}`}>
                <span class="av" aria-hidden="true"><i>{initials(r.agent_name)}</i></span>
                <span class="who">
                  <span class="l1"><b>{r.agent_name}</b>{#if r.office}<small>{r.office}</small>{/if}</span>
                  <span class="l2">{r.focus || r.goal}</span>
                </span>
                <span class="meta">
                  <time>{elapsed(r.started_at, now)}</time>
                  {#if r.steps}<small>{$t('work.steps', { n: r.steps })}</small>{/if}
                </span>
                <span class="cam" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h9A1.5 1.5 0 0 1 15 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 15.5z" /><path d="M15 10.5l5-3v9l-5-3" /></svg>
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <div class="none"><b>{$t('work.none')}</b><span>{$t('work.noneSub')}</span></div>
      {/if}
    </div>
  {/if}
</div>

{#if watching}
  <AgentWindow run={live ?? watching} ended={!live} {now} on:close={() => (watching = null)} />
{/if}

<style>
  .aw { position: relative; }
  .header-icon-btn.working { color: #5eead4; border-color: color-mix(in srgb, #2dd4bf 45%, var(--border)); }
  .cnt { position: absolute; top: -6px; right: -6px; min-width: 14px; padding: 1px 4px; border-radius: 8px; font-size: 9px; font-weight: 800; line-height: 12px; text-align: center;
    color: #042f2e; background: #2dd4bf; border: 1px solid var(--bg); box-shadow: 0 0 10px -2px #2dd4bf; }
  .pop { position: absolute; right: -60px; top: calc(100% + 8px); z-index: var(--z-modal, 40); width: 400px; max-width: calc(100vw - 24px); overflow: hidden;
    border-radius: 14px; background: var(--surface-1); border: 1px solid var(--border); box-shadow: 0 22px 48px -18px rgba(0, 0, 0, .7), 0 0 0 1px rgba(255, 255, 255, .02); }
  .pop::before { content: ''; position: absolute; inset: 0 0 auto; height: 2px; background: linear-gradient(90deg, #2dd4bf, #a78bfa, #f472b6); }
  header { display: flex; align-items: center; gap: 8px; padding: 12px 14px 10px; border-bottom: 1px solid var(--border); }
  header b { font-size: 13px; color: var(--text-1); }
  header em { font-style: normal; font-size: 10.5px; font-weight: 800; padding: 0 7px; border-radius: 999px; color: #042f2e; background: #2dd4bf; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); flex: none; }
  .dot.on { background: #2dd4bf; box-shadow: 0 0 0 0 rgba(45, 212, 191, .6); animation: ping 1.8s ease-out infinite; }
  .go { margin-left: auto; font-size: 11px; color: var(--text-2); text-decoration: none; }
  .go:hover { color: var(--text-1); }
  ul { list-style: none; margin: 0; padding: 6px; max-height: min(420px, calc(100vh - 140px)); overflow-y: auto; scrollbar-width: thin; }
  li button { width: 100%; display: grid; grid-template-columns: 34px minmax(0, 1fr) auto 22px; align-items: center; gap: 10px; padding: 8px; border: 0; border-radius: 10px;
    background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background .15s; }
  li button:hover, li button:focus-visible { background: color-mix(in srgb, var(--c) 12%, var(--surface-2, transparent)); outline: none; }
  li button:focus-visible { box-shadow: inset 0 0 0 1px var(--c); }
  .av { position: relative; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center;
    background: radial-gradient(circle at 35% 30%, color-mix(in srgb, var(--c) 70%, white), var(--c) 60%, color-mix(in srgb, var(--c) 50%, black)); }
  .av::after { content: ''; position: absolute; inset: -3px; border-radius: 50%; border: 2px solid var(--c); opacity: .55; animation: breathe 2.2s ease-in-out infinite; }
  .av i { font-style: normal; font-size: 11.5px; font-weight: 800; color: #0b1020; }
  .who { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .l1 { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
  .l1 b { font-size: 12.5px; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .l1 small { font-size: 10.5px; color: color-mix(in srgb, var(--c) 65%, var(--text-2)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .l2 { font: 500 11px ui-monospace, 'JetBrains Mono', monospace; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .meta { display: flex; flex-direction: column; align-items: flex-end; gap: 1px; }
  time { font-size: 12px; font-weight: 800; color: var(--text-1); font-variant-numeric: tabular-nums; }
  .meta small { font-size: 10px; color: var(--text-3); white-space: nowrap; }
  .cam { color: var(--text-3); display: grid; place-items: center; transition: color .15s; }
  li button:hover .cam { color: var(--c); }
  .none { display: flex; flex-direction: column; gap: 4px; padding: 22px 16px; text-align: center; }
  .none b { font-size: 12.5px; color: var(--text-1); }
  .none span { font-size: 11.5px; color: var(--text-3); }
  @keyframes ping { 0% { box-shadow: 0 0 0 0 rgba(45, 212, 191, .6); } 80%, 100% { box-shadow: 0 0 0 7px rgba(45, 212, 191, 0); } }
  @keyframes breathe { 50% { opacity: .15; transform: scale(1.08); } }
  @media (prefers-reduced-motion: reduce) { .dot.on, .av::after { animation: none; } li button { transition: none; } }
</style>
