<!-- src/lib/components/panels/PanelBoard3D.svelte -->
<script lang="ts">
  /**
   * A board as a 3D floor plan of its flow. The stages are lit plinths along one road that folds into as many rows as
   * fit the panel best (a long flow in one line was a strip nobody could read), with the ones where work waits on
   * someone in a bay in front; every card is a chip on its stage's plinth, green while its run is open, violet while
   * checks run. Names and counts are real text laid over the scene, and the less important one of two that collide hides.
   *
   * The arcs between plinths are the steps the cards really took (from their `path`, see $lib/panels/flowgraph.ts),
   * as thick as they are common and coloured by what they mean: forward, over some stages, back (rework), out to the
   * bay, back in. They are drawn still. What moves is only what happened: when a poll shows a card in another stage,
   * a ball rides the arc of that step at a pace a person can follow, the card's key over it: its origin lights first,
   * and the landing stays marked on its new plinth. Several at once take turns, each card waiting where it was, and the
   * event's row in the list of movements is lit while it flies. On opening, the last few recorded steps replay once,
   * marked as a replay. While a run
   * is open the road rolls and its stage sends out rings; an idle office draws a still picture, and reduced motion
   * moves nothing and only lists the events.
   *
   * Hover names a chip, a stage or an arc. A click on a stage flies to it, shows only its own arcs and lists its cards,
   * the longest wait first; a click on a chip draws its route and a card with its steps, which opens its detail. While
   * that card is open the ticket is followed: when it moves, its chip walks the new steps, the route is drawn behind it,
   * its list advances with it and the camera goes along; dragging or zooming lets go of the camera.
   */
  import { DemandFrames, prepareBloom, RenderChanges } from '$shared/render3d';
  import { createEventDispatcher, onDestroy, onMount, tick as nextTick } from 'svelte';
  import type { Pipeline, Lane } from '$lib/panels/pipeline.js';
  import { agentOf, checksOf } from '$lib/panels/pipeline.js';
  import { flowEdges, edgeKind, stepsOf, routeAfter, type FlowEdge, type EdgeKind, type Step } from '$lib/panels/flowgraph.js';

  export let pipe: Pipeline;
  export let en = false;
  export let nl = false;
  export let toneOf: (l: Lane) => string;
  export let titleOf: (r: Record<string, unknown>) => { key: string; text: string; full: string };
  /** `fail`: this browser cannot draw the track (no WebGL); the board shows instead. */
  const dispatch = createEventDispatcher<{ open: string; fail: void }>();

  type Row = Record<string, unknown>;
  type St = { lane: Lane; group: any; w: number; d: number; side: boolean; el: HTMLDivElement; html: string; lab: any; top: any; ring: any };
  type Tok = { mesh: any; halo: any; tag: any; tagText: string; target: any; live: boolean; chk: boolean; row: Row; stage: string; flying: boolean };
  type Flight = { ev: Ev; tok: Tok | null; path: any; start: number; dur: number; ball: any; halo: any; label: any; wide: number; trail: any[]; ringA: any; ringB: any; landed: boolean };
  type Ev = { id: number; key: string; from: string; to: string; kind: EdgeKind | 'new'; at: string; replay: boolean };

  const EDGE_TONE: Record<EdgeKind, string> = { next: '#FBBF24', skip: '#22D3EE', back: '#FB923C', stop: '#F43F5E', resume: '#34D399' };
  const LIVE = '#34D399', CHK = '#A78BFA', GOLD = '#FBBF24', BG = 0x07090c;
  /** Plinths: main and bay sizes, the distance between centres; chips: pitch, columns, how many per stage. */
  const W = 2.3, D = 1.9, BW = 2.0, STEP = 3.05, ROW = 3.55, TURN = 1.15, TS = 0.46, TCOLS = 4, MAX_TOKENS = 24;
  /** The camera looks down at this angle: high enough that the far stages do not crowd. */
  const ELEV = (50 * Math.PI) / 180;
  /** How many recorded steps replay when the view opens, and how far back they may be. */
  const REPLAY = 5, REPLAY_AGE = 12 * 3600_000;
  /**
   * A flight at a human pace, in ms: the origin lights, the ball rides, the landing stays marked; the next one leaves
   * GAP later. Past QUEUE_MAX waiting, the rest only join the list: a ball long after the fact says nothing.
   */
  const LEAD = 650, LAND = 1600, GAP = 1900, QUEUE_MAX = 8, TRAIL = 16;
  const flyMs = (len: number) => Math.min(4800, Math.max(2900, 2300 + len * 110));
  /** Movements kept, and how many the strip shows. */
  const FEED = 14, STRIP = 5;

  let host: HTMLDivElement;
  let tip: { x: number; y: number; key: string; text: string; who: string; stage: string } | null = null;
  let edgeTip: { x: number; y: number; e: FlowEdge } | null = null;
  let picked: { key: string; text: string; stage: string; who: string; steps: Step[] } | null = null;
  let pickedKey = '';
  /** The step of the picked card's route its chip has got to: the last one, unless it is walking there. */
  let reached = 0;
  let cardEl: HTMLDivElement | null = null;
  let edges: FlowEdge[] = [];
  let feed: Ev[] = [];
  let flyingIds = new Set<number>(), waitingIds = new Set<number>();
  /** The newest movements; one that is flying is always among them. Called from the markup: a reactive statement would run before build has added the new ones. */
  function stripOf(all: Ev[], flying: Set<number>) {
    const late = all.slice(STRIP).filter((e) => flying.has(e.id)).slice(0, STRIP - 1);
    return [...all.slice(0, STRIP - late.length), ...late];
  }
  let evId = 0;
  let allFlow = false;
  /** The stage the view is on: its column, and its cards with how long each has been there. */
  let focus = '';
  /** The stage whose list a picked card was opened from: closing the card goes back to it. */
  let cameFrom = '';
  let hoverStage = '';
  let focusLane: Lane | null = null;
  let tick = 0;

  let T: any = null, CSS2DObject: any = null;
  let renderer: any, labels: any, composer: any, bloom: any, scene: any, camera: any, controls: any, raycaster: any;
  let tokenGeo: any, ghostGeo: any, glowTex: any, roadTex: any, dashTex: any, ringGeo: any;
  const stations = new Map<string, St>();
  const tokens = new Map<string, Tok>();
  const lastState = new Map<string, string>();
  let primed = false;
  let flights: Flight[] = [];
  let queue: Ev[] = [];
  let nextAt = 0;
  let mainOrder: string[] = [];
  let busy = 0;
  let visible = true, alive = true, layoutDirty = true;
  const schedule = new DemandFrames(frame);
  const changes = new RenderChanges();

  function invalidate() {
    if (alive && renderer && visible && !document.hidden) schedule.request();
    else schedule.cancel();
  }
  let io: IntersectionObserver | null = null, ro: ResizeObserver | null = null, clock: ReturnType<typeof setInterval> | null = null;
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const materials = new Map<string, any>();
  const resources = new Map<string, any>();
  function shared(key: string, create: () => any) {
    if (!resources.has(key)) resources.set(key, create());
    return resources.get(key);
  }
  const disposables: any[] = [];
  const pointer = { x: 0, y: 0 };

  /** The part of a key that names the ticket: "web#12:some-long-part" is "web#12". */
  const short = (k: string) => k.split(':')[0] || k;
  const partOf = (k: string) => k.slice(short(k).length + 1).replace(/-/g, ' ');
  const human = (c: string) => c.replace(/[_-]+/g, ' ');
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string);
  const V = (x: number, y: number, z: number) => new T.Vector3(x, y, z);

  function mat(color: string, emissive = 0.15, dim = 0) {
    const k = `${color}:${emissive}:${dim}`;
    if (!materials.has(k)) {
      const c = new T.Color(color);
      materials.set(k, new T.MeshStandardMaterial({ color: dim ? c.clone().lerp(new T.Color(0x0b0e13), dim) : c, emissive: c, emissiveIntensity: emissive, roughness: 0.62, metalness: 0.08 }));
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
  /** A strip that repeats along a road or an arc: chevrons pointing forward, or a dash with a soft tail. */
  function stripTexture(kind: 'road' | 'dash') {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d')!;
    if (kind === 'road') {
      ctx.fillStyle = 'rgba(255,255,255,.16)'; ctx.fillRect(0, 0, 64, 64);
      ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(22, 14); ctx.lineTo(40, 32); ctx.lineTo(22, 50); ctx.stroke();
    } else {
      const g = ctx.createLinearGradient(0, 0, 64, 0);
      g.addColorStop(0, '#333'); g.addColorStop(0.75, '#fff'); g.addColorStop(0.8, '#333'); g.addColorStop(1, '#333');
      ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
    }
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = 8;
    return t;
  }
  /** A flat ribbon along a curve on the floor, its texture repeating by length. */
  function ribbon(curve: any, width: number) {
    const n = 24, len = curve.getLength(), pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let i = 0; i <= n; i++) {
      const q = curve.getPointAt(i / n), t = curve.getTangentAt(i / n), x = -t.z * width / 2, z = t.x * width / 2;
      pos.push(q.x - x, q.y, q.z - z, q.x + x, q.y, q.z + z);
      const u = ((i / n) * Math.max(1, Math.round(len / width)));
      uv.push(u, 1, u, 0);
      if (i < n) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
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

  type Spot = { lane: Lane; x: number; z: number; w: number; d: number; side: boolean };
  const BAY = BW + 0.5;
  /** In how many rows the flow folds: the count that draws the plinths largest in a panel of this shape. */
  function rowsFor(n: number, bay: number): number {
    const a = (host?.clientWidth || 800) / Math.max(1, (host?.clientHeight || 400) - 40);
    let best = 1, score = 0;
    for (let k = 1; k <= Math.min(5, n); k++) {
      const wide = Math.max(Math.ceil(n / k) * STEP + (k > 1 ? TURN * 2 : 0), bay * BAY);
      const deep = (k + (bay ? 1 : 0)) * ROW * Math.sin(ELEV) + 0.8;
      const sc = Math.min(a / wide, 1 / deep);
      if (sc > score * 1.04) { score = sc; best = k; }
    }
    return best;
  }
  let rowCount = 1;
  /** Where every plinth stands: the flow from the back, each row running the other way to the one before it, the bay in front. */
  function layout(p: Pipeline): Spot[] {
    const main = [...p.flow, ...p.done, ...p.after];
    rowCount = rowsFor(main.length, p.stuck.length);
    const cols = Math.ceil(main.length / rowCount);
    const out: Spot[] = main.map((lane, i) => {
      const row = Math.floor(i / cols), k = i % cols, col = row % 2 ? cols - 1 - k : k;
      return { lane, x: (col - (cols - 1) / 2) * STEP, z: row * ROW, w: W, d: D, side: false };
    });
    p.stuck.forEach((lane, i) => out.push({ lane, x: (i - (p.stuck.length - 1) / 2) * BAY, z: rowCount * ROW + 0.35, w: BW, d: D * 0.9, side: true }));
    return out;
  }
  /** The road from a stage to the next one: straight along a row, round the outside where the flow turns into the next. */
  function roadCurve(a: any, b: any, wa: number, wb: number, y: number, lift = 0): any {
    if (Math.abs(a.z - b.z) < 0.1) {
      const dir = Math.sign(b.x - a.x) || 1;
      const s = V(a.x + dir * wa / 2, y, a.z), e = V(b.x - dir * wb / 2, y, b.z);
      return new T.QuadraticBezierCurve3(s, s.clone().lerp(e, 0.5).add(V(0, lift, 0)), e);
    }
    const out = a.x >= 0 ? 1 : -1;
    const s = V(a.x + out * wa / 2, y, a.z), e = V(b.x + out * wb / 2, y, b.z), far = Math.max(s.x * out, e.x * out) + TURN * 1.25;
    return new T.CubicBezierCurve3(s, V(far * out, y + lift, a.z), V(far * out, y + lift, b.z), e);
  }
  /** When a card got to the stage it is in, as far as its path says. */
  function sinceOf(r: Row): number {
    const st = stepsOf(r);
    return Date.parse(st[st.length - 1]?.at ?? '') || 0;
  }
  function span(ms: number): string {
    const m = ms / 60_000;
    return m < 1 ? '<1 min' : m < 60 ? `${Math.round(m)} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  }
  const oldest = (l: Lane) => l.rows.reduce((o, r) => { const t = sinceOf(r); return t && (!o || t < o) ? t : o; }, 0);

  function labelHtml(l: Lane) {
    const name = esc(human(l.column));
    if (!l.total) return `<span>${name}</span>`;
    const live = l.live ? `<em>● ${l.live} ${nl ? 'aan het werk' : en ? 'working' : 'trabajando'}</em>` : '';
    // Where work waits on someone, how long the oldest has: the number to act on.
    const from = l.phase === 'stuck' && !l.live ? oldest(l) : 0;
    const wait = from ? `<em class="wait">${nl ? 'wacht' : en ? 'waiting' : 'espera'} ${span(Date.now() - from)}</em>` : '';
    return `<b>${l.total}</b><span>${name}</span>${live}${wait}`;
  }

  function buildStations(p: Pipeline) {
    const at = layout(p);
    const sig = at.map((s) => `${s.lane.column}:${s.lane.total > 0}:${s.side}`).join('|') + `#${rowCount}`;
    if (sig !== stationSig) {
      stationSig = sig;
      for (const s of stations.values()) { scene.remove(s.group); s.el.remove(); } // a label's element leaves with its own removal only
      stations.clear();
      for (const d of stationTrash) d?.dispose?.();
      stationTrash = [];
      for (const s of at) {
        const hue = toneOf(s.lane), has = s.lane.total > 0, c = new T.Color(hue);
        const g = new T.Group();
        g.position.set(s.x, 0, s.z);
        const slabG = shared(`slab:${s.w}:${s.d}`, () => new T.BoxGeometry(s.w, 0.14, s.d));
        g.add(new T.Mesh(slabG, shared('base', () => new T.MeshStandardMaterial({ color: 0x10141b, metalness: 0.1, roughness: 0.85 }))));
        // Matte on purpose: a polished top mirrors the light behind it straight into the eye and blooms into a white disc.
        const top = new T.Mesh(shared(`top:${s.w}:${s.d}`, () => new T.PlaneGeometry(s.w - 0.14, s.d - 0.14)), own(new T.MeshLambertMaterial({
          color: c.clone().lerp(new T.Color(0x0b0e13), has ? 0.86 : 0.93), emissive: c, emissiveIntensity: has ? 0.07 : 0.03 })));
        top.userData.stage = s.lane.column; top.userData.glow = has ? 0.07 : 0.03;
        top.rotation.x = -Math.PI / 2; top.position.y = 0.071;
        g.add(top);
        // The outline in the stage's colour; dashed where work waits on someone.
        const lm = s.side
          ? own(new T.LineDashedMaterial({ color: hue, dashSize: 0.16, gapSize: 0.1, transparent: true, opacity: has ? 1 : 0.6 }))
          : own(new T.LineBasicMaterial({ color: hue, transparent: true, opacity: has ? 1 : 0.55 }));
        const outline = new T.LineSegments(own(new T.EdgesGeometry(slabG)), lm);
        outline.scale.set(1.012, 1.1, 1.012); // clear of the slab, or the two fight over every pixel of the edge
        if (s.side) outline.computeLineDistances();
        g.add(outline);
        if (has) {
          const bar = new T.Mesh(shared(`bar:${s.w}:${s.d}`, () => new T.BoxGeometry(s.w * 0.86, 0.02, 0.035)), own(new T.MeshBasicMaterial({ color: hue })));
          bar.position.set(0, 0.08, s.d / 2 - 0.03);
          g.add(bar);
          const pool = new T.Mesh(shared(`pool:${s.w}:${s.d}`, () => new T.PlaneGeometry(s.w * 2, s.d * 2)), own(new T.MeshBasicMaterial({ map: glowTex, color: hue, transparent: true, opacity: 0.28, blending: T.AdditiveBlending, depthWrite: false })));
          pool.rotation.x = -Math.PI / 2; pool.position.y = -0.065;
          g.add(pool);
        }
        // Rings that leave the plinth while a run is open on it.
        const ring = new T.Mesh(ringGeo, own(new T.MeshBasicMaterial({ color: LIVE, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false })));
        ring.rotation.x = -Math.PI / 2; ring.position.y = -0.055; ring.visible = false;
        g.add(ring);
        const el = div(`p3-st${has ? '' : ' p3-none'}${s.side ? ' stuck' : ''}`, '', hue);
        const lab = html(el);
        lab.position.set(0, 0, s.d / 2 + (has ? 0.74 : 0.36));
        lab.userData.stage = s.lane.column;
        g.add(lab);
        scene.add(g);
        g.updateMatrixWorld(true);
        stations.set(s.lane.column, { lane: s.lane, group: g, w: s.w, d: s.d, side: s.side, el, html: '', lab, top, ring });
      }
      buildFloor(at);
      fit();
    }
    for (const s of at) {
      const st = stations.get(s.lane.column)!;
      st.lane = s.lane;
      const h = labelHtml(s.lane);
      if (h !== st.html) { st.html = h; st.el.innerHTML = h; sizes.delete(st.el); }
    }
  }
  /** The road under the flow and the ground of the bay. */
  let floorObjs: any[] = [], roadMat: any = null;
  function buildFloor(at: Spot[]) {
    for (const o of floorObjs) scene.remove(o);
    floorObjs = [];
    const main = at.filter((s) => !s.side), side = at.filter((s) => s.side);
    roadMat = own(new T.MeshBasicMaterial({ map: roadTex, color: 0x8a6a1f, transparent: true, opacity: 0.8, depthWrite: false, side: T.DoubleSide }));
    for (let i = 1; i < main.length; i++) {
      const m = new T.Mesh(own(ribbon(roadCurve(main[i - 1], main[i], W, W, -0.06), 0.46)), roadMat);
      scene.add(m); floorObjs.push(m);
    }
    if (side.length) {
      const w = side.length * BAY + 0.5;
      const g = own(new T.PlaneGeometry(w, D + 1.75));
      const bay = new T.Mesh(g, own(new T.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.022, depthWrite: false })));
      bay.rotation.x = -Math.PI / 2; bay.position.set(0, -0.066, side[0].z + 0.32);
      const edge = new T.LineSegments(own(new T.EdgesGeometry(g)), own(new T.LineBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.28 })));
      bay.add(edge);
      scene.add(bay); floorObjs.push(bay);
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
        const material = live ? mat(LIVE, 1.3) : chk ? mat(CHK, 0.7) : mat(hue, stuck ? 0.22 : 0.1, stuck ? 0.25 : 0.45);
        let t = tokens.get(key);
        if (!t) {
          const mesh = new T.Mesh(tokenGeo, material);
          mesh.position.copy(target);
          if (!primed && !reduced) mesh.position.y += 1.6 + i * 0.16; // the first load drops them onto their plinth
          mesh.userData.key = key;
          scene.add(mesh);
          t = { mesh, halo: null, tag: null, tagText: '', target, live, chk, row: r, stage: s.lane.column, flying: false };
          tokens.set(key, t);
        }
        t.target = target; t.row = r; t.stage = s.lane.column; t.live = live; t.chk = chk;
        t.mesh.material = material;
        if (live || chk) {
          const haloMat = shared(live ? 'active' : 'checks', () => new T.SpriteMaterial({
            map: glowTex, color: live ? LIVE : CHK, opacity: live ? 0.5 : 0.28,
            transparent: true, blending: T.AdditiveBlending, depthWrite: false
          }));
          if (!t.halo) {
            t.halo = new T.Sprite(haloMat);
            t.halo.scale.set(0.95, 0.95, 1);
            scene.add(t.halo);
          }
          t.halo.material = haloMat;
          t.halo.visible = true;
        } else if (t.halo) t.halo.visible = false;
        // The agent's name over its card while a stage has one or two at work; more, and the stage says how many.
        const who = live && s.lane.live <= 2 ? agentOf(r) : '';
        if (who !== t.tagText) {
          if (t.tag) { t.mesh.remove(t.tag); t.tag = null; }
          t.tagText = who;
          if (who) { t.tag = html(div('p3-who', esc(who))); t.tag.position.set(0, 0.42, 0); t.tag.visible = !t.flying; t.mesh.add(t.tag); }
        }
      });
    }
    for (const [k, t] of tokens) if (!seen.has(k) && !t.flying) dropToken(k, t);
  }
  function dropToken(k: string, t: Tok) {
    if (t.tag) t.mesh.remove(t.tag);
    scene.remove(t.mesh);
    if (t.halo) scene.remove(t.halo);
    tokens.delete(k);
  }

  // ── the flow: still arcs ────────────────────────────────────────────
  let edgeSig = '';
  let edgeObjs: any[] = [];
  let edgeTrash: any[] = [];
  let tubes: any[] = [];

  function mainRoads(es: FlowEdge[]): FlowEdge[] {
    if (allFlow) return es;
    if (focus) return es.filter((e) => e.from === focus || e.to === focus);
    const out: FlowEdge[] = [];
    for (const kind of ['next', 'back', 'skip', 'stop', 'resume'] as EdgeKind[]) {
      const of = es.filter((e) => e.kind === kind);
      if (kind === 'next') { out.push(...of); continue; }
      const top = of[0]?.n ?? 0;
      out.push(...of.filter((e) => e.n >= Math.max(2, top * 0.3)).slice(0, kind === 'back' ? 5 : 3));
    }
    return out;
  }
  let hiddenRoads = 0;

  /**
   * The arc of a step between two stages, by what it means: forward low along the road; the rest over the stages,
   * higher the longer they are, each kind leaning to its own side so a way out and a way back never share a line.
   */
  function arcCurve(kind: EdgeKind, A: St, B: St): any {
    if (kind === 'next') return roadCurve(A.group.position, B.group.position, A.w - 0.3, B.w - 0.3, 0.12, 0.4);
    const a = topOf(A), b = topOf(B), dist = a.distanceTo(b);
    const dir = b.clone().sub(a).setY(0).normalize(), side = V(-dir.z, 0, dir.x);
    const lean = { skip: 0.3, back: 0.3, stop: 0.2, resume: 0.2 }[kind];
    const h = { skip: 0.7, back: 0.95, stop: 0.6, resume: 0.85 }[kind] + dist * 0.13;
    const s = a.clone().addScaledVector(side, lean).addScaledVector(dir, 0.35), e = b.clone().addScaledVector(side, lean).addScaledVector(dir, -0.35);
    const bend = lean + dist * 0.1;
    const c1 = a.clone().lerp(b, 0.22).addScaledVector(side, bend).add(V(0, h, 0)), c2 = a.clone().lerp(b, 0.78).addScaledVector(side, bend).add(V(0, h, 0));
    return new T.CubicBezierCurve3(s, c1, c2, e);
  }

  function drawEdges() {
    for (const o of edgeObjs) scene.remove(o);
    for (const d of edgeTrash) d?.dispose?.();
    edgeObjs = []; edgeTrash = []; tubes = [];
    const shown = mainRoads(edges);
    const max = Math.max(1, ...shown.map((e) => e.n));
    // Numbers where they say something: the busiest rework, jumps and stops; the rest on hover.
    const labelled = new Set<FlowEdge>();
    for (const kind of ['back', 'skip', 'stop', 'resume'] as EdgeKind[]) shown.filter((e) => e.kind === kind).slice(0, focus ? 4 : kind === 'back' ? 3 : 2).forEach((e) => labelled.add(e));
    for (const e of shown) {
      const A = stations.get(e.from), B = stations.get(e.to);
      if (!A || !B || A === B) continue;
      const curve = arcCurve(e.kind, A, B);
      const w = Math.sqrt(e.n / max);
      const r = 0.014 + 0.035 * w;
      const tone = EDGE_TONE[e.kind];
      const g = new T.TubeGeometry(curve, 48, r, 6, false);
      const m = new T.MeshBasicMaterial({ color: tone, transparent: true, opacity: focus ? 0.95 : 0.34 + 0.45 * w, depthWrite: false });
      if (focus) { // around one stage the dashes say which way each arc goes
        m.map = dashTex.clone(); m.map.needsUpdate = true;
        m.map.repeat.set(Math.max(2, Math.round(curve.getLength() * 1.4)), 1);
        edgeTrash.push(m.map);
      }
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
      cone.userData.base = 0.9; cone.userData.edge = e;
      scene.add(cone); edgeObjs.push(cone);
      if (labelled.has(e)) {
        const sym = { next: '', skip: '↷', back: '↶', stop: '‖', resume: '▸' }[e.kind];
        const lab = html(div('p3-el', `${sym} ${e.n}`, tone));
        // Out to the bay and back in: the number sits near the main stage, clear of the bay's own labels.
        lab.position.copy(curve.getPoint(e.kind === 'stop' ? 0.3 : e.kind === 'resume' ? 0.7 : 0.5)).add(V(0, 0.18, 0));
        lab.userData.edge = e;
        scene.add(lab); edgeObjs.push(lab);
      }
    }
  }

  /** Arcs at their own strength; a picked card dims them all, a stage under the pointer all but its own. */
  function paintEdges(selection = picked, hover = hoverStage) {
    layoutDirty = true;
    for (const o of edgeObjs) {
      const e = o.userData.edge as FlowEdge | undefined;
      const mine = !hover || !e || e.from === hover || e.to === hover;
      if (o.material) o.material.opacity = selection ? 0.08 : mine ? (hover ? 1 : o.userData.base) : 0.07;
      else o.visible = !selection && mine;
    }
    for (const [k, s] of stations) s.top.material.emissiveIntensity = k === hover || k === focus ? 0.2 : s.top.userData.glow;
    invalidate();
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
    if (!fresh.length) return;
    feed = [...fresh.slice().reverse(), ...feed].slice(0, FEED);
    for (const ev of fresh) {
      if (walk && ev.key === pickedKey) { walk.ids.push(ev.id); flyingIds = new Set([...flyingIds, ev.id]); } // the one followed walks its route instead
      else enqueue(ev);
    }
  }

  /** The last few recorded steps, once: the view opens on what was going on. */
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
    pick.forEach((e) => (e.id = ++evId));
    feed = [...pick.slice().reverse(), ...feed].slice(0, FEED);
    nextAt = performance.now() + 1500; // once the view has come in
    pick.forEach(enqueue);
  }

  /** An event waits its turn, its card where it was; what happens now goes before a replay. */
  function enqueue(ev: Ev) {
    if (reduced || !T || !stations.has(ev.to) || queue.length >= QUEUE_MAX) return;
    const tok = ev.replay ? null : tokens.get(ev.key);
    if (tok) { tok.flying = true; if (tok.tag) tok.tag.visible = false; }
    setQueue(ev.replay ? [...queue, ev] : [...queue.filter((e) => !e.replay), ev, ...queue.filter((e) => e.replay)]);
    invalidate();
  }
  function setQueue(q: Ev[]) { queue = q; waitingIds = new Set(q.map((e) => e.id)); }

  /** The card is its plinth's again, unless another of its steps still waits or flies. */
  function release(key: string, tok: Tok | null) {
    if (!tok || queue.some((e) => !e.replay && e.key === key) || flights.some((f) => f.tok === tok)) return;
    tok.flying = false;
    if (tok.tag) tok.tag.visible = true;
  }
  /** The names of the stages a ball leaves from and goes to, lit. Read from the flights each time: a plinth may be rebuilt under one. */
  function lightEnds() {
    const from = new Set(flights.map((f) => f.ev.from)), to = new Set(flights.map((f) => f.ev.to));
    for (const [k, s] of stations) { s.el.classList.toggle('to', to.has(k)); s.el.classList.toggle('from', from.has(k) && !to.has(k)); }
  }
  function endRing(s: St, color: string) {
    const m = new T.Mesh(ringGeo, new T.MeshBasicMaterial({ color, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.copy(s.group.position).setY(0.1);
    m.userData.r = s.w * 0.64;
    m.scale.setScalar(m.userData.r);
    scene.add(m);
    return m;
  }

  /** The next event that can leave: a card with two steps waiting takes them one after the other. */
  function takeOff(now: number) {
    const ev = queue.find((e) => !flights.some((f) => f.ev.key === e.key));
    if (!ev) return;
    setQueue(queue.filter((e) => e !== ev));
    nextAt = now + GAP;
    const tok = ev.replay ? null : tokens.get(ev.key) ?? null;
    const B = stations.get(ev.to);
    if (!B) { release(ev.key, tok); return; }
    const A = ev.from ? stations.get(ev.from) : undefined;
    const end = tok && tok.stage === ev.to ? tok.target.clone() : topOf(B); // it may already be further on: this step ends where it went
    const fresh = ev.kind === 'new' || !A || A === B;
    const start = fresh ? end.clone().add(V(0, 3, 0)) : tok ? tok.mesh.position.clone() : topOf(A!);
    const path = new T.CurvePath();
    if (fresh) path.add(new T.LineCurve3(start, end));
    else {
      const arc = arcCurve(ev.kind as EdgeKind, A!, B);
      if (start.distanceTo(arc.getPoint(0)) > 0.02) path.add(new T.LineCurve3(start, arc.getPoint(0)));
      path.add(arc);
      if (arc.getPoint(1).distanceTo(end) > 0.02) path.add(new T.LineCurve3(arc.getPoint(1), end));
    }
    const color = toneOfKind(ev.kind);
    const glow = (size: number) => {
      const o = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color, transparent: true, blending: T.AdditiveBlending, depthWrite: false, depthTest: false, opacity: 0 })); // no depth: a plinth would cut the glow in half
      o.scale.setScalar(size); o.position.copy(start);
      scene.add(o);
      return o;
    };
    const ball = new T.Mesh(ghostGeo, new T.MeshBasicMaterial({ color: new T.Color(color).lerp(new T.Color('#ffffff'), 0.4), transparent: true, opacity: ev.replay ? 0.7 : 1 }));
    ball.position.copy(start);
    scene.add(ball);
    const from = ev.from ? `${esc(human(ev.from).toUpperCase())} ` : '';
    const label = html(div(`p3-fl${ev.replay ? ' replay' : ''}`, `${ev.replay ? '<i>↺</i>' : ''}<b>${esc(short(ev.key))}</b> ${from}<s>${ev.kind === 'back' ? '↩' : '→'}</s> ${esc(human(ev.to).toUpperCase())}`, color));
    label.renderOrder = 10; // over every other label
    label.position.copy(start).add(V(0, 0.75, 0));
    scene.add(label);
    if (tok) tok.mesh.visible = false; // the ball is the card until it lands
    flights.push({ ev, tok, path, start: now, dur: flyMs(path.getLength()), ball, halo: glow(1.9), label, wide: 0,
      trail: Array.from({ length: TRAIL }, (_, i) => glow(0.25 + 0.75 * (1 - (i + 1) / (TRAIL + 1)))),
      ringA: fresh ? null : endRing(A!, color), ringB: endRing(B, color), landed: false });
    flyingIds = new Set([...flyingIds, ev.id]);
    lightEnds();
  }
  /** Takes a flight off the scene; its card shows again, where the ball got to. */
  function clearFlight(f: Flight) {
    for (const o of [f.ball, f.halo, f.ringA, f.ringB, ...f.trail]) if (o) { scene.remove(o); o.material.dispose(); }
    scene.remove(f.label);
    if (f.tok) { if (!f.landed) f.tok.mesh.position.copy(f.ball.position); f.tok.mesh.visible = true; f.tok.mesh.scale.setScalar(1); }
    flights = flights.filter((g) => g !== f);
    flyingIds = new Set([...flyingIds].filter((id) => id !== f.ev.id));
    release(f.ev.key, f.tok);
    lightEnds();
  }
  /** Where a card lands, one ring goes out. */
  let ripples: Array<{ mesh: any; start: number }> = [];
  function ripple(at: any, color: any, now: number) {
    const mesh = new T.Mesh(ringGeo, new T.MeshBasicMaterial({ color: color.clone(), transparent: true, blending: T.AdditiveBlending, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2; mesh.position.set(at.x, 0.1, at.z);
    scene.add(mesh);
    ripples.push({ mesh, start: now });
  }
  function stepRipples(now: number) {
    ripples = ripples.filter((r) => {
      const u = (now - r.start) / 900;
      if (u >= 1) { scene.remove(r.mesh); r.mesh.material.dispose(); return false; }
      r.mesh.scale.setScalar(0.3 + 1.5 * (1 - (1 - u) ** 3)); r.mesh.material.opacity = 0.9 * (1 - u);
      return true;
    });
  }
  const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

  /** Gentler than ease: the middle of a ride is no faster than an eye can follow. */
  const cruise = (u: number) => u * u * (3 - 2 * u);
  /** The ball's label stays inside the view, whole, also over the stages at its sides. */
  function keepInside(f: Flight) {
    const w = f.wide || (f.wide = f.label.element.offsetWidth);
    if (!w) return;
    const view = host.clientWidth, x = ((f.label.position.clone().project(camera).x + 1) / 2) * view;
    f.label.center.x = Math.max(1 - (view - 6 - x) / w, Math.min(0.5, (x - 6) / w));
  }
  /** Three beats: the origin lights and the ball comes up, the ride, the landing marked on the destination. */
  function stepFlights(now: number) {
    for (const f of [...flights]) {
      const t = now - f.start, dim = f.ev.replay ? 0.6 : 1;
      if (t < LEAD) {
        const k = Math.max(0, t / LEAD);
        f.ball.scale.setScalar(0.3 + 0.7 * k);
        f.halo.material.opacity = 0.95 * dim * k;
        if (f.ringA) { f.ringA.material.opacity = 0.85 * dim * k; f.ringA.scale.setScalar(f.ringA.userData.r * (1.25 - 0.25 * k)); }
        f.ringB.material.opacity = 0.25 * dim * k;
      } else if (t < LEAD + f.dur) {
        const u = (t - LEAD) / f.dur, e = cruise(u);
        f.path.getPointAt(e, f.ball.position);
        f.ball.scale.setScalar(1);
        f.halo.position.copy(f.ball.position); f.halo.material.opacity = 0.95 * dim;
        f.label.position.copy(f.ball.position).add(V(0, 0.75, 0));
        f.trail.forEach((o, i) => {
          const back = e - (i + 1) * 0.011, k = 1 - (i + 1) / (TRAIL + 1);
          o.position.copy(f.path.getPointAt(Math.max(0, back)));
          o.material.opacity = back > 0 ? 0.55 * dim * k ** 1.4 : 0;
        });
        if (f.ringA) f.ringA.material.opacity = 0.85 * dim * (1 - u) ** 2;
        f.ringB.material.opacity = (0.25 + 0.45 * u) * dim;
      } else {
        const k = (t - LEAD - f.dur) / LAND;
        if (!f.landed) {
          f.landed = true;
          for (const o of f.trail) o.visible = false;
          if (f.ringA) f.ringA.visible = false;
          const end = f.path.getPointAt(1);
          f.ball.position.copy(end); f.halo.position.copy(end); f.label.position.copy(end).add(V(0, 0.75, 0));
          f.label.element.classList.add('landed'); f.wide = 0;
          if (f.tok) { f.tok.mesh.position.copy(end); f.tok.mesh.visible = true; }
        }
        if (k >= 1) { clearFlight(f); continue; }
        f.ringB.scale.setScalar(f.ringB.userData.r * (1 + 0.6 * k));
        f.ringB.material.opacity = 0.95 * dim * (1 - k);
        f.ball.scale.setScalar(Math.max(0.01, 1 - k * 2));
        f.halo.material.opacity = 0.95 * dim * (1 - k);
        if (f.tok) f.tok.mesh.scale.setScalar(1 + 0.5 * Math.sin(Math.min(1, k * 2) * Math.PI));
      }
      keepInside(f);
    }
  }

  // ── one card's route ────────────────────────────────────────────────
  type Route = { curve: any; tube: any; dots: any[]; head: any; at: number[]; step: number[] };
  /** The followed card on its way: from and to are places on the route, in points. */
  type Walk = { tok: Tok | null; lift: any; from: number; to: number; start: number; dur: number; halo: any; label: any; leg: number; landed: boolean; ids: number[] };
  const LEG = 1500, SETTLE = 450, HOLD = 1400;
  let routeObjs: any[] = [];
  let route: Route | null = null, routeSig = '';
  let walk: Walk | null = null;
  function clearRoute() {
    for (const o of routeObjs) { scene?.remove(o); o.geometry?.dispose(); o.material?.dispose(); }
    routeObjs = []; route = null; routeSig = '';
    invalidate();
  }
  /** Draws the picked card's route, up to where its chip is. The same route again is left as it is. */
  function drawRoute() {
    const sig = picked ? `${pickedKey}#${stationSig}#${picked.steps.map((x) => x.s).join('>')}` : '';
    if (route && sig === routeSig) return;
    clearRoute();
    if (!picked) return;
    const step: number[] = [], pts: St[] = [];
    picked.steps.forEach((x, i) => { const a = stations.get(x.s); if (a) { pts.push(a); step.push(i); } });
    if (pts.length < 2) return;
    // A staircase: every step a little higher, so a route that goes back over itself reads as loops, not one line.
    const rise = Math.min(0.3, 3 / pts.length);
    const Vs = pts.map((a, i) => topOf(a).add(V(i % 2 ? 0.22 : -0.22, 0.35 + rise * i, i % 2 ? 0.3 : -0.3)));
    const curve = new T.CatmullRomCurve3(Vs, false, 'centripetal', 0.3);
    const cut = 24, n = (Vs.length - 1) * cut;
    curve.arcLengthDivisions = n;
    const lens: number[] = curve.getLengths();
    const add = (o: any) => { scene.add(o); routeObjs.push(o); return o; };
    const tube = add(new T.Mesh(new T.TubeGeometry(curve, n, 0.03, 6, false), new T.MeshBasicMaterial({ color: '#FDE68A' })));
    const ball = (v: any, r: number, color: string) => {
      const m = add(new T.Mesh(new T.SphereGeometry(r, 14, 10), new T.MeshBasicMaterial({ color })));
      m.position.copy(v);
      return m;
    };
    route = { curve, tube, dots: Vs.map((v) => ball(v, 0.09, '#FDE68A')), head: ball(Vs[Vs.length - 1], 0.15, GOLD), at: Vs.map((_, i) => lens[i * cut] / lens[n]), step };
    routeSig = sig;
    showRoute(walk ? placeOf(walk, performance.now()) : Vs.length - 1);
  }
  const placeOf = (w: Walk, now: number) => w.from + (w.to - w.from) * ease(Math.min(1, Math.max(0, (now - w.start) / w.dur)));
  /** The route up to a place on it, with its head there. */
  function showRoute(place: number) {
    if (!route) return;
    const last = route.at.length - 1, p = Math.min(last, Math.max(0, place)), i = Math.min(last - 1, Math.floor(p));
    const u = route.at[i] + (route.at[i + 1] - route.at[i]) * (p - i);
    route.head.position.copy(route.curve.getPointAt(Math.min(1, u)));
    const g = route.tube.geometry;
    g.setDrawRange(0, p >= last ? Infinity : Math.round(u * g.parameters.tubularSegments) * g.parameters.radialSegments * 6);
    route.dots.forEach((d, k) => (d.visible = k <= p + 0.01));
    const at = route.step[Math.floor(p + 0.04)];
    if (at !== reached) { reached = at; void nextTick().then(showStep); }
  }
  /** The step it is in stays in sight in the list; scrolled by hand, since scrollIntoView would move the drawer too. */
  function showStep() {
    const li = cardEl?.querySelector('li.now');
    if (!cardEl || !li) return;
    const a = li.getBoundingClientRect(), b = cardEl.getBoundingClientRect();
    const by = a.bottom > b.bottom - 8 ? a.bottom - b.bottom + 48 : a.top < b.top ? a.top - b.top - 8 : 0;
    if (by) cardEl.scrollBy({ top: by, behavior: reduced ? 'auto' : 'smooth' });
  }

  function endWalk() {
    if (!walk) return;
    if (walk.tok) { walk.tok.flying = false; if (walk.tok.tag) walk.tok.tag.visible = true; }
    scene?.remove(walk.halo, walk.label);
    walk.halo.material.dispose();
    const ids = walk.ids;
    if (ids.length) flyingIds = new Set([...flyingIds].filter((id) => !ids.includes(id)));
    walk = null;
  }
  /** The picked card as the last read has it; if it moved, it sets off along its new steps. */
  function followPicked() {
    if (!picked) return;
    let row: Row | null = null, stage = '';
    for (const s of stations.values()) {
      row = s.lane.rows.find((r) => String(r.key ?? '') === pickedKey) ?? null;
      if (row) { stage = s.lane.column; break; }
    }
    if (!row) return; // off the board: what was known of it stays
    const before = picked.steps.length, steps = routeAfter(picked.steps, stepsOf(row)), c = titleOf(row);
    const from = walk ? placeOf(walk, performance.now()) : (route?.at.length ?? 1) - 1;
    picked = { ...picked, text: c.text, stage, who: agentOf(row) || checksOf(row), steps };
    if (steps.length <= before) return;
    if (reduced) { reached = steps.length - 1; return; }
    drawRoute();
    if (!route) { reached = steps.length - 1; return; }
    endWalk();
    const now = performance.now(), to = route.at.length - 1, t = tokens.get(pickedKey), tok = t?.row === row ? t : null;
    setQueue(queue.filter((e) => e.replay || e.key !== pickedKey)); // the walk covers the steps it was waiting to fly,
    for (const f of [...flights]) if (tok && f.tok === tok) clearFlight(f); // and one it was still on ends here
    if (tok) { tok.flying = true; if (tok.tag) tok.tag.visible = false; }
    const halo = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color: GOLD, transparent: true, blending: T.AdditiveBlending, depthWrite: false, opacity: 0.9 }));
    halo.scale.set(1.5, 1.5, 1);
    const label = html(div('p3-fl', '', GOLD));
    scene.add(halo, label);
    walk = { tok, lift: tok?.mesh.position.clone(), from, to, start: now, dur: Math.min(7000, Math.max(1, to - from) * LEG), halo, label, leg: -1, landed: false, ids: [] };
    showRoute(from);
    chase = { near: !userMoved, until: 0 };
    trip = null;
  }
  function stepWalk(now: number) {
    if (!walk || !route) return;
    const w = walk, place = placeOf(w, now);
    showRoute(place);
    const head = route.head.position, leg = Math.min(w.to, Math.floor(place) + 1);
    if (leg !== w.leg) {
      const to = picked?.steps[route.step[leg]]?.s ?? '';
      w.leg = leg;
      w.label.element.innerHTML = `<b>${esc(short(pickedKey))}</b> → ${esc(human(to).toUpperCase())}`;
    }
    w.halo.position.copy(head);
    w.label.position.copy(head).add(V(0, 0.5, 0));
    const down = Math.min(1, Math.max(0, (now - w.start - w.dur) / SETTLE));
    if (w.tok) { // up from its plinth to the route, along it, and down onto the new one
      w.tok.flying = true;
      w.tok.mesh.position.copy(w.lift).lerp(head, ease(Math.min(1, (now - w.start) / SETTLE)));
      if (down) w.tok.mesh.position.lerp(w.tok.target, ease(down));
    }
    if (down < 1) return;
    const at = w.tok ? w.tok.target : stations.get(picked?.stage ?? '')?.group.position ?? head;
    ripple(at, new T.Color(GOLD), now);
    endWalk();
    if (chase) chase.until = now + HOLD;
  }

  /** The camera on the followed card: closer unless the operator had set the view, then back to the whole route. */
  let chase: { near: boolean; until: number } | null = null;
  let lastFrame = 0;
  function stepChase(now: number, dt: number) {
    if (!chase || !route) { chase = null; return; }
    if (chase.until && now > chase.until) {
      const back = chase.near;
      chase = null;
      if (back) fit(true, 1000);
      return;
    }
    const off = camera.position.clone().sub(controls.target), k = 1 - Math.exp(-dt * 3.2);
    const d = off.length() + (chase.near ? (fitDist * 0.66 - off.length()) * k : 0);
    // The floor point seen where the head is, with the card's list at the left taken into account.
    const h = route.head.position, aim = h.clone().addScaledVector(off, -h.y / off.y);
    const wide = d * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect;
    aim.addScaledVector(V(off.z, 0, -off.x).normalize(), -wide * 0.2).setY(controls.target.y);
    controls.target.lerp(aim, k);
    camera.position.copy(controls.target).add(off.setLength(d));
  }

  function pickToken(key: string) {
    const t = tokens.get(key);
    endWalk(); chase = null;
    if (!t) { picked = null; clearRoute(); return; }
    const c = titleOf(t.row);
    picked = { key: c.key || key, text: c.text, stage: t.stage, who: agentOf(t.row) || checksOf(t.row), steps: stepsOf(t.row) };
    pickedKey = key;
    reached = picked.steps.length - 1;
    if (focus) { cameFrom = focus; focus = ''; focusLane = null; userMoved = false; build(pipe); } else drawRoute();
    if (!userMoved) fit(true, 650); // a route crosses the whole floor
  }
  // ── one stage ───────────────────────────────────────────────────────
  type Wait = { key: string; text: string; who: string; since: number };
  let focusRows: Wait[] = [], focusSum = { in: 0, out: 0, back: 0 };
  function waits(l: Lane): Wait[] {
    return l.rows.map((r) => { const c = titleOf(r); return { key: String(r.key ?? c.key), text: c.text, who: agentOf(r) || checksOf(r), since: sinceOf(r) }; })
      .sort((a, b) => Number(!!b.who) - Number(!!a.who) || (a.since || Infinity) - (b.since || Infinity));
  }
  /** What the stage's card shows. Called from build: a reactive statement would run before build has read the new rows. */
  function sumUp() {
    focusRows = focusLane ? waits(focusLane) : [];
    const o = { in: 0, out: 0, back: 0 };
    for (const e of edges) {
      if (e.to === focus) { o.in += e.n; if (e.kind === 'back') o.back += e.n; }
      if (e.from === focus) o.out += e.n;
    }
    focusSum = o;
  }

  function focusStage(col: string) {
    const s = stations.get(col);
    if (!s) return;
    endWalk(); chase = null;
    picked = null; clearRoute();
    focus = col; cameFrom = ''; hoverStage = ''; focusLane = s.lane;
    build(pipe);
    // Closer, yet with the rest of the flow in sight: its arcs come from there. Its card covers the left, so a bit to the right.
    const p = s.group.position, d = fitDist * 0.86, wide = d * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect;
    const x = p.x * 0.6 - wide * 0.17, z = fitZ + (p.z - fitZ) * 0.3;
    userMoved = true;
    glide(V(x, d * Math.sin(ELEV), z + d * Math.cos(ELEV)), V(x, 0, z), 750);
  }
  function leaveStage() {
    if (!focus) return;
    focus = ''; focusLane = null;
    build(pipe);
    fit(true, 650);
  }
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || (!picked && !focus)) return;
    e.stopPropagation(); // the drawer closes on Escape too; first what is open in here
    if (picked) closeCard(); else leaveStage();
  }
  const closeCard = () => { if (!picked) return; endWalk(); chase = null; picked = null; clearRoute(); if (cameFrom) focusStage(cameFrom); else if (!userMoved) fit(true, 500); };

  // ── putting it together ─────────────────────────────────────────────
  function build(p0: Pipeline) {
    if (!T || !scene) return;
    const allRows = [...p0.flow, ...p0.stuck, ...p0.done, ...p0.after].flatMap((l) => l.rows);
    mainOrder = [...p0.flow, ...p0.done, ...p0.after].map((l) => l.column);
    const flow = flowEdges(allRows, mainOrder, p0.stuck.map((l) => l.column));
    edges = flow.edges;
    // A state the cards went through that the board has no column for (discarded…) gets a plinth in the bay.
    const p: Pipeline = flow.extra.length
      ? { ...p0, stuck: [...p0.stuck, ...flow.extra.map((c) => ({ column: c, rows: [], total: 0, phase: 'stuck' as const, live: 0 }))] }
      : p0;
    layoutDirty = true;
    buildStations(p);
    lightEnds();
    if (focus) { if (stations.has(focus)) focusLane = stations.get(focus)!.lane; else { focus = ''; focusLane = null; } }
    placeTokens();
    hiddenRoads = edges.length - mainRoads(edges).length;
    sumUp();
    const esig = `${stationSig}#${allFlow}#${focus}#` + edges.map((e) => `${e.from}>${e.to}:${e.n}`).join(',');
    if (esig !== edgeSig) { edgeSig = esig; drawEdges(); paintEdges(); }
    followPicked();
    detectEvents();
    if (picked) drawRoute();
    invalidate();
  }
  $: if (T && scene) build(pipe);

  let userMoved = false;
  let fitDist = 20, fitZ = 0;
  let trip: { p0: any; t0: any; p1: any; t1: any; start: number; dur: number } | null = null;
  function glide(p1: any, t1: any, dur: number) {
    if (reduced || !controls) { camera.position.copy(p1); controls?.target.copy(t1); controls?.update(); trip = null; }
    else trip = { p0: camera.position.clone(), t0: controls.target.clone(), p1, t1, start: performance.now(), dur };
    invalidate();
  }
  function resize() {
    if (!camera || !host) return;
    const w = host.clientWidth || 800, h = host.clientHeight || 400;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer?.setSize(w, h, false);
    composer?.setSize(w, h);
    labels?.setSize(w, h);
    layoutDirty = true;
    invalidate();
    const main = [...pipe.flow, ...pipe.done, ...pipe.after].length, bay = [...stations.values()].filter((s) => s.side).length;
    if (rowsFor(main, bay) !== rowCount) build(pipe); else fit();
  }
  /** Frames every plinth with its label, measured through the camera itself, so the far row counts as it is seen. */
  function fit(reframe = false, dur = 0) {
    if (!camera || !host || ((userMoved || chase) && !reframe)) return;
    chase = null;
    userMoved = false;
    const pts: any[] = [];
    for (const s of stations.values()) {
      const p = s.group.position, out = !s.side && rowCount > 1 ? TURN * 0.8 : 0.1;
      for (const k of [-1, 1]) pts.push(V(p.x + k * (s.w / 2 + out), 0, p.z + s.d / 2), V(p.x + k * s.w / 2, s.side ? 0.5 : 1.3, p.z - s.d / 2), V(p.x, 0, p.z + s.d / 2 + 1.3));
    }
    if (!pts.length) pts.push(V(-5, 0, -1), V(5, 0, 1));
    // Room for the buttons at the right, and for a card's route at the left while it is open.
    const L = picked ? Math.min(0.2, 600 / camera.aspect / host.clientHeight - 1) : -0.96, R = 0.92;
    const cam = camera.clone();
    let cx = 0, cz = 0, d = 30;
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    for (let i = 0; i < 12; i++) {
      cam.position.set(cx, d * Math.sin(ELEV), cz + d * Math.cos(ELEV));
      cam.lookAt(cx, 0, cz); cam.updateMatrixWorld(true);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of pts) { const v = q.clone().project(cam); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
      cx += ((x0 + x1) / 2 - (L + R) / 2) * d * tan * camera.aspect;
      cz -= (((y0 + y1) / 2 - 0.01) * d * tan) / Math.sin(ELEV);
      d = Math.min(120, Math.max(6, d * Math.max((x1 - x0) / (R - L), (y1 - y0) / 1.74)));
    }
    fitDist = d; fitZ = cz;
    if (controls) { controls.minDistance = d * 0.25; controls.maxDistance = d * 1.8; }
    const p1 = V(cx, d * Math.sin(ELEV), cz + d * Math.cos(ELEV)), t1 = V(cx, 0, cz);
    if (dur) { glide(p1, t1, dur); return; }
    trip = null;
    camera.position.copy(p1); camera.lookAt(t1);
    if (controls) { controls.target.copy(t1); controls.update(); }
  }

  // ── labels that never sit on each other ─────────────────────────────
  const sizes = new WeakMap<HTMLElement, { w: number; h: number }>();
  /** Where each stage's name is on screen: a click on the name is a click on the stage. */
  const spots = new Map<string, [number, number, number, number] | null>();
  type LabelBox = {
    obj: any; rank: number; x: number; y: number; right: number; bottom: number;
    shown: boolean; blockers: LabelBox[];
  };
  let boxes: LabelBox[] = [];
  let lastView: any, lastProjection: any;
  function overlaps(a: LabelBox, b: LabelBox) {
    return a.x < b.right - 1 && a.right > b.x + 1 && a.y < b.bottom - 1 && a.bottom > b.y + 1;
  }
  function declutter() {
    const rebuild = layoutDirty || !lastView?.equals(camera.matrixWorld) || !lastProjection?.equals(camera.projectionMatrix);
    if (rebuild) {
      lastView = camera.matrixWorld.clone();
      lastProjection = camera.projectionMatrix.clone();
      boxes = [];
      spots.clear();
      const add = (obj: any, rank: number) => boxes.push({ obj, rank, x: 0, y: 0, right: 0, bottom: 0, shown: !obj.element.classList.contains("off"), blockers: [] });
      for (const [k, s] of stations) add(s.lab, k === focus ? 0 : s.lane.live ? 1 : s.lane.total ? 2 : 5);
      for (const t of tokens.values()) if (t.tag) add(t.tag, 3);
      for (const o of edgeObjs) if (o.element && o.visible) add(o, 4);
      boxes.sort((a, b) => a.rank - b.rank);
    }
    const { width, height } = labels.getSize();
    const q = V(0, 0, 0);
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const el = box.obj.element;

      // Only agent names (rank 3) move independently of the camera.
      if (box.obj.visible && (rebuild || box.rank === 3)) {
        let size = sizes.get(el);
        if (!size) {
          size = { w: el.offsetWidth, h: el.offsetHeight };
          if (size.w) sizes.set(el, size);
        }
        q.setFromMatrixPosition(box.obj.matrixWorld).project(camera);
        box.x = ((q.x + 1) / 2) * width - size.w / 2;
        box.y = ((1 - q.y) / 2) * height - size.h / 2;
        box.right = box.x + size.w;
        box.bottom = box.y + size.h;
      }
      // Cache the priority graph for stationary pairs. Lower priorities
      // still react when a moving name hides or reveals a preceding label.
      if (rebuild) {
        for (let j = 0; j < i; j++) {
          const other = boxes[j];
          if (box.rank === 3 || other.rank === 3 || overlaps(box, other)) box.blockers.push(other);
        }
      }
      if (!box.obj.visible) continue;
      const shown = !box.blockers.some(other => other.obj.visible && other.shown &&
        ((box.rank !== 3 && other.rank !== 3) || overlaps(box, other)));
      if (rebuild || shown !== box.shown) {
        el.classList.toggle('off', !shown);
        const stage = box.obj.userData.stage;
        if (stage) spots.set(stage, shown ? [box.x, box.y, box.right, box.bottom] : null);
      }
      box.shown = shown;
    }
  }

  const reframe = () => (focus ? leaveStage() : fit(true, 500));
  function zoomBy(f: number) {
    if (!camera || !controls) return;
    const off = camera.position.clone().sub(controls.target).multiplyScalar(f);
    const len = Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length()));
    camera.position.copy(controls.target.clone().add(off.setLength(len)));
    userMoved = true; trip = null; chase = null;
    controls.update();
    invalidate();
  }

  function frame(now: number) {
    if (!alive || !visible || document.hidden) return;
    let settling = false;
    if (trip) {
      const u = Math.min(1, (now - trip.start) / trip.dur), k = ease(Math.max(0, u));
      camera.position.lerpVectors(trip.p0, trip.p1, k); controls.target.lerpVectors(trip.t0, trip.t1, k);
      if (u >= 1) trip = null;
    }
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    if (chase) stepChase(now, dt);
    controls.update();
    if (ripples.length) stepRipples(now);
    if (focus && tubes.length && !reduced) {
      for (const t of tubes) if (t.material.map) t.material.map.offset.x = -(now / 1100) % 1;
    }
    if (queue.length && now >= nextAt) takeOff(now);
    if (flights.length) stepFlights(now);
    if (walk) stepWalk(now);
    for (const t of tokens.values()) {
      if (!t.live && t.mesh.rotation.y) t.mesh.rotation.y = 0;
      if (!t.flying && t.mesh.position.distanceToSquared(t.target) > (t.live ? 0.03 : 1e-5)) { t.mesh.position.lerp(t.target, reduced ? 1 : 0.18); settling = !reduced; }
      if (t.halo) { t.halo.position.copy(t.mesh.position); t.halo.visible = t.mesh.visible && (t.live || t.chk); }
    }
    // The steady motion says someone is at work: the road rolls, the cards whose run is open breathe and bob, and
    // rings leave their stage. Nobody at work, nothing moves.
    for (const s of stations.values()) s.ring.visible = !reduced && s.lane.live > 0;
    if (busy && !reduced) {
      resources.get('active').opacity = 0.36 + 0.14 * Math.sin(now / 520);
      for (const t of tokens.values()) if (t.live && t.halo) {
        if (!t.flying) { t.mesh.position.y = t.target.y + 0.07 + 0.05 * Math.sin(now / 420); t.mesh.rotation.y = now / 1400; }
      }
      for (const s of stations.values()) if (s.ring.visible) {
        const u = (now / 2200) % 1;
        s.ring.scale.setScalar(s.w * (0.5 + 0.55 * u)); s.ring.material.opacity = 0.6 * (1 - u) * Math.min(1, u * 6);
      }
      if (roadTex) roadTex.offset.x = -(now / 1600) % 1;
    }
    const far = camera.position.distanceTo(controls.target);
    // Mutating scene.fog directly makes Svelte rebuild the pipeline every frame.
    const fog = scene.fog;
    fog.near = far * 1.6 + 8; fog.far = far * 3 + 40;
    composer.render();
    if (changes.labelsChanged(scene, camera) || layoutDirty) {
      labels.render(scene, camera);
      declutter();
      layoutDirty = false;
    }
    // OrbitControls emits change throughout damping. Keep a clock only
    // for active animations, including the last landing and its ripple.
    if (trip || walk || chase || settling || queue.length || flights.length || ripples.length || (!reduced && (busy || (focus && tubes.length)))) {
      schedule.request();
    }
  }

  function pick(e: PointerEvent) {
    if (!renderer) return null;
    const r = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects([...tokens.values()].map((t) => t.mesh).filter((m) => m.visible), false)[0];
    return hit ? tokens.get(hit.object.userData.key) ?? null : null;
  }
  function pickEdge(): FlowEdge | null {
    if (!tubes.length || picked) return null;
    const hit = raycaster.intersectObjects(tubes, false)[0];
    return hit ? (hit.object.userData.edge as FlowEdge) : null;
  }
  function pickStage(ev: PointerEvent): string {
    const b = host.getBoundingClientRect(), x = ev.clientX - b.left, y = ev.clientY - b.top;
    for (const [k, q] of spots) if (q && stations.has(k) && x >= q[0] && x <= q[2] && y >= q[1] && y <= q[3]) return k;
    const hit = raycaster.intersectObjects([...stations.values()].map((s) => s.top), false)[0];
    return hit ? (hit.object.userData.stage as string) : '';
  }
  let hoverTube: any = null;
  let downAt = { x: 0, y: 0 };
  function onMove(e: PointerEvent) {
    const t = pick(e);
    const st = e.buttons ? hoverStage : pickStage(e);
    const ed = t || st ? null : pickEdge();
    host.style.cursor = t || st ? 'pointer' : ed ? 'help' : 'grab';
    if (st !== hoverStage) hoverStage = st;
    const r = host.getBoundingClientRect();
    edgeTip = ed ? { x: e.clientX - r.left, y: e.clientY - r.top, e: ed } : null;
    const tube = ed ? tubes.find((x) => x.userData.edge === ed) : null;
    if (tube !== hoverTube) {
      paintEdges();
      if (tube) tube.material.opacity = 1;
      hoverTube = tube; invalidate();
    }
    if (!t) { tip = null; return; }
    const c = titleOf(t.row);
    tip = { x: e.clientX - r.left, y: e.clientY - r.top, key: c.key || String(t.row.key ?? ''), text: c.text, who: agentOf(t.row) || checksOf(t.row), stage: human(t.stage) };
  }
  function onUp(e: PointerEvent) {
    if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return; // a drag turned the view
    const t = pick(e);
    if (t) { pickToken(String(t.row.key ?? '')); tip = null; return; }
    if (picked) { closeCard(); return; }
    const st = pickStage(e);
    if (st && st !== focus) focusStage(st); else leaveStage();
  }
  $: if (scene) paintEdges(picked, hoverStage);

  const when = (at: string) => {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(nl ? 'nl' : en ? 'en' : 'es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };
  function ago(at: string, _t: number) {
    const s = Math.max(0, (Date.now() - Date.parse(at)) / 1000);
    if (s < 10) return nl ? 'nu' : en ? 'now' : 'ahora';
    if (s < 60) return nl ? `${Math.round(s)} s geleden` : en ? `${Math.round(s)} s ago` : `hace ${Math.round(s)} s`;
    if (s < 3600) return nl ? `${Math.round(s / 60)} min geleden` : en ? `${Math.round(s / 60)} min ago` : `hace ${Math.round(s / 60)} min`;
    return when(at);
  }
  const kindText = (k: EdgeKind | 'new') => ({
    next: nl ? 'door naar de volgende fase' : en ? 'on to the next stage' : 'avanzó a la etapa siguiente',
    skip: nl ? 'fasen overgeslagen' : en ? 'jumped over stages' : 'saltó etapas',
    back: nl ? 'teruggegaan (rework)' : en ? 'went back (rework)' : 'volvió atrás (rework)',
    stop: nl ? 'gestopt: wacht op iemand' : en ? 'stopped: waits on someone' : 'se detuvo: espera a alguien',
    resume: nl ? 'terug in de flow' : en ? 'back into the flow' : 'volvió al flujo',
    new: nl ? 'nieuw op het bord' : en ? 'new on the board' : 'nuevo en el tablero',
  })[k];
  const toneOfKind = (k: EdgeKind | 'new') => (k === 'new' ? GOLD : EDGE_TONE[k]);

  onMount(async () => {
    let lib: any;
    try {
      lib = await Promise.all([
        import('three'),
        import('three/examples/jsm/controls/OrbitControls.js'),
        import('three/examples/jsm/geometries/RoundedBoxGeometry.js'),
        import('three/examples/jsm/renderers/CSS2DRenderer.js'),
        import('three/examples/jsm/postprocessing/EffectComposer.js'),
        import('three/examples/jsm/postprocessing/RenderPass.js'),
        import('three/examples/jsm/postprocessing/UnrealBloomPass.js'),
        import('three/examples/jsm/postprocessing/OutputPass.js'),
      ]);
    } catch { if (alive) dispatch('fail'); return; } // offline, or a stale bundle: the board shows instead of a black box
    const [three, { OrbitControls }, { RoundedBoxGeometry }, css2d, { EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }] = lib;
    T = three;
    if (!alive) return;
    CSS2DObject = css2d.CSS2DObject;
    try { renderer = new T.WebGLRenderer({ antialias: true, powerPreference: 'low-power' }); } catch { dispatch('fail'); return; }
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
    scene.add(new T.HemisphereLight(0xc7d6ff, 0x1a1f2b, 1.5));
    scene.add(new T.AmbientLight(0xffffff, 0.35));
    const key = new T.DirectionalLight(0xffe6c0, 1.5);
    key.position.set(-8, 14, 10);
    scene.add(key);
    const rim = new T.DirectionalLight(0x6fa8ff, 0.4);
    rim.position.set(10, 6, -14);
    scene.add(rim);
    glowTex = radialTexture(); roadTex = stripTexture('road'); dashTex = stripTexture('dash');
    ringGeo = new T.RingGeometry(0.93, 1, 48);
    const floorG = new T.PlaneGeometry(240, 240), floorM = new T.MeshLambertMaterial({ color: 0x080a0e });
    const floor = new T.Mesh(floorG, floorM);
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.075;
    scene.add(floor);
    const grid = new T.GridHelper(240, 240, 0x3a2f12, 0x121821);
    grid.position.y = -0.07;
    grid.material.transparent = true; grid.material.opacity = 0.55;
    scene.add(grid);
    // A wide, faint gold light under the whole floor plan: where the work is.
    const haloM = new T.MeshBasicMaterial({ map: glowTex, color: 0x5b7cff, transparent: true, opacity: 0.07, blending: T.AdditiveBlending, depthWrite: false });
    const haloG = new T.PlaneGeometry(46, 22);
    const under = new T.Mesh(haloG, haloM);
    under.rotation.x = -Math.PI / 2; under.position.set(0, -0.068, ROW);
    scene.add(under);
    tokenGeo = new RoundedBoxGeometry(0.34, 0.12, 0.34, 3, 0.05);
    ghostGeo = new T.SphereGeometry(0.2, 20, 14);
    const w = host.clientWidth || 800, h = host.clientHeight || 400;
    // The composer draws off screen, where the canvas's own antialias does not reach: without samples every edge is a saw.
    composer = new EffectComposer(renderer, new T.WebGLRenderTarget(w, h, { type: T.HalfFloatType, samples: 4 }));
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new T.Vector2(w, h), 0.42, 0.45, 0.85);
    prepareBloom(bloom);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    raycaster = new T.Raycaster();
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = true; controls.screenSpacePanning = true; controls.enableZoom = true; controls.zoomSpeed = 0.8; controls.enableDamping = true;
    controls.addEventListener('start', () => { userMoved = true; trip = null; chase = null; });
    controls.minPolarAngle = 0.25; controls.maxPolarAngle = 1.25; controls.minAzimuthAngle = -0.8; controls.maxAzimuthAngle = 0.8;
    disposables.push(floorG, floorM, grid.geometry, grid.material, haloG, haloM, tokenGeo, ghostGeo, glowTex, roadTex, dashTex, ringGeo);
    resize();
    build(pipe);
    fit();
    if (!reduced) { // comes in from above and behind, once
      const p1 = camera.position.clone(), t1 = controls.target.clone();
      camera.position.copy(t1.clone().add(p1.clone().sub(t1).multiplyScalar(1.45)).add(V(-5, 3, 0)));
      glide(p1, t1, 1300);
    }
    controls.addEventListener('change', invalidate);
    document.addEventListener('visibilitychange', invalidate);
    renderer.domElement.addEventListener('webglcontextrestored', invalidate);
    io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; invalidate(); });
    io.observe(host);
    ro = new ResizeObserver(resize);
    ro.observe(host);
    clock = setInterval(() => (tick = Date.now()), 15_000);
    invalidate();
  });

  onDestroy(() => {
    alive = false;
    schedule.dispose();
    document.removeEventListener('visibilitychange', invalidate);
    controls?.removeEventListener('change', invalidate);
    renderer?.domElement.removeEventListener('webglcontextrestored', invalidate);
    io?.disconnect(); ro?.disconnect();
    if (clock) clearInterval(clock);
    controls?.dispose();
    for (const f of flights) for (const o of [f.ball, f.halo, f.ringA, f.ringB, ...f.trail]) o?.material.dispose();
    for (const q of ripples) q.mesh.material.dispose();
    for (const resource of resources.values()) resource.dispose();
    for (const d of edgeTrash) d?.dispose?.();
    for (const d of stationTrash) d?.dispose?.();
    for (const d of disposables) d?.dispose?.();
    for (const m of materials.values()) m.dispose();
    if (scene) { endWalk(); clearRoute(); }
    for (const pass of composer?.passes ?? []) pass.dispose?.();
    composer?.dispose?.();
    if (renderer) { renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove(); }
    labels?.domElement.remove();
  });
