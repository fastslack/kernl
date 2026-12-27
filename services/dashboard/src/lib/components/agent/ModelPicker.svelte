<!--
  ModelPicker — one provider + model choice, with the reason a choice is dead.

  The ranking, grouping and matching are not reimplemented here: they live in
  `$lib/model-catalog.js` and `$lib/model-filter.js`, already proven against a
  67-model OpenAI account, and the chat's own picker consumes exactly the same
  three functions (routes/chat/ChatModelPicker.svelte). What is different here is the
  shape, not the logic — over there it is the chat's one header menu (with the
  episode lock and quota status), here it is a component the runtime panel
  mounts once per chain row.

  Only providers that work are listed: one that is not configured, or that
  discovered no models, has nothing to pick and is left out. Claude Code (SDK)
  comes first. A working provider that cannot run a tool loop is still shown,
  DISABLED WITH ITS REASON, where the pick cannot move the engine (a fallback
  row) — except on the primary row (`engineFollows`), where picking a Claude
  Code model moves the agent to the claude_code executor (model-chain.ts).

  The menu is `position: fixed` off the trigger's rect because the drawer sets
  `overflow: hidden`; an absolutely-positioned dropdown gets clipped at the
  panel edge. Same reason, same fix as the chat picker.
-->
<script lang="ts">
  import { createEventDispatcher, onDestroy, tick } from 'svelte';
  import { isClaudeCodeProvider } from '$lib/model-chain.js';
  import { buildCatalog, commonModels, rankModels, unverifiedTools, usableModels, type ModelEntry, type ModelNeeds } from '$lib/model-catalog.js';
  import { toolCapable, findProvider, type ProviderStatus } from '$lib/provider-health.js';
  import { bindListeners } from '$lib/outside-listeners.js';
  import { modelPrices, priceKey, fmtPrice } from '$lib/model-prices.js';
  import { modelUsage, refreshUsage, byUsage, fmtUses, type ModelUsage } from '$lib/model-usage.js';

  // USD per million tokens, input / output — from the kernel's LiteLLM table.
  const prices = modelPrices();
  // Calls per model, all time — the order the menu offers them in.
  const usage = modelUsage();

  /** Provider name as the agent stores it — may be `claude_code`, not the slug. */
  export let provider = '';
  export let model = '';
  /** Statuses from GET /api/llm-providers, each enriched with its model list. */
  export let providers: Array<ProviderStatus & { models?: ModelEntry[] }> = [];
  /**
   * Does the run this picker configures need a tool loop? False for agents on
   * the claude_code executor, whose SDK runs tools inside itself.
   */
  export let requiresTools = true;
  /**
   * This pick sets the agent's engine (the primary model): a Claude Code model
   * is never blocked, because choosing it moves the agent onto the executor
   * that runs it.
   */
  export let engineFollows = false;
  export let disabled = false;
  /** Shown on the trigger when the write for this row is in flight. */
  export let busy = false;
  /** Non-empty paints the trigger red and titles it with the reason. */
  export let error = '';
  export let placeholder = 'choose a model';
  /**
   * The provider list is still on its way. Callers fetch it lazily (on the
   * first press), so without this the menu opened onto an empty list and
   * reported "nothing matches" and the agent's provider as "not installed".
   */
  export let loading = false;

  const dispatch = createEventDispatcher();

  let open = false;
  let trigger: HTMLButtonElement | null = null;
  let searchEl: HTMLInputElement | null = null;
  let query = '';
  let pos = { top: 0, left: 0, width: 320 };
  /** Providers whose full catalogue the user asked to see. */
  let expanded = new Set<string>();

  /** How many models to offer per provider before "show all". */
  const PREVIEW = 6;

  $: current = findProvider(providers, provider);
  $: currentLabel = provider || model
    ? `${provider || 'default'} / ${model || '(provider default)'}`
    : placeholder;

  /**
   * Move a node to <body> for as long as it is mounted.
   *
   * `position: fixed` is not enough on its own here. The drawer sets
   * `backdrop-filter` on `.info-panel`, and a filtered element becomes the
   * containing block for its fixed-position descendants — so viewport
   * coordinates were being measured against the viewport and then applied
   * relative to the panel, which pushed the menu ~570px right and off the
   * screen edge. Rendering it on <body> puts the two coordinate systems back
   * in agreement, and takes it out of the panel's stacking context as well.
   */
  //
  // Inside a modal <dialog> (the provider dialog in Settings → AI) the menu
  // goes into that dialog instead: showModal() puts the dialog in the top
  // layer, and nothing on <body> can paint above it whatever its z-index —
  // the menu opened underneath the dialog. The dialog has no transform, so
  // `position: fixed` still measures against the viewport in there.
  function portal(node: HTMLElement) {
    (trigger?.closest('dialog[open]') ?? document.body).appendChild(node);
    return {
      destroy() {
        node.remove();
      },
    };
  }

  function place() {
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    // A bare trigger is a chip a few words wide; the menu still needs room
    // for an id and its price.
    const width = $$slots.default ? 400 : Math.max(300, Math.min(r.width, 460));
    // Flip above the trigger when there is no room below it — a fallback row
    // near the bottom of the drawer would otherwise open off-screen.
    const below = window.innerHeight - r.bottom;
    const top = below < 280 && r.top > below ? Math.max(8, r.top - Math.min(420, r.top - 8)) : r.bottom + 6;
    pos = { top, left: Math.min(r.left, window.innerWidth - width - 8), width };
  }

  /**
   * The window listeners this menu owns while it is open — and the only way
   * off them. Held in one handle so `close()` and `onDestroy` can both drop
   * them without either knowing whether the other already did.
   */
  let unbindOuter: (() => void) | null = null;

  /** Opened from outside — Task 10's `pick-tool-capable-provider` remedy. */
  export function openMenu(): void {
    if (disabled) return;
    query = '';
    expanded = new Set();
    refreshUsage();
    place();
    open = true;
    void tick().then(() => searchEl?.focus());
    unbindOuter?.();
    unbindOuter = bindListeners(window, [
      { type: 'scroll', handler: onOuterScroll, options: { capture: true, passive: true } },
      { type: 'resize', handler: close },
    ]);
  }

  function close() {
    if (!open) return;
    open = false;
    unbindOuter?.();
    unbindOuter = null;
  }

  // A component can be destroyed with its menu still open: the drawer closes,
  // the selected agent changes, or a chain row is removed — and the rows are
  // keyed by index, so removing one destroys and rebuilds the components after
  // it. `close()` alone would never run in any of those, and both listeners
  // would stay on `window` holding this component and a detached trigger.
  onDestroy(() => {
    unbindOuter?.();
    unbindOuter = null;
  });

  /**
   * Follow the trigger, and only give up when it actually leaves.
   *
   * The chat's picker simply closed on any outer scroll, which is fine on a
   * static page. Here the menu opens over a live 3D world whose message
   * stream scrolls itself, and a blanket handler shut the menu in the same
   * frame it opened — the click looked like it did nothing at all. A scroll
   * that cannot move this control is not our business.
   */
  function onOuterScroll(e: Event) {
    const t = e.target as Node | null;
    if (t instanceof Element && t.closest('.mp-menu')) return;
    const movesUs =
      t instanceof Element ? !!trigger && t.contains(trigger) : true; // document/window scroll
    if (!movesUs) return;
    place();
    const r = trigger?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > window.innerHeight) close();
  }

  function toggle() {
    if (open) close();
    else openMenu();
  }

  function choose(slugOrName: string, nextModel: string) {
    close();
    if (slugOrName === provider && nextModel === model) return;
    dispatch('change', { provider: slugOrName, model: nextModel });
  }

  /**
   * The rows to show for one provider.
   *
   * Empty query: the handful worth offering before anyone scrolls, which is
   * what `commonModels` derives from the ids themselves. A query dissolves the
   * grouping into one ranked list — grouping is for browsing, ranking is for
   * finding.
   */
  /**
   * What a model of `p` must be able to do here. The run is a tool loop
   * (`requiresTools`) unless the pick moves the agent to Claude Code, whose
   * SDK runs its tools itself.
   */
  function needsFor(p: ProviderStatus): ModelNeeds {
    return { tools: requiresTools && !isClaudeCodeProvider(p.slug) };
  }

  /** Only the models that can serve this run; the rest are never offered. */
  function entriesFor(p: ProviderStatus & { models?: ModelEntry[] }): ModelEntry[] {
    return usableModels(p.models ?? [], needsFor(p));
  }

  /**
   * Without a query the models the user runs come first, most used on top;
   * the preview always shows every used model and fills the rest of its
   * slots from the catalogue's common picks. A query keeps ranking by match.
   */
  function rowsFor(p: ProviderStatus & { models?: ModelEntry[] }, q: string, showAll: boolean, u: ModelUsage) {
    const entries = entriesFor(p);
    if (q.trim()) return rankModels(entries, q).slice(0, 40);
    const calls = (id: string) => u.byModel.get(priceKey(p.slug, id)) ?? 0;
    const groups = buildCatalog(entries);
    const all = groups.flatMap((g) => g.rows.map((r) => ({ id: r.id, traits: r.traits })));
    if (showAll) return byUsage(all, (r) => calls(r.id));
    const used = byUsage(all.filter((r) => calls(r.id) > 0), (r) => calls(r.id));
    const seen = new Set(used.map((r) => r.id));
    const fill = commonModels(groups, [], PREVIEW)
      .filter((r) => !seen.has(r.id))
      .slice(0, Math.max(0, PREVIEW - used.length))
      .map((r) => ({ id: r.id, traits: r.traits }));
    return [...used, ...fill];
  }

  /** Total models a provider offers, for the "show all N" affordance. */
  function totalFor(p: ProviderStatus & { models?: ModelEntry[] }) {
    return entriesFor(p).length;
  }

  /** A provider name is a match too — "grok" should reach xAI's catalogue. */
  function providerMatches(p: ProviderStatus, q: string): boolean {
    const s = q.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!s) return true;
    return (
      p.slug.toLowerCase().replace(/[^a-z0-9]/g, '').includes(s) ||
      p.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(s)
    );
  }

  /**
   * Providers to render, and why each one is offered or blocked: working
   * ones only, Claude Code first. Never filtered by capability — only
   * annotated.
   */
  $: shown = providers
    .filter((p) => p.ready && totalFor(p) > 0)
    // The providers the user runs most first; with no history, Claude Code first.
    .sort((a, b) =>
      ($usage.bySlug.get(b.slug) ?? 0) - ($usage.bySlug.get(a.slug) ?? 0) ||
      Number(isClaudeCodeProvider(b.slug)) - Number(isClaudeCodeProvider(a.slug)))
    .map((p) => {
    const capable = toolCapable(p);
    const blockedTools = requiresTools && capable === false && !(engineFollows && isClaudeCodeProvider(p.slug));
    const rows = rowsFor(p, query, expanded.has(p.slug), $usage);
    return {
      p,
      blockedTools,
      blockedReason: blockedTools
        ? 'cannot run tools'
        : !p.ready
          ? (p.error || 'not configured')
          : p.exhausted
            ? 'quota exhausted'
            : '',
      rows,
      // With a query, a provider that matches nothing at all is dropped from
      // the list; without one every provider stays, offline ones included, so
      // it remains visible what could be configured.
      visible: !query.trim() || rows.length > 0 || providerMatches(p, query),
      total: totalFor(p),
    };
  });

  function showAll(slug: string) {
    const next = new Set(expanded);
    next.add(slug);
    expanded = next;
  }
