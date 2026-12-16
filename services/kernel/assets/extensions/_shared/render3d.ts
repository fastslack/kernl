/** One pending browser frame per view. A callback can request its successor. */
export class DemandFrames {
  private id: number | null = null;
  private disposed = false;

  constructor(private draw: FrameRequestCallback) {}

  get pending() { return this.id !== null; }

  request = () => {
    if (this.disposed || this.pending) return;
    this.id = requestAnimationFrame(this.run);
  };

  private run = (now: number) => {
    this.id = null;
    if (!this.disposed) this.draw(now);
  };

  cancel() {
    if (this.id !== null) cancelAnimationFrame(this.id);
    this.id = null;
  }

  dispose() {
    this.disposed = true;
    this.cancel();
  }
}

/** Full-screen bloom filters read only colour. Keep scene depth and MSAA intact.
 * Call before the first render, while the scratch targets are unallocated. */
export function prepareBloom(pass: any) {
  for (const target of [pass.renderTargetBright, ...pass.renderTargetsHorizontal, ...pass.renderTargetsVertical]) {
    target.depthBuffer = false;
  }
}

// Reuse the previous sequence, including object ids so removal/replacement
// and visibility changes invalidate the pass even at identical positions.
class Snapshot {
  private values: number[] = [];
  private index = 0;
  private dirty = true;

  value(n: number) {
    if (this.values[this.index] !== n) {
      this.values[this.index] = n;
      this.dirty = true;
    }
    this.index++;
  }

  matrix(m: any) {
    for (let i = 0; i < 16; i++) this.value(m.elements[i]);
  }

  finish() {
    const changed = this.dirty || this.index !== this.values.length;
    this.values.length = this.index;
    this.index = 0;
    this.dirty = false;
    return changed;
  }
}

export class RenderChanges {
  private labels = new Snapshot();
  private shadows = new Snapshot();

  // Called after WebGL rendering, when world matrices are current.
  labelsChanged(scene: any, camera: any) {
    const state = this.labels;
    state.matrix(camera.matrixWorld);
    state.matrix(camera.projectionMatrix);
    state.value(camera.layers.mask);
    scene.traverseVisible((o: any) => {
      if (!o.isCSS2DObject) return;
      state.value(o.id);
      state.value(o.layers.mask);
      state.value(o.renderOrder);
      state.value(o.center.x);
      state.value(o.center.y);
      const e = o.matrixWorld.elements;
      state.value(e[12]);
      state.value(e[13]);
      state.value(e[14]);
    });
    return state.finish();
  }

  // Called in Scene.onBeforeRender, after world transforms and before shadows.
  shadowsChanged(scene: any) {
    const state = this.shadows;
    let animated = false;
    scene.traverseVisible((o: any) => {
      if (!o.castShadow) return;
      state.value(o.id);
      state.matrix(o.matrixWorld);
      if (o.target) state.matrix(o.target.matrixWorld);
      if (o.shadow) state.matrix(o.shadow.camera.projectionMatrix);
      if (o.isInstancedMesh) {
        state.value(o.instanceMatrix.version);
        state.value(o.count);
      }
      if (o.geometry) {
        state.value(o.geometry.id);
        state.value(o.geometry.attributes.position?.version ?? 0);
        state.value(o.material?.visible ? 1 : 0);
      }
      // Vertex deformation can move shadows without moving the object.
      if (o.isSkinnedMesh || o.morphTargetInfluences || o.customDepthMaterial || o.material?.isShaderMaterial) animated = true;
    });
    return state.finish() || animated;
  }
}
