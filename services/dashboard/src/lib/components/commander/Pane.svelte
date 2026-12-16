<script lang="ts">
	import { tick } from 'svelte';
	import { t, dateLocale, type Translate } from '$lib/i18n/index.js';
	import { rich } from '$lib/outbox/view.js';
	import type { Writable } from 'svelte/store';
	import type { CommanderTab, PaneId, PaneState } from '$lib/commander-stores.js';
	import {
		activeTab,
		closeTab,
		setActiveTab,
		summarize,
		updateActiveTab,
		visibleEntries,
		createTab
	} from '$lib/commander-stores.js';
	import { isInScope, isUnder, isWritable, type FsEntry, type FsRoot } from '$lib/fs-api.js';
	import { basenameHostPath, hostPathCrumbs, parentHostPath } from '$lib/host-path.js';

	export let paneId: PaneId;
	export let store: Writable<PaneState>;
	export let active: boolean;
	export let onActivate: () => void;
	export let onNavigate: (path: string) => void;
	export let onOpen: (entry: FsEntry) => void;
	/** Re-runs the listing for this pane's current path. */
	export let onRetry: () => void;
	/** Jumps this pane back to the provider's home directory. */
	export let onHome: () => void;
	/** Dismisses the transient operation notice. */
	export let onDismissNotice: () => void;
	/** Every path the active provider serves. Drives Places and breadcrumb scope. */
	export let roots: FsRoot[] = [];

	/** False when this pane's directory cannot be written to. */
	$: readOnly = tab ? !isWritable(tab.path, roots) : false;

	$: tab = activeTab($store);
	$: entries = tab ? visibleEntries(tab) : [];
	$: stats = summarize(tab);
	$: atRoot = !tab || tab.path === '/' || tab.path === '';
	$: parentPath = tab ? parentOf(tab.path) : '/';

	/** DOM id of the cursor row — drives aria-activedescendant. */
	$: cursorId = tab?.cursor ? `${paneId}-row-${hashName(tab.cursor)}` : undefined;

	let listEl: HTMLDivElement | null = null;

	/**
	 * Keep the cursor row on screen. The keyboard router lives on `window`, so
	 * nothing scrolls the list on its own — without this, j/k walks the cursor
	 * straight off the bottom of a long directory and the pane looks frozen.
	 */
	$: if (tab?.cursor && listEl) scrollCursorIntoView(tab.cursor);

	async function scrollCursorIntoView(name: string): Promise<void> {
		await tick();
		const el = listEl?.querySelector<HTMLElement>(`[data-name="${cssEscape(name)}"]`);
		el?.scrollIntoView({ block: 'nearest' });
	}

	function cssEscape(s: string): string {
		return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/"/g, '\\"');
	}

	/** Stable, selector-safe id fragment for a filename. */
	function hashName(name: string): string {
		let h = 0;
		for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
		return Math.abs(h).toString(36);
	}

	// ── Formatting ──────────────────────────────────────────────────

	function fmtBytes(n: number): string {
		if (n < 1024) return `${n} B`;
		const units = ['K', 'M', 'G', 'T'];
		let v = n / 1024;
		let i = 0;
		while (v >= 1024 && i < units.length - 1) {
			v /= 1024;
			i++;
		}
		return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
	}

	/**
	 * Dates carry meaning at a glance only when they are relative. A column of
	 * identical `2025-06-06 14:38` stamps is 16 characters of noise; "6 Jun" and
	 * "2h ago" are scannable. The full ISO stamp stays in the row's title.
	 */
	function fmtMtime(iso: string, tr: Translate): string {
		const then = new Date(iso);
		if (Number.isNaN(then.getTime())) return iso.slice(0, 16).replace('T', ' ');
		const diffMs = Date.now() - then.getTime();
		const mins = Math.round(diffMs / 60000);
		if (mins < 1) return tr('commander.mtime.now');
		if (mins < 60) return tr('commander.mtime.min', { n: mins });
		const hours = Math.round(mins / 60);
		if (hours < 24) return tr('commander.mtime.hour', { n: hours });
		const sameYear = then.getFullYear() === new Date().getFullYear();
		return then.toLocaleDateString($dateLocale, {
			day: '2-digit',
			month: 'short',
			...(sameYear ? {} : { year: 'numeric' })
		});
	}

	const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'bz2', 'xz', '7z', 'rar', 'tgz', 'tbz']);

	function entryClass(e: FsEntry): string {
		if (e.kind === 'dir') return 'dir';
		if (e.kind === 'symlink') return 'symlink';
		if (e.kind === 'file') {
			const ext = e.name.includes('.') ? e.name.split('.').pop()!.toLowerCase() : '';
			if (ARCHIVE_EXTS.has(ext)) return 'archive';
			if (e.permissions?.includes('x')) return 'exec';
		}
		return 'file';
	}

	/**
	 * Glyphs, not emoji — emoji render differently per platform and can't be
	 * recoloured by the theme. Each kind gets a distinct shape so the list stays
	 * readable without relying on colour alone.
	 */
	function entryIcon(e: FsEntry): string {
		if (e.kind === 'dir') return '▪';
		if (e.kind === 'symlink') return '↗';
		const cls = entryClass(e);
		if (cls === 'archive') return '◈';
		if (cls === 'exec') return '▸';
		return '·';
	}

	function entryKindLabel(e: FsEntry, tr: Translate): string {
		if (e.kind === 'dir') return tr('commander.kind.folder');
		if (e.kind === 'symlink') {
			return e.target ? tr('commander.kind.symlink_to', { target: e.target }) : tr('commander.kind.symlink');
		}
		const cls = entryClass(e);
		if (cls === 'archive') return tr('commander.kind.archive');
		if (cls === 'exec') return tr('commander.kind.exec');
		return tr('commander.kind.file');
	}

	/**
	 * Breadcrumb segments, each flagged with whether it can actually be opened.
	 *
	 * With real roots configured most of the leading path sits *above* them —
	 * `/`, `/home`, `/home/user` are all outside the scope. Rendering those as
	 * buttons invites a click that can only ever produce "Path out of allowed
	 * scope", so they render as plain text instead.
	 */
	function crumbs(path: string): Array<{ label: string; path: string; reachable: boolean }> {
		// hostPathCrumbs, not split('/'): a Windows kernel reports C:\Users\…,
		// which used to render as one crumb whose parent was "/".
		return hostPathCrumbs(path).map((c) => ({ ...c, reachable: isInScope(c.path, roots) }));
	}

	// ── Places: the directories this provider actually serves ───────

	let placesOpen = false;
	let pillEl: HTMLButtonElement | null = null;
	let menuX = 0;
	let menuY = 0;

	/**
	 * The popover is positioned `fixed` and placed by hand.
	 *
	 * It lives inside `.cmd-header`, which clips its overflow so long
	 * breadcrumbs don't escape, inside `.cmd-pane`, which clips so the rounded
	 * corners hold. An absolutely-positioned menu is cut off by both. Taking it
	 * out of flow entirely is the only placement those two constraints allow.
	 */
	const MENU_W = 300;

	async function togglePlaces(): Promise<void> {
		placesOpen = !placesOpen;
		if (!placesOpen) return;
		await tick();
		positionPlaces();
	}

	function positionPlaces(): void {
		if (!pillEl) return;
		const r = pillEl.getBoundingClientRect();
		// Keep it on screen: the right pane's pill sits close enough to the
		// viewport edge that a left-aligned menu would hang off it.
		menuX = Math.max(8, Math.min(r.left, window.innerWidth - MENU_W - 12));
		menuY = r.bottom + 6;
	}

	/** Any press outside the trigger or the menu dismisses it. */
	function onWindowPointerDown(ev: PointerEvent): void {
		if (!placesOpen) return;
		const target = ev.target as HTMLElement | null;
		if (target?.closest('.places-wrap, .places-menu')) return;
		placesOpen = false;
	}

	function jumpTo(root: string): void {
		placesOpen = false;
		goTo(root);
	}

	/** Last path segment, or the whole path for a single-segment root. */
	function rootLabel(r: string): string {
		return basenameHostPath(r) || '/';
	}


	function onPlacesKeydown(ev: KeyboardEvent): void {
		if (ev.key === 'Escape') {
			ev.stopPropagation();
			placesOpen = false;
		}
	}

	function parentOf(p: string): string {
		if (!p) return '/';
		return parentHostPath(p);
	}

	// ── Interaction ─────────────────────────────────────────────────

	function onRowClick(e: MouseEvent, entry: FsEntry): void {
		onActivate();
		if (!tab) return;
		const cur = tab;
		if (e.shiftKey) {
			const names = entries.map((x) => x.name);
			const a = names.indexOf(cur.cursor ?? names[0]);
			const b = names.indexOf(entry.name);
			const [from, to] = a < b ? [a, b] : [b, a];
			const newSel = new Set(cur.selection);
			for (let i = from; i <= to; i++) newSel.add(names[i]);
			updateActiveTab(store, (x) => ({ ...x, selection: newSel, cursor: entry.name }));
		} else if (e.ctrlKey || e.metaKey) {
			const newSel = new Set(cur.selection);
			if (newSel.has(entry.name)) newSel.delete(entry.name);
			else newSel.add(entry.name);
			updateActiveTab(store, (x) => ({ ...x, selection: newSel, cursor: entry.name }));
		} else {
			updateActiveTab(store, (x) => ({ ...x, cursor: entry.name }));
		}
	}

	function onRowDblClick(entry: FsEntry): void {
		onActivate();
		onOpen(entry);
	}

	function goTo(path: string): void {
		onActivate();
		onNavigate(path);
	}

	function onFilterInput(ev: Event): void {
		const value = (ev.target as HTMLInputElement).value;
		updateActiveTab(store, (x) => ({ ...x, filter: value }));
	}

	function clearFilter(): void {
		updateActiveTab(store, (x) => ({ ...x, filter: '' }));
	}

	function onSortClick(by: 'name' | 'size' | 'mtime'): void {
		updateActiveTab(store, (x) => ({
			...x,
			sortBy: by,
			sortDir: x.sortBy === by && x.sortDir === 'asc' ? 'desc' : 'asc'
		}));
	}

	function ariaSort(by: 'name' | 'size' | 'mtime'): 'ascending' | 'descending' | 'none' {
		if (tab?.sortBy !== by) return 'none';
		return tab.sortDir === 'asc' ? 'ascending' : 'descending';
	}

	// ── Editable path (Ctrl+L / click the path chip) ────────────────

	let editingPath = false;
	let pathDraft = '';
	let pathInput: HTMLInputElement | null = null;

	export async function beginPathEdit(): Promise<void> {
		if (!tab) return;
		pathDraft = tab.path;
		editingPath = true;
		await tick();
		pathInput?.focus();
		pathInput?.select();
	}

	function commitPath(): void {
		const next = pathDraft.trim();
		editingPath = false;
		if (next && next !== tab?.path) goTo(next);
	}

	function onPathKeydown(ev: KeyboardEvent): void {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			commitPath();
		} else if (ev.key === 'Escape') {
			ev.preventDefault();
			editingPath = false;
		}
	}

	/** Rows drawn while a listing is in flight — steadier than a spinner. */
	const SKELETON_ROWS = 14;

	/** Env var named in the Places help text; set in bold-code, never translated. */
	const ROOTS_ENV = 'FS_COMMANDER_ALLOWED_ROOTS';
