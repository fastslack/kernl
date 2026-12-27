import type { IncomingMessage } from "node:http";
import { resolveToken, safeEqual, type Principal } from "./principal.js";

/** Paths that bypass authentication (health check, auth verification, MCP has its own auth). */
export const AUTH_EXEMPT_PATHS = ["/api/health", "/api/metrics", "/api/auth/verify", "/api/auth/broker"];

/**
 * Prefixes served to anyone, matched on the path.
 *
 * Brand logos are bundled SVGs, byte-identical on every install, and the route
 * that serves them already refuses any name that could escape its directory —
 * so there is nothing here to protect. They have to be readable without a
 * token because an `<img src>` cannot send an Authorization header: behind the
 * gate, every provider logo in the AI screens renders as a broken image and
 * nothing says why. The `?auth=` fallback below would also work, but it would
 * put the static token into a dozen image URLs per page, and so into history
 * and logs, to guard a picture of a logo.
 */
export const AUTH_EXEMPT_PREFIXES = ["/api/extensions/brand/", "/api/comms/unsubscribe/"];

export function isAuthExemptPath(pathname: string): boolean {
  return AUTH_EXEMPT_PATHS.includes(pathname) || AUTH_EXEMPT_PREFIXES.some((p) => pathname.startsWith(p));
}

/**
 * Paths that carry their own authentication and must bypass the kernel token
 * check — otherwise the credential they *do* present can never be evaluated.
 *
 * These are the instance-peering endpoints: another LifeKernl proves who it is
 * with a NIP-98 signature and is then checked against the friends list. It has
 * no reason to hold this kernel's token, and handing one out would defeat the
 * purpose. Exempt from the token, never from authentication.
 */
export const PEER_AUTH_PATHS = [
  "/api/cinema/directories/friend-view",
  "/api/peering/relay",
  // Friend-to-friend transfers (file-lane): offer, status, parts, cancel.
  "/api/peering/transfer",
  // A trusted friend asking which Social persona runs here (link-proof).
  "/api/peering/persona",
  // A phone pushing HealthKit samples. Same reasoning as the peering routes:
  // it presents a token minted for this one endpoint and nothing else, and
  // requiring the kernel's master token as well would mean putting the key to
  // mail, files and agents into a third-party iOS app to sync step counts.
  // The route verifies its own credential — exempt from the token, never from
  // authentication.
  "/api/apple-health/push",
];

/** True when the path authenticates itself and should skip the token gate. */
export function isPeerAuthenticatedPath(pathname: string): boolean {
  return PEER_AUTH_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

/**
 * Checks if a request carries a valid Bearer token.
 * If no token is configured (empty string), auth is disabled — all requests pass.
 *
 * Accepts the token in either of:
 *   * `Authorization: Bearer <token>` header (preferred — used by `fetch`).
 *   * `?auth=<token>` query string — honored ONLY for requests that can't set
 *     a custom header in the browser:
 *       - SSE/EventSource (`Accept: text/event-stream`).
 *       - Media-streaming routes loaded by `<video>`/`<img>`/`<track>` elements
 *         and by ffmpeg/ffprobe child processes (transcode, file/stream,
 *         webseed-proxy). None of these can attach an Authorization header.
 *     Restricting the query fallback to this narrow allow-list keeps the static
 *     token off the general JSON API (and so out of most logs/history).
 *
 * For all other requests, only the Bearer header is accepted.
 */

/**
 * Routes served to header-less clients (video elements, ffmpeg). These must
 * accept the `?auth=<token>` query fallback or playback + server-side audio
 * extraction (subtitle generation) break with 401.
 *
 * Cinema's two media routes belong here for exactly the reason the paid
 * torrents ones do, and were missing: a `<video src>` cannot set an
 * Authorization header, so every playback in the free module answered 401 and
 * the player sat at 0:00 with no error anywhere — the request never reached a
 * handler that could report one. The cinema frontend was already appending
 * `&auth=<token>` (Page.svelte:2100); only this list had not been told.
 *
 * `/api/transfers/:id/files/:n`: download of a received file from an
 * `<a download>`, which cannot set headers.
 */
const AUTH_QUERY_PATH_RE =
  /^\/api\/(torrents\/(transcode|webseed-proxy|[^/?#]+\/file\/\d+\/stream)|cinema\/media\/(transcode|webseed-proxy|convert\/file$)|blender\/jobs\/[^/?#]+\/frame\/[^/?#]+$|transfers\/[^/?#]+\/files\/\d+$)/;

/**
 * The credential a request presents, or null. Same rules as above: the
 * Bearer header always, `?auth=` only where a header cannot be set.
 */
export function extractRequestToken(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader) {
    const parts = authHeader.split(" ");
    if (parts[0] === "Bearer" && parts[1]) return parts[1];
  }
  // Query-string fallback. `req.url` is path+query — parse the bare query
  // string instead of new URL() to avoid needing a real host.
  const url = req.url ?? "";
  const qIdx = url.indexOf("?");
  if (qIdx >= 0) {
    const accept = req.headers.accept ?? "";
    const path = url.slice(0, qIdx);
    if (accept.includes("text/event-stream") || AUTH_QUERY_PATH_RE.test(path)) {
      const params = new URLSearchParams(url.slice(qIdx + 1));
      const q = params.get("auth");
      if (q) return q;
    }
  }
  return null;
}

/**
 * Who the request comes from: the super admin (the kernel token), a user (a
 * personal token), or null for no one. With no kernel token configured, auth
 * is disabled and everyone is the super admin.
 */
export function resolveRequestPrincipal(req: IncomingMessage, masterToken: string): Principal | null {
  return resolveToken(extractRequestToken(req), masterToken);
}

/** True when the request carries the kernel token itself (super admin). */
export function isAuthenticated(req: IncomingMessage, token: string): boolean {
  const presented = extractRequestToken(req);
  return presented !== null && safeEqual(presented, token);
}

/**
 * Project connector webhooks (src/modules/projects). Exempt from the token,
 * never from authentication: the route verifies the HMAC signature itself.
 */
export const WEBHOOK_PREFIXES = ["/api/projects/webhook/"];

/** Only `POST <prefix><slug>` — one segment, nothing below it, no other method. */
export function isWebhookPath(method: string, pathname: string): boolean {
  if (method !== "POST") return false;
  return WEBHOOK_PREFIXES.some((p) => pathname.startsWith(p) && /^[^/]+$/.test(pathname.slice(p.length)));
}
