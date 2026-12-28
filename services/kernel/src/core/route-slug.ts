/**
 * The `:slug` of the driver and provider admin routes
 * (/api/db-drivers, /api/sandbox-drivers, /api/llm-providers).
 */

import { HttpError } from "./http-server.js";

const ROUTE_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/** The validated `:slug` of a raw request, or null. */
export function slugOf(req: unknown): string | null {
  const slug = (req as { params?: Record<string, string> }).params?.slug;
  return slug && ROUTE_SLUG_RE.test(slug) ? slug : null;
}

/** The validated `:slug`, or a 400. */
export function requireSlug(params: Record<string, string>): string {
  const slug = slugOf({ params });
  if (!slug) throw new HttpError(400, "invalid slug");
  return slug;
}
