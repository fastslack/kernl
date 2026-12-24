import * as THREE from 'three';
import { setRuntime } from './runtime.js';
import { resolveSkin } from './skins/index.js';
import { animateSitting } from './humanoid.js';
import { Troupe } from '../../../lib/actors/troupe.js';

/** A single office worker, independent of the city, its camera and its polling. */
export function mountPortrait(canvas: HTMLCanvasElement, id: string, skinId: string | undefined, color: string, running: () => boolean) {
  setRuntime(THREE);
  const skin = resolveSkin(skinId);
  skin.init?.(THREE);
  const worker = skin.createHumanoid({ flowColor: color, palette: skin.pickPalette(id), scale: 1, walker: false });
  const scene = new THREE.Scene();
  const troupe = new Troupe(scene);
  scene.add(worker.group, new THREE.HemisphereLight(0xffffff, 0x898bb8, 1.9));
  const key = new THREE.DirectionalLight(0xffedd7, 2.2);
  key.position.set(2, 4, 3);
  const rim = new THREE.DirectionalLight(color, 2.5);
  rim.position.set(-2, 2, -2);
  scene.add(key, rim);

  function box(w: number, h: number, d: number, x: number, y: number, z: number, tint: string) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: tint }));
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return mesh;
  }
  box(2.5, .08, 1.05, 0, .81, .76, '#30394c');
  box(.68, .035, .25, 0, .87, .52, '#111827');
  box(.08, .28, .08, -.24, .99, .94, '#465167');
  box(.88, .52, .055, -.24, 1.3, .94, '#192233');
  const indicator = box(.12, .025, .008, -.24, 1.3, .972, color);
  const camera = new THREE.PerspectiveCamera(30, canvas.width / canvas.height, .05, 12);
  camera.position.set(1.55, 1.85, 2.2);
  camera.lookAt(0, 1.27, .23);
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let previous: boolean | undefined;
  function draw() {
    const active = running();
    // With reduced motion the picture holds still, once the figure has arrived.
    if (document.hidden || (reduced.matches && previous === active && troupe.drawn)) return;
    previous = active;
    indicator.material.emissive.set(active ? '#34d399' : '#000000');
    animateSitting(worker, active);
    troupe.update(camera, performance.now() / 1000);
    renderer.render(scene, camera);
  }
  draw();
  const timer = window.setInterval(draw, 80);
  return () => {
    window.clearInterval(timer);
    troupe.dispose();
    scene.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      node.geometry.dispose();
      for (const material of [node.material].flat()) material.dispose();
    });
    renderer.dispose();
  };
}
