<script lang="ts">
  /*
    A live box an extension declares in its manifest (`frontend.header`): an icon with a count, and on click a list
    the header draws itself from the extension's answer ({ count, rows, empty, more_href }, see header-boxes.ts).
    The extension runs no code here: it only answers its rpc.
  */
  import { onDestroy, onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { t, locale } from '$lib/i18n';
  import { rpcPost } from '$lib/api';
  import HeaderIcon, { badgeText } from './HeaderIcon.svelte';
  import { boxTitle, parseBox, type BoxAnswer, type ExtHeaderBox } from '$lib/header-boxes.js';

  export let box: ExtHeaderBox;

  let open = false;
  let data: BoxAnswer | null = null;
  let error = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;

  async function poll() {
    clearTimeout(timer);
    try { data = parseBox(await rpcPost(box.rpc, {})); error = ''; }
    catch (e) { error = String((e as Error)?.message ?? e).slice(0, 160); }
    if (!gone) timer = setTimeout(poll, open ? 4000 : document.hidden ? 60_000 : 15_000);
  }
  onMount(() => void poll());
  onDestroy(() => { gone = true; clearTimeout(timer); });

  function toggle() { open = !open; if (open) void poll(); }
  function go(href: string) { if (!href) return; open = false; void goto(href); }
  $: title = boxTitle(box.title, $locale);
  $: count = data?.count ?? 0;
  // Rows come grouped by their `group`, in the order the extension sent them.
  $: groups = (data?.rows ?? []).reduce((acc, r) => {
    const last = acc[acc.length - 1];
    if (last && last.name === r.group) last.rows.push(r); else acc.push({ name: r.group, rows: [r] });
    return acc;
  }, [] as Array<{ name: string; rows: BoxAnswer['rows'] }>);

  function clickOutside(node: HTMLElement, onOutside: () => void) {
    const handle = (ev: MouseEvent) => { if (!node.contains(ev.target as Node)) onOutside(); };
    document.addEventListener('mousedown', handle, true);
    return { destroy() { document.removeEventListener('mousedown', handle, true); } };
  }
</script>

<svelte:window on:keydown={(e) => { if (open && e.key === 'Escape') open = false; }} />

<div class="xb" use:clickOutside={() => (open = false)}>
  <button class="header-icon-btn" class:live={count > 0} on:click={toggle} aria-expanded={open} title={count ? `${title} · ${count}` : title} aria-label={count ? `${title}: ${count}` : title}>
    <HeaderIcon name={box.icon} />
    {#if count}<span class="cnt">{badgeText(count)}</span>{/if}
  </button>

  {#if open}
    <div class="pop" role="dialog" aria-label={title}>
      <header>
        <span class="dot" class:on={count > 0} aria-hidden="true"></span>
        <b>{title}</b>
        {#if count}<em>{count}</em>{/if}
        {#if data?.more_href}<button class="go" on:click={() => go(data?.more_href ?? '')}>{data.more_label || $t('box.more')} →</button>{/if}
      </header>
      {#if error && !data}
        <p class="none err">{$t('box.error', { e: error })}</p>
      {:else if groups.length}
        <div class="list">
          {#each groups as g, gi (gi)}
            {#if g.name}<h5>{g.name}</h5>{/if}
            <ul>
              {#each g.rows as r, i (i)}
                <li class={r.tone || 'plain'}>
                  <svelte:element this={r.href ? 'button' : 'div'} class="row" class:link={!!r.href} role={r.href ? undefined : 'presentation'} on:click={() => go(r.href)}>
                    <span class="pip" aria-hidden="true"></span>
                    <span class="txt"><b>{r.title}</b>{#if r.sub}<small>{r.sub}</small>{/if}</span>
                    {#if r.value}<span class="val">{r.value}</span>{/if}
                  </svelte:element>
                </li>
              {/each}
            </ul>
          {/each}
        </div>
      {:else}
        <p class="none">{data?.empty || $t('box.empty')}</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .xb { position: relative; }
  .header-icon-btn.live { color: #93c5fd; border-color: color-mix(in srgb, #60a5fa 45%, var(--border)); }
  .cnt { position: absolute; top: -6px; right: -6px; min-width: 14px; padding: 1px 4px; border-radius: 8px; font-size: 9px; font-weight: 800; line-height: 12px; text-align: center;
    color: #0b1530; background: #60a5fa; border: 1px solid var(--bg); box-shadow: 0 0 10px -2px #60a5fa; }
  .pop { position: absolute; right: -20px; top: calc(100% + 8px); z-index: var(--z-modal, 40); width: 380px; max-width: calc(100vw - 24px); overflow: hidden;
    border-radius: 14px; background: var(--surface-1); border: 1px solid var(--border); box-shadow: 0 22px 48px -18px rgba(0, 0, 0, .7), 0 0 0 1px rgba(255, 255, 255, .02); }
  .pop::before { content: ''; position: absolute; inset: 0 0 auto; height: 2px; background: linear-gradient(90deg, #60a5fa, #34d399, #fbbf24); }
  header { display: flex; align-items: center; gap: 8px; padding: 12px 14px 10px; border-bottom: 1px solid var(--border); }
  header b { font-size: 13px; color: var(--text-1); }
  header em { font-style: normal; font-size: 10.5px; font-weight: 800; padding: 0 7px; border-radius: 999px; color: #0b1530; background: #60a5fa; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); flex: none; }
  .dot.on { background: #60a5fa; animation: ping 1.8s ease-out infinite; }
  .go { margin-left: auto; border: 0; background: none; padding: 0; font: inherit; font-size: 11px; color: var(--text-2); cursor: pointer; }
  .go:hover { color: var(--text-1); }
  .list { max-height: min(440px, calc(100vh - 140px)); overflow-y: auto; scrollbar-width: thin; padding: 4px 6px 8px; }
  h5 { margin: 8px 8px 4px; font-size: 9.5px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; color: var(--text-3); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { --t: #94a3b8; }
  li.live { --t: #34d399; } li.good { --t: #60a5fa; } li.warn { --t: #fbbf24; } li.bad { --t: #f87171; } li.muted { --t: #64748b; }
  .row { width: 100%; display: grid; grid-template-columns: 10px minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 7px 8px; border: 0; border-radius: 9px;
    background: none; color: inherit; font: inherit; text-align: left; }
  .row.link { cursor: pointer; transition: background .15s; }
  .row.link:hover, .row.link:focus-visible { background: color-mix(in srgb, var(--t) 12%, transparent); outline: none; }
  .pip { width: 8px; height: 8px; border-radius: 50%; background: var(--t); }
  li.live .pip { box-shadow: 0 0 0 0 color-mix(in srgb, var(--t) 60%, transparent); animation: ping 1.8s ease-out infinite; }
  .txt { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .txt b { font-size: 12.5px; font-weight: 700; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .txt small { font-size: 11px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .val { font-size: 14px; font-weight: 800; color: color-mix(in srgb, var(--t) 70%, white); font-variant-numeric: tabular-nums; }
  .none { margin: 0; padding: 22px 16px; text-align: center; font-size: 12px; color: var(--text-3); }
  .none.err { color: #fca5a5; }
  @keyframes ping { 0% { box-shadow: 0 0 0 0 rgba(96, 165, 250, .55); } 80%, 100% { box-shadow: 0 0 0 6px rgba(96, 165, 250, 0); } }
  @media (prefers-reduced-motion: reduce) { .dot.on, li.live .pip { animation: none; } .row.link { transition: none; } }
</style>
