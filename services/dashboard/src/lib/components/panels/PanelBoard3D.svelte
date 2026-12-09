<!-- src/lib/components/panels/PanelBoard3D.svelte -->
<script lang="ts">
  /**
   * A board as a 3D track: its stages are pads along a moving belt in their order, every card a token on its stage's
   * pad. A token whose run is open glows and carries its agent's name; one in checks glows violet; the stages where
   * work waits on someone sit on a siding in front, in their own colour. When a card changes stage its token slides
   * there. Hover names a token, a click opens it. Loaded only when chosen; it draws only while on screen.
   */
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import type { Pipeline, Lane } from '$lib/panels/pipeline.js';
  import { agentOf, checksOf } from '$lib/panels/pipeline.js';

  export let pipe: Pipeline;
  export let en = false;
  export let toneOf: (l: Lane) => string;
  export let titleOf: (r: Record<string, unknown>) => { key: string; text: string; full: string };
  const dispatch = createEventDispatcher<{ open: string }>();

  let host: HTMLDivElement;
  let tip: { x: number; y: number; key: string; text: string; who: string; stage: string } | null = null;
  let T: any = null;
  let renderer: any, scene: any, camera: any, controls: any, belt: any, raycaster: any, tokenGeo: any;
  const pointer = { x: 0, y: 0, inside: false };
  const tokens = new Map<string, { mesh: any; halo: any; label: any; labelText: string; lift: number; target: any; live: boolean; chk: boolean; stuck: boolean; row: Record<string, unknown>; stage: string }>();
  const stationObjs: any[] = [];
  const disposables: any[] = [];
  const materials = new Map<string, any>();
  let raf = 0, visible = true, alive = true, last = 0;
  let io: IntersectionObserver | null = null, ro: ResizeObserver | null = null;
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const PAD = 2.1, EMPTY = 0.7, GAP = 0.45, STEP = 0.58, COLS = 3;
  /** Tokens drawn per stage: three layers of nine. More would build a tower; the stage's label says how many. */
  const MAX_TOKENS = 30;
  /** A crowded stage gets a wider pad: five across instead of three, two layers at most. */
  const WIDE = 3.3;
  const crowded = (l: Lane) => Math.min(l.rows.length, MAX_TOKENS) > 9;
  const padW = (l: Lane) => (l.total ? (crowded(l) ? WIDE : PAD) : EMPTY);

  function mat(color: string, emissive = 0.18) {
    const k = `${color}:${emissive}`;
    if (!materials.has(k)) materials.set(k, new T.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: emissive, roughness: 0.45, metalness: 0.15 }));
    return materials.get(k);
  }
  function textSprite(text: string, color: string, size = 0.32, bold = 800) {
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d')!;
    const font = `${bold} 44px Manrope, system-ui, sans-serif`;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 36;
    c.width = w; c.height = 64;
    ctx.font = font;
    ctx.fillStyle = 'rgba(12,14,18,.78)';
    ctx.strokeStyle = color; ctx.lineWidth = 3;
    const r = 26;
    ctx.beginPath(); ctx.roundRect(2, 4, w - 4, 56, r); ctx.fill(); ctx.stroke();
    ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.fillText(text, 18, 33);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    const m = new T.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
    const s = new T.Sprite(m);
    s.renderOrder = 10;
    s.scale.set((size * w) / 64, size, 1);
    disposables.push(tex, m);
    return s;
  }
  function beltTexture() {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 32;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#121519'; ctx.fillRect(0, 0, 128, 32);
    ctx.strokeStyle = 'rgba(251,191,36,.35)'; ctx.lineWidth = 4;
    for (const x of [20, 84]) { ctx.beginPath(); ctx.moveTo(x, 6); ctx.lineTo(x + 14, 16); ctx.lineTo(x, 26); ctx.stroke(); }
    const tex = new T.CanvasTexture(c);
    tex.wrapS = T.RepeatWrapping; tex.colorSpace = T.SRGBColorSpace;
    disposables.push(tex);
    return tex;
  }

  /** Where every pad sits: the flow and what finished along the belt, what waits on someone on the siding in front. */
  function layout(p: Pipeline) {
    const main = [...p.flow, ...p.done];
    const widths = main.map(padW);
    const span = widths.reduce((a, b) => a + b, 0) + GAP * Math.max(0, main.length - 1);
    let x = -span / 2;
    const at: Array<{ lane: Lane; x: number; z: number; w: number; side: boolean }> = [];
    main.forEach((lane, i) => { at.push({ lane, x: x + widths[i] / 2, z: 0, w: widths[i], side: false }); x += widths[i] + GAP; });
    const sw = p.stuck.map(padW);
    const sspan = sw.reduce((a, b) => a + b, 0) + GAP * Math.max(0, p.stuck.length - 1);
    let sx = Math.max(-span / 2, span / 2 - sspan - 1.2); // the siding ends a little before the belt does: it is nearer the eye
    p.stuck.forEach((lane, i) => { at.push({ lane, x: sx + sw[i] / 2, z: 3.1, w: sw[i], side: true }); sx += sw[i] + GAP; });
    return { at, span };
  }

  /** Resources of the stages drawn now: freed when the stages change, not on every poll. */
  let stationTrash: any[] = [];
  let stationSig = '';
  function own<X>(x: X): X { stationTrash.push(x); return x; }
  function ownSprite(text: string, color: string, size?: number, bold?: number) {
    const s = textSprite(text, color, size, bold);
    disposables.splice(disposables.length - 2, 2);
    own(s.material.map); own(s.material);
    return s;
  }
  function freeSprite(s: any) { if (!s) return; scene.remove(s); s.material?.map?.dispose(); s.material?.dispose(); }

  function build(p: Pipeline) {
    if (!T || !scene) return;
    const { at, span } = layout(p);
    const sig = at.map((s) => `${s.lane.column}:${s.lane.total}:${s.lane.live > 2 ? s.lane.live : ''}:${s.x.toFixed(2)}:${s.z}`).join('|');
    if (sig !== stationSig) {
      stationSig = sig;
      for (const o of stationObjs) scene.remove(o);
      stationObjs.length = 0;
      for (const d of stationTrash) d?.dispose?.();
      stationTrash = [];
      // The belt under the main stages, its chevrons moving the way the work goes.
      const bt = own(beltTexture());
      disposables.splice(disposables.indexOf(bt), 1);
      bt.repeat.set(span / 1.2, 1);
      belt = new T.Mesh(own(new T.BoxGeometry(span + 0.8, 0.08, 2.6)), own(new T.MeshStandardMaterial({ map: bt, roughness: 0.8 })));
      belt.position.set(0, -0.07, 0);
      scene.add(belt); stationObjs.push(belt);
      for (const s of at) {
        const color = toneOf(s.lane);
        let m = mat(color, s.lane.total ? 0.22 : 0.06);
        if (!s.lane.total) { m = own(m.clone()); m.transparent = true; m.opacity = 0.45; }
        const pad = new T.Mesh(own(new T.BoxGeometry(s.w, 0.12, s.lane.total ? 2.2 : 1.2)), m);
        pad.position.set(s.x, 0, s.z + (s.lane.total ? 0 : 0.5));
        scene.add(pad); stationObjs.push(pad);
        const name = s.lane.column.replace(/[_-]+/g, ' ').toUpperCase();
        const lab = ownSprite(s.lane.total ? `${name}  ${s.lane.total}${s.lane.live > 2 ? `  ● ${s.lane.live}` : ''}` : name, color, s.lane.total ? 0.34 : 0.24);
        lab.position.set(s.x, s.lane.total ? 0.5 : 0.3, s.side ? s.z + (s.lane.total ? 1.5 : 1.3) : s.z - (s.lane.total ? 1.45 : 0.2));
        if (!s.lane.total) lab.material.opacity = 0.6;
        scene.add(lab); stationObjs.push(lab);
      }
      fit(span);
    }
    const seen = new Set<string>();
    for (const s of at) {
      const color = toneOf(s.lane);
      let liveIdx = 0;
      // Tokens: three across, rows to the front, then stacked.
      s.lane.rows.slice(0, MAX_TOKENS).forEach((r, i) => {
        const key = String(r.key ?? `${s.lane.column}:${i}`);
        seen.add(key);
        const cols = crowded(s.lane) ? 5 : COLS;
        const col = i % cols, row = Math.floor(i / cols) % 3, layer = Math.floor(i / (cols * 3));
        const target = new T.Vector3(s.x + (col - (cols - 1) / 2) * STEP, 0.2 + layer * 0.3, s.z + (row - 1) * STEP);
        const live = !!agentOf(r), chk = !live && !!checksOf(r), stuck = s.lane.phase === 'stuck';
        const c = live ? '#34D399' : chk ? '#A78BFA' : color;
        let t = tokens.get(key);
        if (!t) {
          const mesh = new T.Mesh(tokenGeo, mat(c));
          mesh.position.copy(target);
          mesh.userData.key = key;
          scene.add(mesh);
          t = { mesh, halo: null, label: null, labelText: '', lift: 0, target, live, chk, stuck, row: r, stage: s.lane.column };
          tokens.set(key, t);
        }
        t.lift = live ? 0.55 + 0.3 * liveIdx++ : 0;
        t.target = target; t.row = r; t.stage = s.lane.column; t.stuck = stuck; t.live = live; t.chk = chk;
        t.mesh.material = mat(c, live ? 0.9 : chk ? 0.6 : stuck ? 0.35 : 0.12);
        if (live || chk) {
          if (!t.halo) {
            t.halo = new T.Sprite(new T.SpriteMaterial({ map: glow, transparent: true, blending: T.AdditiveBlending, depthWrite: false }));
            t.halo.scale.set(1.1, 1.1, 1);
            scene.add(t.halo);
          }
          t.halo.material.color.set(c);
          t.halo.visible = true;
        } else if (t.halo) t.halo.visible = false;
        // Names over the tokens while they fit; a stage with more says how many on its own label.
        const who = live && s.lane.live <= 2 ? agentOf(r) : '';
        if (who !== t.labelText) {
          freeSprite(t.label); t.label = null; t.labelText = who;
          if (who) { t.label = textSprite(who, '#6EE7B7', 0.24, 700); disposables.splice(disposables.length - 2, 2); scene.add(t.label); }
        }
      });
    }
    for (const [k, t] of tokens) if (!seen.has(k)) { scene.remove(t.mesh); if (t.halo) { scene.remove(t.halo); t.halo.material.dispose(); } freeSprite(t.label); tokens.delete(k); }
  }

  let glow: any = null;
  function glowTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(0.35, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
    const tex = new T.CanvasTexture(c);
    disposables.push(tex);
    return tex;
  }

  let span0 = 10;
  /** The operator turned, zoomed or moved the view: new data keeps it where they left it until they frame it again. */
  let userMoved = false;
  function fit(span = span0, reframe = false) {
    span0 = span;
    if (!camera || !host) return;
    const w = host.clientWidth || 800, h = host.clientHeight || 400;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer?.setSize(w, h, false);
    if (userMoved && !reframe) return;
    userMoved = false;
    const hfov = 2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    const d = Math.max(7, ((span + 1.6) / 2 / Math.tan(hfov / 2)) * 1.1);
    camera.position.set(0, d * 0.55, d * 0.86);
    controls?.target.set(0, 0, 1.4);
    camera.lookAt(0, 0, 1.4);
    // Fog only past the far end of the scene, whatever its size: a long pipeline must not sink into it.
    const dist = Math.hypot(d * 0.55, d * 0.86);
    if (scene?.fog) { scene.fog.near = dist * 1.6; scene.fog.far = dist * 4; }
    if (controls) { controls.minDistance = dist * 0.25; controls.maxDistance = dist * 1.8; }
    camera.updateProjectionMatrix();
    controls?.update();
  }
  const reframe = () => fit(span0, true);
  function zoomBy(f: number) {
    if (!camera || !controls) return;
    const off = camera.position.clone().sub(controls.target).multiplyScalar(f);
    const len = Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length()));
    camera.position.copy(controls.target.clone().add(off.setLength(len)));
    userMoved = true;
    controls.update();
  }

  function frame(now: number) {
    raf = 0;
    if (!alive) return;
    if (visible && !document.hidden) {
      const dt = Math.min(0.1, (now - last) / 1000 || 0.016);
      last = now;
      const pulse = reduced ? 1 : 0.75 + 0.25 * Math.sin(now / 260);
      if (belt && !reduced) belt.material.map.offset.x -= dt * 0.35;
      for (const t of tokens.values()) {
        t.mesh.position.lerp(t.target, reduced ? 1 : Math.min(1, dt * 4));
        if (t.halo) { t.halo.position.copy(t.mesh.position); t.halo.material.opacity = t.live ? 0.55 * pulse : 0.35; }
        if (t.label) t.label.position.set(t.mesh.position.x, t.mesh.position.y + t.lift, t.mesh.position.z);
        if (t.live && !reduced) t.mesh.position.y = t.target.y + 0.06 * Math.sin(now / 300 + t.mesh.position.x);
      }
      controls?.update();
      renderer.render(scene, camera);
    }
    raf = requestAnimationFrame(frame);
  }

  function pick(e: PointerEvent) {
    if (!renderer) return null;
    const r = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects([...tokens.values()].map((t) => t.mesh), false)[0];
    return hit ? tokens.get(hit.object.userData.key) ?? null : null;
  }
  let downAt = { x: 0, y: 0 };
  function onMove(e: PointerEvent) {
    const t = pick(e);
    host.style.cursor = t ? 'pointer' : 'grab';
    if (!t) { tip = null; return; }
    const r = host.getBoundingClientRect();
    const c = titleOf(t.row);
    tip = { x: e.clientX - r.left, y: e.clientY - r.top, key: c.key || String(t.row.key ?? ''), text: c.text, who: agentOf(t.row) || checksOf(t.row), stage: t.stage.replace(/[_-]+/g, ' ') };
  }
  function onUp(e: PointerEvent) {
    if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return; // a drag turned the view
    const t = pick(e);
    if (t) dispatch('open', String(t.row.key ?? ''));
  }

  onMount(async () => {
    T = await import('three');
    const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');
    const { RoundedBoxGeometry } = await import('three/examples/jsm/geometries/RoundedBoxGeometry.js');
    if (!alive) return;
    renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = T.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    scene = new T.Scene();
    scene.fog = new T.Fog(0x0d0f12, 18, 46);
    camera = new T.PerspectiveCamera(32, 2, 0.1, 200);
    scene.add(new T.HemisphereLight(0xe8eeff, 0x2a2d33, 1.5));
    scene.add(new T.AmbientLight(0xffffff, 0.35));
    const key = new T.DirectionalLight(0xfff1d6, 1.9);
    key.position.set(-6, 12, 8);
    scene.add(key);
    const floorG = new T.PlaneGeometry(80, 40), floorM = new T.MeshStandardMaterial({ color: 0x0f1216, roughness: 1 });
    const floor = new T.Mesh(floorG, floorM);
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.11;
    scene.add(floor);
    const grid = new T.GridHelper(80, 80, 0x2a2410, 0x16181c);
    grid.position.y = -0.1;
    scene.add(grid);
    disposables.push(floorG, floorM, grid.geometry, grid.material);
    tokenGeo = new RoundedBoxGeometry(0.42, 0.22, 0.42, 3, 0.07);
    disposables.push(tokenGeo);
    glow = glowTexture();
    raycaster = new T.Raycaster();
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = true; controls.screenSpacePanning = true; controls.enableZoom = true; controls.zoomSpeed = 0.8; controls.enableDamping = true;
    controls.addEventListener('start', () => (userMoved = true));
    controls.minPolarAngle = 0.35; controls.maxPolarAngle = 1.2; controls.minAzimuthAngle = -0.7; controls.maxAzimuthAngle = 0.7;
    build(pipe);
    io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(host);
    ro = new ResizeObserver(() => fit());
    ro.observe(host);
    raf = requestAnimationFrame(frame);
  });
  $: if (T && scene) build(pipe);

  onDestroy(() => {
    alive = false;
    cancelAnimationFrame(raf);
    io?.disconnect(); ro?.disconnect();
    controls?.dispose();
    for (const d of disposables) d?.dispose?.();
    for (const d of stationTrash) d?.dispose?.();
    for (const t of tokens.values()) { t.halo?.material.dispose(); t.label?.material?.map?.dispose(); t.label?.material?.dispose(); }
    for (const m of materials.values()) m.dispose();
    if (renderer) { renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove(); }
  });
