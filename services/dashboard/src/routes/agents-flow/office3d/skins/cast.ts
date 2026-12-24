/**
 * The built-in skins: one entry per look of the shared cast (lib/actors). Who
 * they are lives here; how they look is sculpted by scripts/actors.
 */

import { createPerformer } from '../../../../lib/actors/troupe.js';
import type { Tints } from '../../../../lib/actors/crowd.js';
import { pickHumanoidPalette } from '../humanoid-palette.js';
import type { SkinCreateOpts, SkinDefinition } from './skin-types.js';

type Dye = (office: number, o: SkinCreateOpts) => Tints;
/** Dressed in the office colour. */
const plain: Dye = (main, { palette: p }) => ({ skin: p.skin, hair: p.hair, main, second: p.pants });
/** Their own clothes, with one piece in the office colour: a scarf, a tie, a cap. */
const costume: Dye = (third, { palette: p }) => ({ skin: p.skin, hair: p.hair, third });

const skin = (id: string, name: string, description: string, dye: Dye = plain, category: 'humanoid' | 'mech' = 'humanoid'): SkinDefinition => ({
  manifest: { id, name, description, author: 'core', version: '2.0.0', category },
  createHumanoid: (o) => createPerformer(id, dye(cloth(o.flowColor), o), o.scale ?? 1),
  pickPalette: pickHumanoidPalette,
});

/** An office colour as cloth: screen colours are far brighter than any dye. */
export function cloth(color: string): number {
  const m = /^#?([0-9a-f]{6})/i.exec(color), v = m ? parseInt(m[1], 16) : 0x7fa4c8;
  const r = (v >> 16) / 255, g = ((v >> 8) & 255) / 255, b = (v & 255) / 255, grey = r * 0.3 + g * 0.59 + b * 0.11;
  const k = Math.min(1, 0.62 / Math.max(r, g, b, 0.01));
  const part = (c: number) => Math.round(255 * Math.min(1, (c * 0.78 + grey * 0.22) * k + 0.03));
  return (part(r) << 16) | (part(g) << 8) | part(b);
}

const CHIEF = skin('chief', 'Chief', "Kernl's robot with a captain's cap and gold trim. There is only one.", () => ({}), 'mech');
CHIEF.manifest.reserved = true;

// Which one an agent wears until someone picks another: `agentSkinId`.
export const CAST: SkinDefinition[] = [
  skin('kernl-bot', 'Kernl', 'The robot of the logo, grown up, with trim in the office colour. Agents that think with a model.', (second) => ({ second }), 'mech'),
  skin('office-worker', 'Office Worker', 'Rolled-up sleeves, tie and slacks.'),
  skin('ra-soldier', 'Infantry', 'Steel helmet, webbing belt and tall boots.'),
  skin('retro-worker', 'Retro Worker', 'Seventies shirt, tinted glasses and a proud moustache.'),
  skin('adventure-worker', 'Adventurer', 'Loose shirt, leather strap and boots made for walking.', costume),
  skin('adventure-3d', 'Buccaneer', 'Tricorn hat and a long coat with golden trim.', costume),
  skin('life-sim', 'Everyday', 'Casual clothes, ponytail and white sneakers.'),
  skin('toon-face-3d', 'Cartoon', 'Big head, big eyes, curls and dungarees.'),
  skin('arcade-brawler', 'Brawler', 'Wide shoulders, short sleeves and a stubborn jaw.'),
  // The white hair is the character.
  skin('inventor-2d', 'Inventor', 'Lab coat, bow tie, round glasses and hair on end.', (main, o) => ({ skin: o.palette.skin, main, second: o.palette.pants })),
  skin('detective-2d', 'Detective', 'Fedora and a belted coat with the collar up.', costume),
  skin('robot-2d', 'Robot', 'White shell, steel joints and legs in the office colour. Agents that run fixed code.', (main) => ({ second: main }), 'mech'),
  skin('sailor', 'Sailor', 'Pea coat, roll-neck and a full beard.', costume),
  skin('traveller', 'Traveller', 'Beret, scarf and a satchel across a long coat.', costume),
  skin('inspector', 'Inspector', 'Trench coat, hat and moustache.', costume),
  skin('mechanic', 'Mechanic', 'Headscarf and overalls.', costume),
  skin('postman', 'Postman', 'Peaked cap, blue uniform and a big leather bag.', costume),
  skin('painter', 'Painter', 'Beret, long hair and an apron full of paint.', costume),
  CHIEF,
];
