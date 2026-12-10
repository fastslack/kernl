<!-- src/lib/components/panels/PanelBoard3D.svelte -->
<script lang="ts">
  /**
   * A board as a 3D floor plan of its flow. The stages are lit plinths on a shallow bow, left to right in their order,
   * with the ones where work waits on someone in a bay in front; every card is a chip on its stage's plinth, green
   * while its run is open, violet while checks run. Names and counts are real text laid over the scene.
   *
   * The arcs between plinths are the steps the cards really took (from their `path`, see $lib/panels/flowgraph.ts),
   * as thick as they are common and coloured by what they mean: forward, over some stages, back (rework), out to the
   * bay, back in. They are drawn still. What moves is only what happened: when a poll shows a card in another stage,
   * that card flies along the arc of that step and lands on its new plinth, its key over it, and the event joins the
   * list of movements. On opening, the last few recorded steps replay once as ghosts, marked as a replay. An idle
   * office draws a still picture; reduced motion moves nothing and only lists the events.
   *
   * Hover names a chip or an arc; a click on a chip draws its route and a card with its steps, which opens its detail.
   */
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import type { Pipeline, Lane } from '$lib/panels/pipeline.js';
  import { agentOf, checksOf } from '$lib/panels/pipeline.js';
  import { flowEdges, edgeKind, stepsOf, type FlowEdge, type EdgeKind, type Step } from '$lib/panels/flowgraph.js';

  export let pipe: Pipeline;
  export let en = false;
  export let toneOf: (l: Lane) => string;
  export let titleOf: (r: Record<string, unknown>) => { key: string; text: string; full: string };
  const dispatch = createEventDispatcher<{ open: string }>();

  type Row = Record<string, unknown>;
  type St = { lane: Lane; group: any; w: number; d: number; side: boolean; el: HTMLDivElement; html: string };
  type Tok = { mesh: any; halo: any; tag: any; tagText: string; target: any; live: boolean; chk: boolean; row: Row; stage: string; flying: boolean };
  type Flight = { obj: any; tok: Tok | null; path: any; start: number; dur: number; label: any; trail: any; pts: any[]; ghost: boolean; halo: any };
  type Ev = { id: number; key: string; from: string; to: string; kind: EdgeKind | 'new'; at: string; replay: boolean };

  const EDGE_TONE: Record<EdgeKind, string> = { next: '#FBBF24', skip: '#22D3EE', back: '#FB923C', stop: '#F43F5E', resume: '#34D399' };
  const LIVE = '#34D399', CHK = '#A78BFA', GOLD = '#FBBF24', BG = 0x07090c;
  /** Plinths: main and bay sizes, the distance between centres; chips: pitch, columns, how many per stage. */
  const W = 2.3, D = 1.9, BW = 2.0, STEP = 3.05, TS = 0.46, TCOLS = 4, MAX_TOKENS = 24;
  /** The camera looks down at this angle: high enough that the far stages do not crowd. */
  const ELEV = (50 * Math.PI) / 180;
  /** How many recorded steps replay when the view opens, and how far back they may be. */
  const REPLAY = 5, REPLAY_AGE = 12 * 3600_000;

  let host: HTMLDivElement;
  let tip: { x: number; y: number; key: string; text: string; who: string; stage: string } | null = null;
  let edgeTip: { x: number; y: number; e: FlowEdge } | null = null;
  let picked: { key: string; text: string; stage: string; who: string; steps: Step[] } | null = null;
  let pickedKey = '';
  let edges: FlowEdge[] = [];
  let feed: Ev[] = [];
  let evId = 0;
  let allFlow = false;
  let tick = 0;

  let T: any = null, CSS2DObject: any = null;
  let renderer: any, labels: any, composer: any, bloom: any, scene: any, camera: any, controls: any, raycaster: any;
  let tokenGeo: any, ghostGeo: any, glowTex: any;
  const stations = new Map<string, St>();
  const tokens = new Map<string, Tok>();
  const lastState = new Map<string, string>();
  let primed = false;
  let flights: Flight[] = [];
  let mainOrder: string[] = [];
  let busy = 0;
  let dirty = true;
  let raf = 0, visible = true, alive = true;
  let io: IntersectionObserver | null = null, ro: ResizeObserver | null = null, clock: ReturnType<typeof setInterval> | null = null;
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const materials = new Map<string, any>();
  const disposables: any[] = [];
  const pointer = { x: 0, y: 0 };

  const human = (c: string) => c.replace(/[_-]+/g, ' ');
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string);
  const V = (x: number, y: number, z: number) => new T.Vector3(x, y, z);

  function mat(color: string, emissive = 0.15, dim = 0) {
    const k = `${color}:${emissive}:${dim}`;
    if (!materials.has(k)) {
      const c = new T.Color(color);
      materials.set(k, new T.MeshStandardMaterial({ color: dim ? c.clone().lerp(new T.Color(0x0b0e13), dim) : c, emissive: c, emissiveIntensity: emissive, roughness: 0.35, metalness: 0.35 }));
    }
    return materials.get(k);
  }
  function radialTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,.85)'); g.addColorStop(0.3, 'rgba(255,255,255,.3)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
    return new T.CanvasTexture(c);
  }
  function html(el: HTMLElement) { return new CSS2DObject(el); }
  function div(cls: string, inner: string, color?: string) {
    const el = document.createElement('div');
    el.className = cls; el.innerHTML = inner;
    if (color) el.style.setProperty('--c', color);
    return el;
  }

  // ── the stages ──────────────────────────────────────────────────────
  let stationTrash: any[] = [];
  let stationSig = '';
  function own<X>(x: X): X { stationTrash.push(x); return x; }

  /** Where every plinth stands: the flow on a shallow bow away from the eye, the bay straight in front. */
  function layout(p: Pipeline) {
    const main = [...p.flow, ...p.done];
    const half = ((main.length - 1) / 2) * STEP || 1;
    const bow = half * 0.2;
    const out: Array<{ lane: Lane; x: number; z: number; rot: number; w: number; d: number; side: boolean }> = [];
    main.forEach((lane, i) => {
      const x = (i - (main.length - 1) / 2) * STEP;
      const z = -bow * (1 - (x / half) ** 2);
      out.push({ lane, x, z, rot: -Math.atan((bow * 2 * x) / half ** 2), w: W, d: D, side: false });
    });
    const bs = STEP * 0.82;
    p.stuck.forEach((lane, i) => out.push({ lane, x: (i - (p.stuck.length - 1) / 2) * bs, z: 3.4, rot: 0, w: BW, d: D * 0.9, side: true }));
    return out;
  }

  function labelHtml(l: Lane) {
    const name = esc(human(l.column));
    if (!l.total) return `<span>${name}</span>`;
    const live = l.live ? `<em>● ${l.live} ${en ? 'working' : 'trabajando'}</em>` : '';
    return `<b>${l.total}</b><span>${name}</span>${live}`;
  }

  function buildStations(p: Pipeline) {
    const at = layout(p);
    const sig = at.map((s) => `${s.lane.column}:${s.lane.total > 0}:${s.side}`).join('|');
    if (sig !== stationSig) {
      stationSig = sig;
      for (const s of stations.values()) { scene.remove(s.group); s.el.remove(); } // a label's element leaves with its own removal only
      stations.clear();
      for (const d of stationTrash) d?.dispose?.();
      stationTrash = [];
      for (const s of at) {
        const hue = toneOf(s.lane), has = s.lane.total > 0, c = new T.Color(hue);
        const g = new T.Group();
        g.position.set(s.x, 0, s.z); g.rotation.y = s.rot;
        const slabG = own(new T.BoxGeometry(s.w, 0.14, s.d));
        g.add(new T.Mesh(slabG, own(new T.MeshStandardMaterial({ color: 0x0b0e13, metalness: 0.6, roughness: 0.36 }))));
        const top = new T.Mesh(own(new T.PlaneGeometry(s.w - 0.14, s.d - 0.14)), own(new T.MeshStandardMaterial({
          color: c.clone().lerp(new T.Color(0x0b0e13), has ? 0.8 : 0.93), emissive: c, emissiveIntensity: has ? 0.05 : 0, metalness: 0.25, roughness: 0.22 })));
        top.rotation.x = -Math.PI / 2; top.position.y = 0.071;
        g.add(top);
        // The outline in the stage's colour; dashed where work waits on someone.
        const lm = s.side
          ? own(new T.LineDashedMaterial({ color: hue, dashSize: 0.16, gapSize: 0.1, transparent: true, opacity: has ? 1 : 0.35 }))
          : own(new T.LineBasicMaterial({ color: hue, transparent: true, opacity: has ? 1 : 0.3 }));
        const outline = new T.LineSegments(own(new T.EdgesGeometry(slabG)), lm);
        if (s.side) outline.computeLineDistances();
        g.add(outline);
        if (has) {
          const bar = new T.Mesh(own(new T.BoxGeometry(s.w * 0.86, 0.02, 0.035)), own(new T.MeshBasicMaterial({ color: hue })));
          bar.position.set(0, 0.08, s.d / 2 - 0.03);
          g.add(bar);
          const pool = new T.Mesh(own(new T.PlaneGeometry(s.w * 2, s.d * 2)), own(new T.MeshBasicMaterial({ map: glowTex, color: hue, transparent: true, opacity: 0.28, blending: T.AdditiveBlending, depthWrite: false })));
          pool.rotation.x = -Math.PI / 2; pool.position.y = -0.065;
          g.add(pool);
        }
        const el = div(`p3-st${has ? '' : ' empty'}${s.side ? ' stuck' : ''}`, '', hue);
        const lab = html(el);
        lab.position.set(0, 0.1, s.d / 2 + 0.5);
        g.add(lab);
        scene.add(g);
        g.updateMatrixWorld(true);
        stations.set(s.lane.column, { lane: s.lane, group: g, w: s.w, d: s.d, side: s.side, el, html: '' });
      }
      fit();
    }
    for (const s of at) {
      const st = stations.get(s.lane.column)!;
      st.lane = s.lane;
      const h = labelHtml(s.lane);
      if (h !== st.html) { st.html = h; st.el.innerHTML = h; }
    }
  }
  const topOf = (s: St) => s.group.localToWorld(V(0, 0.12, 0));

  // ── the cards ───────────────────────────────────────────────────────
  function placeTokens() {
    const seen = new Set<string>();
    busy = 0;
    for (const s of stations.values()) {
      const hue = toneOf(s.lane), stuck = s.lane.phase === 'stuck';
      s.lane.rows.slice(0, MAX_TOKENS).forEach((r, i) => {
        const key = String(r.key ?? `${s.lane.column}:${i}`);
        seen.add(key);
        const col = i % TCOLS, row = Math.floor(i / TCOLS) % 3, layer = Math.floor(i / (TCOLS * 3));
        const target = s.group.localToWorld(V((col - (TCOLS - 1) / 2) * TS, 0.14 + layer * 0.15, (row - 1) * TS - 0.08));
        const live = !!agentOf(r), chk = !live && !!checksOf(r);
        if (live) busy++;
        let t = tokens.get(key);
        if (!t) {
          const mesh = new T.Mesh(tokenGeo, mat(hue));
          mesh.position.copy(target);
          mesh.userData.key = key;
          scene.add(mesh);
          t = { mesh, halo: null, tag: null, tagText: '', target, live, chk, row: r, stage: s.lane.column, flying: false };
          tokens.set(key, t);
        }
        t.target = target; t.row = r; t.stage = s.lane.column; t.live = live; t.chk = chk;
        t.mesh.material = live ? mat(LIVE, 1.3) : chk ? mat(CHK, 0.7) : mat(hue, stuck ? 0.22 : 0.1, stuck ? 0.25 : 0.45);
        if (live || chk) {
          if (!t.halo) {
            t.halo = new T.Sprite(new T.SpriteMaterial({ map: glowTex, transparent: true, blending: T.AdditiveBlending, depthWrite: false }));
            t.halo.scale.set(0.95, 0.95, 1);
            scene.add(t.halo);
          }
          t.halo.material.color.set(live ? LIVE : CHK);
          t.halo.material.opacity = live ? 0.5 : 0.28;
          t.halo.visible = true;
        } else if (t.halo) t.halo.visible = false;
        // The agent's name over its card while a stage has one or two at work; more, and the stage says how many.
        const who = live && s.lane.live <= 2 ? agentOf(r) : '';
        if (who !== t.tagText) {
          if (t.tag) { t.mesh.remove(t.tag); t.tag = null; }
          t.tagText = who;
          if (who) { t.tag = html(div('p3-who', esc(who))); t.tag.position.set(0, 0.42, 0); t.mesh.add(t.tag); }
        }
      });
    }
    for (const [k, t] of tokens) if (!seen.has(k) && !t.flying) dropToken(k, t);
  }
  function dropToken(k: string, t: Tok) {
    if (t.tag) t.mesh.remove(t.tag);
    scene.remove(t.mesh);
    if (t.halo) { scene.remove(t.halo); t.halo.material.dispose(); }
    tokens.delete(k);
  }

  // ── the flow: still arcs ────────────────────────────────────────────
  let edgeSig = '';
  let edgeObjs: any[] = [];
  let edgeTrash: any[] = [];
  let tubes: any[] = [];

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

  /** The arc of a step between two stages, by what it means: forward low in front, back and over high behind, out to the bay and in from it. */
  function arcCurve(kind: EdgeKind, A: St, B: St): any {
    const a = topOf(A), b = topOf(B), dist = a.distanceTo(b);
    const off = (p: any, x: number, y: number, z: number) => p.clone().add(V(x, y, z));
    switch (kind) {
      case 'next': {
        const s = A.group.localToWorld(V(A.w / 2 - 0.12, 0.1, A.d / 2 - 0.12)), e = B.group.localToWorld(V(-B.w / 2 + 0.12, 0.1, B.d / 2 - 0.12));
        return new T.QuadraticBezierCurve3(s, s.clone().lerp(e, 0.5).add(V(0, 0.5, 0.4)), e);
      }
      case 'skip': { const h = 0.9 + dist * 0.1; return new T.CubicBezierCurve3(off(a, 0.3, 0, -0.55), off(a, 0.5, h, -1.1), off(b, -0.5, h, -1.1), off(b, -0.3, 0, -0.55)); }
      case 'back': { const h = 1.4 + dist * 0.17, z = -(1.0 + dist * 0.08); return new T.CubicBezierCurve3(off(a, -0.3, 0, -0.35), off(a, -0.35, h, z), off(b, 0.35, h, z), off(b, 0.3, 0, -0.35)); }
      case 'stop': return new T.CubicBezierCurve3(off(a, -0.35, 0, 0.55), off(a, -0.35, 1.1, 1.3), off(b, -0.35, 1.1, -1.3), off(b, -0.35, 0, -0.55));
      case 'resume': return new T.CubicBezierCurve3(off(a, 0.35, 0, -0.55), off(a, 0.35, 1.5, -1.3), off(b, 0.35, 1.5, 1.3), off(b, 0.35, 0, 0.55));
    }
  }

  function drawEdges() {
    for (const o of edgeObjs) scene.remove(o);
    for (const d of edgeTrash) d?.dispose?.();
    edgeObjs = []; edgeTrash = []; tubes = [];
    const shown = mainRoads(edges);
    const max = Math.max(1, ...shown.map((e) => e.n));
    // Numbers where they say something: the busiest rework, jumps and stops; the rest on hover.
    const labelled = new Set<FlowEdge>();
    for (const kind of ['back', 'skip', 'stop', 'resume'] as EdgeKind[]) shown.filter((e) => e.kind === kind).slice(0, kind === 'back' ? 3 : 2).forEach((e) => labelled.add(e));
    for (const e of shown) {
      const A = stations.get(e.from), B = stations.get(e.to);
      if (!A || !B || A === B) continue;
      const curve = arcCurve(e.kind, A, B);
      const w = Math.sqrt(e.n / max);
      const r = 0.014 + 0.035 * w;
      const tone = EDGE_TONE[e.kind];
      const g = new T.TubeGeometry(curve, 48, r, 6, false);
      const m = new T.MeshBasicMaterial({ color: tone, transparent: true, opacity: 0.28 + 0.45 * w, depthWrite: false });
      edgeTrash.push(g, m);
      const tube = new T.Mesh(g, m);
      tube.userData.edge = e; tube.userData.base = m.opacity;
      scene.add(tube); edgeObjs.push(tube); tubes.push(tube);
      const end = curve.getPoint(1), dir = curve.getTangent(0.97).normalize();
      const cg = new T.ConeGeometry(r * 2.4, r * 6.5, 12), cm = new T.MeshBasicMaterial({ color: tone, transparent: true, opacity: 0.9 });
      edgeTrash.push(cg, cm);
      const cone = new T.Mesh(cg, cm);
      cone.position.copy(end).addScaledVector(dir, -r * 2.5);
      cone.quaternion.setFromUnitVectors(V(0, 1, 0), dir);
      cone.userData.base = 0.9;
      scene.add(cone); edgeObjs.push(cone);
      if (labelled.has(e)) {
        const sym = { next: '', skip: '↷', back: '↩', stop: '⏸', resume: '▶' }[e.kind];
        const lab = html(div('p3-el', `${sym} ${e.n}`, tone));
        // Out to the bay and back in: the number sits near the main stage, clear of the bay's own labels.
        lab.position.copy(curve.getPoint(e.kind === 'stop' ? 0.3 : e.kind === 'resume' ? 0.7 : 0.5)).add(V(0, 0.18, 0));
        scene.add(lab); edgeObjs.push(lab);
      }
    }
  }

  // ── what really moved ───────────────────────────────────────────────
  function detectEvents() {
    const evs: Ev[] = [];
    const now = new Set<string>();
    let n = 0;
    for (const s of stations.values()) for (const r of s.lane.rows) {
      const key = String(r.key ?? '');
      if (!key || now.has(key)) continue; // a key in two columns at once is one card, where it was seen first
      now.add(key);
      n++;
      const prev = lastState.get(key);
      lastState.set(key, s.lane.column);
      if (!primed) continue;
      const at = new Date().toISOString();
      if (prev === undefined) evs.push({ id: ++evId, key, from: '', to: s.lane.column, kind: 'new', at, replay: false });
      else if (prev !== s.lane.column) evs.push({ id: ++evId, key, from: prev, to: s.lane.column, kind: edgeKind(prev, s.lane.column, mainOrder), at, replay: false });
    }
    if (!primed) { if (n) { primed = true; replayRecent(); } return; }
    // A first full load after an empty one is not a burst of new cards.
    const moved = evs.filter((e) => e.kind !== 'new');
    const fresh = evs.length - moved.length > 40 ? moved : evs;
    fresh.forEach((ev, i) => launch(ev, i * 280));
    if (fresh.length) feed = [...fresh.slice().reverse(), ...feed].slice(0, 5);
  }

  /** The last few recorded steps, once, as ghosts: the view opens on what was going on. */
  function replayRecent() {
    const steps: Ev[] = [];
    for (const s of stations.values()) for (const r of s.lane.rows) {
      const st = stepsOf(r);
      for (let i = 1; i < st.length; i++) {
        if (!st[i].at) continue;
        steps.push({ id: 0, key: String(r.key ?? ''), from: st[i - 1].s, to: st[i].s, kind: edgeKind(st[i - 1].s, st[i].s, mainOrder), at: st[i].at, replay: true });
      }
    }
    steps.sort((a, b) => (a.at < b.at ? 1 : -1));
    const newest = Date.parse(steps[0]?.at ?? '') || 0;
    const pick = steps.filter((e) => newest - Date.parse(e.at) < REPLAY_AGE && stations.has(e.from) && stations.has(e.to)).slice(0, REPLAY).reverse();
    pick.forEach((e, i) => { e.id = ++evId; launch(e, 700 + i * 1100); });
    feed = [...pick.slice().reverse(), ...feed].slice(0, 5);
  }

  function launch(ev: Ev, delay: number) {
    const B = stations.get(ev.to);
    if (!B) return;
    const tok = ev.replay ? null : tokens.get(ev.key) ?? null;
    if (reduced || !T) { if (tok) tok.mesh.position.copy(tok.target); dirty = true; return; }
    const A = ev.from ? stations.get(ev.from) : undefined;
    const end = tok ? tok.target.clone() : topOf(B);
    const start = tok ? tok.mesh.position.clone() : A ? topOf(A) : end.clone().add(V(0, 3, 0));
    const path = new T.CurvePath();
    if (A && A !== B && ev.kind !== 'new') {
      const arc = arcCurve(ev.kind as EdgeKind, A, B);
      if (start.distanceTo(arc.getPoint(0)) > 0.02) path.add(new T.LineCurve3(start, arc.getPoint(0)));
      path.add(arc);
      if (arc.getPoint(1).distanceTo(end) > 0.02) path.add(new T.LineCurve3(arc.getPoint(1), end));
    } else path.add(new T.LineCurve3(ev.kind === 'new' ? end.clone().add(V(0, 3, 0)) : start, end));
    const color = ev.kind === 'new' ? GOLD : EDGE_TONE[ev.kind];
    const obj = tok ? tok.mesh : new T.Mesh(ghostGeo, new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 }));
    if (!tok) { obj.visible = false; scene.add(obj); }
    if (tok) { tok.flying = true; if (tok.tag) tok.tag.visible = false; } // its key flies with it; the agent's name waits for the landing
    const halo = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color, transparent: true, blending: T.AdditiveBlending, depthWrite: false, opacity: ev.replay ? 0.5 : 0.9 }));
    halo.scale.set(1.1, 1.1, 1); halo.visible = false;
    scene.add(halo);
    const to = esc(human(ev.to).toUpperCase());
    const label = html(div(`p3-fl${ev.replay ? ' replay' : ''}`, `${ev.replay ? '<i>↺</i>' : ''}<b>${esc(ev.key)}</b> → ${to}`, color));
    label.visible = false;
    scene.add(label);
    const N = 28;
    const tg = new T.BufferGeometry();
    tg.setAttribute('position', new T.BufferAttribute(new Float32Array(N * 3), 3));
    const cols = new Float32Array(N * 3), c = new T.Color(color);
    for (let i = 0; i < N; i++) { const k = (1 - i / N) ** 1.6 * (ev.replay ? 0.5 : 1); cols.set([c.r * k, c.g * k, c.b * k], i * 3); }
    tg.setAttribute('color', new T.BufferAttribute(cols, 3));
    tg.setDrawRange(0, 0);
    const trail = new T.Line(tg, new T.LineBasicMaterial({ vertexColors: true, transparent: true, blending: T.AdditiveBlending, depthWrite: false }));
    scene.add(trail);
    const len = path.getLength();
    flights.push({ obj, tok, path, start: performance.now() + delay, dur: Math.min(3.4, Math.max(1.4, 1.0 + len * 0.14)) * 1000, label, trail, pts: [], ghost: !tok, halo });
    dirty = true;
  }
  const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

  function stepFlights(now: number) {
    flights = flights.filter((f) => {
      const u = (now - f.start) / f.dur;
      if (u < 0) return true;
      const p = f.path.getPointAt(ease(Math.min(1, u)));
      f.obj.visible = true; f.halo.visible = true; f.label.visible = true;
      f.obj.position.copy(p); f.halo.position.copy(p);
      f.label.position.copy(p).add(V(0, 0.42, 0));
      f.pts.unshift(p.clone());
      if (f.pts.length > 28) f.pts.pop();
      const arr = f.trail.geometry.attributes.position.array as Float32Array;
      f.pts.forEach((q, i) => arr.set([q.x, q.y, q.z], i * 3));
      f.trail.geometry.attributes.position.needsUpdate = true;
      f.trail.geometry.setDrawRange(0, f.pts.length);
      if (u < 1) return true;
      scene.remove(f.halo, f.label, f.trail);
      f.halo.material.dispose(); f.trail.geometry.dispose(); f.trail.material.dispose();
      if (f.ghost) { scene.remove(f.obj); f.obj.material.dispose(); }
      if (f.tok) { f.tok.flying = false; f.tok.mesh.position.copy(f.tok.target); if (f.tok.tag) f.tok.tag.visible = true; }
      return false;
    });
  }

  // ── one card's route ────────────────────────────────────────────────
  let routeObjs: any[] = [];
  function clearRoute() { for (const o of routeObjs) { scene?.remove(o); o.geometry?.dispose(); o.material?.dispose(); } routeObjs = []; dirty = true; }
  function drawRoute() {
    clearRoute();
    if (!picked) return;
    const pts = picked.steps.map((st) => stations.get(st.s)).filter((a): a is St => !!a);
    if (pts.length < 2) return;
    // A staircase: every step a little higher, so a route that goes back over itself reads as loops, not one line.
    const rise = Math.min(0.3, 3 / pts.length);
    const Vs = pts.map((a, i) => topOf(a).add(V(i % 2 ? 0.22 : -0.22, 0.35 + rise * i, i % 2 ? 0.3 : -0.3)));
    const curve = new T.CatmullRomCurve3(Vs, false, 'centripetal', 0.3);
    const tube = new T.Mesh(new T.TubeGeometry(curve, Vs.length * 24, 0.045, 6, false), new T.MeshBasicMaterial({ color: '#FDE68A' }));
    scene.add(tube); routeObjs.push(tube);
    Vs.forEach((v, i) => {
      const last = i === Vs.length - 1;
      const dot = new T.Mesh(new T.SphereGeometry(last ? 0.15 : 0.09, 14, 10), new T.MeshBasicMaterial({ color: last ? GOLD : '#FDE68A' }));
      dot.position.copy(v);
      scene.add(dot); routeObjs.push(dot);
    });
  }
  function pickToken(key: string) {
    const t = tokens.get(key);
    if (!t) { picked = null; clearRoute(); return; }
    const c = titleOf(t.row);
    picked = { key: c.key || key, text: c.text, stage: t.stage, who: agentOf(t.row) || checksOf(t.row), steps: stepsOf(t.row) };
    pickedKey = key;
    drawRoute();
  }
  const closeCard = () => { picked = null; clearRoute(); };

  // ── putting it together ─────────────────────────────────────────────
  function build(p0: Pipeline) {
    if (!T || !scene) return;
    const allRows = [...p0.flow, ...p0.stuck, ...p0.done].flatMap((l) => l.rows);
    mainOrder = [...p0.flow, ...p0.done].map((l) => l.column);
    const flow = flowEdges(allRows, mainOrder, p0.stuck.map((l) => l.column));
    edges = flow.edges;
    // A state the cards went through that the board has no column for (discarded…) gets a plinth in the bay.
    const p: Pipeline = flow.extra.length
      ? { ...p0, stuck: [...p0.stuck, ...flow.extra.map((c) => ({ column: c, rows: [], total: 0, phase: 'stuck' as const, live: 0 }))] }
      : p0;
    buildStations(p);
    placeTokens();
    const esig = `${stationSig}#${allFlow}#` + edges.map((e) => `${e.from}>${e.to}:${e.n}`).join(',');
    if (esig !== edgeSig) { edgeSig = esig; drawEdges(); }
    detectEvents();
    if (picked) drawRoute();
    dirty = true;
  }
  $: if (T && scene) build(pipe);

  let userMoved = false;
  function fit(reframe = false) {
    if (!camera || !host) return;
    const w = host.clientWidth || 800, h = host.clientHeight || 400;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer?.setSize(w, h, false);
    composer?.setSize(w, h);
    labels?.setSize(w, h);
    dirty = true;
    if (userMoved && !reframe) return;
    userMoved = false;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const s of stations.values()) { const p = s.group.position; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
    if (!Number.isFinite(x0)) { x0 = -5; x1 = 5; z0 = -1; z1 = 1; }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2 + 0.6;
    const width = x1 - x0 + W + 1.4, depth = z1 - z0 + D + 2.6;
    const vf = (camera.fov * Math.PI) / 180, hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
    const d = Math.max(6, (width / 2) / Math.tan(hf / 2), ((depth * Math.sin(ELEV)) / 2 + 1.8) / Math.tan(vf / 2)) * 1.04;
    camera.position.set(cx, d * Math.sin(ELEV), cz + d * Math.cos(ELEV));
    controls?.target.set(cx, 0, cz);
    camera.lookAt(cx, 0, cz);
    if (scene?.fog) { scene.fog.near = d * 1.3; scene.fog.far = d * 3.2; }
    if (controls) { controls.minDistance = d * 0.25; controls.maxDistance = d * 1.8; controls.update(); }
  }
  const reframe = () => fit(true);
  function zoomBy(f: number) {
    if (!camera || !controls) return;
    const off = camera.position.clone().sub(controls.target).multiplyScalar(f);
    const len = Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length()));
    camera.position.copy(controls.target.clone().add(off.setLength(len)));
    userMoved = true;
    controls.update();
    dirty = true;
  }

  function frame(now: number) {
    raf = 0;
    if (!alive) return;
    if (visible && !document.hidden) {
      if (controls?.update()) dirty = true;
      if (flights.length) { stepFlights(now); dirty = true; }
      for (const t of tokens.values()) {
        if (!t.flying && t.mesh.position.distanceToSquared(t.target) > 1e-5) { t.mesh.position.lerp(t.target, reduced ? 1 : 0.18); dirty = true; }
        if (t.halo) t.halo.position.copy(t.mesh.position);
      }
      // The one steady motion: a breath on the cards whose run is open, only while there is one.
      if (busy && !reduced) {
        const pulse = 0.36 + 0.14 * Math.sin(now / 520);
        for (const t of tokens.values()) if (t.live && t.halo) t.halo.material.opacity = pulse;
        dirty = true;
      }
      if (dirty) { composer.render(); labels.render(scene, camera); dirty = false; }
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
  let hoverTube: any = null;
  let downAt = { x: 0, y: 0 };
  function onMove(e: PointerEvent) {
    const t = pick(e);
    const ed = t ? null : pickEdge();
    host.style.cursor = t ? 'pointer' : ed ? 'help' : 'grab';
    const r = host.getBoundingClientRect();
    edgeTip = ed ? { x: e.clientX - r.left, y: e.clientY - r.top, e: ed } : null;
    const tube = ed ? tubes.find((x) => x.userData.edge === ed) : null;
    if (tube !== hoverTube) {
      if (hoverTube) hoverTube.material.opacity = hoverTube.userData.base;
      if (tube) tube.material.opacity = 1;
      hoverTube = tube; dirty = true;
    }
    if (!t) { tip = null; return; }
    const c = titleOf(t.row);
    tip = { x: e.clientX - r.left, y: e.clientY - r.top, key: c.key || String(t.row.key ?? ''), text: c.text, who: agentOf(t.row) || checksOf(t.row), stage: human(t.stage) };
  }
  function onUp(e: PointerEvent) {
    if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return; // a drag turned the view
    const t = pick(e);
    if (t) { pickToken(String(t.row.key ?? '')); tip = null; } else closeCard();
  }
  $: if (scene) { for (const o of edgeObjs) if (o.material && o.userData.base !== undefined) o.material.opacity = picked ? 0.08 : o.userData.base; dirty = true; }

  const when = (at: string) => {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(en ? 'en' : 'es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };
  function ago(at: string, _t: number) {
    const s = Math.max(0, (Date.now() - Date.parse(at)) / 1000);
    if (s < 10) return en ? 'now' : 'ahora';
    if (s < 60) return en ? `${Math.round(s)} s ago` : `hace ${Math.round(s)} s`;
    if (s < 3600) return en ? `${Math.round(s / 60)} min ago` : `hace ${Math.round(s / 60)} min`;
    return when(at);
  }
  const kindText = (k: EdgeKind | 'new') => ({
    next: en ? 'on to the next stage' : 'avanzó a la etapa siguiente',
    skip: en ? 'jumped over stages' : 'saltó etapas',
    back: en ? 'went back (rework)' : 'volvió atrás (rework)',
    stop: en ? 'stopped: waits on someone' : 'se detuvo: espera a alguien',
    resume: en ? 'back into the flow' : 'volvió al flujo',
    new: en ? 'new on the board' : 'nuevo en el tablero',
  })[k];
  const toneOfKind = (k: EdgeKind | 'new') => (k === 'new' ? GOLD : EDGE_TONE[k]);

  onMount(async () => {
    T = await import('three');
    const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');
    const { RoundedBoxGeometry } = await import('three/examples/jsm/geometries/RoundedBoxGeometry.js');
    const css2d = await import('three/examples/jsm/renderers/CSS2DRenderer.js');
    const { EffectComposer } = await import('three/examples/jsm/postprocessing/EffectComposer.js');
    const { RenderPass } = await import('three/examples/jsm/postprocessing/RenderPass.js');
    const { UnrealBloomPass } = await import('three/examples/jsm/postprocessing/UnrealBloomPass.js');
    const { OutputPass } = await import('three/examples/jsm/postprocessing/OutputPass.js');
    if (!alive) return;
    CSS2DObject = css2d.CSS2DObject;
    renderer = new T.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    host.appendChild(renderer.domElement);
    labels = new css2d.CSS2DRenderer();
    labels.domElement.className = 'p3-labels';
    host.appendChild(labels.domElement);
    scene = new T.Scene();
    scene.background = new T.Color(BG);
    scene.fog = new T.Fog(BG, 30, 80);
    camera = new T.PerspectiveCamera(30, 2, 0.1, 300);
    scene.add(new T.HemisphereLight(0xc7d6ff, 0x07090c, 0.9));
    scene.add(new T.AmbientLight(0xffffff, 0.18));
    const key = new T.DirectionalLight(0xffe6c0, 1.5);
    key.position.set(-8, 14, 10);
    scene.add(key);
    const rim = new T.DirectionalLight(0x6fa8ff, 0.9);
    rim.position.set(10, 6, -14);
    scene.add(rim);
    glowTex = radialTexture();
    const floorG = new T.PlaneGeometry(240, 240), floorM = new T.MeshStandardMaterial({ color: 0x080a0e, roughness: 0.92, metalness: 0.15 });
    const floor = new T.Mesh(floorG, floorM);
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.075;
    scene.add(floor);
    const grid = new T.GridHelper(240, 240, 0x3a2f12, 0x121821);
    grid.position.y = -0.07;
    grid.material.transparent = true; grid.material.opacity = 0.55;
    scene.add(grid);
    // A wide, faint gold light under the whole floor plan: where the work is.
    const haloM = new T.MeshBasicMaterial({ map: glowTex, color: GOLD, transparent: true, opacity: 0.07, blending: T.AdditiveBlending, depthWrite: false });
    const haloG = new T.PlaneGeometry(46, 22);
    const under = new T.Mesh(haloG, haloM);
    under.rotation.x = -Math.PI / 2; under.position.set(0, -0.068, 0.8);
    scene.add(under);
    tokenGeo = new RoundedBoxGeometry(0.34, 0.12, 0.34, 3, 0.05);
    ghostGeo = new T.SphereGeometry(0.11, 16, 12);
    const w = host.clientWidth || 800, h = host.clientHeight || 400;
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new T.Vector2(w, h), 0.7, 0.5, 0.62);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    raycaster = new T.Raycaster();
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = true; controls.screenSpacePanning = true; controls.enableZoom = true; controls.zoomSpeed = 0.8; controls.enableDamping = true;
    controls.addEventListener('start', () => (userMoved = true));
    controls.minPolarAngle = 0.25; controls.maxPolarAngle = 1.25; controls.minAzimuthAngle = -0.8; controls.maxAzimuthAngle = 0.8;
    disposables.push(floorG, floorM, grid.geometry, grid.material, haloG, haloM, tokenGeo, ghostGeo, glowTex);
    build(pipe);
    fit();
    io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; dirty = true; });
    io.observe(host);
    ro = new ResizeObserver(() => fit());
    ro.observe(host);
    clock = setInterval(() => (tick = Date.now()), 15_000);
    raf = requestAnimationFrame(frame);
  });

  onDestroy(() => {
    alive = false;
    cancelAnimationFrame(raf);
    io?.disconnect(); ro?.disconnect();
    if (clock) clearInterval(clock);
    controls?.dispose();
    for (const f of flights) { f.halo.material.dispose(); f.trail.geometry.dispose(); f.trail.material.dispose(); if (f.ghost) f.obj.material.dispose(); }
    for (const t of tokens.values()) t.halo?.material.dispose();
    for (const d of edgeTrash) d?.dispose?.();
    for (const d of stationTrash) d?.dispose?.();
    for (const d of disposables) d?.dispose?.();
    for (const m of materials.values()) m.dispose();
    if (scene) clearRoute();
    composer?.dispose?.();
    if (renderer) { renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove(); }
    labels?.domElement.remove();
  });
</script>

<div class="p3" bind:this={host} on:contextmenu|preventDefault on:pointermove={onMove} on:pointerleave={() => (tip = null)} on:pointerdown={(e) => (downAt = { x: e.clientX, y: e.clientY })} on:pointerup={onUp}>
  <div class="p3-legend" aria-hidden="true">
    <span><i style="--c:{LIVE}"></i>{en ? 'worked now' : 'trabajando ahora'}</span>
    <span><i style="--c:{CHK}"></i>{en ? 'checks' : 'chequeos'}</span>
    {#if edges.length}
      <span class="p3-sep"></span>
      <span><b style="--c:{EDGE_TONE.next}"></b>{en ? 'forward' : 'avanza'}</span>
      <span><b style="--c:{EDGE_TONE.back}"></b>{en ? 'back' : 'vuelve atrás'}</span>
      <span><b style="--c:{EDGE_TONE.skip}"></b>{en ? 'skips' : 'salta'}</span>
      <span><b style="--c:{EDGE_TONE.stop}"></b>{en ? 'stops' : 'se detiene'}</span>
      <span><b style="--c:{EDGE_TONE.resume}"></b>{en ? 'unblocked' : 'se destraba'}</span>
      <span class="p3-sep"></span>
      <span class="p3-note">{en ? 'arc: a step taken · ball: a move happening' : 'arco: paso registrado · bolita: movimiento real'}</span>
    {/if}
  </div>
  <div class="p3-ctl" on:pointerdown|stopPropagation on:pointerup|stopPropagation>
    <button on:click={() => zoomBy(0.8)} title={en ? 'Zoom in' : 'Acercar'} aria-label={en ? 'Zoom in' : 'Acercar'}>+</button>
    <button on:click={() => zoomBy(1.25)} title={en ? 'Zoom out' : 'Alejar'} aria-label={en ? 'Zoom out' : 'Alejar'}>−</button>
    <button on:click={reframe} title={en ? 'Frame it all again' : 'Volver a encuadrar'} aria-label={en ? 'Frame it all again' : 'Volver a encuadrar'}>⤢</button>
  </div>

  <div class="p3-feed" on:pointerdown|stopPropagation on:pointerup|stopPropagation>
    <div class="p3-feed-h"><span class:on={feed.some((e) => !e.replay && Date.now() - Date.parse(e.at) < 20_000)}></span>{en ? 'Movements' : 'Movimientos'}
      {#if feed.some((e) => e.replay)}<small>↺ {en ? 'replay of the last recorded' : 'repetición de lo último registrado'}</small>{/if}</div>
    {#if feed.length}
      <ol>
        {#each feed as ev (ev.id)}
          <li class:replay={ev.replay} style="--c:{toneOfKind(ev.kind)}" title={kindText(ev.kind)}>
            <b>{ev.key}</b>
            <span>{#if ev.from}{human(ev.from)} <i>→</i> {/if}{human(ev.to)}</span>
            <time>{ev.replay ? '↺ ' + when(ev.at) : ago(ev.at, tick)}</time>
          </li>
        {/each}
      </ol>
    {:else}
      <p>{en ? 'Nothing has moved yet.' : 'Nada se movió todavía.'}</p>
    {/if}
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
        <button class="p3-x" on:click={closeCard} aria-label={en ? 'Close' : 'Cerrar'}>×</button></div>
      <div class="p3-card-t">{picked.text}</div>
      {#if picked.who}<div class="p3-whoc">● {picked.who}</div>{/if}
      {#if picked.steps.length > 1}
        <ol class="p3-steps">
          {#each picked.steps as st, i (i)}
            <li class:now={i === picked.steps.length - 1}><span>{human(st.s)}</span>{#if st.at}<time>{when(st.at)}</time>{/if}</li>
          {/each}
        </ol>
      {:else}
        <div class="p3-keys">{en ? 'No route recorded yet.' : 'Todavía sin recorrido registrado.'}</div>
      {/if}
      <button class="p3-open" on:click={() => picked && dispatch('open', pickedKey)}>{en ? 'Open detail' : 'Abrir detalle'}</button>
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
  .p3 { position: relative; height: clamp(340px, 68vh, 940px); border-radius: 14px; overflow: hidden; cursor: grab; touch-action: none;
    background: #07090c; border: 1px solid color-mix(in srgb, #FBBF24 16%, var(--border));
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .02), 0 30px 60px -40px #000; }
  .p3 :global(canvas) { display: block; width: 100%; height: 100%; }
  .p3 :global(.p3-labels) { position: absolute; inset: 0; pointer-events: none; }
  .p3 :global(.p3-labels > div) { pointer-events: none; }

  /* Stage labels: the count is the headline, the name under it, who is at work in green. */
  .p3 :global(.p3-st) { display: flex; flex-direction: column; align-items: center; gap: 1px; text-align: center; transform: translateY(6px);
    font-family: 'Manrope', system-ui, sans-serif; text-shadow: 0 2px 10px #000, 0 0 2px #000; }
  .p3 :global(.p3-st b) { font: 800 22px/1 'Manrope', system-ui, sans-serif; color: #fff; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
  .p3 :global(.p3-st span) { font: 800 9.5px/1.3 'Manrope', system-ui, sans-serif; letter-spacing: .16em; text-transform: uppercase; color: var(--c); white-space: nowrap; }
  .p3 :global(.p3-st em) { font: 700 9.5px/1.3 'Manrope', system-ui, sans-serif; font-style: normal; color: #6EE7B7; white-space: nowrap; }
  .p3 :global(.p3-st.empty span) { color: color-mix(in srgb, var(--c) 45%, #5b6270); letter-spacing: .12em; font-size: 8.5px; }
  .p3 :global(.p3-st.stuck b) { color: color-mix(in srgb, var(--c) 30%, #fff); }
  .p3 :global(.p3-el) { padding: 1px 6px; border-radius: 999px; font: 800 10px/1.4 'Manrope', system-ui, sans-serif; color: var(--c);
    background: rgba(7, 9, 12, .82); border: 1px solid color-mix(in srgb, var(--c) 55%, transparent); white-space: nowrap; }
  .p3 :global(.p3-who) { padding: 1px 6px; border-radius: 6px; font: 700 9.5px/1.4 'Manrope', system-ui, sans-serif; color: #A7F3D0;
    background: rgba(6, 30, 22, .85); border: 1px solid rgba(52, 211, 153, .5); white-space: nowrap; }
  .p3 :global(.p3-fl) { padding: 2px 8px; border-radius: 7px; font: 700 10.5px/1.4 'Manrope', system-ui, sans-serif; color: #e5e7eb; white-space: nowrap;
    background: rgba(7, 9, 12, .9); border: 1px solid var(--c); box-shadow: 0 0 14px -2px var(--c); }
  .p3 :global(.p3-fl b) { font: 800 10.5px 'JetBrains Mono', ui-monospace, monospace; color: var(--c); }
  .p3 :global(.p3-fl i) { font-style: normal; color: #9ca3af; margin-right: 4px; }
  .p3 :global(.p3-fl.replay) { opacity: .7; border-style: dashed; box-shadow: none; }

  .p3-legend { position: absolute; left: 12px; top: 10px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; pointer-events: none; max-width: calc(100% - 70px);
    font: 700 10.5px 'Manrope', sans-serif; color: #9aa3b2; }
  .p3-legend span { display: inline-flex; align-items: center; gap: 5px; }
  .p3-legend i { width: 7px; height: 7px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); }
  .p3-legend b { width: 14px; height: 3px; border-radius: 2px; background: var(--c); box-shadow: 0 0 6px var(--c); }
  .p3-sep { width: 1px; height: 12px; background: rgba(255, 255, 255, .12); }
  .p3-note { color: #6b7280; font-weight: 600; }
  .p3-ctl { position: absolute; right: 12px; top: 10px; display: flex; flex-direction: column; gap: 4px; z-index: 2; }
  .p3-ctl button { width: 28px; height: 28px; border-radius: 8px; cursor: pointer; font: 800 15px/1 'Manrope', sans-serif; color: #FCD34D;
    background: rgba(10, 12, 16, .85); border: 1px solid rgba(251, 191, 36, .3); }
  .p3-ctl button:hover { background: rgba(251, 191, 36, .14); }
  .p3-ctl button:focus-visible, .p3-all:focus-visible { outline: 2px solid #FBBF24; outline-offset: 1px; }
  .p3-hint { position: absolute; left: 50%; transform: translateX(-50%); bottom: 10px; pointer-events: none; font: 600 10px 'Manrope', sans-serif; color: #4b5563; }

  /* What really moved, newest first. */
  .p3-feed { position: absolute; left: 12px; bottom: 10px; width: 330px; z-index: 2; padding: 8px 10px; border-radius: 10px; cursor: default;
    background: rgba(9, 11, 15, .82); border: 1px solid rgba(255, 255, 255, .07); backdrop-filter: blur(6px);
    font: 600 10.5px/1.35 'Manrope', sans-serif; color: #cbd5e1; }
  .p3-feed-h { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font: 800 9.5px 'Manrope', sans-serif; letter-spacing: .16em; text-transform: uppercase; color: #FCD34D; }
  .p3-feed-h span { width: 6px; height: 6px; border-radius: 50%; background: #4b5563; }
  .p3-feed-h small { margin-left: auto; font: 600 9px 'Manrope', sans-serif; letter-spacing: 0; text-transform: none; color: #6b7280; }
  .p3-feed-h span.on { background: #34D399; box-shadow: 0 0 8px #34D399; }
  .p3-feed ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
  .p3-feed li { display: grid; grid-template-columns: auto 1fr auto; column-gap: 6px; align-items: baseline; padding-left: 7px; border-left: 2px solid var(--c); }
  .p3-feed li b { font: 800 10.5px 'JetBrains Mono', ui-monospace, monospace; color: var(--c); }
  .p3-feed li span { text-transform: uppercase; font-size: 9.5px; letter-spacing: .05em; color: #d1d5db; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .p3-feed li span i { font-style: normal; color: var(--c); }
  .p3-feed li time { font: 600 9.5px 'JetBrains Mono', ui-monospace, monospace; color: #6b7280; }
  .p3-feed li.replay { border-left-style: dashed; opacity: .75; }
  .p3-feed p { margin: 0; color: #6b7280; }

  .p3-all { position: absolute; right: 12px; bottom: 10px; z-index: 2; height: 24px; padding: 0 10px; border-radius: 7px; cursor: pointer;
    font: 700 10.5px 'Manrope', sans-serif; color: #FCD34D; background: rgba(10, 12, 16, .85); border: 1px solid rgba(251, 191, 36, .3); }
  .p3-all.on { color: #1a1406; background: linear-gradient(180deg, #FCD34D, #F59E0B); }
  .p3-tip { position: absolute; transform: translate(12px, 12px); max-width: 280px; padding: 7px 9px; border-radius: 8px; pointer-events: none; z-index: 3;
    background: rgba(10, 12, 16, .95); border: 1px solid color-mix(in srgb, var(--c, #FBBF24) 45%, transparent); box-shadow: 0 10px 24px -10px #000;
    font: 600 11px/1.35 'Manrope', sans-serif; color: #e5e7eb; }
  .p3-tip b { font: 800 11px 'JetBrains Mono', ui-monospace, monospace; color: #FCD34D; }
  .p3-tip em { font-style: normal; font-size: 9.5px; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; }
  .p3-tip span { display: inline-block; margin-top: 3px; color: #6EE7B7; font-weight: 700; }
  .p3-edge { color: var(--c) !important; font-family: 'Manrope', sans-serif !important; text-transform: uppercase; letter-spacing: .04em; }
  .p3-keys { margin-top: 3px; font: 600 10px 'JetBrains Mono', ui-monospace, monospace; color: #6b7280; }
  .p3-card { position: absolute; left: 12px; top: 34px; width: 270px; max-height: calc(100% - 200px); overflow: auto; z-index: 3; padding: 10px 11px; border-radius: 10px;
    background: rgba(10, 12, 16, .95); border: 1px solid rgba(251, 191, 36, .45); box-shadow: 0 14px 30px -12px #000;
    font: 600 11px/1.35 'Manrope', sans-serif; color: #e5e7eb; cursor: default; }
  .p3-card-h { display: flex; align-items: baseline; gap: 6px; }
  .p3-card-h b { font: 800 12px 'JetBrains Mono', ui-monospace, monospace; color: #FCD34D; }
  .p3-card-h em { flex: 1; font-style: normal; font-size: 9.5px; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; }
  .p3-x { border: 0; background: transparent; color: #6b7280; cursor: pointer; font: 700 16px/1 'Manrope', sans-serif; }
  .p3-card-t { margin: 4px 0; }
  .p3-whoc { color: #6EE7B7; font-weight: 700; margin-bottom: 4px; }
  .p3-steps { list-style: none; margin: 6px 0; padding: 0 0 0 10px; border-left: 2px solid rgba(253, 230, 138, .5); display: flex; flex-direction: column; gap: 3px; }
  .p3-steps li { position: relative; display: flex; justify-content: space-between; gap: 8px; font-size: 10.5px; color: #9ca3af; text-transform: uppercase; letter-spacing: .03em; }
  .p3-steps li::before { content: ''; position: absolute; left: -14px; top: 4px; width: 6px; height: 6px; border-radius: 50%; background: #FDE68A; }
  .p3-steps li.now { color: #FCD34D; font-weight: 800; }
  .p3-steps li.now::before { background: #FBBF24; box-shadow: 0 0 6px #FBBF24; }
  .p3-steps time { text-transform: none; letter-spacing: 0; color: #6b7280; font: 600 10px 'JetBrains Mono', ui-monospace, monospace; }
  .p3-open { width: 100%; margin-top: 6px; height: 26px; border: 0; border-radius: 7px; cursor: pointer; font: 800 11px 'Manrope', sans-serif; color: #1a1406;
    background: linear-gradient(180deg, #FCD34D, #F59E0B); }
  .p3-open:focus-visible { outline: 2px solid #FBBF24; outline-offset: 2px; }
</style>
