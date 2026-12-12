/**
 * Public keys for verifying marketplace REVIEW signatures (Ed25519).
 *
 * A review signature says "Kernl reviewed exactly this version of a
 * third-party extension, with exactly these permissions". It is a different
 * statement from the vendor signature made with LICENSE_PUBLIC_KEY's private
 * half, which means "Kernl built this" — so it uses a different key, and that
 * key never signs licenses.
 *
 * Keyed by `key_id` so the key can rotate: add the new key, start signing with
 * it, and keep the old one here for as long as versions it approved should
 * still install.
 *
 * Empty until the review key exists. With no keys every review signature fails
 * to verify, so no third-party bundle is ever treated as reviewed by accident.
 */
export const REVIEW_PUBLIC_KEYS: Readonly<Record<string, string>> = {};
