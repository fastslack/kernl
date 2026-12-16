/**
 * The publisher's Ed25519 key and signature.
 *
 * The key pair lives in `~/.config/kernl/publisher/` (or `$KERNL_CONFIG_DIR/publisher/`):
 * `<handle>.key` (PKCS#8 PEM, mode 0600) and `<handle>.pub` (SPKI PEM, the one
 * you paste in the developer portal). The signature covers the canonical
 * payload below; the store's issuer verifies the same bytes
 * (issuer/src/market/signatures.ts in kernl-pro).
 */

import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface PublisherPayload {
  publisher: string;
  slug: string;
  version: string;
  sha256: string;
}

/** The bytes an author signs: fixed key order, no whitespace. */
export function canonicalPublisherPayload(p: PublisherPayload): string {
  return JSON.stringify({ publisher: p.publisher, sha256: p.sha256, slug: p.slug, v: 1, version: p.version });
}

export function publisherKeyDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.KERNL_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "kernl");
  return join(base, "publisher");
}

export function keyPaths(handle: string, dir = publisherKeyDir()): { privateKey: string; publicKey: string } {
  return { privateKey: join(dir, `${handle}.key`), publicKey: join(dir, `${handle}.pub`) };
}

/** Create a key pair for `handle`. Refuses to overwrite one that exists unless `force`. */
export async function generatePublisherKey(
  handle: string,
  opts: { dir?: string; force?: boolean } = {},
): Promise<{ privateKey: string; publicKey: string; publicPem: string }> {
  const paths = keyPaths(handle, opts.dir);
  if (existsSync(paths.privateKey) && !opts.force) {
    throw new Error(`a key for "${handle}" already exists at ${paths.privateKey} — pass --force to replace it`);
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  await mkdir(opts.dir ?? publisherKeyDir(), { recursive: true, mode: 0o700 });
  await writeFile(paths.privateKey, privatePem, { mode: 0o600 });
  await chmod(paths.privateKey, 0o600).catch(() => {});
  await writeFile(paths.publicKey, publicPem);
  return { ...paths, publicPem };
}

/** Sign the payload with the PKCS#8 PEM private key at `keyPath`. Base64. */
export async function signPublisherPayload(payload: PublisherPayload, keyPath: string): Promise<string> {
  const key = createPrivateKey(await readFile(keyPath, "utf-8"));
  return sign(null, Buffer.from(canonicalPublisherPayload(payload)), key).toString("base64");
}

/** Check a signature against an SPKI PEM public key. */
export function verifyPublisherSignature(payload: PublisherPayload, signatureB64: string, publicPem: string): boolean {
  try {
    return verify(
      null,
      Buffer.from(canonicalPublisherPayload(payload)),
      createPublicKey(publicPem),
      Buffer.from(signatureB64, "base64"),
    );
  } catch {
    return false;
  }
}
