/**
 * Settings panels — how an extension draws its own section in Settings, next to the core's.
 *
 * Use `settings.fields` in the manifest when plain values are enough: the dashboard draws those by itself. A panel is
 * for what they cannot do, such as connecting an account that is checked before it is stored:
 *
 *   "frontend": { "settingsPanel": { "title": "Acme", "icon": "🔌", "entry": "frontend/entry.js",
 *                                    "export": "mountSettings" } }
 *
 * The section opens at `settingsPanelPath(slug)`. The dashboard imports `/ext-assets/<slug>/<entry>?v=<version>` and
 * calls the export with a target element and the same `ctx` an extension page gets; `createMount` builds such an
 * export. It calls `destroy` when another section opens. The panel draws no page header.
 */
import type { ExtPageContext } from './types.js';

export interface SettingsPanelHandle {
  destroy(): void;
}

export type SettingsPanelMount = (target: HTMLElement, ctx: ExtPageContext) => SettingsPanelHandle | void;

/** Where the section of an extension opens, for a link from its own page. */
export const settingsPanelPath = (slug: string): string => `/settings?section=${encodeURIComponent(`ext-${slug}`)}`;
