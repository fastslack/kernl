// office3d/look.ts
// The two looks of the 3D world. "day" is the city's: warm sun, plaster, stone
// and wood, lit by one light. "night" is the blue office the world started as,
// lit by lamps. Every surface that differs names both of its values, side by
// side, through byLook(); switching reloads the page, so a value may be read
// once, at import.

export type Look = 'day' | 'night';
export const LOOKS: Look[] = ['day', 'night'];
const LS_LOOK = 'agentworld:look';

export function loadLook(): Look {
  try {
    const asked = new URLSearchParams(window.location.search).get('look') as Look | null;
    if (asked && LOOKS.includes(asked)) return asked;
    const saved = localStorage.getItem(LS_LOOK) as Look | null;
    return saved && LOOKS.includes(saved) ? saved : 'day';
  } catch { return 'day'; }
}
export function saveLook(look: Look): void {
  try { localStorage.setItem(LS_LOOK, look); } catch { /* private mode: the default comes back */ }
}

export const LOOK: Look = loadLook();
export const isDay = LOOK === 'day';

export function byLook<T>(day: T, night: T): T {
  return isDay ? day : night;
}

/**
 * A lamp that lights things only at night. Every lit surface pays for every
 * visible lamp, so by day they are off and the sun does the work; the bulbs
 * and screens glow by themselves either way.
 */
export function lamp<T extends { visible: boolean }>(light: T): T {
  if (isDay) light.visible = false;
  return light;
}
