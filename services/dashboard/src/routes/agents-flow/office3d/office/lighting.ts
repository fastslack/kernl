// office3d/office/lighting.ts
// Global lighting: the sky's fill and one sun, or moon. Nothing else is a real light.
import { byLook, isNight } from '../look.js';
import { rt } from '../runtime.js';

export function setupLighting(
  scene: any,
  bounds?: { minX: number; maxX: number; minZ: number; maxZ: number },
): void {
  const THREE = rt.THREE;
  if (isNight) {
    // What the moon leaves in the shade; the lamps are painted (glow.ts).
    scene.add(new THREE.HemisphereLight(0x9ba6c8, 0x3a3c50, 0.66));
  } else {
    // Sky and sunlit ground: enough fill for the walls in shade to keep their colour.
    scene.add(new THREE.HemisphereLight(0xd3e0ec, 0xb39e78, 1.75));
  }

  // Strong, warm KEY → pronounced shadows that draw the walls/rooms.
  const key = new THREE.DirectionalLight(byLook(0xffe6bd, 0xc0cbea), byLook(2.9, 0.75));
  // The day's sun comes from the left of the first view, like the city's.
  key.position.set(-50, 84, 38);
  key.castShadow = true;
  // 2048² + frustum ajustado al mundo real (edificio + anillo de calle) en
  // instead of a fixed ±120: shadow texel density improves 2–4× in worlds
  // small rooms without clipping the large ones. Still ONE shadow-casting light.
  const STREET_MARGIN = 36; // the street and the houses across it
  let half = 120;
  if (bounds) {
    half = Math.max(
      Math.abs(bounds.minX), Math.abs(bounds.maxX),
      Math.abs(bounds.minZ), Math.abs(bounds.maxZ),
    ) + STREET_MARGIN;
    half = Math.min(170, Math.max(60, half));
  }
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -half; key.shadow.camera.right = half;
  key.shadow.camera.top = half; key.shadow.camera.bottom = -half;
  // The light sits ~104u from the origin; far covers the opposite frustum corner.
  key.shadow.camera.near = 1; key.shadow.camera.far = 140 + half * 2;
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 3;
  scene.add(key);
}
