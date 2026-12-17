import { describe, it, expect } from "bun:test";
import { boardMode, pickBoardMode, BOARD_MODE_KEY } from "./board-mode.js";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("board mode", () => {
  it("is the 3D track until the operator picks", () => {
    expect(boardMode(memory())).toBe("track");
    expect(boardMode(null)).toBe("track");
  });
  it("keeps the operator's pick", () => {
    const s = memory();
    pickBoardMode("board", s);
    expect(s.getItem(BOARD_MODE_KEY)).toBe("board");
    expect(boardMode(s)).toBe("board");
    pickBoardMode("track", s);
    expect(boardMode(s)).toBe("track");
  });
  it("reads the track when storage is not there", () => {
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(boardMode(broken)).toBe("track");
    expect(() => pickBoardMode("board", broken)).not.toThrow();
  });
});
