import type { BuiltinHandler, BuiltinHandlerContext } from "../agents/builtin-handlers.js";
import { runStoreUpdates } from "../store/auto-update.js";
import { checkRevocations } from "../store/revocation.js";
import { runCommunityUpdates } from "./community-update.js";
import type { CommunityProvider } from "./catalog/community-provider.js";

/**
 * Store auto-update — checks the LifeKernl store catalog for newer versions of
 * already-installed, licensed extensions and applies them in place via
 * `runStoreUpdates` (Task 4 engine). Gated on `config.store.autoUpdate`
 * (default true); free users (no license JWT) are a strict no-op inside
 * `runStoreUpdates` itself — no network chatter. Notifies when at least one
 * extension was updated, and says the new code runs from the next start
 * (live module-code reload isn't implemented — see runtime notes).
 */
export function storeAutoUpdate(ctx: BuiltinHandlerContext): BuiltinHandler {
  return async () => {
    const getExtensionService = ctx.services?.getExtensionService as
      | (() => import("../extensions/index.js").ExtensionService | null)
      | undefined;
    const storeUrl = process.env.KERNEL_STORE_URL ?? "https://issuer.lifekernl.com";
    const storeOff = process.env.KERNEL_STORE_DISABLED === "1";

    // Revocations run whatever the auto-update setting says: they take away
    // what LifeKernl no longer vouches for, which is not an update.
    const community: string[] = [];
    const extensionService = getExtensionService?.() ?? null;
    if (extensionService && !storeOff) {
      const rev = await checkRevocations({
        storeUrl,
        db: ctx.db,
        extensionService,
        notify: (title, body) => ctx.notifier.send({ title, body }),
      });
      if (rev.revoked.length > 0) community.push(`revoked ${rev.revoked.map((r) => `${r.slug} ${r.version}`).join(", ")}`);
    }

    if (!ctx.config?.store?.autoUpdate) {
      return community.length > 0 ? `auto-update disabled; ${community.join("; ")}` : "auto-update disabled";
    }

    const communityProvider = (ctx.services?.getCommunityProvider as (() => CommunityProvider | null) | undefined)?.();
    if (extensionService && communityProvider && !storeOff) {
      const cu = await runCommunityUpdates({ provider: communityProvider, extensionService });
      const done = cu.updated.filter((r) => r.ok);
      if (done.length > 0) community.push(`community updated ${done.map((r) => `${r.slug} ${r.from} → ${r.to}`).join(", ")}`);
      if (cu.needsConsent.length > 0) {
        community.push(`${cu.needsConsent.length} community update(s) wait for permission consent`);
        try {
          await ctx.notifier.send({
            title: "Extension updates need your OK",
            body:
              cu.needsConsent.map((n) => `${n.slug} ${n.version} asks for: ${n.permissions.join(", ")}`).join("\n") +
              "\nReview them in Extensions.",
          });
        } catch { /* non-fatal */ }
      }
      if (done.length > 0) {
        try {
          await ctx.notifier.send({
            title: "Extensions updated",
            body: `${done.map((r) => `${r.slug}: ${r.from} → ${r.to}`).join("\n")}\nThe new versions run the next time LifeKernl starts — restart it from Settings → About.`,
          });
        } catch { /* non-fatal */ }
      }
    }
    const communityNote = community.length > 0 ? `; ${community.join("; ")}` : "";
    const licenseHas = ctx.services?.licenseHas as ((feature: string) => boolean) | undefined;
    const licenseJwt = ctx.services?.licenseJwt as (() => string | null) | undefined;
    if (!getExtensionService || !licenseHas || !licenseJwt) {
      return `Store auto-update service not available.${communityNote}`;
    }

    const report = await runStoreUpdates({
      storeUrl,
      getExtensionService,
      licenseHas,
      licenseJwt,
    });

    if (report.catalogError) {
      return `Store auto-update: could not reach the store: ${report.catalogError}${communityNote}`;
    }

    if (report.updated.length > 0) {
      const lines = report.updated.map((r) =>
        r.ok ? `${r.slug}: ${r.from} → ${r.to}` : `${r.slug}: ${r.from} → ${r.to} (failed: ${r.error})`,
      );
      try {
        await ctx.notifier.send({
          title: "Extensions updated",
          body: `${lines.join("\n")}\nThe new versions run the next time LifeKernl starts — restart it from Settings → About.`,
        });
      } catch { /* non-fatal */ }
    }

    return `Store auto-update: checked ${report.checked}, updated ${report.updated.filter((r) => r.ok).length}, skipped ${report.skipped}, ${report.errors} error(s)${communityNote}`;
  };
}
