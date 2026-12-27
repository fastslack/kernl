/**
 * The bridge to the kernel that loads the extension.
 *
 * An extension bundle carries its own copy of this file. The kernel installs
 * its live host on a process-wide symbol while it boots; `Symbol.for` hands
 * every copy the same symbol, so they all reach that one host. Without a
 * kernel (tests, scripts) a default host logs to stderr.
 *
 * The slot name and the `sdk` major are the contract with the kernel's own
 * SDK (services/kernel/src/sdk/host.ts). tests/public-sdk-contract.test.ts
 * keeps them in step.
 */

/** Major version of the extension contract. Manifests declare it as `"sdk": 1`. */
export const SDK_MAJOR = 1;

export interface Logger {
  debug(msg: string, data?: unknown): void;
  info(msg: string, data?: unknown): void;
  warn(msg: string, data?: unknown): void;
  error(msg: string, data?: unknown): void;
}

/** The part of the kernel's host this package relies on. */
interface HostSubset {
  readonly sdk: number;
  readonly log: Logger;
}

const HOST_KEY = Symbol.for("kernl.host");

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const;
type Level = keyof typeof LEVELS;

function stderrWrite(level: Level, msg: string, data?: unknown): void {
  const wanted = (process.env.LOG_LEVEL ?? "info").toLowerCase() as Level;
  if (LEVELS[level] < (LEVELS[wanted] ?? LEVELS.info)) return;
  let payload = "";
  if (data !== undefined) {
    try {
      payload = ` ${JSON.stringify(data)}`;
    } catch {
      payload = ` ${String(data)}`;
    }
  }
  process.stderr.write(`${level.toUpperCase()} ${msg}${payload}\n`);
}

const standalone: HostSubset = Object.freeze({
  sdk: SDK_MAJOR,
  log: Object.freeze({
    debug: (msg: string, data?: unknown) => stderrWrite("debug", msg, data),
    info: (msg: string, data?: unknown) => stderrWrite("info", msg, data),
    warn: (msg: string, data?: unknown) => stderrWrite("warn", msg, data),
    error: (msg: string, data?: unknown) => stderrWrite("error", msg, data),
  }),
});

/** Thrown when the kernel speaks a different SDK major than this build. */
export class KernlHostVersionError extends Error {
  constructor(hostMajor: number) {
    super(`LifeKernl host speaks SDK v${hostMajor}, but this extension was built against SDK v${SDK_MAJOR} — rebuild it`);
    this.name = "KernlHostVersionError";
  }
}

function host(): HostSubset {
  const installed = (globalThis as { [HOST_KEY]?: HostSubset })[HOST_KEY];
  if (!installed) return standalone;
  if (installed.sdk !== SDK_MAJOR) throw new KernlHostVersionError(installed.sdk);
  return installed;
}

/**
 * The kernel's logger. Resolved on every call, so a module-level `log` works
 * even when the module is evaluated before the kernel installs its host.
 */
export const log: Logger = {
  debug: (msg, data) => host().log.debug(msg, data),
  info: (msg, data) => host().log.info(msg, data),
  warn: (msg, data) => host().log.warn(msg, data),
  error: (msg, data) => host().log.error(msg, data),
};
