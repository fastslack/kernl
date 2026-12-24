/**
 * Draws many actors of one look with a single call. The body bends on the
 * graphics card: each frame only sends fifteen joint matrices per actor. Far
 * actors, and every shadow, use a lighter body.
 */
import * as THREE from "three";
import { JOINTS, rig, skeleton, type Rig, type Build } from "./rig.js";
import type { Pose } from "./poses.js";

/** Colours a scene may change per actor; everything else keeps the look's own. */
export const TINTS = ["skin", "hair", "main", "second", "third"] as const;
export interface Tints { skin?: number; hair?: number; main?: number; second?: number; third?: number }
export interface Body { position: Int16Array; normal: Int8Array; paint: Uint8Array; bones: Uint8Array; index: Uint16Array }
export interface Actor { id: string; build: Build; tints: Required<Tints>; near: Body; far: Body }

/** One row per actor: three texels per joint, one per tint (their alpha is the fade), one for the glow. */
const COLS = 64, TINT0 = JOINTS.length * 3, GLOW = TINT0 + TINTS.length;
/** 1/8192 m per step: a body reaches four metres. */
export const STEP = 8192;

function geometry(b: Body, rows: THREE.InstancedBufferAttribute): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(b.position, 3)); g.setAttribute("normal", new THREE.BufferAttribute(b.normal, 4, true));
  g.setAttribute("aPaint", new THREE.BufferAttribute(b.paint, 4, true)); g.setAttribute("aBones", new THREE.BufferAttribute(b.bones, 4)); g.setAttribute("aRow", rows);
  g.setIndex(new THREE.BufferAttribute(b.index, 1)); g.instanceCount = 0; return g;
}

const HEAD = `uniform highp sampler2D uActors; attribute vec4 aBones; attribute float aRow;
mat4 actorBone(float j){int x=int(j)*3,y=int(aRow);vec4 a=texelFetch(uActors,ivec2(x,y),0),b=texelFetch(uActors,ivec2(x+1,y),0),c=texelFetch(uActors,ivec2(x+2,y),0);
return mat4(a.x,b.x,c.x,0.,a.y,b.y,c.y,0.,a.z,b.z,c.z,0.,a.w,b.w,c.w,1.);}
mat4 actorBend(){float w=aBones.z/255.;return actorBone(aBones.x)*w+actorBone(aBones.y)*(1.-w);}\n`;
const MOVE = `vec3 transformed=(actorBend()*vec4(position/${STEP}.,1.)).xyz;`;

function patch(m: THREE.Material, tex: { value: THREE.DataTexture }, lit: boolean): void {
  m.customProgramCacheKey = () => `actor-${lit}`;
  m.onBeforeCompile = (s) => {
    s.uniforms.uActors = tex;
    s.vertexShader = HEAD + s.vertexShader.replace("#include <begin_vertex>", MOVE);
    s.vertexShader = "varying float vFade;\n" + s.vertexShader.replace(MOVE, `${MOVE} vFade=texelFetch(uActors,ivec2(${TINT0},int(aRow)),0).a;`);
    // People fade through a fine screen pattern: no sorting, and no cost while they are whole.
    s.fragmentShader = "varying float vFade;\n" + s.fragmentShader.replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif(vFade<.999 && fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))))>=vFade) discard;");
    if (!lit) return;
    // Paint: rgb is colour × baked shade; alpha's low bits say which tint multiplies it, and 7 is light: it shines by itself. aBones.w is how glossy it is.
    s.vertexShader = "attribute vec4 aPaint; varying vec3 vInk; varying vec3 vGlow; varying float vGloss;\n" + s.vertexShader
      .replace("#include <beginnormal_vertex>", "vec3 objectNormal=mat3(actorBend())*normal.xyz;")
      .replace("#include <uv_vertex>", `#include <uv_vertex>
int slot=int(aPaint.a*255.+.5); vInk=aPaint.rgb*aPaint.rgb; if(slot>0&&slot<7) vInk*=texelFetch(uActors,ivec2(${TINT0 - 1}+slot,int(aRow)),0).rgb; vGloss=aBones.w/255.; vGlow=texelFetch(uActors,ivec2(${GLOW},int(aRow)),0).rgb; if(slot==7) vGlow+=vInk*2.2;`);
    s.fragmentShader = "varying vec3 vInk; varying vec3 vGlow; varying float vGloss;\n" + s.fragmentShader
      .replace("#include <color_fragment>", "diffuseColor.rgb*=vInk;")
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor=1.-vGloss*.85;")
      // A soft edge light, as cloth and skin have; it lifts people off the ground behind them.
      .replace("#include <opaque_fragment>", "float rim=pow(1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.),3.5); outgoingLight+=diffuseColor.rgb*rim*.55+vGlow*(.35+rim);\n#include <opaque_fragment>");
  };
}

export class Crowd {
  readonly root = new THREE.Group();
  readonly rig: Rig;
  private data!: Float32Array; private readonly tex = {} as { value: THREE.DataTexture };
  private readonly near: THREE.Mesh; private readonly far: THREE.Mesh; private readonly ghost?: THREE.Mesh;
  private rowsNear!: THREE.InstancedBufferAttribute; private rowsFar!: THREE.InstancedBufferAttribute; private capacity = 0;
  private spots!: Float32Array; private used = 0; private farShown = 0; private readonly paint = new THREE.Color();

