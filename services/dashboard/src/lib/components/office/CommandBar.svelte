<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import Icon, { type IconName } from '$lib/components/ui/Icon.svelte';
	import { sectionEntries, type MenuEntry } from '$lib/view-menu.js';
	import BuildingStats from './BuildingStats.svelte';
	import type { WorldStats } from '$shared/world-plugin.js';
	import { t } from '$lib/i18n/index.js';
	import { session, canCreateInAgents } from '$lib/session.js';

	export let agents = 0;
	export let working = 0;
	export let runsToday = 0;
	export let inbox = 0;
	/** Numbers the extension buildings publish (e.g. the Growth Plaza), shown beside the building's. */
	export let pluginStats: WorldStats[] = [];
	/**
	 * More View-menu entries: the page's own panels (section and icon given) and the
	 * ones world plugins offer, each under its building's section. Entries that share
	 * a section are listed together; a `group` (or a shared "Prefix: …") folds into a
	 * submenu (lib/view-menu.ts).
	 */
	export let extraItems: Array<MenuEntry & { icon?: IconName | (string & {}) }> = [];
	/** Whether the Message Stream bar at the bottom is shown (toggled from the View menu). */
	export let streamVisible = true;
	/** What scrolling does in the world: slide it (trackpad), zoom (mouse), or tell them apart. */
	export let scrollMode: 'auto' | 'trackpad' | 'mouse' = 'auto';
	const scrollModes = ['auto', 'trackpad', 'mouse'] as const;
	/** How the world is lit and painted. Choosing another reloads the page. */
	export let look: 'day' | 'evening' | 'night' = 'day';
	const looks = ['day', 'evening', 'night'] as const;

	const dispatch = createEventDispatcher<{
		newoffice: void;
		meeting: void;
		activity: void;
		fit: void; look: 'day' | 'evening' | 'night';
		focusplugin: { stats: WorldStats };
		turntable: void;
		perf: void;
		stream: void;
		extra: { id: string };
		inbox: void;
		registerrepo: void;
	}>();

	let openMenu: 'view' | null = null;
	/** The submenu open inside the View menu: "<section>/<group>". */
	let openSub: string | null = null;
	/** Where the open submenu sits: fixed to the screen, so the menu's own scroll never clips it. */
	let subPos = { top: 0, right: 0 };
	function openSubAt(key: string, el: Element): void {
		const r = el.getBoundingClientRect();
		subPos = { top: Math.max(8, Math.min(r.top - 6, window.innerHeight - 320)), right: window.innerWidth - r.left + 6 };
		openSub = key;
	}

	function toggleMenu(menu: 'view') {
		openMenu = openMenu === menu ? null : menu;
		openSub = null;
	}

	function pick(action: () => void) {
		openMenu = null;
		openSub = null;
		action();
	}

	function onWindowKeydown(e: KeyboardEvent) {
		if (!openMenu || e.key !== 'Escape') return;
		e.preventDefault();
		if (openSub) openSub = null; else openMenu = null;
	}

	$: sections = sectionEntries(extraItems);
	$: iconOf = new Map<string, IconName>(extraItems.map((i) => [i.id, (i.icon ?? 'eye') as IconName]));
</script>

<svelte:window on:click={() => (openMenu = null)} on:keydown={onWindowKeydown} />