</script>

<svelte:window on:keydown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(); } }} />

<!-- With slot content the trigger is bare: the caller draws it (the drawer
     header's model chip) and this keeps only the menu behaviour. -->
<button
  class="mp-trigger"
  class:mp-bare={$$slots.default}
  class:mp-err={!!error}
  class:mp-busy={busy}
  bind:this={trigger}
  {disabled}
  title={error || currentLabel}
  aria-haspopup="listbox"
  aria-expanded={open}
  on:click|stopPropagation={toggle}
>
  {#if $$slots.default}
    <slot {open} />
  {:else}
    <span class="mp-value" class:mp-placeholder={!provider && !model}>{currentLabel}</span>
    <span class="mp-caret" aria-hidden="true">{busy ? '◌' : '▾'}</span>
  {/if}
</button>

{#if open}
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div class="mp-scrim" use:portal on:click={close}></div>
  <div class="mp-menu" use:portal style="top:{pos.top}px;left:{pos.left}px;width:{pos.width}px" role="listbox" tabindex="-1">
    <div class="mp-search">
      <input
        bind:this={searchEl}
        bind:value={query}
        type="text"
        placeholder="filter models…"
        disabled={loading}
        spellcheck="false"
        autocomplete="off"
        on:click|stopPropagation
      />
    </div>
    {#if loading}
      <div class="mp-loading" role="status" aria-live="polite">
        <span class="mp-spin" aria-hidden="true"></span>
        <span class="mp-loading-t">Cargando modelos…</span>
        <span class="mp-loading-s">Consultando tus proveedores</span>
        <div class="mp-skel" aria-hidden="true">
          {#each [72, 54, 64, 46] as w}<span style="width:{w}%"></span>{/each}
        </div>
      </div>
    {:else}
    <div class="mp-scroll">
      {#each shown as s (s.p.slug)}
        {#if s.visible}
          <div class="mp-group" class:mp-group-blocked={s.blockedTools || !s.p.ready}>
            <div class="mp-group-h">
              <span class="mp-group-n">{s.p.name}</span>
              {#if s.blockedReason}
                <span class="mp-group-why" class:mp-why-tools={s.blockedTools}>{s.blockedReason}</span>
              {/if}
            </div>
            <button
              class="mp-opt"
              class:mp-opt-on={s.p.slug === provider && model === ''}
              disabled={s.blockedTools}
              title={s.blockedTools ? `${s.p.name} cannot execute a tool loop` : 'Let the provider pick its default model'}
              on:click|stopPropagation={() => choose(s.p.slug, '')}
            >
              <span class="mp-opt-id mp-opt-dim">(provider default)</span>
            </button>
            {#each s.rows as r (r.id)}
              <button
                class="mp-opt"
                class:mp-opt-on={s.p.slug === provider && r.id === model}
                disabled={s.blockedTools}
                title={s.blockedTools ? `${s.p.name} cannot execute a tool loop` : r.id}
                on:click|stopPropagation={() => choose(s.p.slug, r.id)}
              >
                <span class="mp-opt-id">{r.id}</span>
                {#if $usage.byModel.get(priceKey(s.p.slug, r.id))}
                  {@const n = $usage.byModel.get(priceKey(s.p.slug, r.id)) ?? 0}
                  <span class="mp-opt-uses" title="{n} {n === 1 ? 'llamada' : 'llamadas'} con este modelo">{fmtUses(n)}</span>
                {/if}
                {#if unverifiedTools(r, needsFor(s.p))}
                  <span class="mp-opt-unv" title="Not verified: LifeKernl has no evidence yet that this model can call tools. It is confirmed the first time it does.">?</span>
                {/if}
                {#if $prices.get(priceKey(s.p.slug, r.id))}
                  {@const pr = $prices.get(priceKey(s.p.slug, r.id))}
                  <span class="mp-opt-price" title="USD per million tokens — input / output">{pr ? fmtPrice(pr) : ''}</span>
                {/if}
              </button>
            {/each}
            {#if !query.trim() && !expanded.has(s.p.slug) && s.total > s.rows.length}
              <button class="mp-more" on:click|stopPropagation={() => showAll(s.p.slug)}>
                show all {s.total}
              </button>
            {/if}
            {#if s.p.ready && s.total === 0}
              <div class="mp-empty">no models discovered</div>
            {/if}
          </div>
        {/if}
      {/each}
      {#if shown.filter((s) => s.visible).length === 0}
        <div class="mp-empty">{query.trim() ? `nothing matches “${query}”` : 'no providers configured'}</div>
      {/if}
      {#if provider && !current}
        <div class="mp-group mp-group-blocked">
          <div class="mp-group-h">
            <span class="mp-group-n">{provider}</span>
            <span class="mp-group-why mp-why-tools">not installed</span>
          </div>
          <div class="mp-empty">This kernel has no provider by that name. Pick another row above.</div>
        </div>
      {/if}
    </div>
    {/if}
  </div>
{/if}

<style>
  .mp-opt-unv{flex:none;font:600 9.5px 'JetBrains Mono',monospace;color:#e8b04b;border:1px solid rgba(232,176,75,.4);border-radius:99px;padding:0 5px;cursor:help}
  .mp-trigger{
    display:flex;align-items:center;gap:8px;width:100%;
    padding:7px 10px;border-radius:6px;
    background:rgba(20,24,38,.85);
    border:1px solid rgba(120,130,160,.28);
    color:#dde0ea;cursor:pointer;text-align:left;
    font:500 11.5px 'JetBrains Mono',monospace;
    transition:border-color .12s,background .12s;
  }
  .mp-trigger:hover:not(:disabled){border-color:rgba(120,130,160,.55);background:rgba(26,31,48,.9)}
  .mp-trigger:disabled{opacity:.5;cursor:not-allowed}
  .mp-trigger.mp-err{border-color:rgba(239,93,110,.65);background:rgba(239,93,110,.08)}
  .mp-trigger.mp-busy{cursor:wait}
  .mp-trigger.mp-bare{width:auto;max-width:100%;padding:0;border:none;background:none;border-radius:6px;font:inherit;color:inherit}
  .mp-trigger.mp-bare:hover:not(:disabled){background:none}
  .mp-trigger.mp-bare:focus-visible{outline:2px solid rgba(120,170,255,.7);outline-offset:2px}
  .mp-trigger.mp-bare.mp-err{background:none}
  .mp-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mp-placeholder{color:#6a6f82}
  .mp-caret{color:#6a6f82;font-size:10px;flex:none}

  .mp-scrim{position:fixed;inset:0;z-index:60}
  .mp-menu{
    position:fixed;z-index:61;max-height:420px;
    display:flex;flex-direction:column;
    background:rgba(14,17,26,.98);
    border:1px solid rgba(120,130,160,.28);
    border-radius:10px;
    box-shadow:0 24px 60px -20px rgba(0,0,0,.8);
    overflow:hidden;
  }
  .mp-search{padding:8px;border-bottom:1px solid rgba(120,130,160,.14)}
  .mp-search input{
    width:100%;box-sizing:border-box;
    background:rgba(0,0,0,.35);color:#dde0ea;
    border:1px solid rgba(120,130,160,.22);border-radius:6px;
    padding:6px 9px;outline:none;
    font:500 11.5px 'JetBrains Mono',monospace;
  }
  .mp-search input:focus{border-color:rgba(120,170,255,.55)}
  .mp-scroll{overflow-y:auto;padding:6px}
  .mp-search input:disabled{opacity:.5;cursor:wait}

  .mp-loading{display:flex;flex-direction:column;align-items:center;gap:4px;padding:22px 16px 18px}
  .mp-spin{
    width:26px;height:26px;margin-bottom:8px;border-radius:50%;
    background:conic-gradient(from 0deg, transparent 0 25%, #38bdf8 50%, #8b5cf6 75%, #f472b6);
    -webkit-mask:radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
            mask:radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
    animation:mp-rot .8s linear infinite;
  }
  .mp-loading-t{font:600 12.5px 'Manrope',sans-serif;color:#e6e8f0}
  .mp-loading-s{font:500 11px 'Manrope',sans-serif;color:#7d8299}
  .mp-skel{display:flex;flex-direction:column;gap:7px;width:100%;margin-top:14px}
  .mp-skel span{
    height:9px;border-radius:5px;
    background:linear-gradient(90deg, rgba(120,130,160,.10) 0%, rgba(139,92,246,.22) 50%, rgba(120,130,160,.10) 100%);
    background-size:200% 100%;animation:mp-shimmer 1.3s ease-in-out infinite;
  }
  .mp-skel span:nth-child(2){animation-delay:.12s}
  .mp-skel span:nth-child(3){animation-delay:.24s}
  .mp-skel span:nth-child(4){animation-delay:.36s}
  @keyframes mp-rot{to{transform:rotate(360deg)}}
  @keyframes mp-shimmer{from{background-position:100% 0}to{background-position:-100% 0}}
  @media (prefers-reduced-motion: reduce){.mp-spin{animation-duration:2.4s}.mp-skel span{animation:none}}

  .mp-group{margin-bottom:8px}
  .mp-group-blocked .mp-opt-id{opacity:.55}
  .mp-group-h{
    display:flex;align-items:center;gap:8px;justify-content:space-between;
    padding:4px 8px 5px;
    font:600 9px 'Syne',sans-serif;letter-spacing:1.2px;text-transform:uppercase;
    color:#8a8fa8;
  }
  .mp-group-n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mp-group-why{
    flex:none;letter-spacing:.3px;text-transform:none;
    font:600 9px 'JetBrains Mono',monospace;
    padding:2px 6px;border-radius:4px;
    color:#fbbf24;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.28);
  }
  .mp-why-tools{color:#ef5d6e;background:rgba(239,93,110,.1);border-color:rgba(239,93,110,.32)}

  .mp-opt-uses{
    margin-left:auto;flex:none;
    font:600 9.5px 'JetBrains Mono',monospace;font-variant-numeric:tabular-nums;
    color:#a78bfa;background:rgba(139,92,246,.12);border:1px solid rgba(139,92,246,.28);
    border-radius:99px;padding:0 6px;
  }
  .mp-opt-uses + .mp-opt-price{margin-left:0}
  .mp-opt-price{
    margin-left:auto;flex:none;padding-left:10px;
    font:500 10px 'JetBrains Mono',monospace;color:#7d8299;font-variant-numeric:tabular-nums;
  }
  .mp-opt{
    display:flex;align-items:center;gap:8px;width:100%;
    padding:5px 9px;border:none;border-radius:5px;background:none;
    color:#d8dae3;cursor:pointer;text-align:left;
    font:500 11.5px 'JetBrains Mono',monospace;
  }
  .mp-opt:hover:not(:disabled){background:rgba(120,130,160,.12)}
  .mp-opt:disabled{cursor:not-allowed}
  .mp-opt-on{background:rgba(120,170,255,.14);color:#f0f2f7}
  .mp-opt-id{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mp-opt-dim{color:#8a8fa8}
  .mp-more{
    background:none;border:none;cursor:pointer;
    padding:3px 9px;color:#7f93c8;
    font:600 10px 'JetBrains Mono',monospace;
  }
  .mp-more:hover{color:#a9bcf0;text-decoration:underline}
  .mp-empty{padding:6px 9px;color:#6a6f82;font:500 10.5px 'JetBrains Mono',monospace}
</style>
