// One contiguous upload per part. Keep pending writes if the renderer skipped
// a mesh or a slot was removed between frames. Offsets are floats, not bytes.
export function markMatrices(parts: any[], slot: number): void {
  const start = slot * 16;
  for (const part of parts) {
    const attr = part.instanceMatrix;
    const pending = attr.updateRanges[0];
    if (pending) {
      const end = Math.max(pending.start + pending.count, start + 16);
      pending.start = Math.min(pending.start, start);
      pending.count = end - pending.start;
    } else {
      attr.addUpdateRange(start, 16);
    }
    attr.needsUpdate = true;
  }
}
