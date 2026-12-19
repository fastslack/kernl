<script lang="ts">
  import { locale } from '$lib/i18n/index.js';
  import { onMount, onDestroy } from 'svelte';
  import { renderMarkdown } from '$lib/workspace-md.js';
  import { highlightCode, detectLang } from '$lib/workspace-highlight.js';
  import { timeAgo } from '$shared/utils';
  import Skeleton from '$shared/components/Skeleton.svelte';
  import ErrorState from '$shared/components/ErrorState.svelte';
  import { HttpFailure, describeError, toast } from '$shared/feedback';
  import { PALETTE } from '$lib/components/bench/model.js';

  type WorkspaceRow = { id: string; name: string; description: string; shared: boolean; files: number; bytes: number; mtime: number };
  type Office = { flow_id: string; name: string; color: string; workspaces: WorkspaceRow[] };
  type Entry = { path: string; type: 'file' | 'dir'; size: number };

  let offices: Office[] = [];
  let selectedWs: string | null = null;
  let entries: Entry[] = [];
  let selectedPath: string | null = null;
  let content: string = '';
  let loadingList = false;
  let loadingTree = false;
  let loadingFile = false;
  // Screen-level load errors stay set while a retry is in flight (cleared only
  // on success), so ErrorState stays mounted and its 60 s auto-retry cap holds.
  let listError: unknown = null;
  let treeError: unknown = null;
  let query = '';
  let modalOpen = false;

  /** Read ?ws=<id> from URL so workspaces are deep-linkable. */
  function wsFromUrl(): string | null {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('ws');
  }

  /** Persist the current workspace to ?ws=<id> without reloading the page. */
  function syncUrl(wsId: string): void {
    if (typeof window === 'undefined') return;
    const u = new URL(window.location.href);
    if (u.searchParams.get('ws') === wsId) return;
    u.searchParams.set('ws', wsId);
    window.history.replaceState({}, '', u.toString());
  }

  // Throws HttpFailure on non-2xx so ErrorState can tell a kernel restart apart.
  async function getJson(url: string): Promise<any> {
    const r = await fetch(url);
    if (!r.ok) throw new HttpFailure(r.status, r.headers.get('content-type') ?? '', await r.text());
    return r.json();
  }

  async function loadWorkspaces() {
    loadingList = true;
    try {
      const j = await getJson('/api/agents/workspaces');
      offices = j.offices ?? [];
      listError = null;
      if (!selectedWs) {
        // 1. Honour deep-link first: `?ws=<id>` jumps straight to that workspace.
        const requested = wsFromUrl();
        const known = offices.flatMap((o) => o.workspaces).map((w) => w.id);
        if (requested && known.includes(requested)) {
          selectWorkspace(requested);
        } else {
          // 2. Otherwise, fall back to the first workspace of the first office.
          for (const o of offices) {
            if (o.workspaces.length > 0) {
              selectWorkspace(o.workspaces[0].id);
              break;
            }
          }
        }
      }
    } catch (e) {
      listError = e;
    } finally {
      loadingList = false;
    }
  }

  async function selectWorkspace(wsId: string) {
    // Same workspace = a retry: keep the error (and ErrorState mounted) until it succeeds.
    if (wsId !== selectedWs) { treeError = null; entries = []; }
    selectedWs = wsId;
    syncUrl(wsId);
    loadingTree = true;
    expanded = new Set<string>();  // reset when switching workspace
    try {
      const j = await getJson(`/api/agents/workspace/${encodeURIComponent(wsId)}`);
      entries = j.files ?? [];
      treeError = null;
    } catch (e) {
      treeError = e;
    } finally {
      loadingTree = false;
    }
  }

  async function openFile(path: string) {
    if (!selectedWs) return;
    selectedPath = path;
    modalOpen = true;
    loadingFile = true;
    content = '';
    try {
      const j = await getJson(`/api/agents/workspace/${encodeURIComponent(selectedWs)}/file?path=${encodeURIComponent(path)}`);
      content = j.content ?? '';
    } catch (e) {
      const d = describeError(e);
      toast.error(d.title, { detail: d.detail });
    } finally {
      loadingFile = false;
    }
  }

  function closeModal() {
    modalOpen = false;
    selectedPath = null;
    content = '';
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && modalOpen) closeModal();
  }

  async function copyContent() {
    try {
      await navigator.clipboard.writeText(content);
    } catch (e) {
      toast.error('Clipboard unavailable', { detail: describeError(e).detail });
    }
  }

  function fmtBytes(b: number): string {
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / 1048576).toFixed(1)} MB`;
  }

  function fileIcon(name: string): string {
    const lower = name.toLowerCase();
    if (lower.endsWith('.md')) return '📝';
    if (lower.endsWith('.json') || lower.endsWith('.toml') || lower.endsWith('.yaml') || lower.endsWith('.yml')) return '⚙️';
    if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.jsx')) return '📘';
    if (lower.endsWith('.svelte') || lower.endsWith('.astro') || lower.endsWith('.vue')) return '🧩';
    if (lower.endsWith('.css') || lower.endsWith('.scss')) return '🎨';
    if (lower.endsWith('.html')) return '🌐';
    if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp') || lower.endsWith('.gif') || lower.endsWith('.svg')) return '🖼️';
    if (lower.endsWith('.sql') || lower.endsWith('.db')) return '💾';
    if (lower.endsWith('.py')) return '🐍';
    if (lower.endsWith('.rs')) return '🦀';
    if (lower.endsWith('.go')) return '🐹';
    if (lower.endsWith('.sh')) return '🐚';
    return '📄';
  }

  function langFromPath(p: string): string {
    const m = p.match(/\.([a-zA-Z0-9]+)$/);
    if (!m) return '';
    const ext = m[1].toLowerCase();
    const map: Record<string, string> = {
      ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js',
      json: 'json', md: 'md', toml: 'toml', yaml: 'yaml', yml: 'yaml',
      astro: 'astro', svelte: 'svelte', html: 'html', css: 'css', scss: 'scss',
      sql: 'sql', sh: 'sh', py: 'py', rs: 'rust', go: 'go',
    };
    return map[ext] ?? ext;
  }

  $: selectedOffice = offices.find(o => o.workspaces.some(w => w.id === selectedWs));
  $: selectedWsRow = selectedOffice?.workspaces.find(w => w.id === selectedWs);
  $: allWs = offices.flatMap(o => o.workspaces);
  $: sharedN = allWs.filter(w => w.shared).length;
  $: filesN = allWs.reduce((n, w) => n + (w.files || 0), 0);
  $: bytesN = allWs.reduce((n, w) => n + (w.bytes || 0), 0);
  const mark = (name: string) => name.slice(0, 2).toUpperCase();

  // Lockfiles / build artifacts / OS junk that clutter the workspace tree.
  // Keep this narrow — matching "startsWith('.')" would hide legit files
  // inside dirs like .claude/ or .config/.
  const HIDDEN_BASENAMES = new Set([
    'bun.lockb', 'bun.lock',
    'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
    '.DS_Store', 'Thumbs.db',
  ]);
  function isHidden(path: string): boolean {
    const base = path.split('/').pop() ?? path;
    if (HIDDEN_BASENAMES.has(base)) return true;
    // .bun / .bunx / .bun-build / .lock / .lockb / .tsbuildinfo extensions
    if (/\.(bun[a-z0-9-]*|lockb?|tsbuildinfo)$/i.test(base)) return true;
    // anything under a `.bun/` segment (bun cache/runtime dirs)
    if (path.split('/').some(seg => seg === '.bun' || seg.startsWith('.bun-'))) return true;
    return false;
  }

  // ── Tree construction ─────────────────────────────────
  type TreeNode = {
    name: string;
    path: string;
    type: 'dir' | 'file';
    size: number;
    depth: number;
    children: TreeNode[];
    /** Contador recursivo de files (solo dirs). */
    fileCount?: number;
  };

  let expanded = new Set<string>(); // paths de dirs abiertos

  /**
   * Build a hierarchical tree from the flat entry list. Creates implicit
   * dirs when a file references a parent that never arrived as its own
   * entrada explícita. Ordena: dirs primero, luego files, alfabético.
   */
  function buildTree(flat: Entry[]): TreeNode[] {
    const rootChildren: TreeNode[] = [];
    const byPath = new Map<string, TreeNode>();

    function ensureDir(dirPath: string): TreeNode {
      const hit = byPath.get(dirPath);
      if (hit) return hit;
      const parts = dirPath.split('/');
      const name = parts[parts.length - 1];
      const parentPath = parts.slice(0, -1).join('/');
      const node: TreeNode = {
        name,
        path: dirPath,
        type: 'dir',
        size: 0,
        depth: parts.length - 1,
        children: [],
        fileCount: 0,
      };
      byPath.set(dirPath, node);
      if (parentPath) ensureDir(parentPath).children.push(node);
      else rootChildren.push(node);
      return node;
    }

    for (const e of flat) {
      if (isHidden(e.path)) continue;
      const parts = e.path.split('/');
      const parentPath = parts.slice(0, -1).join('/');
      if (e.type === 'dir') {
        ensureDir(e.path);
      } else {
        const leaf: TreeNode = {
          name: parts[parts.length - 1],
          path: e.path,
          type: 'file',
          size: e.size,
          depth: parts.length - 1,
          children: [],
        };
        if (parentPath) ensureDir(parentPath).children.push(leaf);
        else rootChildren.push(leaf);
      }
    }

    // Recursive file counts (to show "N items" on each dir)
    function countFiles(nodes: TreeNode[]): number {
      let n = 0;
      for (const node of nodes) {
        if (node.type === 'file') n += 1;
        else { node.fileCount = countFiles(node.children); n += node.fileCount; }
      }
      return n;
    }
    countFiles(rootChildren);

    // Orden: dirs primero, alfabético
    function sortNode(nodes: TreeNode[]) {
      nodes.sort((a, b) => {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      for (const n of nodes) if (n.type === 'dir') sortNode(n.children);
    }
    sortNode(rootChildren);

    return rootChildren;
  }

  $: tree = buildTree(entries);

  // Paths matching the query (case insensitive, matched anywhere in the path)
  function collectMatches(nodes: TreeNode[], q: string, acc: Set<string> = new Set()): Set<string> {
    for (const n of nodes) {
      if (n.path.toLowerCase().includes(q)) acc.add(n.path);
      if (n.children.length) collectMatches(n.children, q, acc);
    }
    return acc;
  }

  // Ancestros de un path (para auto-expand)
  function ancestors(path: string): string[] {
    const parts = path.split('/');
    const out: string[] = [];
    for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'));
    return out;
  }

  // When there's a query, auto-expand the ancestors of every match
  $: effectiveExpanded = (() => {
    const q = query.trim().toLowerCase();
    if (!q) return expanded;
    const matches = collectMatches(tree, q);
    const exp = new Set(expanded);
    for (const p of matches) for (const a of ancestors(p)) exp.add(a);
    return exp;
  })();

  /** Flatten the tree down to the visible nodes only (children of expanded dirs). */
  function flattenVisible(nodes: TreeNode[], exp: Set<string>, q: string): TreeNode[] {
    const out: TreeNode[] = [];
    for (const n of nodes) {
      const nameMatch = !q || n.path.toLowerCase().includes(q);
      if (n.type === 'file') {
        if (nameMatch) out.push(n);
        continue;
      }
      // dir
      const childrenFlat = flattenVisible(n.children, exp, q);
      // Show a dir if it matches, OR if any of its descendants match
      if (nameMatch || childrenFlat.length > 0) {
        out.push(n);
        if (exp.has(n.path)) out.push(...childrenFlat);
      }
    }
    return out;
  }

  $: displayList = flattenVisible(tree, effectiveExpanded, query.trim().toLowerCase());

  function toggleDir(path: string) {
    // If the dir was expanded by the query, clone the set before manual editing
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    expanded = next;
  }

  function expandAll() {
    const next = new Set<string>();
    function walk(nodes: TreeNode[]) {
      for (const n of nodes) {
        if (n.type === 'dir') { next.add(n.path); walk(n.children); }
      }
    }
    walk(tree);
    expanded = next;
  }

  function collapseAll() {
    expanded = new Set<string>();
  }

  // On workspace change, reset the expanded state (expand only top-level for a first impression)
  $: if (selectedWs) {
    // (don't touch `expanded` directly here to avoid loops; we do it in selectWorkspace)
  }

  function parseFrontmatter(md: string): { meta: Record<string, string>; body: string } {
    if (!md.startsWith('---\n')) return { meta: {}, body: md };
    const end = md.indexOf('\n---', 4);
    if (end === -1) return { meta: {}, body: md };
    const raw = md.slice(4, end);
    const body = md.slice(end + 4).replace(/^\n/, '');
    const meta: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (m) meta[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    return { meta, body };
  }

  $: isMd = !!selectedPath && selectedPath.endsWith('.md');
  $: parsed = isMd ? parseFrontmatter(content) : { meta: {}, body: content };
  $: renderedBody = isMd ? renderMarkdown(parsed.body) : '';
  $: modalTitle = selectedPath
    ? (isMd && parsed.meta.title ? parsed.meta.title : selectedPath.split('/').pop() ?? selectedPath)
    : '';

  onMount(() => {
    loadWorkspaces();
    window.addEventListener('keydown', onKeydown);
  });
  onDestroy(() => {
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown);
  });
  // The strip speaks the dashboard's language; the rest of the page is still English-only.
  $: es = $locale.startsWith('es');
  $: nl = $locale.startsWith('nl');
</script>

<div class="workspace-page">
  <header class="ol-strip">
    <div class="ol-ttl">
      <p class="ol-eyebrow">{nl ? 'De werkplaats van de kantoren' : es ? 'El taller de las oficinas' : "The offices' workshop"}</p>
      <h1 class="ol-title">{nl ? 'Waar werkt elk kantoor aan?' : es ? '¿En qué está trabajando cada oficina?' : 'What is each office working on?'}</h1>
    </div>
    <div class="ol-kpis">
      <div class="ol-kpi" style="--c: {PALETTE.cyan}"><b>{offices.length}</b><small>{nl ? 'kantoren' : es ? 'oficinas' : 'offices'}</small></div>
      <div class="ol-kpi" style="--c: {PALETTE.violet}"><b>{allWs.length}</b><small>{nl ? 'werkruimtes' : es ? 'espacios de trabajo' : 'workspaces'}</small></div>
      <div class="ol-kpi" style="--c: {PALETTE.emerald}"><b>{sharedN}</b><small>{nl ? 'gedeeld' : es ? 'compartidos' : 'shared'}</small></div>
      <div class="ol-kpi" style="--c: {PALETTE.gold}"><b>{filesN}</b><small>{nl ? 'bestanden' : es ? 'archivos' : 'files'} · {fmtBytes(bytesN)}</small></div>
    </div>
    <button class="ol-btn" on:click={loadWorkspaces} title={nl ? 'Vernieuwen' : es ? 'Actualizar' : 'Refresh'}><span aria-hidden="true">↻</span> {nl ? 'Vernieuwen' : es ? 'Actualizar' : 'Refresh'}</button>
  </header>

  <div class="panes">
    <aside class="ol-card offices">
      <h2 class="ol-h">Offices / Workspaces<em>{allWs.length}</em></h2>
      {#if listError}
        <ErrorState error={listError} on:retry={loadWorkspaces} />
      {:else if loadingList && offices.length === 0}
        <Skeleton variant="rows" rows={5} />
      {:else if offices.length === 0}
        <div class="ol-empty">No workspaces yet. Offices create them via <code>kernel_workspace_create</code>.</div>
      {:else}
        <div class="office-tree">
          {#each offices as o}
            <div class="office-group" style:--oc={o.color}>
              <div class="office-header">
                <span class="ol-mark" aria-hidden="true">{mark(o.name)}</span>
                <span class="ol-name">{o.name}</span>
                <span class="ol-cnt">{o.workspaces.length}</span>
              </div>
              <ul class="ol-list">
                {#each o.workspaces as w}
                  <li>
                    <button
                      class="ol-row"
                      class:on={selectedWs === w.id}
                      on:click={() => selectWorkspace(w.id)}
                      title={w.description}
                    >
                      <span class="ol-row-txt">
                        <b class="ws-name">{w.name}</b>
                        <small>{w.files} files · {fmtBytes(w.bytes)}{#if w.mtime} · {timeAgo(new Date(w.mtime).toISOString())}{/if}</small>
                      </span>
                      {#if w.shared}<span class="ol-chip" style="--c: {PALETTE.emerald}" title="Shared — other offices can read"><i aria-hidden="true"></i>shared</span>{/if}
                    </button>
                  </li>
                {/each}
              </ul>
            </div>
          {/each}
        </div>
      {/if}
    </aside>

    <section class="ol-card tree" style:--oc={selectedOffice?.color ?? PALETTE.cyan}>
      <div class="tree-head">
        <h2 class="ol-h">
          {#if selectedWsRow}
            <span class="crumb">{selectedOffice?.name} / <span class="accent">{selectedWsRow.name}</span></span>
            {#if selectedWsRow.shared}<span class="ol-chip" style="--c: {PALETTE.emerald}"><i aria-hidden="true"></i>shared</span>{/if}
          {:else}
            Files
          {/if}
        </h2>
        <label class="ol-search"><span aria-hidden="true">⌕</span><input type="search" placeholder="Filter…" aria-label="Filter files" bind:value={query} /></label>
      </div>
      {#if !selectedWs}
        <div class="ol-empty">Pick a workspace on the left.</div>
      {:else if treeError}
        <ErrorState error={treeError} on:retry={() => selectedWs && selectWorkspace(selectedWs)} />
      {:else if loadingTree && entries.length === 0}
        <Skeleton variant="rows" rows={8} />
      {:else if entries.length === 0}
        <div class="ol-empty">This workspace is empty.</div>
      {:else}
        <div class="ol-tools tree-toolbar">
          <button class="ol-btn ghost sm" on:click={expandAll} title="Expandir todo">⊞ Expandir</button>
          <button class="ol-btn ghost sm" on:click={collapseAll} title="Colapsar todo">⊟ Colapsar</button>
          <span class="ol-count">{displayList.length} visibles de {entries.filter(e => !isHidden(e.path)).length}</span>
        </div>
        <ul class="tree-list">
          {#each displayList as n (n.path)}
            <li>
              {#if n.type === 'dir'}
                {@const isOpen = effectiveExpanded.has(n.path)}
                <button
                  class="tree-row dir"
                  style:padding-left={`${6 + n.depth * 14}px`}
                  on:click={() => toggleDir(n.path)}
                >
                  <span class="chevron" class:open={isOpen}>▸</span>
                  <span class="icon">{isOpen ? '📂' : '📁'}</span>
                  <span class="name">{n.name}</span>
                  <span class="count">{n.fileCount ?? 0}</span>
                </button>
              {:else}
                <button
                  class="tree-row file"
                  class:active={selectedPath === n.path && modalOpen}
                  style:padding-left={`${6 + n.depth * 14 + 14}px`}
                  on:click={() => openFile(n.path)}
                >
                  <span class="icon">{fileIcon(n.name)}</span>
                  <span class="name">{n.name}</span>
                  <span class="size">{fmtBytes(n.size)}</span>
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>
</div>

{#if modalOpen}
  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
  <div class="modal-backdrop" on:click={closeModal} role="presentation">
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions a11y-click-events-have-key-events -->
    <div class="modal" style:--oc={selectedOffice?.color ?? PALETTE.cyan} on:click|stopPropagation role="dialog" aria-modal="true" aria-labelledby="ws-modal-title">
      <header class="modal-head">
        <div class="ol-mhead">
          <span class="ol-mark lg" aria-hidden="true">{fileIcon(selectedPath ?? '')}</span>
          <div class="ol-ttl">
            {#if selectedOffice && selectedWsRow}
              <p class="ol-eyebrow">{selectedOffice.name} / {selectedWsRow.name}</p>
            {/if}
            <h1 class="ol-title" id="ws-modal-title">{modalTitle}</h1>
          </div>
          <div class="modal-head-actions">
            <button class="ol-btn" on:click={copyContent} title="Copy file contents">Copy</button>
            <button class="ol-btn ghost" on:click={closeModal} title="Close (Esc)" aria-label="Close">✕</button>
          </div>
        </div>
        <div class="modal-meta">
          <span class="path-pill">{selectedPath}</span>
          {#if isMd && parsed.meta.author}<span><strong>Author:</strong> {parsed.meta.author}</span>{/if}
          {#if isMd && parsed.meta.date}<span><strong>Date:</strong> {new Date(parsed.meta.date).toLocaleString()}</span>{/if}
          {#if isMd && parsed.meta.tags && parsed.meta.tags !== '[]'}<span><strong>Tags:</strong> <code>{parsed.meta.tags}</code></span>{/if}
        </div>
      </header>
      <div class="modal-body" class:md={isMd}>
        {#if loadingFile}
          <Skeleton variant="text" rows={8} delay={0} />
        {:else if isMd}
          <div class="md-body">{@html renderedBody}</div>
        {:else}
          <pre class="code"><code data-lang={langFromPath(selectedPath ?? '')}>{@html highlightCode(content, detectLang(selectedPath ?? ''))}</code></pre>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .workspace-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
    height:100%; min-height:0;
    padding: 12px;
    box-sizing: border-box;
  }
  .panes {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 280px 1fr;
    gap: 12px;
  }
  .ol-card { padding: 10px; gap: 8px; overflow: hidden; min-height: 0; }
  .ol-btn.sm { height: 26px; padding: 0 10px; font-size: 11px; }

  .offices { overflow-y: auto; }
  .office-group { margin-bottom: 8px; }
  .office-header { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 2px 2px 5px; }
  .office-header .ol-mark { width: 24px; height: 24px; border-radius: 7px; font-size: 9.5px; }
  .office-header .ol-name { flex: 1; font-size: 12.5px; }
  .ws-name { font-family: 'Fira Code', monospace; font-size: 12px; }

  .tree { display: flex; flex-direction: column; min-height: 0; }
  .tree-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .tree-head .ol-h { flex: 1; flex-wrap: wrap; }
  .tree-head .ol-search { width: 220px; height: 30px; }
  .crumb { text-transform: none; letter-spacing: 0; }
  .crumb .accent { color: color-mix(in srgb, var(--oc) 60%, white); font-family: 'Fira Code', monospace; font-size: 11px; }

  .tree-toolbar { gap: 8px; flex-shrink: 0; }
  .tree-toolbar .ol-count { margin-left: auto; font-family: 'Fira Code', monospace; font-size: 10.5px; }

  .tree-list { list-style: none; padding: 0; margin: 0; overflow-y: auto; flex: 1; }
  .tree-list li { margin: 0; }

  .tree-row {
    display: flex; gap: 5px; align-items: center;
    width: 100%; text-align: left;
    background: transparent; border: 1px solid transparent; border-radius: 7px;
    padding: 3px 10px;
    color: inherit;
    cursor: pointer;
    font-size: 12px;
    line-height: 1.3;
    transition: background 0.08s;
  }
  .tree-row:hover { background: color-mix(in srgb, var(--oc) 8%, transparent); }
  .tree-row.active { background: color-mix(in srgb, var(--oc) 18%, transparent); border-color: color-mix(in srgb, var(--oc) 45%, transparent); color: var(--text-1); }
  .tree-row:focus-visible { outline: 2px solid var(--gold); outline-offset: -2px; }
  .tree-row .name {
    flex: 1;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-family: 'Fira Code', monospace;
  }
  .tree-row .size { color: var(--text-3); font-size: 10px; flex-shrink: 0; font-variant-numeric: tabular-nums; }
  .tree-row .icon { flex-shrink: 0; font-size: 11px; width: 14px; text-align: center; }

  .tree-row.dir {
    font-weight: 500;
    color: var(--text-1);
  }
  .tree-row.dir .count {
    color: color-mix(in srgb, var(--oc) 55%, var(--text-2));
    font-size: 10px;
    font-family: 'Fira Code', monospace;
    background: color-mix(in srgb, var(--oc) 12%, transparent);
    padding: 0 6px;
    border-radius: 8px;
    flex-shrink: 0;
  }

  .chevron {
    display: inline-block;
    width: 10px;
    font-size: 9px;
    color: var(--text-3);
    transition: transform 0.14s ease;
    flex-shrink: 0;
  }
  .chevron.open { transform: rotate(90deg); }

  /* ── Modal ── */
  .modal-backdrop {
    position: fixed; inset: 0;
    background: rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(3px);
    z-index: 100;
    display: flex; align-items: center; justify-content: center;
    padding: 4vh 4vw;
    animation: fadeIn 0.12s ease;
  }
  @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

  .modal {
    width: min(1100px, 100%);
    max-height: 100%;
    background: linear-gradient(160deg, color-mix(in srgb, var(--oc) 10%, var(--surface-1)), var(--surface-1) 55%);
    border: 1px solid color-mix(in srgb, var(--oc) 35%, var(--border));
    border-radius: 14px;
    box-shadow: 0 30px 60px -30px rgba(0, 0, 0, 0.8), 0 0 40px -24px var(--oc);
    display: flex; flex-direction: column;
    overflow: hidden;
    animation: popIn 0.18s ease;
  }
  @keyframes popIn { from { transform: translateY(8px) scale(0.985); opacity: 0; } to { transform: translateY(0) scale(1); opacity: 1; } }

  .modal-head {
    display: flex; flex-direction: column; gap: 8px;
    padding: 14px 18px 12px;
    border-bottom: 1px solid var(--border);
  }
  .modal-head .ol-mark { font-size: 18px; }
  .modal-meta {
    display: flex; flex-wrap: wrap; gap: 6px 10px;
    font-size: 11px; color: var(--text-2);
    align-items: center;
  }
  .modal-meta code {
    background: var(--surface-2);
    padding: 1px 5px; border-radius: 3px;
    font-family: 'Fira Code', monospace;
  }
  .modal-meta .path-pill {
    font-family: 'Fira Code', monospace;
    background: color-mix(in srgb, var(--oc) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--oc) 30%, transparent);
    padding: 2px 8px; border-radius: 999px;
    color: color-mix(in srgb, var(--oc) 60%, white);
  }
  .modal-head-actions { display: flex; gap: 8px; align-items: center; flex-shrink: 0; }

  .modal-body { overflow: auto; min-height: 0; flex: 1; }
  .modal-body.md { padding: 0; }
  .modal-body .md-body { padding: 22px 28px 40px; line-height: 1.65; font-size: 13px; color: var(--text-1); }
  .modal-body .code {
    margin: 0; padding: 18px 22px;
    font-family: 'Fira Code', 'JetBrains Mono', monospace;
    font-size: 12.5px; line-height: 1.55;
    white-space: pre; tab-size: 2;
    overflow: auto;
    color: #d5daea;
    background: rgba(0, 0, 0, 0.22);
  }
  .modal-body .code code { background: transparent; padding: 0; font-size: inherit; display: block; min-width: max-content; }
  /* Syntax highlighting palette (shared with agents-flow preview) */
  :global(.modal-body .code .hl-kw)  { color:#c586c0; }
  :global(.modal-body .code .hl-str) { color:#ce9178; }
  :global(.modal-body .code .hl-num) { color:#b5cea8; }
  :global(.modal-body .code .hl-com) { color:#6a9955; font-style:italic; }
  :global(.modal-body .code .hl-fn)  { color:#dcdcaa; }
  :global(.modal-body .code .hl-typ) { color:#4ec9b0; }
  :global(.modal-body .code .hl-key) { color:#9cdcfe; }
  :global(.modal-body .code .hl-pun) { color:#9a9fb2; }

  :global(.modal-body .md-body h1),
  :global(.modal-body .md-body h2),
  :global(.modal-body .md-body h3),
  :global(.modal-body .md-body h4),
  :global(.modal-body .md-body h5),
  :global(.modal-body .md-body h6) {
    margin-top: 1.4em; margin-bottom: 0.5em; line-height: 1.3;
  }
  :global(.modal-body .md-body h1) { font-size: 22px; }
  :global(.modal-body .md-body h2) { font-size: 17px; border-bottom: 1px solid rgba(90, 110, 160, 0.15); padding-bottom: 4px; }
  :global(.modal-body .md-body h3) { font-size: 14px; }
  :global(.modal-body .md-body p) { margin: 10px 0; }
  :global(.modal-body .md-body ul), :global(.modal-body .md-body ol) { padding-left: 22px; margin: 8px 0; }
  :global(.modal-body .md-body li) { margin: 3px 0; }
  :global(.modal-body .md-body code) { background: rgba(90, 110, 160, 0.12); padding: 1px 5px; border-radius: 3px; font-size: 90%; font-family: 'Fira Code', monospace; }
  :global(.modal-body .md-body pre.md-code) {
    background: rgba(0, 0, 0, 0.32);
    border: 1px solid rgba(90, 110, 160, 0.2);
    padding: 12px 14px; border-radius: 6px;
    overflow-x: auto; margin: 12px 0;
    font-size: 12px; line-height: 1.55;
  }
  :global(.modal-body .md-body pre.md-code code) { background: transparent; padding: 0; font-size: inherit; white-space: pre; }
  :global(.modal-body .md-body blockquote) {
    border-left: 3px solid rgba(99, 102, 241, 0.5);
    margin: 12px 0; padding: 2px 14px;
    color: var(--muted, #a8b5d1);
    background: rgba(99, 102, 241, 0.05);
  }
  :global(.modal-body .md-body a) { color: #7c92ff; text-decoration: underline; }
  :global(.modal-body .md-body a:hover) { color: #a3b3ff; }
  :global(.modal-body .md-body del) { opacity: 0.6; }
  :global(.modal-body .md-body table.md-table) {
    border-collapse: collapse; margin: 12px 0; font-size: 12px; width: auto;
  }
  :global(.modal-body .md-body table.md-table th),
  :global(.modal-body .md-body table.md-table td) {
    border: 1px solid rgba(90, 110, 160, 0.2);
    padding: 6px 10px; text-align: left;
  }
  :global(.modal-body .md-body table.md-table th) { background: rgba(90, 110, 160, 0.1); font-weight: 600; }
  :global(.modal-body .md-body hr) { border: none; border-top: 1px solid rgba(90, 110, 160, 0.2); margin: 18px 0; }

  .ol-empty code { font-family: 'Fira Code', monospace; font-size: 11.5px; }
  @media (prefers-reduced-motion: reduce) { .modal, .modal-backdrop { animation: none; } }
  .panes { grid-template-columns:minmax(180px,23%) minmax(0,1fr); }
  @media (max-width:700px) {
    .panes { grid-template-columns:minmax(0,1fr); grid-template-rows:32% minmax(0,1fr); }
    .tree-head { max-height:45%; overflow:auto; }
  }
</style>
