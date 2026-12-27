/**
 * LinkedIn's side of the cross-extension publishing contract. Another
 * extension (Promo Studio) asks for a post with `social.publish.request`; this
 * answers on `social.publish.result`: `accepted` when it takes the job, then
 * `posted` with the link or `failed` with why. Requests for other platforms
 * are ignored.
 */
import { existsSync } from "node:fs";
import { linkedinPostUrl, tokenDaysLeft, type LinkedInService } from "./service.js";
import type { LinkedInAccountRow } from "./types.js";

export const SOCIAL_PUBLISH_REQUEST = "social.publish.request";
export const SOCIAL_PUBLISH_RESULT = "social.publish.result";

export interface PublishRequest {
  request_id: string;
  platform: string;
  video_path: string;
  caption: string;
  title?: string;
}

/**
 * The account a request posts from: LINKEDIN_PUBLISH_ACCOUNT (the display name
 * or the account id) when set, otherwise the single active account with a
 * token — the brand one when there are several.
 */
export function pickPublishAccount(accounts: LinkedInAccountRow[], preferred = process.env.LINKEDIN_PUBLISH_ACCOUNT ?? ""): LinkedInAccountRow | { error: string } {
  const usable = accounts.filter((a) => a.status === "active" && a.access_token);
  const want = preferred.trim().toLowerCase();
  if (want) return usable.find((a) => a.id === preferred.trim() || a.display_name.toLowerCase() === want) ?? { error: `no active LinkedIn account "${preferred.trim()}"` };
  if (usable.length === 1) return usable[0];
  if (!usable.length) return { error: "no LinkedIn account connected: connect one in LifeKernl → LinkedIn" };
  const brand = usable.filter((a) => a.role === "brand");
  return brand.length === 1 ? brand[0] : { error: `${usable.length} LinkedIn accounts could post: set LINKEDIN_PUBLISH_ACCOUNT` };
}

export async function handlePublishRequest(
  svc: LinkedInService,
  payload: unknown,
  emit: (event: string, data: Record<string, unknown>) => void,
): Promise<void> {
  const r = payload as PublishRequest;
  if (!r || r.platform !== "linkedin" || !r.request_id) return;
  const answer = (status: string, extra: Record<string, unknown> = {}) =>
    emit(SOCIAL_PUBLISH_RESULT, { request_id: r.request_id, platform: "linkedin", status, ...extra });
  const account = pickPublishAccount(svc.listAccounts());
  if ("error" in account) return answer("failed", { error: account.error });
  const days = tokenDaysLeft(account.token_expires_at);
  if (days !== null && days < 0) return answer("failed", { error: "the LinkedIn token expired: reconnect the account in LifeKernl → LinkedIn" });
  if (!r.video_path || !existsSync(r.video_path)) return answer("failed", { error: `no video at ${r.video_path}` });
  if ((r.caption ?? "").length > 3000) return answer("failed", { error: `the caption is ${r.caption.length} characters; LinkedIn allows 3000` });
  answer("accepted", { note: account.display_name });
  try {
    const post = await svc.createVideoPost({
      account_id: account.id, text: r.caption ?? "", video_path: r.video_path, title: r.title, source_request: r.request_id,
    });
    answer("posted", { external_id: post.id, url: linkedinPostUrl(post.post_urn) });
  } catch (e) {
    answer("failed", { error: e instanceof Error ? e.message : String(e) });
  }
}

/** What the page shows for an account: never its tokens. */
export function accountView(a: LinkedInAccountRow) {
  return {
    id: a.id, display_name: a.display_name, urn: a.urn, status: a.status, role: a.role,
    token_expires_at: a.token_expires_at, days_left: tokenDaysLeft(a.token_expires_at),
    has_client: !!a.client_id,
  };
}
