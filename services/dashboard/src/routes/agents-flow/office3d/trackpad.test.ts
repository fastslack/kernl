import { describe, it, expect } from 'bun:test';
import * as THREE from 'three';
import { attachTrackpad, keepInside, looksLikeMouse, slideOverFloor, zoomAt, type ScrollMode } from './trackpad.js';

const view = () => {
  const cam = new THREE.PerspectiveCamera(35, 1.5, 0.5, 600), target = new THREE.Vector3(3, 0, -4);
  cam.position.set(33, 34, 26);
  const look = () => { cam.lookAt(target); cam.updateMatrixWorld(); };
  look();
  return { cam, target, look };
};
/** Where a floor point falls on an 1200 × 800 screen. */
const px = (cam: THREE.Camera, p: THREE.Vector3) => { const v = p.clone().project(cam); return { x: (v.x + 1) * 600, y: (1 - v.y) * 400 }; };

describe('looksLikeMouse', () => {
  it('knows a wheel by its lines, its steps or its legacy delta', () => {
    expect(looksLikeMouse({ deltaX: 0, deltaY: 3, deltaMode: 1 })).toBe(true);
    expect(looksLikeMouse({ deltaX: 0, deltaY: -4.000244140625, deltaMode: 0, wheelDeltaY: 12 })).toBe(true);
    expect(looksLikeMouse({ deltaX: 0, deltaY: 100, deltaMode: 0, wheelDeltaY: -120 })).toBe(true);
  });
  it('takes the rest for a trackpad', () => {
    expect(looksLikeMouse({ deltaX: 0, deltaY: 4, deltaMode: 0, wheelDeltaY: -12 })).toBe(false);
    expect(looksLikeMouse({ deltaX: 7, deltaY: 0, deltaMode: 0, wheelDeltaY: 0 })).toBe(false);
    expect(looksLikeMouse({ deltaX: 2, deltaY: -9, deltaMode: 0 })).toBe(false);
  });
});

describe('camera moves', () => {
  it('slides the floor with the fingers, 1:1, at the same height', () => {
    const { cam, target, look } = view(), spot = target.clone(), y = cam.position.y;
    slideOverFloor(cam.position, target, 20, 10, 35, 800); look();
    const p = px(cam, spot);
    expect(Math.abs(p.x - 580)).toBeLessThan(1);
    expect(Math.abs(p.y - 390)).toBeLessThan(1);
    expect(cam.position.y).toBe(y);
  });
  it('zooms with the point under the cursor held still', () => {
    const { cam, target, look } = view(), at = new THREE.Vector3(9, 0, 2), before = px(cam, at);
    zoomAt(cam.position, target, at, 0.5, 2, 300); look();
    const after = px(cam, at);
    expect(after.x).toBeCloseTo(before.x, 3);
    expect(after.y).toBeCloseTo(before.y, 3);
  });
  it('stops at the zoom limits and at the edge of the world', () => {
    const { cam, target } = view();
    zoomAt(cam.position, target, target.clone(), 0.0001, 2, 300);
    expect(cam.position.distanceTo(target)).toBeCloseTo(2, 5);
    target.x += 900; cam.position.x += 900;
    const world = { minX: -10, maxX: 10, minZ: -10, maxZ: 10 };
    keepInside(cam.position, target, { x: 25, z: 0 }, world);
    expect(target.x).toBe(25); // was already outside: no jump back
    keepInside(cam.position, target, { x: 0, z: 0 }, world);
    expect(target.x).toBe(10);
    expect(cam.position.distanceTo(target)).toBeCloseTo(2, 5);
  });
});

describe('attachTrackpad', () => {
  const setup = (mode: ScrollMode) => {
    const el = new EventTarget(), calls: any[] = [];
    const off = attachTrackpad(el as HTMLElement, {
      mode: () => mode, accepts: () => true,
      pan: (...a) => calls.push(['pan', ...a]), zoom: (f) => calls.push(['zoom', f]), rotate: (y, p) => calls.push(['rotate', y, p]),
    });
    const fire = (type: string, props: object) => {
      const e = Object.assign(new Event(type, { cancelable: true }), { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, shiftKey: false, clientX: 0, clientY: 0 }, props);
      el.dispatchEvent(e); return e.defaultPrevented;
    };
    return { calls, fire, off };
  };
  it('pans, zooms on a pinch and turns with Shift', () => {
    const { calls, fire, off } = setup('auto');
    fire('wheel', { deltaX: 5, deltaY: 8 });
    fire('wheel', { deltaY: -10, ctrlKey: true });
    fire('wheel', { deltaX: 100, shiftKey: true });
    expect(calls.map((c) => c[0])).toEqual(['pan', 'zoom', 'rotate']);
    expect(calls[1][1]).toBeLessThan(1);
    off(); fire('wheel', { deltaY: 8 });
    expect(calls.length).toBe(3);
  });
  it('leaves the wheel to the orbit controls, unless told it is a trackpad', () => {
    const wheel = { deltaY: 100, wheelDeltaY: -120 };
    expect(setup('auto').fire('wheel', wheel)).toBe(false);
    expect(setup('mouse').fire('wheel', { deltaX: 3, deltaY: 3 })).toBe(false);
    expect(setup('trackpad').fire('wheel', wheel)).toBe(true);
  });
  it('turns only on a deliberate twist', () => {
    const { calls, fire } = setup('auto');
    fire('gesturestart', { scale: 1, rotation: 0 });
    fire('gesturechange', { scale: 1.2, rotation: 5 });
    expect(calls.some((c) => c[0] === 'rotate')).toBe(false);
    fire('gesturechange', { scale: 1.2, rotation: 9 });
    fire('gesturechange', { scale: 1.2, rotation: 19 });
    expect(calls.at(-1)[1]).toBeCloseTo((10 * Math.PI) / 180, 6);
  });
});
