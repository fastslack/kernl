// office3d/look.ts
// The looks of the 3D world. "day" is the city's: warm sun, plaster, stone and
// wood, lit by one light. "evening" is that same town under the moon, with the
// lamps and rooms lit by a painted glow (glow.ts). "night" is the blue office
// the world started as, lit by lamps. Every surface that differs names its
// values side by side through byLook(); switching reloads the page, so a value
// may be read once, at import.

export type Look = 'day' | 'evening' | 'night';
export const LOOKS: Look[] = ['day', 'evening', 'night'];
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
/** The town's materials, whatever the hour. */
export const isTown = LOOK !== 'night';
export const isEvening = LOOK === 'evening';

/** The evening keeps the day's value unless it names its own. */
export function byLook<T>(day: T, night: T, evening: T = day): T {
  return isEvening ? evening : isTown ? day : night;
}

/**
 * A lamp that lights things only in the night look. Every lit surface pays for
 * every visible lamp, so in the town they are off: the sun or the painted glow
 * does the work, and the bulbs and screens glow by themselves either way.
 */
export function lamp<T extends { visible: boolean }>(light: T): T {
  if (isTown) light.visible = false;
  return light;
}