</script>

<div class="p3" bind:this={host} on:contextmenu|preventDefault on:pointermove={onMove} on:pointerleave={() => (tip = null)} on:pointerdown={(e) => (downAt = { x: e.clientX, y: e.clientY })} on:pointerup={onUp}>
  <div class="p3-legend" aria-hidden="true">
    <span><i class="live"></i>{en ? 'worked now' : 'trabajando ahora'}</span>
    <span><i class="chk"></i>{en ? 'checks' : 'chequeos'}</span>
    <span><i class="stuck"></i>{en ? 'waiting on someone (front)' : 'detenidos (adelante)'}</span>
    <span class="p3-dir">{en ? 'flow →' : 'avance →'}</span>
  </div>
  <div class="p3-ctl" on:pointerdown|stopPropagation on:pointerup|stopPropagation>
    <button on:click={() => zoomBy(0.8)} title={en ? 'Zoom in' : 'Acercar'} aria-label={en ? 'Zoom in' : 'Acercar'}>+</button>
    <button on:click={() => zoomBy(1.25)} title={en ? 'Zoom out' : 'Alejar'} aria-label={en ? 'Zoom out' : 'Alejar'}>−</button>
    <button on:click={reframe} title={en ? 'Frame it all again' : 'Volver a encuadrar'} aria-label={en ? 'Frame it all again' : 'Volver a encuadrar'}>⤢</button>
  </div>
  <div class="p3-hint" aria-hidden="true">{en ? 'wheel: zoom · drag: turn · right drag: move' : 'rueda: zoom · arrastrar: girar · botón derecho: mover'}</div>
  {#if tip}
    <div class="p3-tip" style="left:{tip.x}px; top:{tip.y}px">
      <b>{tip.key}</b> <em>{tip.stage}</em>
      <div>{tip.text}</div>
      {#if tip.who}<span>● {tip.who}</span>{/if}
    </div>
  {/if}
</div>

<style>
  .p3 { position: relative; height: clamp(300px, 64vh, 900px); border-radius: 12px; overflow: hidden; cursor: grab; touch-action: none;
    background: radial-gradient(120% 90% at 50% 0%, #1a1a12 0%, #0d0f12 60%); border: 1px solid var(--border); }
  .p3 :global(canvas) { display: block; width: 100%; height: 100%; }
  .p3-legend { position: absolute; left: 10px; top: 8px; display: flex; gap: 10px; flex-wrap: wrap; pointer-events: none; font: 700 10.5px 'Manrope', sans-serif; color: var(--text-2); }
  .p3-legend span { display: inline-flex; align-items: center; gap: 5px; }
  .p3-legend i { width: 8px; height: 8px; border-radius: 50%; }
  .p3-legend i.live { background: #34D399; box-shadow: 0 0 8px #34D399; }
  .p3-legend i.chk { background: #A78BFA; box-shadow: 0 0 8px #A78BFA; }
  .p3-legend i.stuck { background: #F43F5E; box-shadow: 0 0 8px #F43F5E; }
  .p3-dir { color: #FBBF24; }
  .p3-ctl { position: absolute; right: 10px; top: 8px; display: flex; flex-direction: column; gap: 4px; z-index: 2; }
  .p3-ctl button { width: 28px; height: 28px; border-radius: 8px; cursor: pointer; font: 800 15px/1 'Manrope', sans-serif; color: #FCD34D;
    background: rgba(14, 16, 20, .85); border: 1px solid color-mix(in srgb, #FBBF24 35%, var(--border)); }
  .p3-ctl button:hover { background: color-mix(in srgb, #FBBF24 16%, rgba(14, 16, 20, .9)); }
  .p3-ctl button:focus-visible { outline: 2px solid #FBBF24; outline-offset: 1px; }
  .p3-hint { position: absolute; left: 10px; bottom: 8px; pointer-events: none; font: 600 10px 'Manrope', sans-serif; color: var(--text-3); }
  .p3-tip { position: absolute; transform: translate(12px, 12px); max-width: 280px; padding: 7px 9px; border-radius: 8px; pointer-events: none; z-index: 2;
    background: rgba(14, 16, 20, .94); border: 1px solid color-mix(in srgb, #FBBF24 40%, var(--border)); box-shadow: 0 10px 24px -10px #000;
    font: 600 11px/1.35 'Manrope', sans-serif; color: var(--text-1); }
  .p3-tip b { font: 800 11px 'JetBrains Mono', ui-monospace, monospace; color: #FCD34D; }
  .p3-tip em { font-style: normal; font-size: 9.5px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-3); }
  .p3-tip span { display: inline-block; margin-top: 3px; color: #6EE7B7; font-weight: 700; }
</style>
