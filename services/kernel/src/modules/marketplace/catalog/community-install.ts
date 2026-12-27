/**
 * Installing and updating a community extension.
 *
 * Two rules the plain catalog install path does not have:
 *
 *  1. Consent. A community extension runs third-party code with the
 *     permissions it declares, and the kernel does not yet enforce them — so
 *     the user agrees to them first. A fresh install needs every permission
 *     accepted; an update needs only the ones the installed version did not
 *     already have. Without that the call fails with
 *     PermissionConsentRequired, which carries what to ask for.
 *
 *  2. The review signature. The bundle is downloaded at exactly the version
 *     the user agreed to, and ExtensionService checks its review signature
 *     against the bundle. A download without one is refused here, before it
 *     could land as "unverified".
 */

import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { ExtensionService } from "../../extensions/service.js";
import type { ExtensionManifest } from "../../extensions/schema.js";
import type { InstalledExtension } from "../../extensions/types.js";
import type { CommunityProvider } from "./community-provider.js";
import type { CatalogItem } from "./types.js";

/** Thrown when an install or update needs the user to accept permissions first. */
export class PermissionConsentRequired extends Error {
  readonly code = "PERMISSION_CONSENT_REQUIRED";
  constructor(
    readonly slug: string,
    /** Every permission the version declares. */
    readonly permissions: string[],
    /** The ones the user has not agreed to yet. */
    readonly missing: string[],
  ) {
    super(
      `${slug} needs your consent to these permissions before it can be installed: ${missing.join(", ")}. ` +
        `Review them in Extensions in the dashboard.`,
    );
    this.name = "PermissionConsentRequired";
  }
}

/** Permissions the installed version already had — granted at its own install. */
export function installedPermissions(row: InstalledExtension | null): string[] {
  if (!row) return [];
  try {
    const m = JSON.parse(row.manifest_json) as Pick<ExtensionManifest, "permissions">;
    return Array.isArray(m.permissions) ? m.permissions.map(String) : [];
  } catch {
    return [];
  }
}

/** The permissions `wanted` adds on top of `had`. */
export function newPermissions(wanted: readonly string[], had: readonly string[]): string[] {
  const have = new Set(had);
  return [...new Set(wanted)].filter((p) => !have.has(p)).sort();
}

export interface CommunityInstallArgs {
  provider: CommunityProvider;
  extensionService: ExtensionService;
  item: CatalogItem;
  /** The installed row when this is an update. */
  installed: InstalledExtension | null;
  /** What the user agreed to. */
  acceptedPermissions?: readonly string[];
}

export async function installCommunityItem(args: CommunityInstallArgs): Promise<InstalledExtension> {
  const { provider, extensionService, item, installed } = args;
  const declared = (item.manifest.permissions ?? []).map(String);
  const had = installedPermissions(installed);
  const accepted = new Set(args.acceptedPermissions ?? []);

  const missing = newPermissions(declared, had).filter((p) => !accepted.has(p));
  if (missing.length > 0) {
    throw new PermissionConsentRequired(item.slug, [...new Set(declared)].sort(), missing);
  }

  // Pin the version the user saw. Without it a newer approval that landed in
  // between — possibly asking for more — would install instead.
  const dl = await provider.downloadBundle(item.slug, item.manifest.version);
  try {
    if (!dl.reviewSignature) {
      throw new Error(`Refusing to install ${item.slug}: the store sent it without a review signature.`);
    }
    // The signature is checked against the bundle by ExtensionService; this
    // checks it against what the user agreed to. The catalog and the signature
    // come from the same review, so a difference means one of them is wrong.
    const beyond = newPermissions(dl.reviewSignature.payload.permissions, [...had, ...accepted]);
    if (beyond.length > 0) {
      throw new Error(
        `Refusing to install ${item.slug}: the reviewed version asks for permissions you did not agree to (${beyond.join(", ")}).`,
      );
    }

    if (!installed) {
      return await extensionService.installFromBundle(dl.path, item.origin.source, { reviewSignature: dl.reviewSignature });
    }
    const updated = (await extensionService.update(dl.path, item.origin.source, { reviewSignature: dl.reviewSignature }))
      .extension;
    // LifeKernl disabled the old version, not the user: a reviewed replacement
    // brings it back.
    if (installed.disabled_reason === "revoked") {
      extensionService.clearRevocation(installed.id);
      await extensionService.enable(installed.id);
      return extensionService.get(installed.id) ?? updated;
    }
    return updated;
  } finally {
    await rm(dirname(dl.path), { recursive: true, force: true }).catch(() => {});
  }
}
