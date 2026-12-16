<script lang="ts">
  import type { Translate } from '$shared/i18n';
  import { displayCatName, type FeedRow, type CategoryRow } from './sidebar.js';

  export let feeds: FeedRow[];
  /** The page's translator: the list has no dictionary of its own. */
  export let t: Translate;
  export let child = false;
  export let unreadByFeed: Record<string, number>;
  export let categoriesForMove: CategoryRow[];
  export let activeFeedId: string;
  export let moveMenuFeedId: string | null;
  export let dragFeedId: string | null;
  export let dropFeedId: string | null;
  export let dropFeedSide: 'before' | 'after' | null;
  export let actions: {
    onFeedDragStart(event: DragEvent, feed: FeedRow): void;
    onFeedDragOver(event: DragEvent, feed: FeedRow): void;
    onFeedDragLeave(): void;
    onFeedDrop(event: DragEvent, feed: FeedRow): void;
    onSidebarDragEnd(): void;
    selectFeed(id: string): void;
    toggleMoveMenu(id: string): void;
    moveFeedTo(id: string, categoryId: string): void;
  };
</script>

<ul class="rr-feeds" class:rr-feeds-child={child}>
  {#each feeds as feed (feed.id)}
    {@const unread = unreadByFeed[feed.id] ?? 0}
    {@const isMoveOpen = moveMenuFeedId === feed.id}
    <li class="rr-feed-row"
        class:drop-before={dropFeedId === feed.id && dropFeedSide === 'before'}
        class:drop-after={dropFeedId === feed.id && dropFeedSide === 'after'}>
      <button class="rr-feed" class:rr-feed-child={child} class:active={activeFeedId === feed.id}
              class:has-unread={unread > 0}
              class:dragging={dragFeedId === feed.id}
              draggable="true"
              on:dragstart={(e) => actions.onFeedDragStart(e, feed)}
              on:dragover={(e) => actions.onFeedDragOver(e, feed)}
              on:dragleave={actions.onFeedDragLeave}
              on:drop={(e) => actions.onFeedDrop(e, feed)}
              on:dragend={actions.onSidebarDragEnd}
              on:click|stopPropagation={() => actions.selectFeed(feed.id)}>
        <span class="rr-feed-tick"></span>
        <span class="rr-feed-name">{feed.name}</span>
        {#if unread > 0}<span class="rr-feed-num">{unread}</span>{/if}
        <span class="rr-move-trigger"
              class:on={isMoveOpen}
              title={t('feed.move.title')}
              role="button"
              tabindex="0"
              on:click|stopPropagation={() => actions.toggleMoveMenu(feed.id)}
              on:keydown|stopPropagation={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); actions.toggleMoveMenu(feed.id); } }}>⇲</span>
      </button>
      {#if isMoveOpen}
        <div class="rr-move-pop">
          <div class="rr-move-pop-head">{t('feed.move.head')}</div>
          {#each categoriesForMove as moveCat (moveCat.id)}
            {@const isChild = !!moveCat.parent_id}
            {@const parentCat = isChild ? categoriesForMove.find(c => c.id === moveCat.parent_id) : null}
            <button class="rr-move-opt"
                    class:child={isChild}
                    class:current={moveCat.id === feed.category_id}
                    on:click={() => actions.moveFeedTo(feed.id, moveCat.id)}>
              <span class="rr-move-opt-icon">{moveCat.icon || '•'}</span>
              <span class="rr-move-opt-name">
                {#if isChild && parentCat}<span class="rr-move-opt-parent">{parentCat.name} ›</span>{/if}{displayCatName(moveCat)}
              </span>
              {#if moveCat.id === feed.category_id}<span class="rr-move-opt-tick">✓</span>{/if}
            </button>
          {/each}
          <button class="rr-move-opt"
                  class:current={!feed.category_id}
                  on:click={() => actions.moveFeedTo(feed.id, '__uncat__')}>
            <span class="rr-move-opt-icon">○</span>
            <span class="rr-move-opt-name">{t('cat.uncategorized')}</span>
            {#if !feed.category_id}<span class="rr-move-opt-tick">✓</span>{/if}
          </button>
        </div>
      {/if}
    </li>
  {/each}
</ul>

<style>
  .rr-feeds-child {
    /* Slight extra indent so the feeds inside a sub-category line up after
       the guide-line. */
    margin-left: 0;
  }
  .rr-feed-child {
    padding-left: 28px;
  }
  /* ── Feeds ── */
  .rr-feeds {
    list-style: none;
    margin: 2px 0 4px;
    padding: 0;
  }
  /* `<li>` wrapper. Holds the feed button + the drop-indicator pseudo-elements
     + the move-to-folder popover. The popover is absolutely positioned, so
     `position: relative` belongs here. */
  .rr-feed-row {
    position: relative;
  }
  .rr-feed-row.drop-before::before,
  .rr-feed-row.drop-after::after {
    content: '';
    position: absolute;
    left: 28px; right: 6px;
    height: 2px;
    background: var(--gold);
    box-shadow: 0 0 4px rgba(212, 168, 75, 0.55);
    pointer-events: none;
    z-index: 2;
  }
  .rr-feed-row.drop-before::before { top: -1px; }
  .rr-feed-row.drop-after::after  { bottom: -1px; }
  .rr-feed {
    width: 100%;
    background: transparent;
    border: none;
    color: var(--text-2);
    display: flex; align-items: flex-start; gap: 8px;
    padding: 5px 10px 5px 32px;
    font-size: 12.5px;
    line-height: 1.4;
    cursor: pointer;
    text-align: left;
    transition: color .15s, background .15s, opacity .15s;
    border-radius: 4px;
    position: relative;
  }
  .rr-feed.dragging { opacity: 0.4; }
  .rr-feed:hover { color: var(--text-1); background: rgba(255,255,255,0.02); }
  .rr-feed.active {
    color: var(--text-1);
    background: var(--surface-2);
  }
  /* Inline "move-to" trigger — hidden until you hover the feed row. The icon
     is intentionally low-key so it never competes with the feed name. */
  .rr-move-trigger {
    flex-shrink: 0;
    width: 18px; height: 18px;
    display: grid; place-items: center;
    color: var(--text-3);
    font-size: 12px;
    border-radius: 3px;
    opacity: 0;
    transition: opacity .15s, color .15s, background .15s;
    cursor: pointer;
    user-select: none;
  }
  .rr-feed:hover .rr-move-trigger { opacity: 0.7; }
  .rr-move-trigger:hover, .rr-move-trigger.on {
    opacity: 1;
    color: var(--gold);
    background: rgba(212, 168, 75, 0.12);
  }
  /* Popover anchored to the feed row. We use `right` so it never escapes the
     sidebar viewport on narrow screens; `top: 100%` puts it just below. */
  .rr-move-pop {
    position: absolute;
    top: calc(100% + 2px);
    right: 6px;
    min-width: 180px;
    max-width: 240px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    padding: 4px;
    z-index: 30;
  }
  .rr-move-pop-head {
    font-family: var(--font-mono);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--text-3);
    padding: 6px 8px 4px;
  }
  .rr-move-opt {
    width: 100%;
    background: transparent;
    border: none;
    color: var(--text-2);
    display: flex; align-items: center; gap: 8px;
    padding: 6px 8px;
    border-radius: 4px;
    font-size: 12px;
    cursor: pointer;
    text-align: left;
    transition: color .12s, background .12s;
  }
  .rr-move-opt:hover { color: var(--text-1); background: var(--surface-3); }
  .rr-move-opt.current { color: var(--gold); }
  .rr-move-opt-icon {
    width: 16px; flex-shrink: 0;
    display: grid; place-items: center;
    font-size: 13px;
  }
  .rr-move-opt-name {
    flex: 1; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .rr-move-opt-tick {
    flex-shrink: 0;
    color: var(--gold);
    font-size: 11px;
  }
  /* Child entries in the move-to popover get a faint parent breadcrumb
     prefix and a mild indent, so picking "Entertainment › Books" feels
     unambiguous even when the popover is dense. */
  .rr-move-opt.child .rr-move-opt-name { color: var(--text-2); }
  .rr-move-opt-parent {
    color: var(--text-3);
    font-size: 11px;
    margin-right: 4px;
    font-weight: 500;
  }
  .rr-feed-tick {
    position: absolute;
    left: 18px; top: 11px;
    width: 6px; height: 1px;
    background: var(--text-3);
    flex-shrink: 0;
  }
  .rr-feed.has-unread .rr-feed-tick {
    background: var(--accent, var(--gold));
    height: 2px;
  }
  .rr-feed-name {
    flex: 1; min-width: 0;
    word-break: break-word;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .rr-feed-num {
    font-family: var(--font-mono);
    font-feature-settings: 'tnum';
    font-size: 10px;
    color: var(--text-3);
    flex-shrink: 0;
    margin-top: 1px;
  }
  .rr-feed.active .rr-feed-num { color: var(--gold); }
</style>
