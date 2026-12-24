/**
 * One-hand trackpad navigation: two fingers slide the world, a pinch zooms at
 * the cursor, twisting two fingers (Safari / the desktop app) or Shift + two
 * fingers turns the view, and a double tap flies there. A mouse wheel is left
 * to OrbitControls, which zooms with it.
 *
 * Inertia is not simulated: macOS keeps sending wheel events after the fingers
 * lift, so moving the camera 1:1 with them already glides.
 */

export type ScrollMode = 'auto' | 'trackpad' | 'mouse';
export const SCROLL_MODES: ScrollMode[] = ['auto', 'trackpad', 'mouse'];
const LS_SCROLL = 'agentworld:scroll-mode';

export function loadScrollMode(): ScrollMode {
  try {
    const saved = localStorage.getItem(LS_SCROLL) as ScrollMode | null;
    return saved && SCROLL_MODES.includes(saved) ? saved : 'auto';
  } catch { return 'auto'; }
}
export function saveScrollMode(mode: ScrollMode): void {
  try { localStorage.setItem(LS_SCROLL, mode); } catch { /* private mode: lasts this visit */ }
}

export interface WheelLike {
  deltaX: number; deltaY: number; deltaMode: number;
  /** Legacy, but the best hint there is: absent in some browsers. */
  wheelDeltaY?: number;
}

/** What macOS browsers report for one unit of a mouse wheel. */
const MAC_WHEEL_STEP = 4.000244140625;

/**
 * Browsers do not say which device scrolled. A wheel gives itself away by
 * scrolling in lines, in fractional steps of its own unit, or with a legacy
 * delta that is not the pixels × -3 of a trackpad. When in doubt: trackpad.
 */
export function looksLikeMouse(e: WheelLike): boolean {
  if (e.deltaMode !== 0) return true;
  if (e.deltaX !== 0 && e.deltaY !== 0) return false;
  const d = Math.abs(e.deltaY || e.deltaX);
  if (d === 0) return false;
  const steps = d / MAC_WHEEL_STEP;
  if (!Number.isInteger(d) && Math.abs(steps - Math.round(steps)) < 1e-4) return true;
  return !!e.wheelDeltaY && Math.abs(e.wheelDeltaY + 3 * e.deltaY) > 1.5;
}

interface Point { x: number; y: number; z: number }

/** Slides camera and target over the floor so the ground follows the fingers. */
export function slideOverFloor(camera: Point, target: Point, dxPx: number, dyPx: number, fovDeg: number, viewHeight: number): void {
  const ox = camera.x - target.x, oy = camera.y - target.y, oz = camera.z - target.z;
  const flat = Math.hypot(ox, oz), dist = Math.hypot(flat, oy);
  if (!flat || !dist || !viewHeight) return;
  const perPx = (2 * dist * Math.tan((fovDeg * Math.PI) / 360)) / viewHeight;
  // Towards the bottom of the screen the floor is foreshortened by the tilt.
  const down = (dyPx * perPx) / Math.max(0.3, Math.abs(oy) / dist), right = dxPx * perPx;
  const bx = ox / flat, bz = oz / flat;
  const mx = bz * right + bx * down, mz = -bx * right + bz * down;
  camera.x += mx; target.x += mx; camera.z += mz; target.z += mz;
}

/** Scales the view around `at`, which stays under the cursor. `factor` < 1 comes closer. */
export function zoomAt(camera: Point, target: Point, at: Point, factor: number, min: number, max: number): void {
  const dist = Math.hypot(camera.x - target.x, camera.y - target.y, camera.z - target.z);
  if (!dist) return;
  const f = Math.min(max, Math.max(min, dist * factor)) / dist;
  for (const p of [camera, target]) {
    p.x = at.x + (p.x - at.x) * f; p.y = at.y + (p.y - at.y) * f; p.z = at.z + (p.z - at.z) * f;
  }
}

/**
 * Holds the view over the building: a strong flick must not lose it. A view that
 * was already outside (`from`) is not pulled back, only kept from going further.
 */
