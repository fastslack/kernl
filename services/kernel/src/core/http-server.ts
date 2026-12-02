import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, watch, existsSync, type FSWatcher } from "node:fs";
import { resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { log } from "./logger.js";
import type { KernelConfig } from "./config.js";
import { resolveSecureBind } from "./config.js";
import { isAuthExemptPath, isPeerAuthenticatedPath, isWebhookPath, resolveRequestPrincipal } from "./auth.js";
import { authorizeRequest, principalCan, resolveToken, SUPER_ADMIN, type Principal } from "./principal.js";
import { parsePermission } from "./permissions.js";
import { getPrincipal, getRequestContext, runWithContext } from "./request-context.js";
import { assertScope, filterForScope } from "./scope.js";
import { brokerSupportsPrincipals } from "./mtw/broker-features.js";
import { proxyLiveSocket, type LiveSocketUpstream } from "./live-socket-proxy.js";
import type { Duplex } from "node:stream";
import { HttpError, isHttpError } from "../sdk/http-error.js";
import type { Operation } from "../sdk/args.js";

export { HttpError, isHttpError };

const gzipAsync = promisify(gzip);

/** GET and HEAD read; every other method writes. */
function levelOf(method: string | undefined): "read" | "write" {
  return method === "GET" || method === "HEAD" ? "read" : "write";
}
const GZIP_THRESHOLD = 1024; // Only compress responses > 1KB
/** How long stop() lets busy connections finish before it closes them. */
const STOP_GRACE_MS = 1000;

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".mjs":  "application/javascript; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg":  "image/svg+xml",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico":  "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf":  "font/ttf",
  ".map":  "application/json",
};

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

type ParamRouteEntry = { pattern: RegExp; keys: string[]; handler: RouteHandler };

export type RouteMethod = "GET" | "POST" | "PUT" | "DELETE";

/** What a `server.route()` handler receives. */
export interface RouteContext<B = any> {
  req: IncomingMessage;
  res: ServerResponse;
  /** `:name` segments of the path (and `rest` for a trailing `/*`). */
  params: Record<string, string>;
  query: URLSearchParams;
  /** Parsed JSON body; `{}` for GET and for an empty body. */
  body: B;
}

/**
 * Returns the JSON body of a 200. A handler that wrote the response itself
 * (a stream, a file, a non-200 success) returns nothing. Throw `HttpError`
 * for a 4xx; anything else thrown is a 500 carrying `String(err)`.
 */
export type RouteFn<B = any> = (ctx: RouteContext<B>) => unknown | Promise<unknown>;

export interface RouteOptions {
  /**
   * Answer an empty body with 400 instead of handing the handler `{}`. For a
   * route where `{}` means "act on everything" (mark all read, clear a field):
   * an empty request must not reach it by accident.
   */
  requireBody?: boolean;
  /**
   * What a user needs on top of what the path asks (`module:read`,
   * `module:write`). The gate classifies every `/api/<module>/…` request by
   * its path and method; this narrows a route that does more than that says,
   * such as a GET under a feature module that returns credentials. It never
   * widens: a route still needs what its path asks.
   */
  permission?: string;
}

/**
 * A server-wide condition an `/api/` request must satisfy before it reaches a
 * route. Returns null to let the request through, or the response to send in
 * its place.
 *
 * Kept generic on purpose: the server has no business knowing what an LLM is.
 * Bootstrap registers the checks that matter to this product, and the check
 * owns its own exemptions — the paths you need in order to fix the very thing
 * the check is complaining about.
 *
 * Must be synchronous. This runs on every API request, so a check that waits
 * on the network would put that latency on all of them.
 */
export type Precondition = (
  pathname: string,
  method: string,
) => { status: number; body: unknown } | null;

/**
 * Why the caller may not use a route that declares `permission`, as the 403
 * body, or null. The super admin and kernel-initiated work pass; a
 * declaration that does not parse refuses users, so a typo never opens a
 * route.
 */
export function routePermissionDenial(permission: string): Record<string, unknown> | null {
  const principal = getPrincipal();
  if (!principal || principal.kind === "super_admin") return null;
  const need = parsePermission(permission);
  if (need && need.module !== "*" && need.level !== "*" && principalCan(principal, { module: need.module, level: need.level })) return null;
  return { error: "Forbidden", reason: "no_permission", required: permission };
}

