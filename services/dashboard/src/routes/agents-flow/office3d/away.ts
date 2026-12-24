// office3d/away.ts
// Agents who are somewhere else: an extension took them out of the office
// (`agents.away.list`). Their chair stays empty and their nameplate says where
// they are. Work brings them back: whoever has a run is at their desk.

export type AwayPlace = string | { en: string; es?: string; nl?: string };

const MAX_PLACE = 40;

/** The place in the reader's language, or '' when the extension sent nothing usable. */
export function placeText(place: unknown, locale: string): string {
  const p = place as Record<string, unknown> | string | null;
  const text = typeof p === 'string' ? p : p?.[locale.slice(0, 2)] ?? p?.en;
  return typeof text === 'string' ? text.trim().slice(0, MAX_PLACE) : '';
}

/** Who to draw as away: what the kernel answered, minus anyone working. */
export function whoIsAway(list: unknown, running: ReadonlySet<string>, locale: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of Array.isArray(list) ? list : []) {
    const text = placeText(a?.place, locale);
    if (typeof a?.agent_id === 'string' && text && !running.has(a.agent_id)) out.set(a.agent_id, text);
  }
  return out;
}

/** Put, change or take down the "in the city" part of a nameplate. */
export function markPlate(plate: HTMLElement | null | undefined, place: string | undefined): void {
  const inner = plate?.firstElementChild;
  if (!inner) return;
  let tag = inner.querySelector<HTMLElement>('.away-tag');
  if (!place) { tag?.remove(); return; }
  if (!tag) {
    tag = document.createElement('span');
    tag.className = 'away-tag';
    tag.style.cssText = 'flex:none;margin-left:5px;padding-left:6px;border-left:1px solid #f0c67455;color:#f0c674;';
    inner.appendChild(tag);
  }
  if (tag.textContent !== place) tag.textContent = place;
}
