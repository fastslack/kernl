<!-- src/lib/components/panels/PanelBoard3D.svelte -->
<script lang="ts">
  /**
   * A board as a 3D track: its stages are pads along a moving belt in their order, every card a token on its stage's
   * pad. A token whose run is open glows and carries its agent's name; one in checks glows violet; the stages where
   * work waits on someone sit on a siding in front, in their own colour. When a card changes stage its token slides
   * there. Hover names a token, a click opens it. Loaded only when chosen; it draws only while on screen.
   *
   * When the cards carry their `path` (the states they went through), the track also draws the flow they really took
   * (see $lib/panels/flowgraph.ts): every step between two states is a tube as thick as it is common, with sparks
   * running along it: gold on to the next stage, cyan over some, orange back to an earlier one, red out to the siding,
   * green back in. A click on a token draws its own route and a card with its steps; the card opens its detail.
   */
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import type { Pipeline, Lane } from '$lib/panels/pipeline.js';
  import { agentOf, checksOf } from '$lib/panels/pipeline.js';
  import { flowEdges, stepsOf, type FlowEdge, type EdgeKind, type Step } from '$lib/panels/flowgraph.js';

  export let pipe: Pipeline;
  export let en = false;
  export let toneOf: (l: Lane) => string;
  export let titleOf: (r: Record<string, unknown>) => { key: string; text: string; full: string };
  const dispatch = createEventDispatcher<{ open: string }>();

  let host: HTMLDivElement;
  let tip: { x: number; y: number; key: string; text: string; who: string; stage: string; route?: string } | null = null;
  let edgeTip: { x: number; y: number; e: FlowEdge } | null = null;
  /** The token whose route is drawn, and what its card says. */
  let picked: { key: string; text: string; stage: string; who: string; steps: Step[] } | null = null;
  let edges: FlowEdge[] = [];
  /** Every edge, or only the main roads: per kind the busiest few (forward always), so a long history stays readable. */
  let allFlow = false;
  function mainRoads(es: FlowEdge[]): FlowEdge[] {
    if (allFlow) return es;
    const out: FlowEdge[] = [];
    for (const kind of ['next', 'back', 'skip', 'stop', 'resume'] as EdgeKind[]) {
      const of = es.filter((e) => e.kind === kind);
      if (kind === 'next') { out.push(...of); continue; }
      const top = of[0]?.n ?? 0;
      out.push(...of.filter((e) => e.n >= Math.max(2, top * 0.3)).slice(0, kind === 'back' ? 5 : 3));
    }
    return out;
  }
  $: hiddenRoads = edges.length - mainRoads(edges).length;
  const EDGE_TONE: Record<EdgeKind, string> = { next: '#FBBF24', skip: '#22D3EE', back: '#FB923C', stop: '#F43F5E', resume: '#34D399' };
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

  function build(p0: Pipeline) {
    if (!T || !scene) return;
    // The flow first: a state the cards went through that the board has no column for (discarded, failed…) gets a
    // marker on the siding, so its edges have somewhere to land.
    const allRows = [...p0.flow, ...p0.stuck, ...p0.done].flatMap((l) => l.rows);
    const flow = flowEdges(allRows, [...p0.flow, ...p0.done].map((l) => l.column), p0.stuck.map((l) => l.column));
    edges = flow.edges;
    const p: Pipeline = flow.extra.length
      ? { ...p0, stuck: [...p0.stuck, ...flow.extra.map((c) => ({ column: c, rows: [], total: 0, phase: 'stuck' as const, live: 0 }))] }
      : p0;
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
    // Motion follows the work: sparks run only out of the stages where a run is open right now.
    busyStages = new Set(at.filter((s) => s.lane.rows.some((r) => !!agentOf(r))).map((s) => s.lane.column));
    busy = busyStages.size;
    const esig = `${stationSig}#${allFlow}#${[...busyStages].join(',')}#` + edges.map((e) => `${e.from}>${e.to}:${e.n}`).join(',');
    if (esig !== edgeSig) { edgeSig = esig; drawEdges(new Map(at.map((s) => [s.lane.column, s]))); }
    if (picked) drawRoute();
  }

  // ── the flow ─────────────────────────────────────────────────────────
  type At = { lane: Lane; x: number; z: number; w: number; side: boolean };
  let edgeSig = '';
  /** The stages with a run open now, and how many: an idle office draws a still track. */
  let busyStages = new Set<string>();
  let busy = 0;
  let edgeObjs: any[] = [];
  let edgeTrash: any[] = [];
  let sparks: any = null;
  let sparkPlan: Array<{ curve: any; len: number; phase: number }> = [];
  let tubes: any[] = [];
  let padAt = new Map<string, At>();
  const SIDE_EDGE = 3.1 - 1.1, MAIN_FRONT = 1.1;

  /** The curve an edge runs along, by what it means: forward in front, back and over on arcs above, out and in to the siding. */
  function curveFor(e: FlowEdge, A: At, B: At): any {
    const V = (x: number, y: number, z: number) => new T.Vector3(x, y, z);
    const dx = Math.abs(B.x - A.x);
    switch (e.kind) {
      case 'next':
        return new T.QuadraticBezierCurve3(V(A.x + A.w / 2 - 0.1, 0.12, MAIN_FRONT + 0.2), V((A.x + B.x) / 2, 0.45, MAIN_FRONT + 0.35), V(B.x - B.w / 2 + 0.1, 0.12, MAIN_FRONT + 0.2));
      case 'skip':
        return new T.CubicBezierCurve3(V(A.x + 0.3, 0.3, -0.75), V(A.x + 0.6, 1.1 + dx * 0.12, -1.0), V(B.x - 0.6, 1.1 + dx * 0.12, -1.0), V(B.x - 0.3, 0.3, -0.75));
      case 'back':
        return new T.CubicBezierCurve3(V(A.x - 0.3, 0.3, -0.35), V(A.x - 0.4, 1.7 + dx * 0.2, -1.4), V(B.x + 0.4, 1.7 + dx * 0.2, -1.4), V(B.x + 0.3, 0.3, -0.35));
      case 'stop': {
        const za = A.side ? A.z - 1.1 : MAIN_FRONT, zb = B.side ? SIDE_EDGE : MAIN_FRONT;
        return new T.CubicBezierCurve3(V(A.x - 0.25, 0.15, za), V(A.x - 0.25, 1.0, za + 0.6), V(B.x - 0.25, 1.0, zb - 0.6), V(B.x - 0.25, 0.15, zb));
      }
      case 'resume':
        return new T.CubicBezierCurve3(V(A.x + 0.25, 0.15, SIDE_EDGE), V(A.x + 0.25, 1.4, SIDE_EDGE - 0.6), V(B.x + 0.25, 1.4, MAIN_FRONT + 0.6), V(B.x + 0.25, 0.15, MAIN_FRONT));
    }
  }

  function drawEdges(pads: Map<string, At>) {
    padAt = pads;
    for (const o of edgeObjs) scene.remove(o);
    for (const d of edgeTrash) d?.dispose?.();
    edgeObjs = []; edgeTrash = []; tubes = []; sparkPlan = [];
    if (sparks) { scene.remove(sparks); sparks.geometry.dispose(); sparks.material.dispose(); sparks = null; }
    const shown = mainRoads(edges);
    const max = Math.max(1, ...shown.map((e) => e.n));
    const colors: string[] = [];
    // Numbers only where they say something: the busiest rework, jumps and stops; the rest on hover.
    const labelled = new Set<FlowEdge>();
    for (const kind of ['back', 'skip', 'stop', 'resume'] as EdgeKind[]) shown.filter((e) => e.kind === kind).slice(0, kind === 'back' ? 3 : 2).forEach((e) => labelled.add(e));
    for (const e of shown) {
      const A = pads.get(e.from), B = pads.get(e.to);
      if (!A || !B || A === B) continue;
      const curve = curveFor(e, A, B);
      const r = 0.025 + 0.06 * Math.sqrt(e.n / max);
      const tone = EDGE_TONE[e.kind];
      const g = new T.TubeGeometry(curve, 40, r, 6, false);
      const m = new T.MeshBasicMaterial({ color: tone, transparent: true, opacity: 0.5, depthWrite: false });
      edgeTrash.push(g, m);
      const tube = new T.Mesh(g, m);
      tube.userData.edge = e;
      scene.add(tube); edgeObjs.push(tube); tubes.push(tube);
      // The head: which way it goes.
      const end = curve.getPoint(1), dir = curve.getTangent(0.98).normalize();
      const cg = new T.ConeGeometry(r * 2.6, r * 6, 10), cm = new T.MeshBasicMaterial({ color: tone });
      edgeTrash.push(cg, cm);
      const cone = new T.Mesh(cg, cm);
      cone.position.copy(end).addScaledVector(dir, -r * 2);
      cone.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir);
      scene.add(cone); edgeObjs.push(cone);
      // How many, where it is not plain forward: the rework and the exits are what an operator looks for.
      if (labelled.has(e)) {
        const sym = { next: '', skip: '↷ ', back: '↩ ', stop: '⏸ ', resume: '▶ ' }[e.kind];
        const lab = textSprite(`${sym}${e.n}`, tone, 0.24, 800);
        disposables.splice(disposables.length - 2, 2);
        edgeTrash.push(lab.material.map, lab.material);
        lab.position.copy(curve.getPoint(0.5)).add(new T.Vector3(0, 0.22, 0));
        scene.add(lab); edgeObjs.push(lab);
      }
      // Sparks along it, more where more went by.
      const len = curve.getLength();
      if (!busyStages.has(e.from)) continue;
      const k = Math.max(1, Math.min(4, Math.round(Math.sqrt(e.n))));
      for (let i = 0; i < k; i++) { sparkPlan.push({ curve, len, phase: i / k }); colors.push(tone); }
    }
    if (sparkPlan.length) {
      const sg = new T.SphereGeometry(0.07, 8, 6), sm = new T.MeshBasicMaterial({ color: 0xffffff });
      sparks = new T.InstancedMesh(sg, sm, sparkPlan.length);
      const c = new T.Color();
      colors.forEach((col, i) => sparks.setColorAt(i, c.set(col).lerp(new T.Color(0xffffff), 0.35)));
      scene.add(sparks);
    }
  }

  // ── one token's route ────────────────────────────────────────────────
  let routeObjs: any[] = [];
  function clearRoute() { for (const o of routeObjs) { scene.remove(o); o.geometry?.dispose(); o.material?.dispose(); } routeObjs = []; }
  function drawRoute() {
    clearRoute();
    if (!picked) return;
    const pts = picked.steps.map((st) => padAt.get(st.s)).filter((a): a is At => !!a);
    if (pts.length < 2) return;
    // A staircase: every step a little higher, so a route that goes back over itself reads as loops, not one line.
    const rise = Math.min(0.32, 3.2 / pts.length);
    const V = pts.map((a, i) => new T.Vector3(a.x + (i % 2 ? 0.2 : -0.2), 0.45 + rise * i, a.side ? a.z : (i % 2 ? 0.35 : -0.35)));
    const curve = new T.CatmullRomCurve3(V, false, 'centripetal', 0.3);
    const tube = new T.Mesh(new T.TubeGeometry(curve, V.length * 24, 0.05, 6, false), new T.MeshBasicMaterial({ color: '#FDE68A' }));
    tube.renderOrder = 5;
    scene.add(tube); routeObjs.push(tube);
    V.forEach((v, i) => {
      const dot = new T.Mesh(new T.SphereGeometry(i === V.length - 1 ? 0.16 : 0.1, 12, 8), new T.MeshBasicMaterial({ color: i === V.length - 1 ? '#FBBF24' : '#FDE68A' }));
      dot.position.copy(v);
      scene.add(dot); routeObjs.push(dot);
    });
  }
  function pickToken(key: string) {
    const t = tokens.get(key);
    if (!t) { picked = null; clearRoute(); return; }
    const c = titleOf(t.row);
    picked = { key: c.key || key, text: c.text, stage: t.stage, who: agentOf(t.row) || checksOf(t.row), steps: stepsOf(t.row) };
    tipKey = key;
    drawRoute();
  }
  let tipKey = '';
  const when = (at: string) => {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(en ? 'en' : 'es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };
  const kindText = (k: EdgeKind) => ({
    next: en ? 'on to the next stage' : 'avanzó a la etapa siguiente',
    skip: en ? 'jumped over stages' : 'saltó etapas',
    back: en ? 'went back (rework)' : 'volvió atrás (rework)',
    stop: en ? 'stopped: waits on someone' : 'se detuvo: espera a alguien',
    resume: en ? 'back into the flow' : 'volvió al flujo',
  })[k];
  const human = (c: string) => c.replace(/[_-]+/g, ' ');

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
      const pulse = reduced ? 1 : 0.8 + 0.2 * Math.sin(now / 420);
      if (belt && !reduced && busy) belt.material.map.offset.x -= dt * 0.12 * Math.min(3, busy);
      if (sparks) {
        const m = new T.Matrix4();
        sparkPlan.forEach((sp, i) => {
          const u = (sp.phase + (now / 1000) * (1.0 / sp.len)) % 1;
          m.makeTranslation(sp.curve.getPointAt(u));
          sparks.setMatrixAt(i, m);
        });
        sparks.instanceMatrix.needsUpdate = true;
        sparks.visible = !picked && !reduced;
      }
      for (const o of edgeObjs) if (o.material) o.material.opacity = picked ? 0.12 : o.isSprite ? 1 : o.geometry?.type === 'ConeGeometry' ? 1 : 0.5;
      for (const t of tokens.values()) {
        t.mesh.position.lerp(t.target, reduced ? 1 : Math.min(1, dt * 4));
        if (t.halo) { t.halo.position.copy(t.mesh.position); t.halo.material.opacity = t.live ? 0.55 * pulse : 0.3; }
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
  function pickEdge(): FlowEdge | null {
    if (!tubes.length || picked) return null;
    const hit = raycaster.intersectObjects(tubes, false)[0];
    return hit ? (hit.object.userData.edge as FlowEdge) : null;
  }
  let downAt = { x: 0, y: 0 };
  function onMove(e: PointerEvent) {
    const t = pick(e);
    const ed = t ? null : pickEdge();
    host.style.cursor = t ? 'pointer' : ed ? 'help' : 'grab';
    const r = host.getBoundingClientRect();
    edgeTip = ed ? { x: e.clientX - r.left, y: e.clientY - r.top, e: ed } : null;
    if (!t) { tip = null; return; }
    const c = titleOf(t.row);
    tip = { x: e.clientX - r.left, y: e.clientY - r.top, key: c.key || String(t.row.key ?? ''), text: c.text, who: agentOf(t.row) || checksOf(t.row), stage: t.stage.replace(/[_-]+/g, ' ') };
  }
  function onUp(e: PointerEvent) {
    if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return; // a drag turned the view
    const t = pick(e);
    if (t) { pickToken(String(t.row.key ?? '')); tip = null; }
    else { picked = null; clearRoute(); }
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
    for (const d of edgeTrash) d?.dispose?.();
    if (sparks) { sparks.geometry.dispose(); sparks.material.dispose(); }
    if (scene) clearRoute();
    for (const m of materials.values()) m.dispose();
    if (renderer) { renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove(); }
  });
</script>

<div class="p3" bind:this={host} on:contextmenu|preventDefault on:pointermove={onMove} on:pointerleave={() => (tip = null)} on:pointerdown={(e) => (downAt = { x: e.clientX, y: e.clientY })} on:pointerup={onUp}>
  <div class="p3-legend" aria-hidden="true">
    <span><i class="live"></i>{en ? 'worked now' : 'trabajando ahora'}</span>
    <span><i class="chk"></i>{en ? 'checks' : 'chequeos'}</span>
    {#if edges.length}
      <span class="p3-sep"></span>
      <span><b style="--c:{EDGE_TONE.next}"></b>{en ? 'forward' : 'avanza'}</span>
      <span><b style="--c:{EDGE_TONE.back}"></b>{en ? 'back (rework)' : 'vuelve atrás'}</span>
      <span><b style="--c:{EDGE_TONE.skip}"></b>{en ? 'skips' : 'salta'}</span>
      <span><b style="--c:{EDGE_TONE.stop}"></b>{en ? 'stops' : 'se detiene'}</span>
      <span><b style="--c:{EDGE_TONE.resume}"></b>{en ? 'unblocked' : 'se destraba'}</span>
    {:else}
      <span><i class="stuck"></i>{en ? 'waiting on someone (front)' : 'detenidos (adelante)'}</span>
      <span class="p3-dir">{en ? 'flow →' : 'avance →'}</span>
    {/if}
  </div>
  <div class="p3-ctl" on:pointerdown|stopPropagation on:pointerup|stopPropagation>
    <button on:click={() => zoomBy(0.8)} title={en ? 'Zoom in' : 'Acercar'} aria-label={en ? 'Zoom in' : 'Acercar'}>+</button>
    <button on:click={() => zoomBy(1.25)} title={en ? 'Zoom out' : 'Alejar'} aria-label={en ? 'Zoom out' : 'Alejar'}>−</button>
    <button on:click={reframe} title={en ? 'Frame it all again' : 'Volver a encuadrar'} aria-label={en ? 'Frame it all again' : 'Volver a encuadrar'}>⤢</button>
  </div>
  {#if edges.length}
    <button class="p3-all" class:on={allFlow} on:pointerdown|stopPropagation on:pointerup|stopPropagation
            on:click={() => { allFlow = !allFlow; edgeSig = ''; build(pipe); }}>
      {allFlow ? (en ? 'Main roads only' : 'Solo lo principal') : (en ? `All the flow (+${hiddenRoads})` : `Todo el flujo (+${hiddenRoads})`)}
    </button>
  {/if}
  <div class="p3-hint" aria-hidden="true">{en ? 'wheel: zoom · drag: turn · right drag: move' : 'rueda: zoom · arrastrar: girar · botón derecho: mover'}</div>
  {#if edgeTip}
    {@const e = edgeTip.e}
    <div class="p3-tip" style="left:{edgeTip.x}px; top:{edgeTip.y}px; --c:{EDGE_TONE[e.kind]}">
      <b class="p3-edge">{human(e.from)} → {human(e.to)}</b>
      <div><strong>{e.n}</strong> {e.n === 1 ? (en ? 'time' : 'vez') : (en ? 'times' : 'veces')} · {kindText(e.kind)}</div>
      {#if e.keys.length}<div class="p3-keys">{e.keys.join(' · ')}{e.n > e.keys.length ? ' …' : ''}</div>{/if}
      {#if e.last}<div class="p3-keys">{en ? 'last' : 'última'}: {when(e.last)}</div>{/if}
    </div>
  {/if}
  {#if picked}
    <div class="p3-card" on:pointerdown|stopPropagation on:pointerup|stopPropagation>
      <div class="p3-card-h"><b>{picked.key}</b><em>{human(picked.stage)}</em>
        <button class="p3-x" on:click={() => { picked = null; clearRoute(); }} aria-label={en ? 'Close' : 'Cerrar'}>×</button></div>
      <div class="p3-card-t">{picked.text}</div>
      {#if picked.who}<div class="p3-who">● {picked.who}</div>{/if}
      {#if picked.steps.length > 1}
        <ol class="p3-steps">
          {#each picked.steps as st, i (i)}
            <li class:now={i === picked.steps.length - 1}><span>{human(st.s)}</span>{#if st.at}<time>{when(st.at)}</time>{/if}</li>
          {/each}
        </ol>
      {:else}
        <div class="p3-keys">{en ? 'No route recorded yet.' : 'Todavía sin recorrido registrado.'}</div>
      {/if}
      <button class="p3-open" on:click={() => picked && dispatch('open', tipKey)}>{en ? 'Open detail' : 'Abrir detalle'}</button>
    </div>
  {/if}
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
  .p3-legend b { width: 14px; height: 4px; border-radius: 2px; background: var(--c); box-shadow: 0 0 6px var(--c); }
  .p3-sep { width: 1px; height: 12px; background: var(--border); }
  .p3-edge { color: var(--c) !important; font-family: 'Manrope', sans-serif !important; text-transform: uppercase; letter-spacing: .04em; }
  .p3-all { position: absolute; right: 10px; bottom: 8px; z-index: 2; height: 24px; padding: 0 10px; border-radius: 7px; cursor: pointer;
    font: 700 10.5px 'Manrope', sans-serif; color: #FCD34D; background: rgba(14, 16, 20, .85); border: 1px solid color-mix(in srgb, #FBBF24 35%, var(--border)); }
  .p3-all.on { color: #1a1406; background: linear-gradient(180deg, #FCD34D, #F59E0B); }
  .p3-keys { margin-top: 3px; font: 600 10px 'JetBrains Mono', ui-monospace, monospace; color: var(--text-3); }
  .p3-card { position: absolute; left: 10px; top: 34px; width: 270px; max-height: calc(100% - 16px); overflow: auto; z-index: 3; padding: 10px 11px; border-radius: 10px;
    background: rgba(14, 16, 20, .95); border: 1px solid color-mix(in srgb, #FBBF24 45%, var(--border)); box-shadow: 0 14px 30px -12px #000;
    font: 600 11px/1.35 'Manrope', sans-serif; color: var(--text-1); cursor: default; }
  .p3-card-h { display: flex; align-items: baseline; gap: 6px; }
  .p3-card-h b { font: 800 12px 'JetBrains Mono', ui-monospace, monospace; color: #FCD34D; }
  .p3-card-h em { flex: 1; font-style: normal; font-size: 9.5px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-3); }
  .p3-x { border: 0; background: transparent; color: var(--text-3); cursor: pointer; font: 700 16px/1 'Manrope', sans-serif; }
  .p3-card-t { margin: 4px 0; }
  .p3-who { color: #6EE7B7; font-weight: 700; margin-bottom: 4px; }
  .p3-steps { list-style: none; margin: 6px 0; padding: 0 0 0 10px; border-left: 2px solid color-mix(in srgb, #FDE68A 50%, transparent); display: flex; flex-direction: column; gap: 3px; }
  .p3-steps li { position: relative; display: flex; justify-content: space-between; gap: 8px; font-size: 10.5px; color: var(--text-2); text-transform: uppercase; letter-spacing: .03em; }
  .p3-steps li::before { content: ''; position: absolute; left: -14px; top: 4px; width: 6px; height: 6px; border-radius: 50%; background: #FDE68A; }
  .p3-steps li.now { color: #FCD34D; font-weight: 800; }
  .p3-steps li.now::before { background: #FBBF24; box-shadow: 0 0 6px #FBBF24; }
  .p3-steps time { text-transform: none; letter-spacing: 0; color: var(--text-3); font: 600 10px 'JetBrains Mono', ui-monospace, monospace; }
  .p3-open { width: 100%; margin-top: 6px; height: 26px; border: 0; border-radius: 7px; cursor: pointer; font: 800 11px 'Manrope', sans-serif; color: #1a1406;
    background: linear-gradient(180deg, #FCD34D, #F59E0B); }
  .p3-open:focus-visible { outline: 2px solid #FBBF24; outline-offset: 2px; }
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
