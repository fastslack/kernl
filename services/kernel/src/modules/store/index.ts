/**
 * Store module — redeem a license into installed extensions.
 *
 * The free kernel ships the *mechanism* to buy add-ons, never the paid code:
 *   • kernel_store_browse   — list purchasable extensions + which your license
 *                             already covers.
 *   • kernel_store_install  — download the entitled .kernl from the store
 *                             (authenticated with your license JWT) and install
 *                             it. The key IS the download credential.
 *
 * The store lives at KERNEL_STORE_URL (default https://issuer.lifekernl.com);
 * bundles are served only to a license that carries the matching `pro:<slug>`.
 *
 *   • kernel_store_update   — manual trigger for the auto-update engine: checks
 *                             the catalog for newer versions of already-installed,
 *                             licensed extensions and applies them in place.
 *
 * The same mechanism is exposed over HTTP (see api-routes.ts) so the dashboard
 * can sell and install without the user ever handling a license key: it opens a
 * Stripe Checkout, polls the issuer for the minted license, applies it, and
 * installs the bundle. `store_checkouts` keeps that flow resumable.
 */

import type { ExtensibleModule, ModuleContext, ToolDefinition, ToolResult, DashboardDescriptor } from "../../core/types.js";
import type { LicenseService } from "../../core/license/index.js";
import { textResult, errorResult } from "../../core/helpers.js";
import type { ExtensionService } from "../extensions/index.js";
import type { AgentService } from "../agents/service.js";
import { z } from "zod";
import { fetchStoreCatalog } from "./client.js";
import { installFromStore, DEFAULT_STORE_URL } from "./install.js";
import { runStoreUpdates } from "./auto-update.js";
import { registerStoreRoutes } from "./api-routes.js";
import { storeMigrations } from "./migrations.js";
import { CheckoutService } from "./checkout-service.js";
import { refreshLicenseIfDue, REFRESH_INTERVAL_MS } from "./license-refresh.js";
import { runMigrations } from "../../core/db/migrations.js";
import { defineTool, defineToolNoInput } from "../../core/tool-builder.js";

export interface StoreModuleDeps {
  /** Resolves the extensions service used to install downloaded .kernl bundles. */
  getExtensionService: () => ExtensionService | null;
  /** Resolves the agents service used to materialize downloaded office blueprints. */
  getAgentService: () => AgentService | null;
}

export { DEFAULT_STORE_URL } from "./install.js";

export function createStoreModule(deps: StoreModuleDeps): ExtensibleModule {
  let tools: ToolDefinition[] = [];
  let checkouts: CheckoutService | null = null;
  let ctxRef: ModuleContext | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let firstRefresh: ReturnType<typeof setTimeout> | null = null;
  const storeUrl = process.env.KERNEL_STORE_URL ?? DEFAULT_STORE_URL;

  return {
    name: "store",
    async initialize(ctx: ModuleContext) {
      runMigrations(ctx.sqlite, "store", storeMigrations);
      ctxRef = ctx;
      checkouts = new CheckoutService(ctx.sqlite);
      tools = buildTools(ctx, deps, storeUrl, ctx.license);

      // Pick up All-Access renewals (see license-refresh.ts). Once shortly
      // after boot, so a kernel that was off on renewal day catches up, then
      // twice a day. Unref'd: a pending check never keeps the process alive.
      const refresh = () => {
        void refreshLicenseIfDue({ storeUrl, license: ctx.license });
      };
      firstRefresh = setTimeout(refresh, 60_000);
      firstRefresh.unref?.();
      refreshTimer = setInterval(refresh, REFRESH_INTERVAL_MS);
      refreshTimer.unref?.();
    },
    getTools() {
      return tools;
    },
    getDashboardDescriptor(): DashboardDescriptor {
      return {
        registerRoutes: (server) => {
          if (!checkouts || !ctxRef) return;
          registerStoreRoutes(server, {
            storeUrl,
            license: ctxRef.license,
            checkouts,
            sqlite: ctxRef.sqlite,
            getExtensionService: deps.getExtensionService,
            getAgentService: deps.getAgentService,
          });
        },
      };
    },
    async shutdown() {
      if (firstRefresh) clearTimeout(firstRefresh);
      if (refreshTimer) clearInterval(refreshTimer);
      firstRefresh = refreshTimer = null;
    },
  };
}

