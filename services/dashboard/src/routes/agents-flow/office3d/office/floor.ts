import { byLook } from '../look.js';
import { rt } from '../runtime.js';
import { GROUND_Y } from './surroundings.js';
import { buildTownSky } from './sky.js';
import { applyPBR } from './_materials.js';
import { applyWorldTexture, scaleUV } from '../textures.js';

export function buildFloor(scene: any, _bounds: { minX: number; maxX: number; minZ: number; maxZ: number }) {
  // Huge ambient slab — pushed well below the street level so the raised
  // building + sunken asphalt of buildStreets() render on top of it without
  // being occluded. Used only as a bg colour so there's no void beneath the
  // camera when orbiting outside the block.
  // Lawn around the block: everything outside the streets reads as grass.
  const slabMat = new rt.THREE.MeshStandardMaterial({ color: byLook(0x5d683c, 0x5c5f4c), roughness: 1, metalness: 0 });
  applyPBR(slabMat, 'cloth');
  // A lawn reflects next to nothing. At the grazing angles of a low camera the
  // environment map showed up on it as a grey-white sheen across the horizon.
  slabMat.envMapIntensity = 0.12;
  // Fine blades keep the giant slab from reading as one flat poly; fog
  // hides any far-field tiling.
  applyWorldTexture(slabMat, 'grass');
  // The horizon is in plain sight: far enough for the haze to take the edge.
  const SIZE = 4000;
  const slabGeo = new rt.THREE.PlaneGeometry(SIZE, SIZE);
  scaleUV(slabGeo, SIZE / 18, SIZE / 18);
  const slab = new rt.THREE.Mesh(
    slabGeo,
    slabMat,
  );
  slab.rotation.x = -Math.PI / 2;
  slab.position.set(0, GROUND_Y, 0);
  slab.receiveShadow = true;
  scene.add(slab);

  buildTownSky(scene);
}
