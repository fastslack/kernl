#!/usr/bin/env node
/**
 * LifeKernl MCP Server Entry Point
 *
 * This script sets up global error handlers and bootstraps the kernel.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { bootstrap } from "../src/index.js";
import { brandEnv, ensureBrandConfigDir, mirrorBrandEnv } from "../src/sdk/brand-env.js";

mirrorBrandEnv();

// ── Global Error Handlers ─────────────────────────────────────
//
// These handlers catch errors that would otherwise crash the process
// silently, providing visibility into issues during development and
// production.

/**
 * Handle unhandled promise rejections.
 *
 * These occur when a promise is rejected but no .catch() handler exists.
 * We log the error but don't exit — the operation failed but the server
 * can continue running.
 */
process.on("unhandledRejection", (reason, promise) => {
  process.stderr.write(
    `[WARN] Unhandled Promise Rejection:\n` +
      `  Reason: ${reason instanceof Error ? reason.stack || reason.message : reason}\n` +
      `  Promise: ${promise}\n`
  );
});

/**
 * Handle uncaught exceptions.
 *
 * These are synchronous errors that bubble up to the event loop.
 * These are more serious — the process is in an undefined state,
 * so we log and exit.
 */
process.on("uncaughtException", (err, origin) => {
  process.stderr.write(
    `[FATAL] Uncaught Exception (${origin}):\n` +
      `  ${err.stack || err.message}\n`
  );
  process.exit(1);
});

/**
 * Handle SIGTERM (graceful shutdown request).
 *
 * Kubernetes, Docker, and systemd send SIGTERM before SIGKILL.
 * This gives us a chance to clean up.
 */
process.on("SIGTERM", () => {
  process.stderr.write("[INFO] Received SIGTERM, initiating graceful shutdown...\n");
  // The bootstrap function sets up its own shutdown handlers
  // This is just for visibility
});

/**
 * Handle SIGINT (Ctrl+C).
 */
process.on("SIGINT", () => {
  process.stderr.write("[INFO] Received SIGINT, initiating graceful shutdown...\n");
  // Let the bootstrap shutdown handlers take over
});

// ── One-off internal tasks ────────────────────────────────────
//
// The kernel can re-run itself as a short-lived child for work that must not
// share its process — today, moving a single-file graph store into a
// directory store (core/db-drivers/builtins/relate-graph-driver.ts), and
// copying a Neo4j graph into Relate on upgrade.
if (brandEnv("INTERNAL_TASK") === "relate-store-migration") {
  const { runStoreMigrationTask } = await import("../src/core/db-drivers/builtins/relate-graph-driver.js");
  await runStoreMigrationTask();
}
// Copying a Neo4j graph into a new Relate store (the 0.5.0 upgrade, core/graph-upgrade.ts).
if (brandEnv("INTERNAL_TASK") === "neo4j-import") {
  const { runNeo4jImportTask } = await import("../src/core/db-drivers/builtins/neo4j-to-relate.js");
  await runNeo4jImportTask();
}

// ── Bootstrap ─────────────────────────────────────────────────

ensureBrandConfigDir(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"));

bootstrap().catch((err) => {
  process.stderr.write(
    `[FATAL] Bootstrap failed:\n` +
      `  ${err instanceof Error ? err.stack || err.message : err}\n`
  );
  process.exit(1);
});
