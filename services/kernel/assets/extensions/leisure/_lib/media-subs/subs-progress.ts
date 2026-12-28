import type { IncomingMessage, ServerResponse } from "node:http";
import type { KernelHttpServer } from "@lifekernl/extension-sdk";
import type { TranslateProgress } from "./translate.js";

// In-memory fan-out for subs pipeline progress (transcribe + translate).
// Keyed by client-supplied `jobId`; values are the set of SSE writers
// currently listening for that job. The /transcribe, /translate-srt and
// /subs handlers `publishSubsProgress(jobId, …)` as work advances; the
// SSE endpoint adds/removes writers on connect/close.
export type SubsProgressEvent =
  // ── transcribe phase ──
  | { phase: "transcribe-start"; engine: string; model: string; lang: string }
  | {
      phase: "transcribe-progress";
      /** Overall best-effort fraction (carries through the legacy bar code path). */
      frac: number;
      /** Which step inside the transcribe pipeline is running right now. */
      subPhase: "probe" | "load-model" | "extract" | "transcribe";
      /** Audio seconds processed so far (extract/transcribe) — UI shows "X of Y". */
      processedSec?: number;
      /** Audio seconds total when known (or MB when subPhase=load-model). */
      totalSec?: number;
      /** Short label shown under the bar (e.g. "ffmpeg", "ggml-base.bin"). */
      hint?: string;
    }
  | { phase: "transcribe-done"; cueCount: number; elapsedMs: number }
  | { phase: "transcribe-error"; error: string }
  // ── translate phase ──
  | (TranslateProgress & { phase: "progress" })
  | { phase: "start"; cuesTotal: number; engine: string; src: string; tgt: string; provider?: string; model?: string }
  | { phase: "done" }
  | { phase: "error"; error: string };
const subsProgressSubs = new Map<string, Set<(evt: SubsProgressEvent) => void>>();

/** Tail-slice that preserves the URL scheme — `https://…/last-60-chars`
 *  instead of `://archive.org/…` (which is what `target.slice(-60)` did
 *  and made the kernel logs look like the URL was malformed). */
export function shortUrl(u: string): string {
  if (u.length <= 80) return u;
  const m = /^(https?:\/\/[^/]+)/i.exec(u);
  const host = m?.[0] ?? "";
  const tail = u.slice(-(80 - host.length - 1));
  return host ? `${host}…${tail}` : `…${u.slice(-80)}`;
}

export function publishSubsProgress(jobId: string, evt: SubsProgressEvent): void {
  if (!jobId) return;
  const subs = subsProgressSubs.get(jobId);
  if (!subs || subs.size === 0) return;
  for (const send of subs) {
    try { send(evt); } catch { /* writer broken — let close handler clean up */ }
  }
}

/** The `…/subs/progress?jobId=` SSE route: relays a job's events to a browser. */
export function createSubsProgressHandler(
  server: Pick<KernelHttpServer, "json">,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const jobId = url.searchParams.get("jobId") ?? "";
    if (!jobId) {
      server.json(res, 400, { error: "jobId is required" });
      return;
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "access-control-allow-origin": "*",
    });
    // Initial flush so the browser fires `onopen` immediately and the
    // frontend knows the channel is live before it triggers the POST.
    res.write(`: ready\n\n`);
    let alive = true;
    const send = (evt: SubsProgressEvent) => {
      if (!alive) return;
      try { res.write(`data: ${JSON.stringify(evt)}\n\n`); }
      catch { alive = false; }
    };
    let subs = subsProgressSubs.get(jobId);
    if (!subs) { subs = new Set(); subsProgressSubs.set(jobId, subs); }
    subs.add(send);
    const cleanup = () => {
      alive = false;
      subs!.delete(send);
      if (subs!.size === 0) subsProgressSubs.delete(jobId);
    };
    req.on("close", cleanup);
    req.on("error", cleanup);
    // Heartbeat every 25s — proxies (nginx default 60s, ALB 60s) drop idle
    // SSE connections, and grok/whisper can stall on one batch for 30s+.
    const heartbeat = setInterval(() => {
      if (!alive) { clearInterval(heartbeat); return; }
      try { res.write(`: hb\n\n`); } catch { /* */ }
    }, 25_000);
    req.on("close", () => clearInterval(heartbeat));
  };
}
