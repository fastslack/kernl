// office3d/office/my-office-props.ts
// Photographic-layer props of the executive office. Only with the realism layer
// ON (office3d/realism.ts): ?realism=0 brings back the primitive ones.
import { realismPart, registerRealismSwitch, setVisible, swapStandIn } from '../realism.js';
import { placeModel } from '../models.js';

type P = { x: number; y: number; z: number };

/**
 * Real glTF props (office3d/models.ts) in place of the primitive ones:
 * potted plants instead of the green spheres, and a marble bust on top of
 * the bookcase. The primitive stand-ins are hidden only once each model has
 * loaded, so a failed download leaves the old look in place.
 */
export function addMyOfficeProps(scene: any, opts: {
  /** Each pot's floor position and the primitive meshes it replaces. */
  plants: Array<{ x: number; z: number; stand: any[] }>;
  /** Top of the bookcase, where the bust sits. */
  bust: P;
}): void {
  if (!realismPart('models')) return;
  opts.plants.forEach((p, i) => {
    void placeModel(scene, 'potted_plant_02', { x: p.x, y: 0, z: p.z }, { height: 1.45, ry: i * 2.1 })
      .then((obj) => {
        if (!obj) return;
        const data = { stand: p.stand };
        swapStandIn(obj, data, true);
        registerRealismSwitch('models', obj, data, swapStandIn);
      });
  });
  void placeModel(scene, 'marble_bust_01', opts.bust, { height: 0.5, ry: Math.PI / 2 })
    .then((obj) => { if (obj) registerRealismSwitch('models', obj, null, setVisible); });
}
