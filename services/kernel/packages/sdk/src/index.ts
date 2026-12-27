/**
 * @lifekernl/sdk — the stable API for LifeKernl extensions.
 *
 * Everything exported here keeps its shape for as long as `SDK_MAJOR` stays
 * the same. The package has no dependency on the kernel: the pieces that need
 * a running kernel (`log`) reach it through the host the kernel installs at
 * boot, and everything else is plain code copied into the extension bundle.
 */

export { SDK_MAJOR, KernlHostVersionError, log, type Logger } from "./host.js";
export { HttpError, isHttpError } from "./http-error.js";
export {
  defineModule,
  runMigrations,
  type Migration,
  type Module,
  type ModuleContext,
  type ModuleSpec,
  type SqliteDatabase,
  type SqliteStatement,
} from "./module.js";
export { defineTool, error, json, text, type Tool, type ToolResult, type ToolSpec } from "./tools.js";