export class KernelHttpServer {
  private server: Server | null = null;
  private routes = new Map<string, RouteHandler>();
  private paramRoutes: ParamRouteEntry[] = [];
  private port: number;
  private bindHost: string;
  private staticDir: string;
  private watcher: FSWatcher | null = null;
  private onStaticChange: (() => void) | null = null;
  private htmlCache: string | null = null;
  private authToken: string;
  /** The broker the live socket (/mtw) is proxied to; null leaves it to nginx. */
  private liveSocketUpstream: LiveSocketUpstream | null = null;
  private corsOrigins: string[];
  private preconditions: Precondition[] = [];
  /**
   * Responses `json()` has claimed. A gzipped body is written from a callback,
   * so `headersSent` stays false for a while after the call returns — without
   * this, a caller checking it would answer the same request twice.
   */
  private answered = new WeakSet<ServerResponse>();
  /**
   * Who made each request. The request context (AsyncLocalStorage) carries
   * it too, but a raw handler may answer from an event callback where that
   * context is gone; the scope checks below fall back to this.
   */
  private principals = new WeakMap<IncomingMessage, Principal>();
  /** Lets `json()` find the request when a handler passes only the response. */
  private requestOf = new WeakMap<ServerResponse, IncomingMessage>();

  // Simple IP rate limiter for HTTP API (separate from messaging rate limiter)
  private apiRateLimits = new Map<string, { count: number; resetAt: number }>();
  private static API_RATE_LIMIT = 1000; // requests per minute
  private static API_RATE_WINDOW = 60_000; // 1 minute
  private rateLimitCleanup: ReturnType<typeof setInterval> | null = null;

  get nodeServer(): Server | null { return this.server; }

  constructor(opts: { config: KernelConfig }) {
    this.port = opts.config.dashboard.port;
    this.authToken = opts.config.auth.token;
    // Defense in depth for H7: re-apply the fail-closed rule at the actual
    // bind site so the invariant (never expose an unauthenticated surface off
    // loopback) holds even if this config was built without loadConfig().
    // Idempotent — loadConfig already downgraded it when no token is set.
    // Defense-in-depth re-check of the bind. Must pass the same explicit
    // operator switches as loadConfig() or this second pass silently
    // downgrades the container escape hatch (ALLOW_UNAUTH + explicit bind)
    // back to loopback and every nginx-proxied request 502s.
    this.bindHost = resolveSecureBind(opts.config.dashboard.bind, this.authToken, {
      allowUnauth: process.env.KERNEL_ALLOW_UNAUTH === "1",
      bindIsExplicit: process.env.KERNEL_DASHBOARD_BIND !== undefined,
    });
    this.corsOrigins = opts.config.cors.allowedOrigins;

    const __dirname = dirname(fileURLToPath(import.meta.url));
    // Try SvelteKit build: env override first, then known locations
    // (native dev pre/post services/ layout, bundled dist/, Docker cwd).
    const candidates = [
      ...(process.env.DASHBOARD_STATIC_DIR ? [resolve(process.env.DASHBOARD_STATIC_DIR)] : []),
      resolve(__dirname, "../../services/dashboard/build"),  // dev: src/core at the repo root
      resolve(__dirname, "../../../dashboard/build"),        // dev: services/kernel/src/core (layout final)
      resolve(__dirname, "../dashboard/build"),              // bundled: dist/ → ../dashboard/build (Docker)
      resolve(process.cwd(), "dashboard/build"),             // cwd-relative (Docker /app)
      // Native packages stage the SPA as `dashboard/` — stage-payload.sh copies
      // services/dashboard/build to <tree>/dashboard, so there is no nested
      // build/ segment and none of the candidates above can match. Without
      // these two every .deb, .rpm, .dmg and .msi serves 500 at / while the
      // API answers fine, which is a broken product that looks like a running
      // one. The two spellings cover both staged layouts:
      resolve(__dirname, "../dashboard"),  // deb/rpm: /opt/kernl/bin → /opt/kernl/dashboard
      resolve(__dirname, "dashboard"),     // .app Resources/ and the Windows zip root
    ];
    this.staticDir = candidates.find(p => existsSync(p)) || candidates[0];
    log.info(`Dashboard static dir: ${this.staticDir}`);

    this.rateLimitCleanup = setInterval(() => this.apiRateLimits.clear(), 60_000);
    this.rateLimitCleanup.unref();
  }

