/**
 * The webseed proxy: streams a public HTTP file through the kernel.
 *
 * Browsers cannot fetch archive.org media directly (no CORS headers) and
 * ffmpeg trips on its redirect chain, so both read through this route. Cinema
 * and Torrents each serve it under their own path; the behaviour is one.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type KernelHttpServer,
  extractErrorMessage,
  guardOutboundUrl,
  guardedFetch,
  log,
  sleep,
} from "@lifekernl/extension-sdk";

/** Attempts after the first one when the upstream answers 5xx. */
const UPSTREAM_RETRIES = 2;
const MAX_REDIRECTS = 10;

const PASSTHROUGH_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "last-modified",
  "etag",
];

/**
 * Build the raw handler for a `…/webseed-proxy?url=` route. It stays a raw
 * handler: a Range-forwarding byte stream with passthrough headers.
 *
 * `owner` only names the extension in the log.
 */
export function createWebseedProxyHandler(
  server: Pick<KernelHttpServer, "json">,
  owner: string,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const guard = await guardOutboundUrl(url.searchParams.get("url") ?? "");
      if (!guard.ok) {
        server.json(res, 400, { error: guard.reason });
        return;
      }
      const parsed = guard.parsed;
      const headers: Record<string, string> = { "user-agent": "LifeKernl/torrent-webseed-proxy" };
      const range = req.headers["range"];
      if (typeof range === "string") headers["range"] = range;

      // Clients abandon these constantly and by design: the browser seeks, a
      // tab closes, and ffmpeg opens the file, reads the header, then drops
      // the connection to re-request the tail where an MP4 keeps its moov.
      // Without this the upstream fetch outlived every one of them and kept
      // pulling the whole file — 188 MB per abandoned seek — for a reader
      // that had already gone. Enough of those and archive.org throttles the
      // host, at which point NEW requests start hanging or coming back 500,
      // and the symptom shows up somewhere else entirely (a transcode that
      // stalls at zero bytes with ffmpeg sitting at 0% CPU).
      const abort = new AbortController();
      const abortUpstream = () => abort.abort();
      res.on("close", abortUpstream);
      res.on("error", abortUpstream);

      // Every redirect hop is validated, not just the first URL: a public
      // host answering 302 to a private address must not reach it.
      const fetchUpstream = () => guardedFetch(parsed.toString(), {
        method: "GET",
        headers,
        signal: abort.signal,
        maxRedirects: MAX_REDIRECTS,
      });

      // archive.org answers an occasional 5xx under load — observed twice in
      // one evening on the same file that served fine either side of it. The
      // browser does not retry a media request that fails: the <video> stops
      // and stays stopped, so one hiccup ends playback for good. Retry the
      // fetch itself, which is safe because this is a plain ranged GET.
      let upstream = await fetchUpstream();
      for (let attempt = 1; attempt <= UPSTREAM_RETRIES && upstream.status >= 500 && !abort.signal.aborted; attempt++) {
        log.warn(`webseed-proxy: upstream ${upstream.status} for ${parsed.host}${parsed.pathname} — retry ${attempt}/${UPSTREAM_RETRIES}`);
        try { await upstream.body?.cancel(); } catch { /* nothing buffered yet */ }
        await sleep(attempt * 400);
        if (abort.signal.aborted) break;
        upstream = await fetchUpstream();
      }

      const passthrough: Record<string, string> = {};
      for (const k of PASSTHROUGH_HEADERS) {
        const v = upstream.headers.get(k);
        if (v) passthrough[k] = v;
      }
      // CRITICAL: if the browser sent Range but upstream returned 200
      // (= full body, ignored Range) the upstream's content-length is
      // for the WHOLE file, not the requested slice. Forwarding it as-is
      // gives the browser ERR_CONTENT_LENGTH_MISMATCH because the actual
      // bytes received don't match the declared size for the slice it
      // expected. Drop content-length in that case — browser will
      // chunked-decode and accept whatever arrives.
      if (range && upstream.status === 200) delete passthrough["content-length"];
      passthrough["cache-control"] = "no-store";
      res.writeHead(upstream.status, passthrough);
      if (!upstream.body) {
        res.end();
        return;
      }

      const reader = upstream.body.getReader();
      try {
        while (!abort.signal.aborted && !res.writableEnded && !res.destroyed) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && !res.write(Buffer.from(value))) await drainedOrGone(res);
        }
        if (!res.writableEnded) res.end();
      } catch (err) {
        // An abort here is the normal end of an abandoned stream, not a
        // fault: logging it as one buried the real breakages in noise.
        if (!abort.signal.aborted) log.error(`${owner}: webseed-proxy stream broke`, err);
        try { res.end(); } catch { /* already gone */ }
      } finally {
        // Releases the upstream connection whichever way the loop ended.
        try { await reader.cancel(); } catch { /* already closed */ }
      }
    } catch (err) {
      // A `<video>` cancels range requests constantly — on seek, once it has
      // buffered enough, when the tab goes away. Since the upstream fetch is
      // aborted along with them, those land here as AbortError, and answering
      // 502 both logged a failure that did not happen and put a real-looking
      // gateway error in the access log for every ordinary seek. Nobody is
      // listening on a connection the client already closed.
      const clientGone = res.writableEnded || res.destroyed ||
        (err instanceof Error && err.name === "AbortError");
      if (clientGone) {
        try { res.end(); } catch { /* already gone */ }
        return;
      }
      log.error(`${owner}: webseed-proxy failed`, err);
      try { server.json(res, 502, { error: extractErrorMessage(err) }); } catch { /* response already started */ }
    }
  };
}

/**
 * Wait for backpressure to clear, or for the client to leave.
 *
 * Waiting on `drain` alone is a permanent stall when the client is the thing
 * that went away: a closed socket never drains.
 */
function drainedOrGone(res: ServerResponse): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      res.off("error", done);
      resolve();
    };
    res.once("drain", done);
    res.once("close", done);
    res.once("error", done);
  });
}