</script>

<svelte:window on:keydown|capture={onKey} />
<div class="p3">
<div class="p3-view" role="group" aria-label={nl ? "3D-weergave" : en ? "3D view" : "Vista 3D"} bind:this={host} on:contextmenu|preventDefault on:pointermove={onMove} on:pointerleave={() => { tip = null; edgeTip = null; hoverStage = ''; }} on:pointerdown={(e) => (downAt = { x: e.clientX, y: e.clientY })} on:pointerup={onUp}>
  <div class="p3-legend" aria-hidden="true">
    <span><i style="--c:{LIVE}"></i>{nl ? 'nu in behandeling' : en ? 'worked now' : 'trabajando ahora'}</span>
    <span><i style="--c:{CHK}"></i>{nl ? 'checks' : en ? 'checks' : 'chequeos'}</span>
    {#if edges.length}
      <span class="p3-sep"></span>
      <span><b style="--c:{EDGE_TONE.next}"></b>{nl ? 'vooruit' : en ? 'forward' : 'avanza'}</span>
      <span><b style="--c:{EDGE_TONE.back}"></b>{nl ? 'terug' : en ? 'back' : 'vuelve atrás'}</span>
      <span><b style="--c:{EDGE_TONE.skip}"></b>{nl ? 'slaat over' : en ? 'skips' : 'salta'}</span>
      <span><b style="--c:{EDGE_TONE.stop}"></b>{nl ? 'stopt' : en ? 'stops' : 'se detiene'}</span>
      <span><b style="--c:{EDGE_TONE.resume}"></b>{nl ? 'gedeblokkeerd' : en ? 'unblocked' : 'se destraba'}</span>
      <span class="p3-sep"></span>
      <span class="p3-note">{nl ? 'boog: gezette stap · bal: lopende verplaatsing' : en ? 'arc: a step taken · ball: a move happening' : 'arco: paso registrado · bolita: movimiento real'}</span>
    {/if}
  </div>
  <div class="p3-ctl" on:pointerdown|stopPropagation on:pointerup|stopPropagation>
    <button on:click={() => zoomBy(0.8)} title={nl ? 'Inzoomen' : en ? 'Zoom in' : 'Acercar'} aria-label={nl ? 'Inzoomen' : en ? 'Zoom in' : 'Acercar'}>+</button>
    <button on:click={() => zoomBy(1.25)} title={nl ? 'Uitzoomen' : en ? 'Zoom out' : 'Alejar'} aria-label={nl ? 'Uitzoomen' : en ? 'Zoom out' : 'Alejar'}>−</button>
    <button on:click={reframe} title={nl ? 'Alles opnieuw in beeld' : en ? 'Frame it all again' : 'Volver a encuadrar'} aria-label={nl ? 'Alles opnieuw in beeld' : en ? 'Frame it all again' : 'Volver a encuadrar'}>⤢</button>
  </div>

  {#if edges.length && !focus && (allFlow || hiddenRoads > 0)}
    <button class="p3-all" class:on={allFlow} on:pointerdown|stopPropagation on:pointerup|stopPropagation
            on:click={() => { allFlow = !allFlow; edgeSig = ''; build(pipe); }}>
      {allFlow ? (nl ? 'Alleen hoofdroutes' : en ? 'Main roads only' : 'Solo lo principal') : (nl ? `De hele flow (+${hiddenRoads})` : en ? `All the flow (+${hiddenRoads})` : `Todo el flujo (+${hiddenRoads})`)}
    </button>
  {/if}
  <div class="p3-hint" aria-hidden="true">{nl ? 'klik op een fase: ga ernaartoe · wiel: zoomen · slepen: draaien · rechts slepen: verplaatsen' : en ? 'click a stage: go to it · wheel: zoom · drag: turn · right drag: move' : 'clic en una etapa: ir a ella · rueda: zoom · arrastrar: girar · botón derecho: mover'}</div>
  {#if edgeTip}
    {@const e = edgeTip.e}
    <div class="p3-tip" style="left:{edgeTip.x}px; top:{edgeTip.y}px; --c:{EDGE_TONE[e.kind]}">
      <b class="p3-edge">{human(e.from)} → {human(e.to)}</b>
      <div><strong>{e.n}</strong> {e.n === 1 ? (nl ? 'keer' : en ? 'time' : 'vez') : (nl ? 'keer' : en ? 'times' : 'veces')} · {kindText(e.kind)}</div>
      {#if e.keys.length}<div class="p3-keys">{e.keys.join(' · ')}{e.n > e.keys.length ? ' …' : ''}</div>{/if}
      {#if e.last}<div class="p3-keys">{nl ? 'laatste' : en ? 'last' : 'última'}: {when(e.last)}</div>{/if}
    </div>
  {/if}
  {#if focusLane && !picked}
    <div class="p3-card p3-stage" style="--c:{toneOf(focusLane)}" on:pointerdown|stopPropagation on:pointerup|stopPropagation on:wheel|stopPropagation>
      <div class="p3-card-h"><strong>{focusLane.total}</strong><b>{human(focusLane.column)}</b>
        <button class="p3-x" on:click={leaveStage} aria-label={nl ? 'Terug naar de hele flow' : en ? 'Back to the whole flow' : 'Volver a todo el flujo'}>×</button></div>
      <div class="p3-sum">
        <span>{nl ? 'binnengekomen' : en ? 'came in' : 'entraron'} <b>{focusSum.in}</b></span><span>{nl ? 'vertrokken' : en ? 'went out' : 'salieron'} <b>{focusSum.out}</b></span>
        {#if focusSum.back}<span class="back">↩ {nl ? 'teruggestuurd' : en ? 'sent back' : 'devueltos'} <b>{focusSum.back}</b></span>{/if}
      </div>
      {#if focusRows.length}
        <ul class="p3-list">
          {#each focusRows as w, i (`${w.key}:${i}`)}
            <li><button on:click={() => pickToken(w.key)} title={w.text}>
              <span class="k"><b>{short(w.key)}</b>{#if w.since}<time>{span(Date.now() - w.since)}</time>{/if}</span>
              <span class="t">{w.text || partOf(w.key)}</span>
              {#if w.who}<span class="w">● {w.who}</span>{/if}
            </button></li>
          {/each}
        </ul>
        {#if focusLane.total > focusRows.length}<div class="p3-keys">+{focusLane.total - focusRows.length} {nl ? 'meer hier niet geladen' : en ? 'more not loaded here' : 'más sin cargar acá'}</div>{/if}
      {:else}
        <div class="p3-keys">{nl ? 'Hier staan nu geen kaarten.' : en ? 'No cards here now.' : 'No hay tarjetas acá ahora.'}</div>
      {/if}
    </div>
  {/if}
  {#if picked}
    <div class="p3-card" bind:this={cardEl} on:pointerdown|stopPropagation on:pointerup|stopPropagation>
      <div class="p3-card-h"><b>{picked.key}</b><em>{human(picked.steps[reached + 1] ? picked.steps[reached].s : picked.stage)}</em>
        <button class="p3-x" on:click={closeCard} aria-label={nl ? 'Sluiten' : en ? 'Close' : 'Cerrar'}>×</button></div>
      <div class="p3-card-t">{picked.text}</div>
      {#if picked.who}<div class="p3-whoc">● {picked.who}</div>{/if}
      {#if picked.steps.length > 1}
        <ol class="p3-steps">
          {#each picked.steps as st, i (i)}
            <li class:now={i === reached} class:ahead={i > reached}><span>{human(st.s)}</span>{#if st.at}<time>{when(st.at)}</time>{/if}</li>
          {/each}
        </ol>
      {:else}
        <div class="p3-keys">{nl ? 'Nog geen route vastgelegd.' : en ? 'No route recorded yet.' : 'Todavía sin recorrido registrado.'}</div>
      {/if}
      <button class="p3-open" on:click={() => picked && dispatch('open', pickedKey)}>{nl ? 'Details openen' : en ? 'Open detail' : 'Abrir detalle'}</button>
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

<div class="p3-feed">
  <div class="p3-feed-h"><span class:on={flyingIds.size > 0 || feed.some((e) => !e.replay && Date.now() - Date.parse(e.at) < 20_000)}></span>{nl ? 'Verplaatsingen' : en ? 'Movements' : 'Movimientos'}</div>
  {#if feed.length}
    <ol>
      {#each stripOf(feed, flyingIds) as ev (ev.id)}
        <li class:replay={ev.replay} class:fly={flyingIds.has(ev.id)} class:wait={waitingIds.has(ev.id)} style="--c:{toneOfKind(ev.kind)}">
          <button on:click={() => { cameFrom = ''; pickToken(ev.key); }} title="{ev.key} · {kindText(ev.kind)}{ev.replay ? (nl ? ' · herhaling van een vastgelegde stap' : en ? ' · replay of a recorded step' : ' · repetición de un paso registrado') : ''}">
            <span class="k"><b>{short(ev.key)}</b><time>{flyingIds.has(ev.id) ? (nl ? 'onderweg' : en ? 'moving' : 'en vuelo') : waitingIds.has(ev.id) ? (nl ? 'in wachtrij' : en ? 'queued' : 'en cola') : ev.replay ? '↺ ' + when(ev.at) : ago(ev.at, tick)}</time></span>
            <span class="s">{#if ev.from}{human(ev.from)} <i>→</i> {/if}{human(ev.to)}</span>
          </button>
        </li>
      {/each}
    </ol>
  {:else}
    <p>{nl ? 'Er is nog niets verplaatst.' : en ? 'Nothing has moved yet.' : 'Nada se movió todavía.'}</p>
  {/if}
</div>
</div>

<style>
  .p3 { position: relative; height: clamp(340px, 68vh, 940px); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column;
    background: #07090c; border: 1px solid color-mix(in srgb, #FBBF24 16%, var(--border));
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .02), 0 30px 60px -40px #000; }
  .p3-view { position: relative; flex: 1; min-height: 0; overflow: hidden; cursor: grab; touch-action: none; }
  .p3 :global(canvas) { display: block; width: 100%; height: 100%; }
  .p3 :global(.p3-labels) { position: absolute; inset: 0; z-index: 0; pointer-events: none; }
  .p3 :global(.p3-labels > div) { pointer-events: none; transition: opacity .18s; }
  .p3 :global(.p3-labels > div.off) { opacity: 0; }

  /* Stage labels: the count is the headline, the name under it, who is at work in green. */
  .p3 :global(.p3-st) { display: flex; flex-direction: column; align-items: center; gap: 1px; text-align: center; transform: translateY(6px);
    font-family: 'Manrope', system-ui, sans-serif; text-shadow: 0 2px 10px #000, 0 0 2px #000; }
  .p3 :global(.p3-st b) { font: 800 22px/1 'Manrope', system-ui, sans-serif; color: #fff; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
  .p3 :global(.p3-st span) { font: 800 11px/1.3 'Manrope', system-ui, sans-serif; letter-spacing: .09em; text-transform: uppercase; color: var(--c); white-space: nowrap; }
  .p3 :global(.p3-st em) { font: 700 10.5px/1.3 'Manrope', system-ui, sans-serif; font-style: normal; color: #6EE7B7; white-space: nowrap; }
  .p3 :global(.p3-st em.wait) { color: #FDA4AF; }
  .p3 :global(.p3-st.p3-none span) { color: color-mix(in srgb, var(--c) 45%, #9aa3b2); letter-spacing: .06em; font-size: 10px; }
  .p3 :global(.p3-st.stuck b) { color: color-mix(in srgb, var(--c) 30%, #fff); }
  .p3 :global(.p3-el) { padding: 1px 6px; border-radius: 999px; font: 800 10px/1.4 'Manrope', system-ui, sans-serif; color: var(--c);
    background: rgba(7, 9, 12, .82); border: 1px solid color-mix(in srgb, var(--c) 55%, transparent); white-space: nowrap; }
  .p3 :global(.p3-who) { padding: 1px 6px; border-radius: 6px; font: 700 9.5px/1.4 'Manrope', system-ui, sans-serif; color: #A7F3D0;
    background: rgba(6, 30, 22, .85); border: 1px solid rgba(52, 211, 153, .5); white-space: nowrap; max-width: 170px; overflow: hidden; text-overflow: ellipsis; }
  /* The stages a ball leaves from and goes to. No padding: the size of a name is measured once, to keep names apart. */
  .p3 :global(.p3-st.from span), .p3 :global(.p3-st.to span) { border-radius: 3px; text-shadow: none; }
  .p3 :global(.p3-st.from span) { color: #fff; background: color-mix(in srgb, var(--c) 40%, #0b0e13); box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 40%, #0b0e13); }
  .p3 :global(.p3-st.to span) { color: #0b0e13; background: var(--c); box-shadow: 0 0 0 4px var(--c), 0 0 18px 2px var(--c); }
  .p3 :global(.p3-fl) { padding: 4px 10px; border-radius: 8px; font: 800 11.5px/1.4 'Manrope', system-ui, sans-serif; color: #e5e7eb; white-space: nowrap;
    background: rgba(7, 9, 12, .9); border: 1px solid var(--c); box-shadow: 0 0 14px -2px var(--c); }
  .p3 :global(.p3-fl b) { font: 800 13px 'JetBrains Mono', ui-monospace, monospace; color: var(--c); margin-right: 5px; }
  .p3 :global(.p3-fl s) { text-decoration: none; color: var(--c); }
  .p3 :global(.p3-fl i) { font-style: normal; color: #9ca3af; margin-right: 4px; }
  .p3 :global(.p3-fl.landed) { background: var(--c); color: #0b0e13; }
  .p3 :global(.p3-fl.landed b), .p3 :global(.p3-fl.landed s), .p3 :global(.p3-fl.landed i) { color: #0b0e13; }
  .p3 :global(.p3-fl.landed::before) { content: '✓ '; }
  .p3 :global(.p3-fl.replay) { opacity: .85; border-style: dashed; box-shadow: none; }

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
  .p3-hint { position: absolute; left: 50%; transform: translateX(-50%); bottom: 10px; pointer-events: none; font: 600 10px 'Manrope', sans-serif; color: #7b8494; }

  /* What really moved, newest first: its own strip, so it never covers a stage. */
  .p3-feed { flex: none; display: flex; align-items: center; gap: 12px; min-height: 50px; padding: 6px 12px; background: #0b0e13;
    border-top: 1px solid rgba(255, 255, 255, .07); font: 600 11px/1.35 'Manrope', sans-serif; color: #cbd5e1; }
  .p3-feed-h { display: flex; align-items: center; gap: 6px; font: 800 11px 'Manrope', sans-serif; color: #FCD34D; }
  .p3-feed-h span { width: 6px; height: 6px; border-radius: 50%; background: #4b5563; }
  .p3-feed-h span.on { background: #34D399; box-shadow: 0 0 8px #34D399; }
  .p3-feed ol { flex: 1; min-width: 0; list-style: none; margin: 0; padding: 0; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 6px; }
  .p3-feed li { min-width: 0; animation: p3-in .35s ease-out; }
  .p3-feed li button { width: 100%; display: flex; flex-direction: column; gap: 1px; padding: 4px 8px; border-radius: 8px; cursor: pointer; text-align: left; font: inherit; color: inherit;
    background: color-mix(in srgb, var(--c) 10%, #0b0e13); border: 1px solid color-mix(in srgb, var(--c) 35%, transparent); }
  .p3-feed li button:hover { background: color-mix(in srgb, var(--c) 20%, #0b0e13); }
  .p3-feed li button:focus-visible, .p3-list button:focus-visible { outline: 2px solid #FBBF24; outline-offset: 1px; }
  .p3-feed .k, .p3-list .k { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; white-space: nowrap; overflow: hidden; }
  .p3-feed .k b, .p3-list .k b { font: 800 11px 'JetBrains Mono', ui-monospace, monospace; color: var(--c); }
  .p3-feed time, .p3-list time { font: 600 10px 'JetBrains Mono', ui-monospace, monospace; color: #8b94a5; }
  .p3-feed .s { font-size: 10.5px; color: #d1d5db; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .p3-feed .s::first-letter { text-transform: uppercase; }
  .p3-feed .s i { font-style: normal; color: var(--c); }
  .p3-feed li button { transition: background .3s, border-color .3s, opacity .3s; }
  .p3-feed li.replay button { border-style: dashed; opacity: .8; }
  .p3-feed li.wait button { opacity: .55; }
  .p3-feed li.fly button { opacity: 1; background: color-mix(in srgb, var(--c) 34%, #0b0e13); border-color: var(--c); box-shadow: 0 0 14px -4px var(--c); }
  .p3-feed li.fly time, .p3-feed li.fly .s { color: #fff; }
  .p3-feed p { margin: 0; color: #8b94a5; }
  @keyframes p3-in { from { opacity: 0; transform: translateX(-14px); } }
  @media (prefers-reduced-motion: reduce) { .p3-feed li { animation: none; } }

  .p3-stage { border-color: color-mix(in srgb, var(--c) 50%, transparent) !important; }
  .p3-stage .p3-card-h strong { font: 800 22px/1 'Manrope', sans-serif; color: #fff; }
  .p3-stage .p3-card-h b { flex: 1; font: 800 13px 'Manrope', sans-serif; color: var(--c); text-transform: capitalize; }
  .p3-sum { display: flex; flex-wrap: wrap; gap: 4px 10px; margin: 6px 0 8px; color: #9aa3b2; }
  .p3-sum b { color: #e5e7eb; font-variant-numeric: tabular-nums; }
  .p3-sum .back { color: #FDBA74; }
  .p3-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .p3-list button { width: 100%; display: flex; flex-direction: column; gap: 1px; padding: 5px 8px; border-radius: 7px; cursor: pointer; text-align: left; font: inherit; color: inherit;
    background: rgba(255, 255, 255, .035); border: 1px solid rgba(255, 255, 255, .06); }
  .p3-list button:hover { background: color-mix(in srgb, var(--c) 16%, transparent); border-color: color-mix(in srgb, var(--c) 45%, transparent); }
  .p3-list .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #cbd5e1; }
  .p3-list .w { color: #6EE7B7; font-weight: 700; }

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
  .p3-card { position: absolute; left: 12px; top: 34px; width: 270px; max-height: calc(100% - 46px); overflow: auto; z-index: 3; padding: 10px 11px; border-radius: 10px;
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
  .p3-steps li { transition: color .3s, opacity .3s; }
  .p3-steps li.ahead { opacity: .35; }
  .p3-steps li.now { color: #FCD34D; font-weight: 800; }
  .p3-steps li.now::before { background: #FBBF24; box-shadow: 0 0 6px #FBBF24; }
  .p3-steps time { text-transform: none; letter-spacing: 0; color: #6b7280; font: 600 10px 'JetBrains Mono', ui-monospace, monospace; }
  .p3-open { width: 100%; margin-top: 6px; height: 26px; border: 0; border-radius: 7px; cursor: pointer; font: 800 11px 'Manrope', sans-serif; color: #1a1406;
    background: linear-gradient(180deg, #FCD34D, #F59E0B); }
  .p3-open:focus-visible { outline: 2px solid #FBBF24; outline-offset: 2px; }
</style>
