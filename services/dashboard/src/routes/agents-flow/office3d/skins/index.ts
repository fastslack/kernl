/**
 * Skin system barrel — registers all built-in skins on import. Future
 * extension-loaded skins call `registerSkin` themselves after dynamic import.
 */

export { registerSkin, resolveSkin, listSkins, setDefaultSkin, initAllSkins, clearSkins } from './skin-registry.js';
export type { SkinDefinition, SkinManifest, SkinPalette, SkinCreateOpts } from './skin-types.js';

import { CAST } from './cast.js';
import { registerSkin, setDefaultSkin } from './skin-registry.js';

for (const skin of CAST) registerSkin(skin);
setDefaultSkin('office-worker');
