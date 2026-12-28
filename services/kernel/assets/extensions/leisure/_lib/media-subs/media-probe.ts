import { spawn } from "node:child_process";
import { log, mediaToolBin, mediaToolError, sleep } from "@lifekernl/extension-sdk";

/**
 * ffprobe wrapper with built-in retry + exponential backoff for transient
 * upstream 5xx errors (archive.org has frequent hiccups). Sets
 * reconnect/timeout flags so a slow CDN doesn't kill the whole probe.
 *
 * On 5xx we wait 500ms / 1500ms / 4000ms before each retry. Final failure
 * resolves to null so the caller can fall back gracefully (the cinema
 * player just shows "duration unknown" instead of crashing).
 */
export async function probeDurationWithRetry(
  parsed: URL,
  ua: string,
  maxAttempts = 3,
): Promise<number | null> {
  const args = [
    "-v", "error",
    "-user_agent", `LifeKernl/${ua}`,
    // ffprobe-specific HTTP retry/timeout — analogous to ffmpeg's
    // -reconnect flags. icy_metadata=0 avoids hangs on stations that
    // send Shoutcast metadata; rw_timeout caps any single read at 10s
    // (microseconds), preventing stalls on flaky CDNs.
    "-reconnect", "1",
    "-reconnect_streamed", "1",
    "-reconnect_delay_max", "5",
    "-rw_timeout", "10000000",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    parsed.toString(),
  ];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await new Promise<number | null | "retry">((resolve) => {
      const probe = spawn(mediaToolBin("ffprobe"), args, { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let stderr = "";
      probe.stdout?.on("data", (c: Buffer) => { out += c.toString(); });
      probe.stderr?.on("data", (c: Buffer) => { stderr += c.toString(); });
      const killer = setTimeout(() => { try { probe.kill("SIGTERM"); } catch { /* */ } }, 20_000);
      probe.on("exit", (code) => {
        clearTimeout(killer);
        if (code === 0) {
          const n = parseFloat(out.trim());
          return resolve(Number.isFinite(n) && n > 0 ? n : null);
        }
        const stderrSnip = stderr.trim().slice(0, 200);
        // 5xx, 502/503/504, "Server returned 5XX", connection reset
        // — all transient, worth retrying. 4xx, "Permission denied",
        // "Invalid argument" are permanent — bail.
        const transient = /5XX|503|502|504|Connection reset|Connection refused|Operation timed out|EOF/i.test(stderrSnip);
        if (transient && attempt < maxAttempts) {
          log.warn(`ffprobe attempt ${attempt}/${maxAttempts} failed (transient) for ${parsed.host}${parsed.pathname}: ${stderrSnip}`);
          return resolve("retry");
        }
        log.warn(`ffprobe failed (${code}) for ${parsed.host}${parsed.pathname}: ${stderrSnip}`);
        resolve(null);
      });
      probe.on("error", (e: NodeJS.ErrnoException) => {
        clearTimeout(killer);
        // A missing ffprobe used to look identical to an unprobeable file:
        // both returned null and the duration silently stayed empty. Log it
        // once with the install command so the cause is discoverable.
        if (e?.code === "ENOENT") log.warn(mediaToolError("ffprobe", e).message);
        resolve(null);
      });
    });
    if (result === "retry") {
      await sleep([500, 1500, 4000][attempt - 1] ?? 4000);
      continue;
    }
    return result;
  }
  return null;
}
