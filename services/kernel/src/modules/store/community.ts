/**
 * Community marketplace HTTP client.
 *
 * Third-party extensions that LifeKernl reviewed. Free and unauthenticated — no
 * license goes out with any of these requests:
 *   • GET /store/community/catalog                 — the latest approved version
 *                                                    of every listed extension
 *   • GET /store/community/download?slug=&version= — its bundle, with the review
 *                                                    signature in a header
 *   • GET /store/community/revoked                 — versions LifeKernl took back
 *
 * The review signature is what makes a download trustworthy, not the
 * transport: ExtensionService refuses a community bundle whose signature does
 * not verify against the embedded review keys.
 *
 * Pure over an injectable `fetch` so it's unit-testable without a network.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleFileName } from "../extensions/bundle.js";
import { decodeReviewSignature, type ReviewSignature } from "../extensions/review-signature.js";
import { STORE_TIMEOUT_MS } from "./client.js";

export const REVIEW_SIGNATURE_HEADER = "X-Kernl-Review-Signature";

export interface CommunityPublisher {
  handle: string;
  display_name: string;
  url: string | null;
}

export interface CommunityCatalogItem {
  slug: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  category?: string | null;
  /** ExtensionManifest.type this item installs as. */
  ext_type?: string | null;
  /** SPDX id or license name, when the store sends it. */
  license?: string | null;
  publisher: CommunityPublisher;
  version: string;
  sha256: string;
  size_bytes?: number;
  permissions: string[];
  /** Epoch ms when LifeKernl approved this version. */
  reviewed_at?: number | null;
}

export interface RevokedEntry {
  slug: string;
  versions: string[];
  reason: string;
  /** Epoch ms. */
  revoked_at: number;
}

type FetchLike = typeof fetch;

function base(storeUrl: string): string {
  return storeUrl.replace(/\/+$/, "");
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body?.error) return body.error;
  } catch {
    /* non-JSON body */
  }
  return `HTTP ${res.status}`;
}

function isCatalogItem(x: unknown): x is CommunityCatalogItem {
  const o = x as CommunityCatalogItem;
  return (
    !!o &&
    typeof o.slug === "string" &&
    typeof o.name === "string" &&
    typeof o.version === "string" &&
    !!o.publisher &&
    typeof o.publisher.handle === "string" &&
    Array.isArray(o.permissions) &&
    o.permissions.every((p) => typeof p === "string")
  );
}

export async function fetchCommunityCatalog(
  storeUrl: string,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 15_000,
): Promise<CommunityCatalogItem[]> {
  const res = await fetchImpl(`${base(storeUrl)}/store/community/catalog`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`community catalog request failed: ${await readError(res)}`);
  const data = (await res.json()) as { items?: unknown[] };
  // Drop malformed rows instead of failing the whole shelf over one of them.
  return Array.isArray(data.items) ? data.items.filter(isCatalogItem) : [];
}

export interface DownloadedCommunityBundle {
  path: string;
  bytes: number;
  downloadUrl: string;
  /** Decoded from the review-signature header; null when absent or malformed. */
  reviewSignature: ReviewSignature | null;
}

/**
 * Download `slug` (a specific `version`, or the latest approved one) to a
 * fresh temp file. Throws the store's own message on 404/410.
 */
export async function downloadCommunityBundle(args: {
  storeUrl: string;
  slug: string;
  version?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<DownloadedCommunityBundle> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const qs = new URLSearchParams({ slug: args.slug });
  if (args.version) qs.set("version", args.version);
  const downloadUrl = `${base(args.storeUrl)}/store/community/download?${qs}`;
  const res = await fetchImpl(downloadUrl, { signal: AbortSignal.timeout(args.timeoutMs ?? STORE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(await readError(res));
  const reviewSignature = decodeReviewSignature(res.headers.get(REVIEW_SIGNATURE_HEADER));
  const bytes = new Uint8Array(await res.arrayBuffer());
  const dir = await mkdtemp(join(tmpdir(), "kernl-community-"));
  const path = join(dir, bundleFileName(args.slug));
  await writeFile(path, bytes);
  return { path, bytes: bytes.byteLength, downloadUrl, reviewSignature };
}

export async function fetchRevokedList(
  storeUrl: string,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 15_000,
): Promise<RevokedEntry[]> {
  const res = await fetchImpl(`${base(storeUrl)}/store/community/revoked`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`revocation list request failed: ${await readError(res)}`);
  const data = (await res.json()) as { items?: unknown[] };
  if (!Array.isArray(data.items)) throw new Error("revocation list has no items");
  return data.items.filter(
    (x): x is RevokedEntry =>
      !!x &&
      typeof (x as RevokedEntry).slug === "string" &&
      Array.isArray((x as RevokedEntry).versions) &&
      (x as RevokedEntry).versions.every((v) => typeof v === "string"),
  ).map((x) => ({ ...x, reason: typeof x.reason === "string" ? x.reason : "", revoked_at: typeof x.revoked_at === "number" ? x.revoked_at : 0 }));
}
