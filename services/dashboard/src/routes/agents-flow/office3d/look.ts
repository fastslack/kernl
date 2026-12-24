// office3d/look.ts
// The two looks of the 3D world: one town, by day under a warm sun, and by
// night under the moon, with its lamps and rooms lit by a painted glow
// (glow.ts). What differs names both values side by side through byLook();
// switching reloads the page, so a value may be read once, at import.

export type Look = 'day' | 'night';
export const LOOKS: Look[] = ['day', 'night'];
const LS_LOOK = 'agentworld:look';

const known = (v: string | null): v is Look => LOOKS.includes(v as Look);

export function loadLook(): Look {
  try {
    const asked = new URLSearchParams(window.location.search).get('look');
    if (known(asked)) return asked;
    const saved = localStorage.getItem(LS_LOOK);
    return known(saved) ? saved : 'day';
  } catch { return 'day'; }
}
export function saveLook(look: Look): void {
  try { localStorage.setItem(LS_LOOK, look); } catch { /* private mode: the default comes back */ }
}

export const LOOK: Look = loadLook();
export const isNight = LOOK === 'night';

export function byLook<T>(day: T, night: T): T {
  return isNight ? night : day;
}
