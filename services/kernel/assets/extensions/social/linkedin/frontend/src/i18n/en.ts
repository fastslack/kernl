import type { Dict } from "$shared/i18n";

const en: Dict = {
  "header.sub": "Post text, images and video from your profile",

  "warn.reconnect": "Click <em>Reconnect</em> and approve on LinkedIn again.",

  "expiry.unknown": "expiry unknown — reconnect to track it",
  "expiry.expired": "token expired — nothing posts until you reconnect",
  "expiry.today": "token expires today",
  "expiry.days.one": "token expires in {n} day",
  "expiry.days.other": "token expires in {n} days",

  "connect.title": "Connect LinkedIn",
  "connect.step1":
    "In <strong>linkedin.com/developers</strong> → <em>Create app</em> (LinkedIn asks for a company page to associate it with).",
  "connect.step2":
    "In the app's <strong>Products</strong> tab, add <em>Sign In with LinkedIn using OpenID Connect</em> and <em>Share on LinkedIn</em>.",
  "connect.step3":
    "In its <strong>Auth</strong> tab, add the redirect URL below under <em>Authorized redirect URLs</em>, and copy the Client ID and Primary Client Secret here.",
  "connect.redirect": "Redirect URL",
  "connect.copy": "Copy",
  "connect.copied": "Copied",
  "connect.clientid": "Client ID",
  "connect.clientid.placeholder": "Auth tab → Client ID",
  "connect.secret": "Primary Client Secret",
  "connect.secret.placeholder": "Auth tab → Primary Client Secret",
  "connect.https":
    "LinkedIn wants https redirect URLs; http works only for localhost. If this LifeKernl is not reachable at the URL above, connect anyway and paste the address LinkedIn leaves you on.",
  "connect.saveapp": "Save app",
  "connect.saving": "Saving…",
  "connect.consent":
    "LinkedIn shows its consent page for your app and sends you back here. LifeKernl asks for <code>openid</code>, <code>profile</code> and <code>w_member_social</code>: who you are and posting as you. Nothing is posted without your approval in the outbox or Promo Studio.",
  "connect.app": "App: {id}",
  "connect.oauth": "Connect with LinkedIn",
  "connect.opening": "Opening…",
  "connect.noreturn": "LinkedIn could not send me back here",
  "connect.paste":
    "Paste the whole address you landed on after approving (it has <code>?code=</code>). It works for 30 minutes.",
  "connect.connect": "Connect",
  "connect.token.summary": "Paste an access token instead",
  "connect.token.hint":
    "From <strong>OAuth Token Tools</strong> in the developer portal, with the scopes <code>openid</code>, <code>profile</code>, <code>w_member_social</code>.",
  "connect.token.label": "Access token",
  "connect.token.placeholder": "OAuth Token Tools → Access token",
  "connect.token.days": "Expires in (days)",
  "connect.token.submit": "Connect with this token",
  "connect.checking": "Checking…",

  "action.cancel": "Cancel",
  "action.reconnect": "Reconnect / add account",
  "action.disconnect": "Disconnect",

  "accounts.title": "Accounts",

  "posts.title": "Recent posts",
  "posts.empty": "Nothing posted yet. Promo Studio sends videos here once you approve them.",
  "posts.empty.noaccount": "Connect an account to start posting.",
  "posts.open": "open ↗",
  "posts.promo": "promo",

  "kind.text": "text",
  "kind.article": "article",
  "kind.image": "image",
  "kind.video": "video",

  "status.draft": "draft",
  "status.scheduled": "scheduled",
  "status.published": "published",
  "status.failed": "failed",

  "toast.connected": "LinkedIn connected",
  "toast.notconnected": "LinkedIn did not connect",
  "toast.appsaved": "LinkedIn app saved",
  "toast.nourl": "LinkedIn gave no address to go to",
  "toast.connected.named": "Connected {name}",
  "toast.connected.account": "Connected the account",

  "error.load": "could not load",
  "error.saveapp": "could not save the app",
  "error.start": "could not start the connection",
  "error.connect": "could not connect",
  "error.disconnect": "could not disconnect",

  "confirm.disconnect.title.named": "Disconnect {name}?",
  "confirm.disconnect.title.account": "Disconnect this account?",
  "confirm.disconnect.body":
    "Its token and its post history here are deleted. Posts already on LinkedIn stay there.",
  "confirm.disconnect.ok": "Disconnect",
};

export default en;