<header class="bar" class:bar--menu-open={openMenu !== null}>
	<h1 class="bar-title">{$t('office.bar.title')}</h1>
	<BuildingStats {agents} {working} {runsToday} plugins={pluginStats}
		on:fit={() => dispatch('fit')} on:focus={(e) => dispatch('focusplugin', e.detail)} />

	<div class="bar-actions">
		<button class="k-icon-btn bar-inbox" type="button" aria-label={$t('office.bar.inbox', { n: inbox })} on:click={() => dispatch('inbox')}>
			<Icon name="inbox" />
			{#if inbox > 0}<span class="bar-badge" aria-hidden="true">{inbox}</span>{/if}
		</button>
		<span class="bar-sep" aria-hidden="true"></span>

		<button class="k-btn k-btn--ghost" type="button" title={$t('office.bar.meeting')} on:click={() => dispatch('meeting')}>
			<Icon name="users" /><span class="cb-label">{$t('office.bar.meeting')}</span><kbd class="k-kbd">R</kbd>
		</button>

		<button class="k-btn k-btn--ghost" type="button" title={$t('office.bar.activity')} on:click={() => dispatch('activity')}>
			<Icon name="activity" /><span class="cb-label">{$t('office.bar.activity')}</span>
		</button>

		<div class="bar-menu">
			<button class="k-btn k-btn--ghost" type="button" aria-haspopup="menu" aria-expanded={openMenu === 'view'} title={$t('office.bar.view')} on:click|stopPropagation={() => toggleMenu('view')}>
				<Icon name="eye" /><span class="cb-label">{$t('office.bar.view')}</span><Icon name="chev-d" size={14} />
			</button>
			{#if openMenu === 'view'}
				<div class="bar-pop bar-pop--right bar-pop--menu" role="menu">
					<div class="bar-sec" role="group" aria-label={$t('office.bar.sec_camera')}>
						<span class="bar-sec-h">{$t('office.bar.sec_camera')}</span>
						<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitem" on:click|stopPropagation={() => pick(() => dispatch('fit'))}>
							<Icon name="fit" /><span>{$t('office.bar.view_fit')}</span><kbd class="k-kbd">F</kbd>
						</button>
						<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitem" on:click|stopPropagation={() => pick(() => dispatch('turntable'))}>
							<Icon name="move" /><span>{$t('office.bar.view_turntable')}</span>
						</button>
					</div>
					<div class="bar-sec" role="group" aria-label={$t('office.bar.sec_look')}>
						<span class="bar-sec-h">{$t('office.bar.sec_look')}</span>
						{#each looks as id (id)}
							<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitemradio" aria-checked={look === id} on:click|stopPropagation={() => pick(() => { if (look !== id) dispatch('look', id); })}>
								<Icon name={id === 'day' ? 'sun' : 'moon'} /><span>{$t(`office.bar.look_${id}`)}</span><span class="bar-check" aria-hidden="true">{look === id ? '✓' : ''}</span>
							</button>
						{/each}
					</div>
					<div class="bar-sec" role="group" aria-label={$t('office.bar.sec_scroll')}>
						<span class="bar-sec-h">{$t('office.bar.sec_scroll')}</span>
						{#each scrollModes as mode (mode)}
							<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitemradio" aria-checked={scrollMode === mode} on:click|stopPropagation={() => pick(() => (scrollMode = mode))}>
								<Icon name={mode === 'auto' ? 'spark' : mode === 'trackpad' ? 'move' : 'search'} /><span>{$t(`office.bar.scroll_${mode}`)}</span><span class="bar-check" aria-hidden="true">{scrollMode === mode ? '✓' : ''}</span>
							</button>
						{/each}
					</div>
					<div class="bar-sec" role="group" aria-label={$t('office.bar.sec_panels')}>
						<span class="bar-sec-h">{$t('office.bar.sec_panels')}</span>
						<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitem" on:click|stopPropagation={() => pick(() => dispatch('perf'))}>
							<Icon name="activity" /><span>{$t('office.bar.view_perf')}</span><kbd class="k-kbd">⇧P</kbd>
						</button>
						<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitemcheckbox" aria-checked={streamVisible} on:click|stopPropagation={() => pick(() => dispatch('stream'))}>
							<Icon name="panel" /><span>{$t('office.bar.view_stream')}</span><span class="bar-check" aria-hidden="true">{streamVisible ? '✓' : ''}</span>
						</button>
					</div>
					{#each sections as sec (sec.title)}
						<div class="bar-sec" role="group" aria-label={sec.title}>
							{#if sec.title}<span class="bar-sec-h">{sec.title}</span>{/if}
							{#each sec.nodes as node (node.kind === 'item' ? node.id : `g:${node.label}`)}
								{#if node.kind === 'item'}
									<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitem" on:click|stopPropagation={() => pick(() => dispatch('extra', { id: node.id }))}>
										<Icon name={iconOf.get(node.id) ?? 'eye'} /><span>{node.label}</span>
									</button>
								{:else}
									{@const key = `${sec.title}/${node.label}`}
									<div class="bar-sub" role="none"
										on:mouseenter={(e) => openSubAt(key, e.currentTarget)} on:mouseleave={() => { if (openSub === key) openSub = null; }}>
										<button class="bar-pop-item bar-pop-item--row bar-sub-trigger" class:on={openSub === key} type="button" role="menuitem"
											aria-haspopup="menu" aria-expanded={openSub === key}
											on:click|stopPropagation={(e) => { if (openSub === key) openSub = null; else openSubAt(key, e.currentTarget); }}
											on:keydown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); openSubAt(key, e.currentTarget); } }}>
											<Icon name="grid" /><span>{node.label}</span><span class="bar-sub-n">{node.items.length}</span><Icon name="chev-r" size={14} />
										</button>
										{#if openSub === key}
											<div class="bar-pop bar-flyout" role="menu" aria-label={node.label} style="top:{subPos.top}px;right:{subPos.right}px">
												<span class="bar-sec-h">{node.label}</span>
												{#each node.items as it (it.id)}
													<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitem" on:click|stopPropagation={() => pick(() => dispatch('extra', { id: it.id }))}>
														<Icon name={iconOf.get(it.id) ?? 'eye'} /><span>{it.label}</span>
													</button>
												{/each}
											</div>
										{/if}
									</div>
								{/if}
							{/each}
						</div>
					{/each}
					<div class="bar-sec" role="group" aria-label={$t('office.bar.sec_code')}>
						<span class="bar-sec-h">{$t('office.bar.sec_code')}</span>
						<button class="bar-pop-item bar-pop-item--row" type="button" role="menuitem" on:click|stopPropagation={() => pick(() => dispatch('registerrepo'))}>
							<Icon name="plus" /><span>{$t('office.bar.register_repo')}</span>
						</button>
						<a class="bar-pop-item bar-pop-item--row" href="/repos" role="menuitem" on:click={() => (openMenu = null)}>
							<Icon name="branch" /><span>{$t('office.bar.repos')}</span>
						</a>
					</div>
				</div>
			{/if}
		</div>

		{#if canCreateInAgents($session)}
			<span class="bar-sep" aria-hidden="true"></span>
			<button class="k-btn bar-new" type="button" title={$t('office.bar.new_office')} on:click={() => dispatch('newoffice')}>
				<Icon name="plus" /><span class="cb-label cb-label--keep">{$t('office.bar.new_office')}</span><kbd class="k-kbd bar-new-kbd">N</kbd>
			</button>
		{/if}
	</div>
</header>

<style>
	/* One line: the stats panel shrinks first (its own container queries read this width), then the buttons lose their labels. */
	.bar {
		container: bar / inline-size;
		min-height: 56px; display: flex; flex-wrap: nowrap; align-items: center; gap: 10px; padding: 10px 16px; z-index: var(--z-chrome);
		background: color-mix(in srgb, var(--surface-1) 92%, transparent); border-bottom: 1px solid var(--border);
	}
	/* The bar is its own stacking context; lift it while a menu is open so the menu paints above the drawer. */
	.bar--menu-open { z-index: var(--z-modal); }
	/* The page's heading, for screen readers: the bar has no room to spare for it. */
	.bar-title { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
	.bar-actions { margin-left: auto; display: flex; flex: none; align-items: center; gap: 4px; }
	@container bar (max-width: 1520px) {
		.cb-label:not(.cb-label--keep), .bar-actions :global(kbd) { display: none; }
	}
	@container bar (max-width: 900px) {
		.cb-label--keep { display: none; }
		.bar-sep { margin: 0 2px; }
	}
	.bar-inbox { position: relative; }
	.bar-badge {
		position: absolute; top: 2px; right: 1px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px;
		display: grid; place-items: center; background: var(--text-2); color: var(--bg); font: 500 10px/1 var(--font-mono);
	}
	.bar-sep { width: 1px; height: 20px; margin: 0 6px; background: var(--border-h); }
	.bar-menu { position: relative; }
	.bar-pop {
		position: absolute; top: calc(100% + 6px); left: 0; z-index: var(--z-drawer); min-width: 240px; padding: 6px;
		display: grid; gap: 2px; background: var(--surface-2); border: 1px solid var(--border-h); border-radius: var(--radius);
		box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
	}
	.bar-pop--right { left: auto; right: 0; }
	.bar-pop-item {
		display: grid; gap: 2px; padding: 8px 10px; border: 0; border-radius: 6px; background: transparent;
		color: var(--text-1); font: 600 13px/1.3 var(--font-body); text-align: left; cursor: pointer;
	}
	a.bar-pop-item { text-decoration: none; }
	.bar-pop-item--row { grid-template-columns: 16px 1fr auto; align-items: center; gap: 10px; font-weight: 500; }
	.bar-pop-item:hover, .bar-pop-item:focus-visible { background: var(--surface-3); outline: none; }
	/* The View menu: sections with a small header and a hairline between them; tall menus scroll. */
	.bar-pop--menu { min-width: 280px; max-height: min(78vh, 720px); overflow-y: auto; scrollbar-width: thin; gap: 0; padding: 4px 6px 6px; }
	.bar-sec { display: grid; gap: 1px; padding: 4px 0; }
	.bar-sec + .bar-sec { border-top: 1px solid var(--border); }
	.bar-sec-h { padding: 6px 10px 3px; font: 700 10px/1.2 var(--font-body); letter-spacing: .08em; text-transform: uppercase; color: var(--text-3); }
	.bar-sub { position: relative; }
	.bar-sub-trigger { width: 100%; grid-template-columns: 16px 1fr auto 14px; }
	.bar-sub-trigger.on { background: var(--surface-3); }
	.bar-sub-n { min-width: 20px; padding: 1px 6px; border-radius: 999px; background: var(--surface-3); color: var(--text-2); font: 600 10.5px/1.4 var(--font-mono); text-align: center; }
	/* A submenu opens to the left: the View menu hugs the right edge of the screen. */
	.bar-flyout { position: fixed; left: auto; min-width: 230px; max-height: 60vh; overflow-y: auto; scrollbar-width: thin; }
	/* A bridge over the 6px gap, so moving the pointer to the submenu does not close it. */
	.bar-flyout::before { content: ''; position: absolute; top: 0; bottom: 0; right: -8px; width: 8px; }
	.bar-new {
		color: var(--bg); border: 1px solid var(--gold); background: var(--gold);
		font-weight: 700; box-shadow: 0 2px 6px rgb(0 0 0 / 15%);
		transition: filter .15s;
	}
	.bar-new:hover { background: var(--gold); border-color: var(--gold); filter: brightness(1.08); }
	.bar-new-kbd { color: inherit; background: transparent; border-color: currentColor; opacity: .65; }
	@media (max-width: 700px) {
		.bar { padding: 12px; gap: 10px; flex-wrap: wrap; }
		.bar-actions { width: 100%; margin-left: 0; }
		.bar-actions :global(.k-btn), .bar-actions :global(.k-icon-btn) { min-height: 40px; }
		.bar-sep, .bar-actions :global(kbd) { display: none; }
		.bar-pop { min-width: 210px; }
	}
	@media (prefers-reduced-motion: reduce) { .bar-new { transition: none; } }
	.bar-check { margin-left: auto; min-width: 1em; color: var(--teal); font-weight: 700; text-align: right; }
</style>
