// office3d/glow.ts
// The light of the evening look, painted instead of lit. A real lamp is worked
// out for every lit surface on screen, so a town of them is out of reach. Here
// every lit room, street lamp and doorway is drawn once, from above, into one
// picture; each surface looks up the spot it stands on and adds what it finds.
// One texture read per pixel, however many lamps there are.
//
// A wall looks up the ground just in front of its face, so an office glows on
// the inside of its walls and leaves the outside to the street.
import { isEvening } from './look.js';
import { rt } from './runtime.js';

export interface GlowRoom { id: string; cx: number; cz: number; w: number; d: number; level?: number }
export interface GlowLamp { x: number; z: number; r: number; level: number; color?: string }
export interface GlowArea { minX: number; maxX: number; minZ: number; maxZ: number }

const SIZE = 1024;
/** What full white in the picture adds, in the units of the scene's lights. */
const STRENGTH = 6;
const LAMP = '255,196,120', ROOM = '255,214,160';

/** [x, z] of the picture's corner and one over its [width, depth], in world units. */
export function glowFrame(a: GlowArea, margin: number): [number, number, number, number] {
  return [a.minX - margin, a.minZ - margin, 1 / (a.maxX - a.minX + 2 * margin), 1 / (a.maxZ - a.minZ + 2 * margin)];
}

const lamps: GlowLamp[] = [];
let rooms: GlowRoom[] = [], floor: GlowArea | null = null;
let canvas: HTMLCanvasElement | null = null;
let uniforms: { glowMap: { value: any }; glowFrame: { value: any } } | null = null;
let world: any = null; // the renderer the picture belongs to

const SAMPLE = `
#if defined( RE_IndirectDiffuse )
  {
    vec3 gPos = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
    vec3 gNor = ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz;
    vec2 gUv = ( gPos.xz + gNor.xz * 0.45 - glowFrame.xy ) * glowFrame.zw;
    vec2 gIn = step( vec2( 0.0 ), gUv ) * step( gUv, vec2( 1.0 ) );
    float gUp = exp( -max( gPos.y - 1.5, 0.0 ) * 0.32 );
    irradiance += texture2D( glowMap, gUv ).rgb * ( ${STRENGTH.toFixed(1)} * gIn.x * gIn.y * gUp * ( 0.72 + 0.28 * gNor.y ) );
  }
#endif
`;

/** Vertex colour of a lit pane or lantern: what a colour has above white shines by itself, on a material made with shining(). */
export const LIT = [2.5, 1.95, 1.4] as const;
const SHINE = {
  always: '\n  totalEmissiveRadiance += max( vColor.rgb - 1.0, 0.0 );\n',
  // A window of an office is as bright as the room behind it.
  room: `
  {
    vec3 sPos = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
    vec3 sNor = ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz;
    vec3 sRoom = texture2D( glowMap, ( sPos.xz - sNor.xz * 1.4 - glowFrame.xy ) * glowFrame.zw ).rgb;
    totalEmissiveRadiance += max( vColor.rgb - 1.0, 0.0 ) * min( sRoom.r * 1.6, 1.0 );
  }
`,
};

/** Let what is painted LIT on this vertex-coloured material shine. */
export function shining<M>(material: M, how: keyof typeof SHINE): M {
  if (isEvening) (material as any).onBeforeCompile = how === 'room'
    ? (shader: any, renderer: any) => addGlow(shader, renderer, 'room')
    : (shader: any, renderer: any) => addGlow(shader, renderer, 'always');
  return material;
}

