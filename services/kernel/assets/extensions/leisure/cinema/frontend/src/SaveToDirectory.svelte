<script lang="ts">
  import CinemaDialog from './CinemaDialog.svelte';

  /*
    "Save to a directory": pick one of your local directories for a film, or
    create one with the film already in it.

    Self-contained: the page only ever asks it to open (`openDirPicker()`),
    and it stays mounted so the directory list it fetched is reused by the
    next open, as before.
  */
  import type { JsonApi } from '$shared/api';
  import type { ArchiveItem } from './types.js';
  import { thumbUrl, onPosterError } from './media.js';

  /** Same-origin /api fetch with the host auth token attached. */
  export let apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  export let api: JsonApi;

  // ── "+ to directory" popover ───────────────────────────────────
  // Lightweight: click the 📁 icon on a card → small floating list of
  // your local directories. Click one → POST add-item. "+ new" goes
  // to /cinema/directories where the form lives.
  interface MyDirectorySummary { id: string; title: string; item_count: number; }
  let myDirs: MyDirectorySummary[] = [];
  // The film being filed, not just its id: the dialog shows what you are
  // filing. The old popover covered the card it opened on, so the one thing
  // you needed to see — which film this is — was the thing it hid.
  let dirPickerItem: ArchiveItem | null = null;
  let dirPopoverBusy = false;
  let dirPopoverNotice = '';
  // Inline creation. The empty state used to be a link to another page,
  // which meant discovering you had no directories cost you the film you
  // were trying to file. Now the first directory is made right here.
  let dirNewTitle = '';
  let dirCreating = false;

  async function ensureMyDirsLoaded() {
    if (myDirs.length > 0) return;
    try {
      const body = await api.getJson('/api/cinema/directories?origin=local&limit=200');
      myDirs = (body.directories ?? []).map((d: any) => ({
        id: d.id, title: d.title, item_count: d.item_count ?? d.items?.length ?? 0,
      }));
    } catch { /* */ }
  }
  export async function openDirPicker(item: ArchiveItem, ev: Event) {
    ev.stopPropagation();
    dirPopoverNotice = '';
    dirNewTitle = '';
    dirPickerItem = dirPickerItem?.identifier === item.identifier ? null : item;
    if (dirPickerItem) await ensureMyDirsLoaded();
  }

  /**
   * Create a directory and drop this film into it, in one go.
   *
   * The two steps are one intention — nobody opens this dialog wanting an
   * empty directory — so splitting them across two screens was the whole
   * problem with the old flow.
   */
  async function createDirAndAdd() {
    const title = dirNewTitle.trim();
    const item = dirPickerItem;
    if (!title || !item) return;
    dirCreating = true;
    dirPopoverNotice = '';
    try {
      const r = await apiFetch('/api/cinema/directories', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title,
          description: '',
          category: '',
          cover_identifier: item.identifier,
          visibility: 'private',
          collaborators: [],
        }),
      });
      const body = await r.json().catch(() => ({} as any));
      if (!r.ok) {
        dirPopoverNotice = `✗ ${body.error ?? 'no se pudo crear'}`;
        return;
      }
      const id = body.directory?.id ?? body.id;
      if (!id) {
        dirPopoverNotice = '✗ el servidor no devolvió un id';
        return;
      }
      // Refetched rather than pushed locally, so item_count and anything
      // else the server decided stay authoritative.
      myDirs = [];
      await ensureMyDirsLoaded();
      dirNewTitle = '';
      await addToDir(id, item.identifier);
    } catch (err: any) {
      dirPopoverNotice = `✗ ${err?.message ?? String(err)}`;
    } finally {
      dirCreating = false;
    }
  }
  async function addToDir(dirId: string, identifier: string) {
    dirPopoverBusy = true;
    dirPopoverNotice = '';
    try {
      const r = await apiFetch(`/api/cinema/directories/${encodeURIComponent(dirId)}/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({} as any));
        dirPopoverNotice = `✗ ${e.error ?? 'falló'}`;
        return;
      }
      dirPopoverNotice = '✓ agregada';
      // optimistic count bump
      myDirs = myDirs.map(d => d.id === dirId ? { ...d, item_count: d.item_count + 1 } : d);
      // Close after a beat, so the ✓ is seen. Guarded on the film still being
      // the one that was filed: without it, filing A and quickly opening B
      // would slam B's dialog shut.
      setTimeout(() => {
        if (dirPickerItem?.identifier === identifier) closeDirPopover();
      }, 700);
    } catch (err: any) {
      dirPopoverNotice = `✗ ${err?.message ?? err}`;
    } finally { dirPopoverBusy = false; }
  }
  function closeDirPopover() {
    dirPickerItem = null;
    dirPopoverNotice = '';
    dirNewTitle = '';
  }
</script>

<!-- ── SAVE TO A DIRECTORY ───────────────────────────────────
     A dialog at page level rather than a popover inside the card. The old
     one was absolutely positioned over the poster, so it covered the single
     thing you needed to see: which film you were filing. Here the film is
     the first thing in it. -->
{#if dirPickerItem}
  <CinemaDialog variant="directory" label="Guardar en un directorio" title="GUARDAR EN…" close={closeDirPopover}>
    <div class="dir-dialog-subject">
      <img src={thumbUrl(dirPickerItem.identifier)} alt="" on:error={onPosterError} />
      <div>
        <div class="dir-dialog-title">{dirPickerItem.title || dirPickerItem.identifier}</div>
        {#if dirPickerItem.date}<div class="dim mini">{dirPickerItem.date.slice(0, 4)}</div>{/if}
      </div>
    </div>

    {#if myDirs.length > 0}
      <ul class="dir-dialog-list">
        {#each myDirs as d (d.id)}
          <li>
            <button
              on:click={() => dirPickerItem && addToDir(d.id, dirPickerItem.identifier)}
              disabled={dirPopoverBusy}
            >
              <span class="dir-name">{d.title}</span>
              <span class="dim mini">{d.item_count} títulos</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}

    <!-- Always available, not just when the list is empty: the moment you
         most want a new directory is when none of the existing ones fit. -->
    <form class="dir-dialog-new" on:submit|preventDefault={createDirAndAdd}>
      <label class="dim mini" for="dir-new-title">
        {myDirs.length === 0
          ? 'Todavía no tenés directorios. Creá el primero y esta película entra sola:'
          : 'O creá uno nuevo con esta película adentro:'}
      </label>
      <div class="dir-dialog-new-row">
        <input
          id="dir-new-title"
          bind:value={dirNewTitle}
          placeholder="ej. Terror clase B"
          maxlength="80"
          disabled={dirCreating || dirPopoverBusy}
        />
        <button class="cinema-control primary" type="submit" disabled={!dirNewTitle.trim() || dirCreating || dirPopoverBusy}>
          {dirCreating ? '…' : 'crear y guardar'}
        </button>
      </div>
    </form>

    {#if dirPopoverNotice}
      <div class="dir-dialog-notice" class:ok={dirPopoverNotice.startsWith('✓')}>
        {dirPopoverNotice}
      </div>
    {/if}

    <a class="dim mini dir-dialog-manage" href="/cinema/directories">administrar directorios →</a>
  </CinemaDialog>
{/if}

<style>

  /* The film being filed, stated first. The old popover covered it. */
  .dir-dialog-subject {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 12px 0;
  }
  .dir-dialog-subject img {
    width: 48px; height: 68px;
    object-fit: cover;
    background: #0b1410;
    flex: 0 0 auto;
  }
  .dir-dialog-title {
    font-size: 13px;
    line-height: 1.3;
    color: var(--green, #33ff77);
  }

  .dir-dialog-list { list-style: none; padding: 0; margin: 0 0 12px; }
  .dir-dialog-list li button {
    width: 100%;
    display: flex; justify-content: space-between; align-items: center;
    gap: 10px;
    padding: 8px 10px;
    background: var(--bg-2, #0b1f12);
    border: 1px solid var(--line, #1d3a26);
    color: var(--text-1, #e5e5e5);
    cursor: pointer;
    font: inherit; font-size: 12px;
    border-radius: var(--radius-sm);
    margin-bottom: 4px;
  }
  .dir-dialog-list li button:hover:not(:disabled) {
    background: rgba(255, 176, 0, 0.12);
    border-color: var(--amber, #ffb000);
    color: var(--amber, #ffb000);
  }
  .dir-dialog-list li button:disabled { opacity: 0.5; cursor: wait; }
  .dir-name { text-align: left; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .dir-dialog-new { display: block; padding-top: 4px; }
  .dir-dialog-new label { display: block; margin-bottom: 6px; line-height: 1.4; }
  .dir-dialog-new-row { display: flex; gap: 6px; }
  .dir-dialog-new-row input {
    flex: 1 1 auto;
    min-width: 0;
    height: 32px;
    box-sizing: border-box;
    padding: 0 10px;
    background: var(--bg-2, #0b1f12);
    border: 1px solid var(--line, #1d3a26);
    color: var(--green, #33ff77);
    font: inherit; font-size: 13px;
    border-radius: var(--radius-sm);
    outline: none;
  }
  .dir-dialog-new-row input:focus {
    border-color: var(--amber, #ffb000);
    box-shadow: 0 0 6px rgba(255, 176, 0, 0.2);
  }
  .dir-dialog-new-row button { flex: 0 0 auto; height: 32px; white-space: nowrap; }

  .dir-dialog-notice {
    font-size: 12px;
    margin-top: 10px;
    color: #ff9a9a;
  }
  .dir-dialog-notice.ok { color: var(--green, #33ff77); }
  .dir-dialog-manage {
    display: block;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px dashed var(--line, #1d3a26);
  }

  .dim { color: var(--green-dim, #4d8a5a); }
  .mini { font-size: 11px; }
</style>
