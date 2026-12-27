/**
 * Marketplace review signatures — Ed25519 over a canonical JSON payload.
 *
 * When a LifeKernl reviewer approves a version of a third-party extension, the
 * store signs `{publisher, slug, version, sha256, permissions, reviewed_at}`
 * with the review key. The signature travels DETACHED from the bundle (the
 * store returns it next to the download), because writing it into the bundle
 * would mean repacking the tar on the store side.
 *
 * Binding `permissions` into the payload is deliberate: a later version that
 * asks for more cannot reuse an older approval, and a bundle whose manifest
 * was edited after review fails here even when its sha256 is unchanged — the
 * digest leaves `integrity` out, not the permissions.
 *
 * Third-party naming rules live here too, because they only mean something
 * once a bundle claims a publisher: slug `<publisher>-<name>` and id
 * `community.<publisher>.<name>`, so a community extension can neither take a
 * first-party slug nor pass for one.
 *
 * Web Crypto only (Bun, Node 20+ and Workers), so the store can import the
 * signer as is.
 */

import { REVIEW_PUBLIC_KEYS } from "../../core/license/review-keys.js";

const ALGO = { name: "Ed25519" } as const;

/** What a reviewer's approval covers. */
export interface ReviewPayload {
  v: 1;
  publisher: string;
  slug: string;
  version: string;
  /** manifest.integrity.sha256 of the reviewed bundle (hex). */
  sha256: string;
  /** manifest.permissions as reviewed. Compared as a set. */
  permissions: string[];
  /** Seconds since epoch. */
  reviewed_at: number;
}

/** The detached signature as the store hands it out. */
export interface ReviewSignature {
  key_id: string;
  payload: ReviewPayload;
  /** Base64 Ed25519 signature over canonicalReviewPayload(payload). */
  sig: string;
}

/** Minimal manifest shape the review check needs. */
export interface ReviewedManifest {
  id: string;
  slug: string;
  version: string;
  publisher?: string;
  permissions?: readonly string[];
}

export const PUBLISHER_HANDLE_RE = /^[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/;

// ── Encoding ───────────────────────────────────────────────────────────

function pemToDer(pem: string, label: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(`-----BEGIN ${label}-----`, "")
    .replace(`-----END ${label}-----`, "")
    .replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

function sortedPermissions(perms: readonly string[] | undefined): string[] {
  return [...new Set(perms ?? [])].sort();
}

/**
 * The exact bytes that get signed: keys in a fixed order, permissions sorted
 * and de-duplicated, no whitespace. Signer and verifier both go through here.
 */
export function canonicalReviewPayload(p: ReviewPayload): string {
  return JSON.stringify({
    permissions: sortedPermissions(p.permissions),
    publisher: p.publisher,
    reviewed_at: p.reviewed_at,
    sha256: p.sha256,
    slug: p.slug,
    v: p.v,
    version: p.version,
  });
}

/** Decode the store's `X-Kernl-Review-Signature` header (base64 JSON). */
export function decodeReviewSignature(headerValue: string | null | undefined): ReviewSignature | null {
  if (!headerValue) return null;
  try {
    const parsed = JSON.parse(Buffer.from(headerValue, "base64").toString("utf-8")) as ReviewSignature;
    const p = parsed?.payload;
    if (
      typeof parsed?.key_id !== "string" ||
      typeof parsed?.sig !== "string" ||
      !p ||
      p.v !== 1 ||
      typeof p.publisher !== "string" ||
      typeof p.slug !== "string" ||
      typeof p.version !== "string" ||
      typeof p.sha256 !== "string" ||
      !Array.isArray(p.permissions) ||
      !p.permissions.every((x) => typeof x === "string") ||
      typeof p.reviewed_at !== "number"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Encode a signature for the header. The store's side of decodeReviewSignature. */
export function encodeReviewSignature(sig: ReviewSignature): string {
  return Buffer.from(JSON.stringify(sig), "utf-8").toString("base64");
}

// ── Crypto ─────────────────────────────────────────────────────────────

/**
 * Sign a payload with the review private key (PKCS#8 PEM). Store-side only —
 * the private key never reaches a kernel. Exported for the store and for tests.
 */
export async function signReviewPayload(
  payload: ReviewPayload,
  privateKeyPem: string,
  keyId: string,
): Promise<ReviewSignature> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(privateKeyPem, "PRIVATE KEY"),
    ALGO,
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(ALGO, key, new TextEncoder().encode(canonicalReviewPayload(payload)));
  return { key_id: keyId, payload, sig: Buffer.from(sig).toString("base64") };
}

/**
 * Verify a review signature against the known review keys (SPKI PEM by
 * key_id). Never throws; an unknown key_id is a failure.
 */
export async function verifyReviewSignature(
  signature: ReviewSignature,
  keys: Readonly<Record<string, string>> = REVIEW_PUBLIC_KEYS,
): Promise<boolean> {
  const pem = Object.hasOwn(keys, signature.key_id) ? keys[signature.key_id] : undefined;
  if (!pem) return false;
  try {
    const key = await crypto.subtle.importKey("spki", pemToDer(pem, "PUBLIC KEY"), ALGO, false, ["verify"]);
    const sig = Uint8Array.from(Buffer.from(signature.sig, "base64"));
    return await crypto.subtle.verify(
      ALGO,
      key,
      sig,
      new TextEncoder().encode(canonicalReviewPayload(signature.payload)),
    );
  } catch {
    return false;
  }
}

// ── Decisions ──────────────────────────────────────────────────────────

/**
 * Why a manifest breaks the community naming rules for `publisher`, or null
 * when it follows them.
 */
export function communityNamingProblem(manifest: ReviewedManifest, publisher: string): string | null {
  if (!PUBLISHER_HANDLE_RE.test(publisher)) {
    return `publisher "${publisher}" is not a valid handle`;
  }
  const prefix = `${publisher}-`;
  if (!manifest.slug.startsWith(prefix) || manifest.slug.length === prefix.length) {
    return `slug "${manifest.slug}" must start with "${prefix}"`;
  }
  const expectedId = `community.${publisher}.${manifest.slug.slice(prefix.length)}`;
  if (manifest.id !== expectedId) {
    return `id "${manifest.id}" must be "${expectedId}"`;
  }
  return null;
}

function samePermissions(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const x = sortedPermissions(a);
  const y = sortedPermissions(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * Whether `signature` is a valid review of exactly this unpacked bundle.
 * Returns the reason when it is not. `verify` is injected for tests.
 */
export async function reviewProblem(
  manifest: ReviewedManifest,
  sha256Hex: string,
  signature: ReviewSignature,
  verify: (s: ReviewSignature) => Promise<boolean> = (s) => verifyReviewSignature(s),
): Promise<string | null> {
  if (!(await verify(signature))) {
    return "review signature does not verify against any known review key";
  }
  const p = signature.payload;
  if (p.sha256 !== sha256Hex) return "review signature covers different bundle contents";
  if (p.slug !== manifest.slug) return `review signature is for "${p.slug}", not "${manifest.slug}"`;
  if (p.version !== manifest.version) {
    return `review signature is for version ${p.version}, not ${manifest.version}`;
  }
  if (manifest.publisher !== undefined && manifest.publisher !== p.publisher) {
    return `manifest publisher "${manifest.publisher}" does not match the reviewed publisher "${p.publisher}"`;
  }
  if (!samePermissions(p.permissions, manifest.permissions)) {
    return "the bundle declares different permissions from the ones that were reviewed";
  }
  return communityNamingProblem(manifest, p.publisher);
}