/** Make a material's shader add the painted light. Materials with an onBeforeCompile of their own call this in it. */
export function addGlow(shader: any, renderer: any, shine?: keyof typeof SHINE): void {
  if (!uniforms || renderer !== world || !shader.fragmentShader.includes('#include <lights_fragment_begin>')) return;
  Object.assign(shader.uniforms, uniforms);
  shader.fragmentShader = 'uniform sampler2D glowMap;\nuniform vec4 glowFrame;\n'
    + shader.fragmentShader.replace('#include <lights_fragment_begin>', '#include <lights_fragment_begin>' + SAMPLE + (shine ? SHINE[shine] : ''));
  // The pane itself is dark glass: it shows its own light, not the lamps outside.
  if (shine) shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>',
    '#include <color_fragment>\n  if ( vColor.r > 1.0 ) diffuseColor.rgb = vec3( 0.07, 0.09, 0.11 );');
}

/** Every lit material of this renderer adds the painted light, until the returned function is called. */
export function installGlow(renderer: any): () => void {
  if (!isEvening) return () => {};
  const T = rt.THREE;
  canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const map = new T.CanvasTexture(canvas);
  map.flipY = false;
  map.colorSpace = T.SRGBColorSpace; // finer steps where it is dark
  uniforms = { glowMap: { value: map }, glowFrame: { value: new T.Vector4(0, 0, 1, 1) } };
  world = renderer;
  const proto = T.Material.prototype, before = proto.onBeforeCompile;
  proto.onBeforeCompile = (shader: any, r: any) => addGlow(shader, r);
  return () => {
    proto.onBeforeCompile = before;
    map.dispose();
    lamps.length = 0; rooms = []; floor = null;
    canvas = null; uniforms = null; world = null;
  };
}

/** Forget the lamps; the world is being built again. */
export function clearGlow(): void { lamps.length = 0; }
export function glowLamp(l: GlowLamp): void { if (isEvening) lamps.push(l); }

/** Draw the picture: the lamps, the floor of the building, and the rooms over them. `dark` rooms are switched off. */
export function paintGlow(dark: ReadonlySet<string>, now?: { floor: GlowArea; rooms: GlowRoom[] }): void {
  if (now) ({ floor, rooms } = now);
  const g = canvas?.getContext('2d');
  if (!g || !uniforms || !floor) return;
  const [x0, z0, sx, sz] = glowFrame(floor, 48);
  uniforms.glowFrame.value.set(x0, z0, sx, sz);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#000';
  g.fillRect(0, 0, SIZE, SIZE);
  g.setTransform(SIZE * sx, 0, 0, SIZE * sz, -x0 * SIZE * sx, -z0 * SIZE * sz);
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = `rgba(${LAMP},0.24)`;
  g.fillRect(floor.minX, floor.minZ, floor.maxX - floor.minX, floor.maxZ - floor.minZ);
  for (const l of lamps) {
    const c = l.color ?? LAMP, f = g.createRadialGradient(l.x, l.z, 0, l.x, l.z, l.r);
    f.addColorStop(0, `rgba(${c},${l.level})`);
    f.addColorStop(0.35, `rgba(${c},${l.level * 0.62})`);
    f.addColorStop(0.7, `rgba(${c},${l.level * 0.2})`);
    f.addColorStop(1, `rgba(${c},0)`);
    g.fillStyle = f;
    g.fillRect(l.x - l.r, l.z - l.r, l.r * 2, l.r * 2);
  }
  // A room keeps the street out, and its own light in.
  g.globalCompositeOperation = 'source-over';
  for (const r of rooms) {
    const x = r.cx - r.w / 2, z = r.cz - r.d / 2;
    g.fillStyle = '#000';
    g.fillRect(x, z, r.w, r.d);
    const level = dark.has(r.id) ? 0.12 : r.level ?? 0.86;
    const f = g.createRadialGradient(r.cx, r.cz, 0, r.cx, r.cz, Math.hypot(r.w, r.d) / 2);
    f.addColorStop(0, `rgba(${ROOM},${level})`);
    f.addColorStop(1, `rgba(${ROOM},${level * 0.74})`);
    g.fillStyle = f;
    g.fillRect(x, z, r.w, r.d);
  }
  uniforms.glowMap.value.needsUpdate = true;
}
