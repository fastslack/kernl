/**
 * The media code Cinema and Torrents share (leisure/_lib/media-subs).
 *
 * It used to be two copies, and each had fixes the other lacked: Cinema's
 * proxy released abandoned downloads and Torrents' did not; Torrents gave up
 * on a source that went quiet and Cinema waited forever. These pin the fixes
 * on the one copy both now use.
 */

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createWebseedProxyHandler } from "../assets/extensions/leisure/_lib/media-subs/webseed-proxy.js";
import {
  AudioStallError,
  extractAudioToWav,
  wrapThroughProxy,
} from "../assets/extensions/leisure/_lib/media-subs/transcribe.js";
import {
  createSubsProgressHandler,
  publishSubsProgress,
} from "../assets/extensions/leisure/_lib/media-subs/subs-progress.js";

// Literal public addresses: the URL guard accepts them without a DNS query.
const FILE = "http://93.184.216.34/film.mp4";
const PRIVATE = "http://127.0.0.1:6379/";

class FakeRes extends EventEmitter {
  status = 0;
  headers: Record<string, string> = {};
  chunks: Buffer[] = [];
  writableEnded = false;
  destroyed = false;
  /** What `write` answers: false means "wait for drain". */
  accepts = true;
  writeHead(status: number, headers: Record<string, string>) {
    this.status = status;
    this.headers = headers;
    return this;
  }
  write(b: Buffer | string) {
    this.chunks.push(Buffer.from(b));
    return this.accepts;
  }
  end() { this.writableEnded = true; }
  get text() { return Buffer.concat(this.chunks).toString(); }
}

const server = {
  json(res: unknown, status: number, body: unknown) {
    const r = res as FakeRes;
    r.status = status;
    r.write(JSON.stringify(body));
    r.end();
  },
};

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function stubFetch(answer: (url: string, init: RequestInit) => Response): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    seen.push(String(url));
    return answer(String(url), init);
  }) as typeof fetch;
  return seen;
}

function proxy(url: string, res: FakeRes, headers: Record<string, string> = {}): Promise<void> {
  const handler = createWebseedProxyHandler(server as never, "test");
  return handler({ url: `/x?url=${encodeURIComponent(url)}`, headers } as never, res as never);
}