  private checkApiRateLimit(req: IncomingMessage): boolean {
    const ip = req.socket.remoteAddress ?? "unknown";
    // Skip rate limiting for local/private network requests (localhost, Docker, LAN)
    const raw = ip.replace("::ffff:", "");
    if (raw === "127.0.0.1" || ip === "::1" || raw.startsWith("192.168.") || raw.startsWith("10.") || raw.startsWith("172.")) return true;
    const now = Date.now();
    let entry = this.apiRateLimits.get(ip);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + KernelHttpServer.API_RATE_WINDOW };
      this.apiRateLimits.set(ip, entry);
    }
    entry.count++;
    return entry.count <= KernelHttpServer.API_RATE_LIMIT;
  }

  private registerRoute(method: string, path: string, handler: RouteHandler): void {
    // A trailing `/*` captures the remainder of the path (may contain slashes)
    // into params.rest — e.g. "/ext-assets/:slug/*" matches
    // "/ext-assets/books/a/b.js" with { slug: "books", rest: "a/b.js" }.
    const hasWildcard = path.endsWith("/*");
    if (path.includes(":") || hasWildcard) {
      // Convert :param segments to named capture groups
      const keys: string[] = [];
      const base = hasWildcard ? path.slice(0, -2) : path;
      let regexStr = base.replace(/:([^/]+)/g, (_m, key) => { keys.push(key); return "([^/]+)"; });
      if (hasWildcard) { keys.push("rest"); regexStr += "/(.+)"; }
      const pattern = new RegExp(`^${method}:${regexStr}$`);
      this.paramRoutes.push({ pattern, keys, handler });
    } else {
      this.routes.set(`${method}:${path}`, handler);
    }
  }

  /** Register a condition every `/api/` request must pass. See `Precondition`. */
  addPrecondition(check: Precondition): void {
    this.preconditions.push(check);
  }

  get(path: string, handler: RouteHandler): void {
    this.registerRoute("GET", path, handler);
    // HEAD mirrors GET (RFC 9110 §9.3.2). Node's ServerResponse discards the
    // body for HEAD requests, so the same handler serves both — without this,
    // `curl -I` on any GET route fell through to the SPA fallback.
    this.registerRoute("HEAD", path, handler);
  }

  post(path: string, handler: RouteHandler): void {
    this.registerRoute("POST", path, handler);
  }

  put(path: string, handler: RouteHandler): void {
    this.registerRoute("PUT", path, handler);
  }

  delete(path: string, handler: RouteHandler): void {
    this.registerRoute("DELETE", path, handler);
  }

  /** Register a handler for all HTTP methods (GET, POST, PUT, DELETE). */
  all(path: string, handler: RouteHandler): void {
    for (const method of ["GET", "POST", "PUT", "DELETE"]) {
      this.registerRoute(method, path, handler);
    }
  }

  /**
   * Register a JSON route without the per-handler scaffolding: the body is
   * parsed, params and query are handed over typed, the return value is the
   * 200 body, and errors map to a status. See `RouteFn`.
   */
  route<B = any>(method: RouteMethod, path: string, fn: RouteFn<B>, opts: RouteOptions = {}): void {
    const register = { GET: this.get, POST: this.post, PUT: this.put, DELETE: this.delete }[method];
    register.call(this, path, async (req, res) => {
      try {
        if (opts.permission) {
          const denied = routePermissionDenial(opts.permission);
          if (denied) throw new HttpError(403, "Forbidden", denied);
        }
        const body = method === "GET"
          ? ({} as B)
          : await this.parseBody<B>(req, undefined, opts.requireBody ? undefined : ({} as B)).catch((err: Error) => {
              if (isHttpError(err)) throw err;
              throw new HttpError(err.message.startsWith("Request body exceeds") ? 413 : 400, err.message);
            });
        const result = await fn({
          req,
          res,
          params: (req as unknown as { params?: Record<string, string> }).params ?? {},
          query: new URL(req.url ?? "/", "http://localhost").searchParams,
          body,
        });
        if (this.responded(res)) return;
        if (result === undefined) { res.writeHead(204, SECURITY_HEADERS); res.end(); return; }
        this.json(res, 200, result, req);
      } catch (err) {
        if (this.responded(res)) { log.error(`HTTP route error after response started: ${method} ${path}`, err); return; }
        if (isHttpError(err)) { this.json(res, err.status, err.body ?? { error: err.message }, req); return; }
        log.error(`HTTP route error: ${method} ${path}`, err);
        this.json(res, 500, { error: String(err) }, req);
      }
    });
  }

  /**
   * CORS headers for a request — `{}` unless the caller's Origin was
   * explicitly allow-listed via CORS_ALLOWED_ORIGINS.
   *
   * The dashboard always shares the kernel's origin (served by the kernel
   * itself, or proxied on the same host by the nginx sibling), so the normal
   * case needs no CORS at all. A default wildcard would instead let any page
   * the user has open read every API response cross-origin — a drive-by read
   * of the whole kernel, and a write too on an unauthenticated deployment.
   * Cross-origin callers (a dashboard dev server on another port) are opt-in.
   *
   * Public so a raw handler that writes its own headers (a stream, a file)
   * applies the same rule instead of reaching for `*`.
   */
  corsHeaders(req?: IncomingMessage): Record<string, string> {
    const origin = req?.headers.origin ?? "";
    if (!origin || !this.corsOrigins.includes(origin)) return {};
    // Vary: the same URL answers differently per Origin — caches must not
    // hand one origin's allowance to another.
    return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
  }

  /**
   * A route for an operation shared with an RPC action (see `Operation`). Its
   * input is the query, the JSON body and the path params in one object,
   * later ones winning, so `PUT /x/:id` and the RPC's `{ id, ... }` arrive
   * the same.
   */
  operation(method: RouteMethod, path: string, op: Operation, opts?: RouteOptions): void {
    this.route<unknown>(method, path, ({ query, body, params }) => op({
      ...Object.fromEntries(query),
      ...(typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {}),
      ...params,
    }), opts);
  }

  /** `emptyAs`: resolve to this instead of rejecting when the body is empty. */
  /**
   * The JSON body. For a user restricted to some offices, a body naming an
   * agent, office or run outside them is refused with a 403 (core/scope.ts).
   */
  async parseBody<T = unknown>(req: IncomingMessage, maxBytes = 10 * 1024 * 1024, emptyAs?: T): Promise<T> {
    const body = await this.readBody<T>(req, maxBytes, emptyAs);
    this.asRequester(req, () => assertScope(body, levelOf(req.method)));
    return body;
  }

  /** Runs `fn` as the request's principal, even where the async context was lost. */
  private asRequester<R>(req: IncomingMessage | undefined, fn: () => R): R {
    const p = req ? this.principals.get(req) : undefined;
    if (!p || getPrincipal()) return fn();
    return runWithContext({ ...getRequestContext(), principal: p }, fn);
  }

  private readBody<T = unknown>(req: IncomingMessage, maxBytes: number, emptyAs?: T): Promise<T> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let totalSize = 0;
      req.on("data", (chunk: Buffer) => {
        totalSize += chunk.length;
        if (totalSize > maxBytes) {
          req.destroy();
          reject(new Error(`Request body exceeds ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (totalSize === 0 && emptyAs !== undefined) { resolve(emptyAs); return; }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")) as T);
        } catch {
          reject(new Error("Invalid JSON body"));
        }
      });
      req.on("error", reject);
    });
  }

  private responded(res: ServerResponse): boolean {
    return res.headersSent || res.writableEnded || this.answered.has(res);
  }

  json(res: ServerResponse, status: number, data: unknown, req?: IncomingMessage): void {
    this.answered.add(res);
    // A user restricted to some offices gets lists and maps without the
    // agents, offices and runs outside them (core/scope.ts).
    const body = JSON.stringify(this.asRequester(req ?? this.requestOf.get(res), () => filterForScope(data)));
    const cors = this.corsHeaders(req);
    // Gzip if client accepts it and response is large enough
    if (req && body.length > GZIP_THRESHOLD && req.headers["accept-encoding"]?.includes("gzip")) {
      gzipAsync(Buffer.from(body)).then((compressed) => {
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Encoding": "gzip",
          ...cors,
          "Cache-Control": "no-store",
          ...SECURITY_HEADERS,
        });
        res.end(compressed);
      }).catch(() => {
        // Fallback to uncompressed on gzip error
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          ...cors,
          "Cache-Control": "no-store",
          ...SECURITY_HEADERS,
        });
        res.end(body);
      });
      return;
    }
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      ...cors,
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
    });
    res.end(body);
  }

  /**
   * Who may open the event broker (/api/auth/broker, and the live socket a
   * native install proxies itself): 204 the super admin, 200 a user when the
   * broker holds users to their permissions, 403 another user, 401 no one.
   * The token comes from the socket's original URI when there is one (a
   * browser cannot set headers on a WebSocket), else from the request.
   */
  private brokerDecision(req: IncomingMessage, originalUri: string, queryToken: string | null): { status: 200 | 204 | 401 | 403; principal: Principal | null } {
    if (!this.authToken) return { status: 204, principal: SUPER_ADMIN };
    const qIdx = originalUri.indexOf("?");
    const fromUri = qIdx >= 0 ? new URLSearchParams(originalUri.slice(qIdx + 1)).get("token") : null;
    const principal = fromUri
      ? resolveToken(fromUri, this.authToken)
      : resolveRequestPrincipal(req, this.authToken) ?? resolveToken(queryToken, this.authToken);
    if (principal?.kind === "user" && brokerSupportsPrincipals()) return { status: 200, principal };
    return { status: principal?.kind === "super_admin" ? 204 : principal ? 403 : 401, principal };
  }

  /**
   * Serve the dashboard's live socket (/mtw) by proxying it to the broker
   * this kernel runs as a sidecar. Docker leaves it unset: nginx does it there.
   */
  setLiveSocketUpstream(upstream: LiveSocketUpstream | null): void {
    this.liveSocketUpstream = upstream;
  }

  async start(): Promise<boolean> {
    return new Promise((ok) => {
      this.server = createServer((req, res) => this.handleRequest(req, res));
      this.server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const handled = proxyLiveSocket({
          req, socket, head,
          upstream: this.liveSocketUpstream,
          decide: (r) => this.brokerDecision(r, r.url ?? "", null).status,
        });
        // Every other WebSocket lives on its own server; nothing upgrades here.
        if (!handled) socket.destroy();
      });
      // Node's default (300 s for the whole request body) kills a 100 MB chat
      // attachment uploaded over a slow tunnel halfway through.
      this.server.requestTimeout = 15 * 60 * 1000;
      this.server.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE") {
          log.warn(`Dashboard port ${this.port} already in use — skipping (another instance is serving the dashboard)`);
          this.server = null;
          ok(false);
        } else {
          throw err;
        }
      });
      this.server.listen(this.port, this.bindHost, () => {
        log.info(`Dashboard HTTP server listening on http://${this.bindHost}:${this.port}`);
        if (!this.authToken) {
          // H7 fail-closed: with no token the bind was forced to loopback, so
          // the (unauthenticated) tool surface is not remotely reachable.
          log.warn(
            `SECURITY: KERNEL_AUTH_TOKEN is empty — authentication is DISABLED and the server is bound to ${this.bindHost} (localhost only). `
              + "Set KERNEL_AUTH_TOKEN to enable auth; only then is KERNEL_DASHBOARD_BIND honored for LAN/remote access.",
          );
        } else if (this.bindHost === "0.0.0.0") {
          log.warn(
            "SECURITY: dashboard bound to 0.0.0.0 — anyone on the LAN with KERNEL_AUTH_TOKEN can hit /api/*. "
              + "Set KERNEL_DASHBOARD_BIND=127.0.0.1 to restrict to localhost.",
          );
        }
        ok(true);
      });
    });
  }

  /** Register a callback for static file changes (for hot reload). */
  watchStatic(onChange: () => void): void {
    this.onStaticChange = onChange;
    try {
      let debounce: ReturnType<typeof setTimeout> | null = null;
      this.watcher = watch(this.staticDir, { recursive: true }, () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => {
          log.info("Static file changed — notifying clients");
          this.htmlCache = null; // invalidate SPA cache on static file change
          this.onStaticChange?.();
        }, 300);
      });
      this.watcher.unref();
      log.info("Static file watcher active (hot reload enabled)");
    } catch (err) {
      log.warn("Could not watch static dir for hot reload", err);
    }
  }

  async stop(): Promise<void> {
    this.watcher?.close();
    if (this.rateLimitCleanup) clearInterval(this.rateLimitCleanup);
    return new Promise((ok) => {
      const server = this.server;
      if (!server) return ok();
      // close() only stops accepting: it resolves once every open connection
      // is gone. An idle keep-alive socket holds it for keepAliveTimeout (5 s),
      // and a response whose client hung up mid-stream, or an event stream,
      // can hold it indefinitely. Drop the idle ones now and give the rest a
      // moment to finish before cutting them.
      let force: ReturnType<typeof setTimeout> | undefined;
      server.close(() => {
        if (force) clearTimeout(force);
        log.info("Dashboard HTTP server stopped");
        ok();
      });
      server.closeIdleConnections?.();
      force = setTimeout(() => server.closeAllConnections?.(), STOP_GRACE_MS);
      force.unref?.();
    });
  }

  /**
   * Serve a request that arrived through another listener — the onion gateway
   * (peering/onion-gateway.ts), which has already filtered the path down to
   * the services the operator chose to publish and applied its own rate limit.
   */
  dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.handleRequest(req, res);
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // CORS preflight. Without an allow-listed Origin the response carries no
    // CORS headers at all, which the browser reads as "denied" — the request
    // never leaves the preflight.
    if (req.method === "OPTIONS") {
      const cors = this.corsHeaders(req);
      res.writeHead(204, {
        ...cors,
        ...(Object.keys(cors).length > 0
          ? {
              "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
              "Access-Control-Allow-Headers":
                "Content-Type, Authorization, mcp-session-id, mcp-protocol-version",
            }
          : {}),
        ...SECURITY_HEADERS,
      });
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://localhost:${this.port}`);
    const pathname = url.pathname;

    // ── API rate limiting ──
    if (pathname.startsWith("/api/") && !this.checkApiRateLimit(req)) {
      res.writeHead(429, { "Content-Type": "application/json", ...SECURITY_HEADERS });
      res.end(JSON.stringify({ error: "Too many requests. Try again later." }));
      return;
    }

    // ── Auth verification endpoint (built-in, before route matching) ──
    if (pathname === "/api/auth/verify") {
      // `valid` keeps its old meaning: the kernel token itself. Callers that
      // gate the whole install on it (the Cloudflare tunnel guard lets the
      // live socket through on `valid`) must not start letting user tokens
      // in, so a user's token answers `valid: false, kind: "user"` and the
      // login page accepts either.
      if (!this.authToken) {
        this.json(res, 200, { valid: true, authEnabled: false, kind: "super_admin" }, req);
      } else {
        const principal = resolveRequestPrincipal(req, this.authToken);
        this.json(res, 200, { valid: principal?.kind === "super_admin", authEnabled: true, kind: principal?.kind ?? null }, req);
      }
      return;
    }

    // ── Event-broker gate (nginx `auth_request` for /mtw, and mtwRequest's
    // own handshake check since 0.5.0, MTW_AUTH_KERNEL_URL) ──
    // 204: the super admin, who may do anything on the broker.
    // 200 {kind:"user", id}: a user, only when the connected broker holds
    // users to their permissions (core/mtw/broker-features.ts): `changes`
    // and their own channel, and RPC that the kernel runs as them. On an
    // older broker a user would reach every channel and tool, so a user
    // gets 403 there and works over HTTP. nginx passes the socket's
    // original URI, whose `?token=` carries the token (a browser cannot set
    // headers on a WebSocket).
    if (pathname === "/api/auth/broker") {
      const { status, principal } = this.brokerDecision(req, String(req.headers["x-original-uri"] ?? ""), url.searchParams.get("token"));
      if (status === 200) { this.json(res, 200, { kind: "user", id: principal!.id }, req); return; }
      res.writeHead(status, SECURITY_HEADERS);
      res.end();
      return;
    }

    // ── Authentication gate ──
    // Exempt paths (/api/health, /api/auth/verify) and non-API paths skip auth.
    // /mcp has its own auth mechanism.
    let principal: Principal | null = null;
    if (
      this.authToken &&
      pathname.startsWith("/api/") &&
      !isAuthExemptPath(pathname) &&
      // Peering endpoints authenticate the caller by signature instead; the
      // token gate would reject a friend before its credential is ever read.
      !isPeerAuthenticatedPath(pathname) &&
      // Project webhooks authenticate by HMAC signature (projects module).
      !isWebhookPath(req.method ?? "", pathname)
    ) {
      principal = resolveRequestPrincipal(req, this.authToken);
      if (!principal) {
        this.json(res, 401, { error: "Unauthorized" }, req);
        return;
      }
      // Authenticated is not authorized: a user's token reaches only what
      // the access rules grant it (core/principal.ts). The super admin
      // always passes.
      const denied = authorizeRequest(principal, pathname, req.method ?? "GET");
      if (denied) {
        this.json(res, denied.status, denied.body, req);
        return;
      }
    } else if (!this.authToken && pathname.startsWith("/api/")) {
      // Auth disabled: every caller is the super admin, as before users.
      principal = SUPER_ADMIN;
    }

    // The rest of the request runs knowing who made it, so routes and the
    // operations they call can read `getPrincipal()`.
    if (principal) {
      const who = principal;
      this.principals.set(req, who);
      this.requestOf.set(res, req);
      return runWithContext({ ...getRequestContext(), principal: who }, () => this.routeRequest(req, res, url, pathname));
    }
    return this.routeRequest(req, res, url, pathname);
  }

  /** Everything after authentication: preconditions, routes, static files. */
  private async routeRequest(req: IncomingMessage, res: ServerResponse, url: URL, pathname: string): Promise<void> {
    // ── Preconditions ──
    // After auth, so an unauthenticated caller learns nothing about how the
    // install is configured. `/mcp` is deliberately outside: it is not a page,
    // it carries its own auth, and cutting it off would break every connected
    // client with an error none of them can act on.
    if (pathname.startsWith("/api/")) {
      for (const check of this.preconditions) {
        const failure = check(pathname, req.method ?? "GET");
        if (failure) {
          this.json(res, failure.status, failure.body, req);
          return;
        }
      }
    }

    const key = `${req.method}:${pathname}`;

    const run = async (handler: RouteHandler) => {
      try {
        // Ids in the path and the query: an agent, office or run outside a
        // restricted user's offices is refused before the handler runs.
        const params = (req as unknown as { params?: Record<string, string> }).params ?? {};
        assertScope({ ...Object.fromEntries(url.searchParams), ...params }, levelOf(req.method));
        await handler(req, res);
      } catch (err) {
        if (isHttpError(err) && !this.responded(res)) { this.json(res, err.status, err.body ?? { error: err.message }, req); return; }
        log.error(`HTTP handler error: ${key}`, err);
        if (!this.responded(res)) this.json(res, 500, { error: "Internal server error" }, req);
      }
    };

    const handler = this.routes.get(key);
    if (handler) { await run(handler); return; }

    // Try parameterized routes
    for (const entry of this.paramRoutes) {
      const m = key.match(entry.pattern);
      if (m) {
        const params: Record<string, string> = {};
        entry.keys.forEach((k, i) => { params[k] = m[i + 1]; });
        (req as unknown as { params: Record<string, string> }).params = params;
        await run(entry.handler);
        return;
      }
    }

    // Standalone upload page
    if (url.pathname === "/upload") {
      const here = dirname(fileURLToPath(import.meta.url));
      // Source layout (src/core/ → src/modules/dashboard/static/) vs bundled
      // layout (dist/ → dist/static/, where `npm run build` copies the dir).
      const candidates = [
        resolve(here, "../modules/dashboard/static/upload.html"),
        resolve(here, "static/upload.html"),
      ];
      const uploadPath = candidates.find((p) => existsSync(p)) ?? candidates[0];
      try {
        const html = readFileSync(uploadPath, "utf-8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          ...SECURITY_HEADERS,
        });
        res.end(html);
      } catch {
        this.json(res, 500, { error: "Upload page not found" });
      }
      return;
    }

    // Static assets (_app/, favicon, etc.) — serve with correct MIME type and long cache
    if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/mcp")) {
      const assetPath = resolve(this.staticDir, url.pathname.replace(/^\//, ""));
      const ext = extname(assetPath);
      if (ext && ext !== ".html" && existsSync(assetPath)) {
        try {
          const data = readFileSync(assetPath);
          const mime = MIME[ext] ?? "application/octet-stream";
          const isImmutable = url.pathname.startsWith("/_app/immutable/");
          res.writeHead(200, {
            "Content-Type": mime,
            "Cache-Control": isImmutable ? "public, max-age=31536000, immutable" : "public, max-age=3600",
            ...SECURITY_HEADERS,
          });
          res.end(data);
        } catch {
          this.json(res, 404, { error: "Asset not found" });
        }
        return;
      }

      // SPA fallback — serve index.html for all non-API, non-asset routes (always read from disk)
      try {
        const indexPath = resolve(this.staticDir, "index.html");
        const html = readFileSync(indexPath, "utf-8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache",
          "Expires": "0",
          ...SECURITY_HEADERS,
        });
        res.end(html);
      } catch {
        this.json(res, 500, { error: "Dashboard HTML not found" });
      }
      return;
    }

    this.json(res, 404, { error: "Not found" });
  }
}
