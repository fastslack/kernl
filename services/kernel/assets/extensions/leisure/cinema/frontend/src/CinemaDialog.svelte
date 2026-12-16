<script lang="ts">
  export let variant: 'info' | 'directory';
  export let label: string;
  export let title: string;
  export let close: () => void;
</script>

<div class="modal-back" on:click|self={close} role="presentation">
  <div class:info-dialog={variant === 'info'} class:dir-dialog={variant === 'directory'}
       role="dialog" aria-modal="true" aria-label={label}>
    <header class="dir-dialog-head">
      <span>{title}</span>
      <button class="cinema-control ghost sm" on:click={close} aria-label="cerrar">×</button>
    </header>
    <slot />
  </div>
</div>

<style>
  /* ─── PLAYER MODAL ────────────────────────────────────── */
  /* ── Modal: control-room enclosure ──────────────────────────
     Sharp 90° corners, scanline overlay, corner brackets that
     hint at a CRT bezel without overwhelming the content.       */
  .modal-back {
    position: fixed;
    inset: 0;
    background:
      radial-gradient(ellipse at center, rgba(0, 4, 1, 0.5) 0%, rgba(0, 0, 0, 0.92) 100%);
    backdrop-filter: blur(6px);
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    animation: fade 0.18s ease-out;
  }
  @keyframes fade { from { opacity: 0; } to { opacity: 1; } }

  .dir-dialog-head {
    display: flex; align-items: center; justify-content: space-between;
    color: var(--amber, #ffb000);
    font-size: 12px;
    letter-spacing: 0.14em;
    padding-bottom: 10px;
    border-bottom: 1px dashed var(--line, #1d3a26);
  }
  .ghost.sm {
    padding: 4px 10px;
    font-size: 12px;
  }
  .info-dialog {
    width: min(760px, calc(100vw - 32px));
    max-height: min(86vh, 720px);
    display: flex;
    flex-direction: column;
    background: var(--bg-1, #0a1812);
    border: 1px solid var(--green-dim, #4d8a5a);
    border-radius: var(--radius-sm);
    padding: 14px 18px 12px;
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.8);
    text-align: left;
  }
  .dir-dialog {
    width: min(460px, calc(100vw - 32px));
    max-height: min(80vh, 620px);
    overflow-y: auto;
    background: var(--bg-1, #0a1812);
    border: 1px solid var(--amber, #ffb000);
    border-radius: var(--radius-sm);
    padding: 14px 16px 12px;
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.8);
    text-align: left;
  }
</style>