export function keepInside(camera: Point, target: Point, from: { x: number; z: number }, b: { minX: number; maxX: number; minZ: number; maxZ: number }): void {
  const dx = Math.min(Math.max(b.maxX, from.x), Math.max(Math.min(b.minX, from.x), target.x)) - target.x;
  const dz = Math.min(Math.max(b.maxZ, from.z), Math.max(Math.min(b.minZ, from.z), target.z)) - target.z;
  if (!Number.isFinite(dx) || !Number.isFinite(dz)) return;
  target.x += dx; camera.x += dx; target.z += dz; camera.z += dz;
}

export interface TrackpadHandlers {
  mode(): ScrollMode;
  /** False leaves the event alone (a label with its own scrolling list, a followed agent). */
  accepts(target: EventTarget | null): boolean;
  /** Pixels scrolled, right and down positive. */
  pan(dx: number, dy: number): void;
  zoom(factor: number, clientX: number, clientY: number): void;
  /** Radians. */
  rotate(yaw: number, pitch: number, clientX: number, clientY: number): void;
}

const ROTATE_PER_PX = 0.005;
/** A pinch always twists a little: turn only once it is clearly on purpose. */
const TWIST_DEADZONE = 8;

/** Safari's own event, which no DOM typings carry. */
interface GestureLike extends Event { scale: number; rotation: number; clientX: number; clientY: number }

/** Listens in the capture phase, ahead of OrbitControls and the labels. Returns the cleanup. */
export function attachTrackpad(el: HTMLElement, h: TrackpadHandlers): () => void {
  let gesture: { scale: number; rotation: number; turning: boolean } | null = null;
  const claim = (e: Event) => { e.preventDefault(); e.stopPropagation(); };

  const onWheel = (e: WheelEvent) => {
    if (h.mode() === 'mouse' || !h.accepts(e.target)) return;
    if (gesture) { claim(e); return; }
    if (e.ctrlKey) { // Chrome and Firefox report a pinch as Ctrl + wheel
      claim(e);
      const d = Math.max(-25, Math.min(25, e.deltaMode ? e.deltaY * 16 : e.deltaY));
      h.zoom(Math.exp(d * 0.01), e.clientX, e.clientY);
      return;
    }
    if (h.mode() === 'auto' && looksLikeMouse(e as WheelLike)) return;
    claim(e);
    const k = e.deltaMode ? 16 : 1, dx = e.deltaX * k, dy = e.deltaY * k;
    if (e.shiftKey) h.rotate(dx * ROTATE_PER_PX, dy * ROTATE_PER_PX, e.clientX, e.clientY);
    else h.pan(dx, dy);
  };
  const onStart = (ev: Event) => {
    if (h.mode() === 'mouse' || !h.accepts(ev.target)) return;
    claim(ev);
    gesture = { scale: 1, rotation: 0, turning: false };
  };
  const onChange = (ev: Event) => {
    if (!gesture) return;
    claim(ev);
    const e = ev as GestureLike;
    if (e.scale > 0) { h.zoom(gesture.scale / e.scale, e.clientX, e.clientY); gesture.scale = e.scale; }
    if (!gesture.turning && Math.abs(e.rotation) > TWIST_DEADZONE) { gesture.turning = true; gesture.rotation = e.rotation; }
    if (gesture.turning) {
      h.rotate(((e.rotation - gesture.rotation) * Math.PI) / 180, 0, e.clientX, e.clientY);
      gesture.rotation = e.rotation;
    }
  };
  const onEnd = (ev: Event) => { if (gesture) { claim(ev); gesture = null; } };

  const opts = { capture: true, passive: false };
  const all: Array<[string, (e: any) => void]> = [['wheel', onWheel], ['gesturestart', onStart], ['gesturechange', onChange], ['gestureend', onEnd]];
  for (const [name, fn] of all) el.addEventListener(name, fn, opts);
  return () => { for (const [name, fn] of all) el.removeEventListener(name, fn, opts); };
}