describe("webseed proxy", () => {
  it("streams the body and the range headers", async () => {
    let range: string | null = null;
    stubFetch((_u, init) => {
      range = new Headers(init.headers).get("range");
      return new Response("abc", { status: 206, headers: { "content-range": "bytes 0-2/9", "content-length": "3" } });
    });
    const res = new FakeRes();
    await proxy(FILE, res, { range: "bytes=0-2" });
    expect(range as string | null).toBe("bytes=0-2");
    expect(res.status).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 0-2/9");
    expect(res.text).toBe("abc");
    expect(res.writableEnded).toBe(true);
  });

  it("drops content-length when the upstream ignored the range", async () => {
    stubFetch(() => new Response("whole file", { headers: { "content-length": "10" } }));
    const res = new FakeRes();
    await proxy(FILE, res, { range: "bytes=0-2" });
    expect(res.headers["content-length"]).toBeUndefined();
  });

  it("retries an upstream 5xx", async () => {
    let n = 0;
    const seen = stubFetch(() => (++n === 1 ? new Response("busy", { status: 503 }) : new Response("ok")));
    const res = new FakeRes();
    await proxy(FILE, res);
    expect(seen).toHaveLength(2);
    expect(res.status).toBe(200);
    expect(res.text).toBe("ok");
  });

  it("refuses a private address", async () => {
    const seen = stubFetch(() => new Response("secret"));
    const res = new FakeRes();
    await proxy(PRIVATE, res);
    expect(res.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it("refuses a public address that redirects to a private one", async () => {
    const seen = stubFetch(() => new Response(null, { status: 302, headers: { location: PRIVATE } }));
    const res = new FakeRes();
    await proxy(FILE, res);
    expect(seen).toEqual([FILE]);
    expect(res.status).toBe(502);
    expect(res.text).not.toContain("secret");
  });

  it("still follows a redirect between public addresses", async () => {
    const node = "http://93.184.216.35/node/film.mp4";
    const seen = stubFetch((u) => (u === FILE
      ? new Response(null, { status: 302, headers: { location: node } })
      : new Response("ok")));
    const res = new FakeRes();
    await proxy(FILE, res);
    expect(seen).toEqual([FILE, node]);
    expect(res.text).toBe("ok");
  });

  it("stops the download when the client leaves while the socket is full", async () => {
    let cancelled = false;
    stubFetch(() => new Response(new ReadableStream<Uint8Array>({
      pull(c) { c.enqueue(new Uint8Array(1024)); },
      cancel() { cancelled = true; },
    })));
    const res = new FakeRes();
    res.accepts = false; // full, and `drain` never comes
    const done = proxy(FILE, res);
    while (res.chunks.length === 0) await new Promise((r) => setTimeout(r, 1));
    res.destroyed = true;
    res.emit("close");
    await done;
    expect(cancelled).toBe(true);
    expect(res.chunks).toHaveLength(1);
  });
});

describe("wrapThroughProxy", () => {
  it("uses the route of the extension that asks", () => {
    expect(wrapThroughProxy(FILE, "/api/torrents/webseed-proxy")).toContain("/api/torrents/webseed-proxy?url=");
    expect(wrapThroughProxy(FILE, "/api/cinema/media/webseed-proxy")).toContain("/api/cinema/media/webseed-proxy?url=");
  });

  it("does not wrap twice", () => {
    const once = wrapThroughProxy(FILE, "/api/torrents/webseed-proxy");
    expect(wrapThroughProxy(once, "/api/torrents/webseed-proxy")).toBe(once);
  });
});

describe.skipIf(process.platform === "win32")("audio extraction", () => {
  let dir = "";
  const saved = process.env.FFMPEG_BIN;
  afterEach(() => {
    if (saved === undefined) delete process.env.FFMPEG_BIN;
    else process.env.FFMPEG_BIN = saved;
    rmSync(dir, { recursive: true, force: true });
  });

  /** Put a shell script in ffmpeg's place. */
  function fakeFfmpeg(script: string): void {
    dir = mkdtempSync(path.join(tmpdir(), "media-subs-"));
    const bin = path.join(dir, "ffmpeg");
    writeFileSync(bin, `#!/bin/sh\n${script}\n`);
    chmodSync(bin, 0o755);
    process.env.FFMPEG_BIN = bin;
  }
  const run = (stallTimeoutMs?: number) =>
    extractAudioToWav(FILE, { proxyPath: "/p", tmpRoot: dir, totalSec: 60, stallTimeoutMs });
  const leftovers = () => readdirSync(dir).filter((f) => f.startsWith("mtw-transcribe-"));

  it("gives up on a source that stops sending, and cleans up", async () => {
    // Ticks keep coming while the clock stands still, as ffmpeg does when
    // it is blocked on a dead socket.
    fakeFfmpeg(`while :; do echo out_time_us=12000000; echo progress=continue; sleep 0.05; done`);
    const err = await run(1500).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AudioStallError);
    expect((err as Error).message).toContain("only 12s of 60s");
    expect(leftovers()).toEqual([]);
  });

  it("leaves a slow source that keeps advancing alone", async () => {
    fakeFfmpeg(`for i in 1 2 3 4 5 6 7 8; do echo out_time_us=\${i}000000; echo progress=continue; sleep 0.3; done`);
    expect(await run(1500)).toEndWith("audio.wav");
  });

  it("refuses a film with no audible sound", async () => {
    fakeFfmpeg(`echo "max_volume: -31.0 dB" >&2`);
    await expect(run()).rejects.toThrow(/no audible speech/);
    expect(leftovers()).toEqual([]);
  });
});

describe("subtitle progress feed", () => {
  it("relays a job's events until the browser leaves", () => {
    const interval = spyOn(globalThis, "clearInterval");
    const req = Object.assign(new EventEmitter(), { url: "/x?jobId=job-1" });
    const res = new FakeRes();
    createSubsProgressHandler(server as never)(req as never, res as never);
    publishSubsProgress("job-1", { phase: "done" });
    publishSubsProgress("another", { phase: "error", error: "x" });
    expect(res.text).toBe(`: ready\n\ndata: {"phase":"done"}\n\n`);
    req.emit("close");
    publishSubsProgress("job-1", { phase: "done" });
    expect(res.chunks).toHaveLength(2);
    expect(interval).toHaveBeenCalled();
    interval.mockRestore();
  });
});
