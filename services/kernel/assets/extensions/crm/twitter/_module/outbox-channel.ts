/**
 * The `x_post` outbox channel (kernel projects module). An office proposes a
 * post as a draft; once the operator approves it, the outbox calls send()
 * here. account_ref: `twitter:<account_id>` (also accepted: `x:<account_id>`
 * and `@handle`). The post is recorded in twitter_posts, so the nightly
 * metrics sync covers it like any other post of the account.
 */
import type { OutboxChannelHandler } from "@lifekernl/extension-sdk";
import type { TwitterService } from "./service.js";
import type { TwitterPublisher } from "./publisher.js";

interface XPayload { text: string }

export const X_POST_MAX = 280;
const URL_RE = /https?:\/\/\S+/g;
/** Length as X counts it: every link weighs 23 characters, whatever its real length. */
export const xLength = (text: string): number => [...text.replace(URL_RE, "x".repeat(23))].length;

export interface XChannelDeps { service: () => TwitterService | null; publisher: () => TwitterPublisher | null }

export function xChannel(deps: XChannelDeps): OutboxChannelHandler {
  const accountOf = (ref: string) => {
    const svc = deps.service();
    if (!svc) return undefined;
    const r = (ref ?? "").trim();
    const id = r.startsWith("twitter:") ? r.slice(8) : r.startsWith("x:") ? r.slice(2) : "";
    if (id) return svc.getAccount(id);
    const handle = r.replace(/^@/, "").toLowerCase();
    return handle ? svc.listAccounts().find((a) => a.handle.replace(/^@/, "").toLowerCase() === handle) : undefined;
  };
  const problem = (p: XPayload, ref: string): string | null => {
    if (!deps.service() || !deps.publisher()) return "X no está disponible";
    const text = typeof p?.text === "string" ? p.text.trim() : "";
    if (!text) return "Falta el texto del post";
    if (xLength(text) > X_POST_MAX) return `El post supera los ${X_POST_MAX} caracteres (tiene ${xLength(text)})`;
    const account = accountOf(ref);
    if (!account) return `Cuenta de X ${ref || "(sin cuenta)"} no encontrada`;
    if (account.status !== "active") return "La cuenta de X no está activa";
    return null;
  };

  return {
    refHint: "twitter:<account_id>",
    canonicalRef: (ref) => { const a = accountOf(ref); return a ? `twitter:${a.id}` : null; },
    validate: (payload, ref) => {
      const err = problem(payload as XPayload, ref);
      return err ? { ok: false, error: err } : { ok: true };
    },
    preview: (payload) => ({ title: "", body: (payload as XPayload)?.text ?? "" }),
    send: async (payload, ref) => {
      const p = payload as XPayload;
      const err = problem(p, ref);
      if (err) throw new Error(err);
      const account = accountOf(ref)!;
      // Created as a draft and published right here: an `approved` row would also be picked up by the publisher's own tick.
      const post = deps.service()!.createPost({ account_id: account.id, content: p.text.trim(), post_type: "tweet", status: "draft" });
      const r = await deps.publisher()!.publishNow(post.id);
      if (!r.ok || !r.x_post_id) {
        const msg = r.error || "X no aceptó el post";
        if (/401|403|unauthori[sz]ed|credentials|token/i.test(msg)) throw new Error("La cuenta de X necesita reconectarse");
        throw new Error(msg);
      }
      return { ref: `https://x.com/${account.handle.replace(/^@/, "")}/status/${r.x_post_id}` };
    },
  };
}
