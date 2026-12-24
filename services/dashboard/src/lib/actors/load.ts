import type { Actor, Body } from "./crowd.js";
/** Reads one sculpted look: ten lengths, then the near and the far body. */
export function unpack(info: Omit<Actor, "near" | "far">, buf: ArrayBuffer): Actor {
  const n = new Uint32Array(buf, 0, 10); let o = 40; const take = <T>(C: { new (b: ArrayBuffer, o: number, n: number): T; BYTES_PER_ELEMENT: number }, k: number): T => { const a = new C(buf, o, k); o += (k * C.BYTES_PER_ELEMENT + 3) & ~3; return a; };
  const body = (i: number): Body => ({ position: take(Int16Array as any, n[i]!) as Int16Array, normal: take(Int8Array as any, n[i + 1]!) as Int8Array, paint: take(Uint8Array as any, n[i + 2]!) as Uint8Array, bones: take(Uint8Array as any, n[i + 3]!) as Uint8Array, index: take(Uint16Array as any, n[i + 4]!) as Uint16Array });
  return { ...info, near: body(0), far: body(5) };
}