</script>

<svelte:window
	on:pointerdown={onWindowPointerDown}
	on:resize={() => placesOpen && positionPlaces()}
/>

<section
	class="cmd-pane"
	class:active
	on:click={onActivate}
	on:focusin={onActivate}
	role="presentation"
	aria-label={$t(`commander.pane.aria.${paneId}`)}
>
	<!-- Tabs -->
	<div class="cmd-tabs" role="tablist" aria-label={$t(`commander.pane.tabs_aria.${paneId}`)}>
		{#each $store.tabs as tb (tb.id)}
			<div class="cmd-tab-wrap" class:active={tb.id === $store.activeTabId}>
				<button
					class="cmd-tab"
					role="tab"
					aria-selected={tb.id === $store.activeTabId}
					on:click|stopPropagation={() => {
						onActivate();
						setActiveTab(store, tb.id);
					}}
					title={`${tb.providerId}:${tb.path}`}
				>
					{tb.title || '/'}
				</button>
				{#if $store.tabs.length > 1}
					<button
						class="cmd-tab-close"
						aria-label={$t('commander.tab.close_aria', { title: tb.title || '/' })}
						title={$t('commander.tab.close_title')}
						on:click|stopPropagation={() => closeTab(store, tb.id)}>×</button
					>
				{/if}
			</div>
		{/each}
		<button
			class="cmd-tab-new"
			aria-label={$t('commander.ops.new_tab')}
			title={$t('commander.tab.new_title')}
			on:click|stopPropagation={() => {
				onActivate();
				if (tab) createTab(store, tab.providerId, tab.path);
			}}>+</button
		>
	</div>

	<!-- Header: provider + breadcrumb + quick filter -->
	<div class="cmd-header">
		<!-- The pill names where this pane is rooted, so it is also the natural
		     place to ask "where else can it be rooted". -->
		<div class="places-wrap">
			<button
				class="provider-pill"
				bind:this={pillEl}
				class:open={placesOpen}
				aria-haspopup="menu"
				aria-expanded={placesOpen}
				title={tab?.providerId ? $t('commander.provider.title', { id: tab.providerId }) : $t('commander.provider.title_none')}
				on:click|stopPropagation={togglePlaces}
			>
				{tab?.providerId ?? '—'}
				<span class="pill-caret" aria-hidden="true">▾</span>
			</button>

			{#if readOnly}
				<!-- Stated up front, not discovered from an EROFS after the fact. -->
				<span
					class="ro-badge"
					title={$t('commander.ro.title')}
				>
					<span aria-hidden="true">⊘</span> {$t('commander.ro.badge')}
				</span>
			{/if}

			{#if placesOpen}
				<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
				<div
					class="places-menu"
					style={`left:${menuX}px; top:${menuY}px`}
					role="menu"
					tabindex="-1"
					aria-label={$t('commander.places.head')}
					on:click|stopPropagation
					on:keydown={onPlacesKeydown}
				>
					<p class="places-head">{$t('commander.places.head')}</p>
					{#if roots.length === 0}
						<p class="places-empty">
							{#each rich($t('commander.places.empty'), { env: ROOTS_ENV }) as p}{#if p.b}<code>{p.s}</code>{:else}{p.s}{/if}{/each}
						</p>
					{:else}
						{#each roots as r (r.path)}
							<button
								class="places-item"
								class:current={tab ? isUnder(tab.path, r.path) : false}
								role="menuitem"
								title={r.writable ? r.path : $t('commander.places.item_ro_title', { path: r.path })}
								on:click|stopPropagation={() => jumpTo(r.path)}
							>
								<span class="places-glyph" aria-hidden="true">{r.writable ? '▪' : '⊘'}</span>
								<span class="places-label">{rootLabel(r.path)}</span>
								{#if !r.writable}
									<span class="places-ro">{$t('commander.places.ro')}</span>
								{/if}
								<span class="places-path">{r.path}</span>
							</button>
						{/each}
					{/if}
					<p class="places-foot">
						{#each rich($t('commander.places.foot'), { env: ROOTS_ENV }) as p}{#if p.b}<code>{p.s}</code>{:else}{p.s}{/if}{/each}
					</p>
				</div>
			{/if}
		</div>

		{#if editingPath}
			<input
				class="path-input"
				bind:this={pathInput}
				bind:value={pathDraft}
				aria-label={$t('commander.path.edit')}
				spellcheck="false"
				on:keydown={onPathKeydown}
				on:blur={() => (editingPath = false)}
				on:click|stopPropagation
			/>
		{:else}
			<nav class="crumb" aria-label={$t('commander.path.aria')}>
				{#if tab}
					{@const segs = crumbs(tab.path)}
					{#each segs as c, i (c.path)}
						{#if i > 0}<span class="crumb-sep" aria-hidden="true">/</span>{/if}
						{#if c.reachable}
							<button
								class="crumb-seg"
								class:last={i === segs.length - 1}
								on:click|stopPropagation={() => goTo(c.path)}>{c.label}</button
							>
						{:else}
							<span class="crumb-seg out-of-scope" title={$t('commander.path.out_of_scope')}>{c.label}</span>
						{/if}
					{/each}
				{/if}
			</nav>
			<button
				class="path-edit"
				title={$t('commander.path.edit_title')}
				aria-label={$t('commander.path.edit')}
				on:click|stopPropagation={beginPathEdit}>✎</button
			>
		{/if}

		<div class="actions">
			<div class="filter-wrap">
				<span class="filter-icon" aria-hidden="true">⌕</span>
				<input
					class="filter"
					placeholder={$t('commander.filter.placeholder')}
					aria-label={$t('commander.filter.aria')}
					value={tab?.filter ?? ''}
					on:input={onFilterInput}
					on:click|stopPropagation
				/>
				{#if tab?.filter}
					<button
						class="filter-clear"
						aria-label={$t('commander.filter.clear')}
						on:click|stopPropagation={clearFilter}>×</button
					>
				{/if}
			</div>
		</div>
	</div>

	<!-- Column headers double as sort controls -->
	<div class="cmd-cols" role="row">
		<span class="col-icon" aria-hidden="true"></span>
		<button
			class="col-btn name"
			role="columnheader"
			aria-sort={ariaSort('name')}
			on:click|stopPropagation={() => onSortClick('name')}
		>
			{$t('commander.col.name')}
			<span class="caret" aria-hidden="true"
				>{tab?.sortBy === 'name' ? (tab.sortDir === 'asc' ? '▲' : '▼') : ''}</span
			>
		</button>
		<button
			class="col-btn size"
			role="columnheader"
			aria-sort={ariaSort('size')}
			on:click|stopPropagation={() => onSortClick('size')}
		>
			<span class="caret" aria-hidden="true"
				>{tab?.sortBy === 'size' ? (tab.sortDir === 'asc' ? '▲' : '▼') : ''}</span
			>
			{$t('commander.col.size')}
		</button>
		<button
			class="col-btn mtime"
			role="columnheader"
			aria-sort={ariaSort('mtime')}
			on:click|stopPropagation={() => onSortClick('mtime')}
		>
			<span class="caret" aria-hidden="true"
				>{tab?.sortBy === 'mtime' ? (tab.sortDir === 'asc' ? '▲' : '▼') : ''}</span
			>
			{$t('commander.col.modified')}
		</button>
	</div>

	<!-- Transient operation failure — sits above the listing instead of
	     replacing it, so the user keeps their place. -->
	{#if tab?.notice}
		<div class="cmd-notice" role="status">
			<span class="notice-glyph" aria-hidden="true">⚠</span>
			<span class="notice-text">{tab.notice}</span>
			<button class="notice-close" aria-label={$t('commander.notice.dismiss')} on:click|stopPropagation={onDismissNotice}
				>×</button
			>
		</div>
	{/if}

	<!-- File list -->
	<div
		class="cmd-list"
		bind:this={listEl}
		role="listbox"
		tabindex="0"
		aria-label={$t('commander.list.aria', { path: tab?.path ?? '/' })}
		aria-activedescendant={cursorId}
		aria-multiselectable="true"
		on:focus={onActivate}
	>
		{#if tab?.loading}
			<div class="cmd-skeleton" aria-busy="true" aria-label={$t('commander.list.loading')}>
				{#each Array(SKELETON_ROWS) as _, i}
					<div class="sk-row" style={`--sk-delay:${i * 40}ms`}>
						<span class="sk-bar icon"></span>
						<span class="sk-bar name" style={`width:${35 + ((i * 17) % 45)}%`}></span>
						<span class="sk-bar size"></span>
						<span class="sk-bar mtime"></span>
					</div>
				{/each}
			</div>
		{:else if tab?.error}
			<div class="cmd-state error" role="alert">
				<span class="state-glyph" aria-hidden="true">⚠</span>
				<h3 class="state-title">{tab.error.message}</h3>
				<p class="state-body">
					<code>{tab.error.path ?? tab.path}</code>
				</p>
				<div class="state-actions">
					<button class="state-btn primary" on:click|stopPropagation={onRetry}>{$t('action.retry')}</button>
					{#if !atRoot}
						<button class="state-btn" on:click|stopPropagation={() => goTo(parentPath)}>
							{$t('commander.state.up')}
						</button>
					{/if}
					<button class="state-btn" on:click|stopPropagation={onHome}>{$t('commander.state.home')}</button>
				</div>
				{#if tab.error.detail}
					<details class="state-detail">
						<summary>{$t('commander.state.detail')}</summary>
						<pre>{tab.error.status ? `HTTP ${tab.error.status} — ` : ''}{tab.error.detail}</pre>
					</details>
				{/if}
			</div>
		{:else if entries.length === 0 && tab?.filter}
			<div class="cmd-state">
				<span class="state-glyph" aria-hidden="true">⌕</span>
				<h3 class="state-title">{$t('commander.state.no_match', { filter: tab.filter })}</h3>
				<p class="state-body">
					{$t(`commander.state.hidden.${tab.entries.length === 1 ? 'one' : 'other'}`, { n: tab.entries.length })}
				</p>
				<div class="state-actions">
					<button class="state-btn primary" on:click|stopPropagation={clearFilter}>
						{$t('commander.filter.clear')}
					</button>
				</div>
			</div>
		{:else if entries.length === 0}
			<div class="cmd-state">
				<span class="state-glyph" aria-hidden="true">∅</span>
				<h3 class="state-title">{$t('commander.state.empty')}</h3>
				<p class="state-body">{#each rich($t('commander.state.empty_hint'), { key: 'F7' }) as p}{#if p.b}<kbd>{p.s}</kbd>{:else}{p.s}{/if}{/each}</p>
				{#if !atRoot}
					<div class="state-actions">
						<button class="state-btn" on:click|stopPropagation={() => goTo(parentPath)}>
							{$t('commander.state.up')}
						</button>
					</div>
				{/if}
			</div>
		{:else}
			{#if !atRoot}
				<!-- Classic commander affordance: walking up should not require
				     knowing that Backspace does it. -->
				<div
					class="cmd-row parent"
					role="option"
					aria-selected="false"
					tabindex="-1"
					title={$t('commander.row.up_title', { path: parentPath })}
					on:click|stopPropagation={() => goTo(parentPath)}
					on:keydown={(ev) => ev.key === 'Enter' && goTo(parentPath)}
				>
					<span class="icon" aria-hidden="true">↰</span>
					<span class="name">..</span>
					<span class="size"></span>
					<span class="mtime">{$t('commander.row.up')}</span>
				</div>
			{/if}
			{#each entries as e (e.name)}
				<!--
					Rows are `option`s inside the listbox above, which is the element
					that holds focus and `aria-activedescendant`. Keyboard handling
					belongs there and on the page's key router — a per-row keydown
					would be unreachable, since options are never focused directly.
				-->
				<!-- svelte-ignore a11y-click-events-have-key-events -->
				<div
					id={`${paneId}-row-${hashName(e.name)}`}
					class="cmd-row {entryClass(e)}"
					class:cursor={tab?.cursor === e.name}
					class:selected={tab?.selection.has(e.name)}
					data-name={e.name}
					role="option"
					aria-selected={tab?.selection.has(e.name) ?? false}
					tabindex="-1"
					title={`${entryKindLabel(e, $t)} — ${e.name}\n${e.mtime}${
						e.kind === 'dir' ? '' : ` — ${fmtBytes(e.size)}`
					}`}
					on:click={(ev) => onRowClick(ev, e)}
					on:dblclick={() => onRowDblClick(e)}
				>
					<span class="icon" aria-hidden="true">{entryIcon(e)}</span>
					<span class="name">{e.name}{e.kind === 'dir' ? '/' : ''}</span>
					<span class="size">{e.kind === 'dir' ? '—' : fmtBytes(e.size)}</span>
					<span class="mtime">{fmtMtime(e.mtime, $t)}</span>
				</div>
			{/each}
		{/if}
	</div>

	<!-- Per-pane footer: the counts belong next to the list they describe -->
	<footer class="cmd-pane-foot">
		<span class="foot-counts">
			{#each rich($t(`commander.foot.dirs.${stats.dirs === 1 ? 'one' : 'other'}`), { n: stats.dirs }) as p}{#if p.b}<span class="n dir">{p.s}</span>{:else}{p.s}{/if}{/each}
			<span class="dot" aria-hidden="true">·</span>
			{#each rich($t(`commander.foot.files.${stats.files === 1 ? 'one' : 'other'}`), { n: stats.files }) as p}{#if p.b}<span class="n">{p.s}</span>{:else}{p.s}{/if}{/each}
		</span>
		{#if stats.filtered > 0}
			<span class="foot-filtered">{$t('commander.foot.hidden', { n: stats.filtered })}</span>
		{/if}
		{#if stats.selected > 0}
			<span class="foot-sel">
				{$t('commander.foot.selected', { n: stats.selected, size: fmtBytes(stats.selectedBytes) })}
			</span>
		{/if}
		<span class="foot-side" aria-hidden="true">{$t(`commander.foot.side.${paneId}`)}</span>
	</footer>
</section>