function buildTools(
  ctx: ModuleContext,
  deps: StoreModuleDeps,
  storeUrl: string,
  license: LicenseService,
): ToolDefinition[] {
  return [
    defineToolNoInput({
      name: "kernel_store_browse",
      description:
        "List the paid extensions available in the LifeKernl store and show which ones your current license already unlocks. Read-only.",
      outputSchema: z.unknown(),
      tags: ["store", "extensions", "license"],
      cost: { tokens_p50: 0, usd_p50: 0, latency_p50_ms: 300, reversible: true, cacheable: true },
      async handler(): Promise<ToolResult> {
        let items;
        try {
          items = await fetchStoreCatalog(storeUrl);
        } catch (e) {
          return errorResult(`Could not reach the store: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (items.length === 0) return textResult("The store catalog is currently empty.");

        const lines = items.map((it) => {
          const owned = ctx.license.has(it.feature);
          const badge = owned ? "✅ included in your license" : "🔒 not in your license";
          return `- **${it.name}** \`${it.slug}\` · v${it.version} — ${badge}`;
        });
        const anyOwned = items.some((it) => ctx.license.has(it.feature));
        const footer = anyOwned
          ? "\n\nInstall an unlocked one with `kernel_store_install { slug }`."
          : "\n\nGet a license at https://lifekernl.com/pricing, then install with `kernel_store_install { slug }`.";
        return textResult(`### LifeKernl store\n\n${lines.join("\n")}${footer}`);
      },
    }),
    defineTool({
      name: "kernel_store_install",
      description:
        "Download and install a paid extension from the LifeKernl store. Requires a license that includes the extension; the license authenticates the download. Installs the signed .kernl and activates it if entitled.",
      schema: z.object({
        slug: z.string().min(1).describe("Extension slug, e.g. 'trading' (see kernel_store_browse)"),
      }),
      outputSchema: z.unknown(),
      tags: ["store", "extensions", "install"],
      sideEffects: ["extension.installed:1"],
      cost: { tokens_p50: 0, usd_p50: 0, latency_p50_ms: 4000, reversible: false, cacheable: false },
      async handler({ slug }): Promise<ToolResult> {
        const jwt = ctx.license.jwt();
        if (!jwt) {
          return errorResult(
            "No license found. Add your license under Settings → License (or paste your key), then try again.",
          );
        }

        // Look up the catalog item to know if it's an extension or an office.
        let item;
        try {
          item = (await fetchStoreCatalog(storeUrl)).find((i) => i.slug === slug) ?? null;
        } catch (e) {
          return errorResult(`Could not reach the store: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (!item) return errorResult(`Unknown item "${slug}". Run kernel_store_browse to see what's available.`);

        try {
          const result = await installFromStore({
            storeUrl,
            slug,
            licenseJwt: jwt,
            getExtensionService: deps.getExtensionService,
            getAgentService: deps.getAgentService,
            sqlite: ctx.sqlite,
          });
          if (result.kind === "office") {
            return textResult(
              `✅ Set up the **${result.officeName}** office — ${result.agents.length} agents ` +
                `(${result.agents.join(", ")}). Open the dashboard to see the team.`,
            );
          }
          const next = result.installed.status === "active"
            ? "It loads the next time LifeKernl starts (Settings → About → Restart LifeKernl)."
            : "Activate it with `kernel_extensions_activate`; it loads the next time LifeKernl starts (Settings → About → Restart LifeKernl).";
          return textResult(`✅ Installed **${result.installed.slug}** from the store. ${next}`);
        } catch (e) {
          // The store's own messages are precise (401 no/expired license, 403
          // not entitled, 404 unknown/not-published) — surface them verbatim.
          return errorResult(`Install failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    }),
    defineToolNoInput({
      name: "kernel_store_update",
      description:
        "Check the LifeKernl store for newer versions of your installed, licensed extensions and apply them in place. " +
        "Only touches extensions you've already installed and your license covers — never installs anything new. " +
        "Free (no license) is a no-op. Manual trigger; nothing runs automatically.",
      outputSchema: z.unknown(),
      tags: ["store", "extensions", "update", "license"],
      sideEffects: ["extension.updated:*"],
      cost: { tokens_p50: 0, usd_p50: 0, latency_p50_ms: 4000, reversible: false, cacheable: false },
      async handler(): Promise<ToolResult> {
        const report = await runStoreUpdates({
          storeUrl,
          getExtensionService: deps.getExtensionService,
          licenseHas: (feature) => license.has(feature),
          licenseJwt: () => license.jwt(),
        });

        if (report.catalogError) {
          return errorResult(`Could not reach the store: ${report.catalogError}`);
        }

        const header = `Updated ${report.updated.filter((r) => r.ok).length}, skipped ${report.skipped}, ${report.errors} errors.`;
        if (report.updated.length === 0) return textResult(header);

        const lines = report.updated.map((r) =>
          r.ok
            ? `- ✅ **${r.slug}** ${r.from} → ${r.to}`
            : `- ❌ **${r.slug}** ${r.from} → ${r.to}: ${r.error}`,
        );
        return textResult(`${header}\n\n${lines.join("\n")}`);
      },
    }),
  ];
}

