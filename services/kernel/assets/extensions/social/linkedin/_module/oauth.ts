/**
 * LinkedIn's three-legged OAuth (authorization code flow), as the operator's
 * own LinkedIn app runs it.
 *
 * The app needs two self-serve products: "Sign In with LinkedIn using OpenID
 * Connect" (openid, profile: who the member is) and "Share on LinkedIn"
 * (w_member_social: post as that member). Access tokens last 60 days.
 * LinkedIn hands out refresh tokens only to approved Marketing Developer
 * Platform partners, so for almost every app renewing means going through the
 * consent page again; when a refresh token does come back it is kept and used.
 *
 * Docs: https://learn.microsoft.com/linkedin/shared/authentication/authorization-code-flow
 *       https://learn.microsoft.com/linkedin/shared/authentication/programmatic-refresh-tokens
 */

export const LI_AUTHORIZE = "https://www.linkedin.com/oauth/v2/authorization";
export const LI_TOKEN = "https://www.linkedin.com/oauth/v2/accessToken";
export const MEMBER_SCOPES = ["openid", "profile", "w_member_social"] as const;
/** Where LinkedIn sends the browser back; outside /api so it needs no dashboard session. */
export const CALLBACK_PATH = "/auth/linkedin/callback";
/** LinkedIn's authorization codes live 30 minutes; a state older than that is useless. */
export const STATE_TTL_MS = 30 * 60_000;

export interface TokenReply {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

export function authorizeUrl(input: { client_id: string; redirect_uri: string; state: string; scopes?: readonly string[] }): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: input.client_id,
    redirect_uri: input.redirect_uri,
    state: input.state,
    scope: (input.scopes ?? MEMBER_SCOPES).join(" "),
  });
  return `${LI_AUTHORIZE}?${q.toString()}`;
}

/**
 * A redirect URL LinkedIn will accept and send the browser to: absolute,
 * http(s), no fragment. LinkedIn ignores its query string when matching, so
 * none is kept. Plain http is allowed only for a loopback host.
 */
export function checkRedirectUri(raw: string): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new Error("The redirect URL must be a full address, e.g. https://kernl.example.com/auth/linkedin/callback"); }
  if (u.hash) throw new Error("The redirect URL cannot contain #");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) throw new Error("The redirect URL must use https:// (http:// only for localhost)");
  return `${u.origin}${u.pathname}`;
}

/**
 * What the operator pastes when LinkedIn's redirect cannot reach this LifeKernl:
 * the whole address they landed on, its query string, or the bare code.
 */
export function parseConsentReply(raw: string): { code: string; state?: string } {
  const text = raw.trim();
  if (!text) throw new Error("Paste the address LinkedIn sent you to.");
  const query = text.includes("?") ? text.slice(text.indexOf("?") + 1) : text.includes("code=") || text.includes("error=") ? text : "";
  if (!query) return { code: text };
  const q = new URLSearchParams(query.split("#")[0]);
  const err = q.get("error");
  if (err) throw new Error(consentError(err, q.get("error_description")));
  const code = q.get("code");
  if (!code) throw new Error("That address has no code: approve on LinkedIn's page first, then copy the address you land on.");
  return { code, ...(q.get("state") ? { state: q.get("state")! } : {}) };
}

/** LinkedIn's `error` on the redirect, said for the operator. */
export function consentError(error: string, description?: string | null): string {
  if (error === "user_cancelled_authorize" || error === "user_cancelled_login") return "LinkedIn: the connection was cancelled on LinkedIn's page.";
  if (error === "unauthorized_scope_error") return "LinkedIn refused the scopes: add the products “Sign In with LinkedIn using OpenID Connect” and “Share on LinkedIn” to the app.";
  return `LinkedIn refused: ${description || error}`;
}

/** Reads a token endpoint answer; never echoes a request (it carries the secret). */
export async function readTokenReply(res: Response): Promise<TokenReply> {
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try { body = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  if (!res.ok || !body.access_token) {
    const why = String(body.error_description ?? body.error ?? text.slice(0, 200) ?? `HTTP ${res.status}`);
    if (/redirect[_ ]uri/i.test(why)) throw new Error(`LinkedIn: the redirect URL does not match the one in the app's Auth tab, or the code was already used or expired — connect again (${why})`);
    if (/client|secret/i.test(why) || res.status === 401) throw new Error(`LinkedIn rejected the app credentials: check the Client ID and Primary Client Secret (${why})`);
    throw new Error(`LinkedIn token request failed (${res.status}): ${why}`);
  }
  return {
    access_token: String(body.access_token),
    expires_in: Number(body.expires_in ?? 0),
    ...(body.refresh_token ? { refresh_token: String(body.refresh_token) } : {}),
    ...(body.refresh_token_expires_in ? { refresh_token_expires_in: Number(body.refresh_token_expires_in) } : {}),
    ...(body.scope ? { scope: String(body.scope) } : {}),
  };
}

/** Renew this many days before the access token dies, or warn that many days ahead. */
export const RENEW_DAYS = 7;

export type RenewAction = "none" | "refresh" | "warn" | "expired";

/**
 * What the daily check does with an account: refresh it when it has a live
 * refresh token and the access token is close to dying; otherwise warn once
 * per token (a week ahead) and once more when it has died.
 */
export function renewAction(acc: { access_token: string; refresh_token: string; token_expires_at: string | null; refresh_expires_at: string | null; warned_expiry: string; status: string }, now = Date.now()): RenewAction {
  if (acc.status !== "active" || !acc.access_token || !acc.token_expires_at) return "none";
  const exp = Date.parse(acc.token_expires_at);
  if (Number.isNaN(exp)) return "none";
  const left = exp - now;
  if (left > RENEW_DAYS * 86_400_000) return "none";
  const refreshAlive = !!acc.refresh_token && (!acc.refresh_expires_at || Date.parse(acc.refresh_expires_at) > now);
  if (refreshAlive) return "refresh";
  if (left <= 0) return acc.warned_expiry === `dead:${acc.token_expires_at}` ? "none" : "expired";
  return acc.warned_expiry === acc.token_expires_at || acc.warned_expiry === `dead:${acc.token_expires_at}` ? "none" : "warn";
}
