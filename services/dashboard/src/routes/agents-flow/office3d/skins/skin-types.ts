/**
 * Skin system — interfaces every installable agent-skin must implement.
 *
 * A skin describes how an agent LOOKS — body, clothes and per-agent palette.
 * What it does is shared by all of them (lib/actors/poses.ts); the
 * `HumanoidParts` are where the office hangs what people carry.
 */

import type { HumanoidParts } from '../types.js';

export interface SkinPalette {
  /** Skin tone color (numeric hex). */
  skin: number;
  /** Top-of-head color — hair, helmet paint, hat color, etc. */
  hair: number;
  /** Pants / trouser color. */
  pants: number;
}

export interface SkinCreateOpts {
  /** Flow color string (`#rrggbb`) — the agent's team color, used for torso/uniform. */
  flowColor: string;
  /** Pre-resolved per-agent palette (skin / hair / pants). */
  palette: SkinPalette;
  /** Visual scale multiplier. Default 1. Walkers usually pass 1.3. */
  scale?: number;
  /** Whether this is a walker (moving humanoid) vs seated worker. Skins use
   *  this to enable/disable accessories like rifles, name tags, etc. */
  walker?: boolean;
}

export interface SkinManifest {
  /** Unique identifier — referenced by `agents.skin_id`. */
  id: string;
  /** Human-readable name shown in the agent panel dropdown. */
  name: string;
  /** Short description / flavor text. */
  description?: string;
  /** Author / extension package. */
  author?: string;
  version?: string;
  /** Family of model the skin produces — guides which animation poses apply. */
  category?: 'humanoid' | 'mech' | 'drone';
  /** Given by the world, never offered in the picker. */
  reserved?: boolean;
  /** Optional preview image (URL or data-uri). */
  preview?: string;
}

/**
 * A skin definition. Skins are registered into the skin-registry at boot and
 * referenced by id from `agents.skin_id`. The dashboard resolves the skin per
 * agent and uses it to build both the seated worker and the walker.
 */
export interface SkinDefinition {
  manifest: SkinManifest;
  /** Initialize the skin once at scene boot — gets handed the THREE module
   *  (and CSS2DObject if the skin uses CSS labels). Mirrors
   *  initAnimEffects. Optional. */
  init?(three: any, css2d?: any): void;
  /** Build one figure, seated or walking. Built-in skins return a performer
   *  of the shared engine (lib/actors): all of a look are one draw call. */
  createHumanoid(opts: SkinCreateOpts): HumanoidParts;
  /** Per-agent palette picker — deterministic from a seed (typically agent.id). */
  pickPalette(seed: string): SkinPalette;
}