  constructor(readonly actor: Actor, capacity = 8, o: { silhouette?: THREE.Material; order?: number } = {}) {
    this.rig = rig(actor.build); this.room(capacity);
    const skin = new THREE.MeshStandardMaterial({ transparent: o.order !== undefined }), depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    patch(skin, this.tex, true); patch(depth, this.tex, false);
    const gn = geometry(actor.near, this.rowsNear), gf = geometry(actor.far, this.rowsFar);
    this.near = new THREE.Mesh(gn, skin); this.far = new THREE.Mesh(gf, skin); this.far.customDepthMaterial = depth;
    this.near.receiveShadow = this.far.receiveShadow = true; this.far.castShadow = true;
    // The far list holds everyone, distant ones first: shadows draw it whole, the picture only its start.
    this.far.onBeforeShadow = () => { gf.instanceCount = this.used; }; this.far.onAfterShadow = () => { gf.instanceCount = this.farShown; };
    this.root.add(this.near, this.far);
    if (o.silhouette) { const m = o.silhouette.clone(); patch(m, this.tex, false); m.customProgramCacheKey = () => "actor-ghost"; const g = geometry(actor.far, new THREE.InstancedBufferAttribute(new Float32Array(1), 1)); this.ghost = new THREE.Mesh(g, m); this.root.add(this.ghost); }
    this.root.traverse((x) => { x.name = `actors:${actor.id}`; x.frustumCulled = false; if (o.order !== undefined) x.renderOrder = x === this.ghost ? o.order - 1 : o.order; });
  }

  /** Makes place for `n` actors, keeping the ones already in. */
  private room(n: number): void {
    const data = new Float32Array(COLS * n * 4), spots = new Float32Array(n * 3), old = this.tex.value; if (old) { data.set(this.data); spots.set(this.spots); old.dispose(); }
    this.capacity = n; this.data = data; this.spots = spots; this.tex.value = new THREE.DataTexture(data, COLS, n, THREE.RGBAFormat, THREE.FloatType);
    this.rowsNear = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage); this.rowsFar = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
    if (old) for (const [m, r] of [[this.near, this.rowsNear], [this.far, this.rowsFar]] as const) { m.geometry.dispose(); m.geometry.setAttribute("aRow", r); }
  }

  begin(): void { this.used = 0; if (this.ghost) (this.ghost.geometry as THREE.InstancedBufferGeometry).instanceCount = 0; }

  add(pose: Pose, x: number, y: number, z: number, dir: number, scale = 1, tints?: Tints, silhouette = false, fade = 1, glow?: THREE.Color): void {
    if (this.used >= this.capacity) this.room(this.capacity * 2); const i = this.used++, o = i * COLS * 4;
    skeleton(this.rig, pose, this.data, o, x, y, z, dir, scale); this.spots.set([x, y + scale, z], i * 3);
    TINTS.forEach((k, n) => { this.paint.setHex(tints?.[k] ?? this.actor.tints[k]).toArray(this.data, o + (TINT0 + n) * 4); });
    this.data[o + TINT0 * 4 + 3] = fade; const g = o + GLOW * 4; this.data[g] = glow?.r ?? 0; this.data[g + 1] = glow?.g ?? 0; this.data[g + 2] = glow?.b ?? 0;
    if (silhouette && this.ghost) { const g = this.ghost.geometry as THREE.InstancedBufferGeometry, r = g.attributes.aRow as THREE.InstancedBufferAttribute; r.setX(0, i); r.needsUpdate = true; g.instanceCount = 1; }
  }

  /** `detail` is how far, in metres at a 35° lens, the full body is worth drawing. */
  end(camera: THREE.PerspectiveCamera, detail = 26): void {
    const e = camera.matrixWorld.elements, reach = (detail * Math.tan((35 * Math.PI) / 360)) / Math.tan((camera.fov * Math.PI) / 360); let n = 0, f = 0, back = this.used;
    for (let i = 0; i < this.used; i++) {
      const d = Math.hypot(this.spots[i * 3]! - e[12]!, this.spots[i * 3 + 1]! - e[13]!, this.spots[i * 3 + 2]! - e[14]!);
      if (d < reach) { this.rowsNear.array[n++] = i; this.rowsFar.array[--back] = i; } else this.rowsFar.array[f++] = i;
    }
    this.farShown = f; (this.near.geometry as THREE.InstancedBufferGeometry).instanceCount = n; (this.far.geometry as THREE.InstancedBufferGeometry).instanceCount = f;
    this.root.visible = this.used > 0; if (!this.used) return; this.near.visible = n > 0; this.far.visible = this.used > 0; this.rowsNear.needsUpdate = this.rowsFar.needsUpdate = this.tex.value.needsUpdate = true;
  }

  dispose(): void { this.tex.value.dispose(); this.root.traverse((x) => { if (x instanceof THREE.Mesh) { x.geometry.dispose(); (x.material as THREE.Material).dispose(); } }); this.root.removeFromParent(); }
}
