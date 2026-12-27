/**
 * The two servers the CLI talks to: the store's developer API (`publish`)
 * and the LifeKernl kernel on the author's machine (`dev`).
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";

export const DEFAULT_STORE_URL = "https://issuer.lifekernl.com";
export const DEFAULT_KERNEL_URL = "http://localhost:3086";

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface CheckFailure {
  check: string;
  message: string;
}

export interface UploadResult {
  ok: boolean;
  status: number;
  versionId?: string;
  versionStatus?: string;
  failures: CheckFailure[];
  scan: Array<{ kind?: string; file?: string; detail?: string; [k: string]: unknown }>;
  error?: string;
}

async function readJson(res: Response): Promise<Record<string, any>> {
  try {
    return (await res.json()) as Record<string, any>;
  } catch {
    return {};
  }
}

/** Upload a `.kernl` to the store. The store runs its checks and answers with them. */
export async function uploadVersion(opts: {
  storeUrl: string;
  token: string;
  bundlePath: string;
  fetchImpl?: FetchFn;
}): Promise<UploadResult> {
  const f = opts.fetchImpl ?? fetch;
  const body = await readFile(opts.bundlePath);
  const res = await f(`${opts.storeUrl.replace(/\/$/, "")}/dev/api/versions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.token}`, "Content-Type": "application/octet-stream" },
    body: new Uint8Array(body).buffer,
  });
  const data = await readJson(res);
  const checks = (data.checks ?? {}) as { failures?: CheckFailure[]; scan?: UploadResult["scan"] };
  return {
    ok: res.ok,
    status: res.status,
    versionId: data.version?.id,
    versionStatus: data.version?.status,
    failures: checks.failures ?? [],
    scan: checks.scan ?? [],
    error: res.ok ? undefined : String(data.error ?? `HTTP ${res.status}`),
  };
}

/** Send an uploaded version to the review queue. */
export async function submitVersion(opts: {
  storeUrl: string;
  token: string;
  versionId: string;
  fetchImpl?: FetchFn;
}): Promise<{ ok: boolean; status?: string; error?: string }> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(
    `${opts.storeUrl.replace(/\/$/, "")}/dev/api/versions/${encodeURIComponent(opts.versionId)}/submit`,
    { method: "POST", headers: { Authorization: `Bearer ${opts.token}` } },
  );
  const data = await readJson(res);
  return res.ok
    ? { ok: true, status: data.version?.status ?? data.status }
    : { ok: false, error: String(data.error ?? `HTTP ${res.status}`) };
}

/**
 * Install a bundle into a local kernel, or upgrade it in place when the slug
 * is already installed. The kernel installs it as `unverified`: no store
 * review signature comes with it.
 */
export async function installIntoKernel(opts: {
  kernelUrl: string;
  token?: string;
  bundlePath: string;
  slug: string;
  fetchImpl?: FetchFn;
}): Promise<{ action: "installed" | "updated"; from?: string; to?: string }> {
  const f = opts.fetchImpl ?? fetch;
  const base = opts.kernelUrl.replace(/\/$/, "");
  const auth: Record<string, string> = opts.token ? { Authorization: `Bearer ${opts.token}` } : {};

  const probe = await f(`${base}/api/extensions/item/${encodeURIComponent(opts.slug)}`, { headers: auth });
  if (probe.status === 401 || probe.status === 403) {
    throw new Error(`the kernel at ${base} refused the request (${probe.status}) — set LIFEKERNL_TOKEN to its KERNEL_AUTH_TOKEN`);
  }
  if (!probe.ok && probe.status !== 404) {
    throw new Error(`the kernel at ${base} answered ${probe.status} when asked for ${opts.slug}`);
  }
  const installed = probe.ok;

  const res = await f(`${base}/api/extensions/upload`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: basename(opts.bundlePath),
      base64: (await readFile(opts.bundlePath)).toString("base64"),
      source: { type: "file", filename: basename(opts.bundlePath), dev: true },
      ...(installed ? { update: true, force: true } : {}),
    }),
  });
  const data = await readJson(res);
  if (!res.ok || data.success !== true) {
    throw new Error(`the kernel did not ${installed ? "update" : "install"} it: ${String(data.error ?? `HTTP ${res.status}`)}`);
  }
  return installed ? { action: "updated", from: data.from, to: data.to } : { action: "installed" };
}
