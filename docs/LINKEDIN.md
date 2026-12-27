# LinkedIn

The `social/linkedin` extension posts text, images and video to LinkedIn as a
member (a personal profile). Offices propose posts through the outbox channel
`linkedin_post` and nothing is sent until a person approves the draft; Promo
Studio sends videos through `social.publish.request` once they are approved there.

## Connecting a profile

LifeKernl connects through LinkedIn's own consent page, with a LinkedIn app that
belongs to you:

1. In [linkedin.com/developers](https://www.linkedin.com/developers/) create an
   app. LinkedIn asks for a Company Page to associate it with; any page you
   admin works, and nothing is posted to it.
2. In the app's **Products** tab add **Sign In with LinkedIn using OpenID
   Connect** (scopes `openid`, `profile`) and **Share on LinkedIn**
   (`w_member_social`). Both are self-serve.
3. In its **Auth** tab, under *Authorized redirect URLs*, add the redirect URL
   the LifeKernl → LinkedIn page shows:
   `https://<your-kernl>/auth/linkedin/callback` (`http://localhost:<port>/…`
   on a local install). LinkedIn matches it against what LifeKernl sends, ignoring
   the query string.
4. Copy the **Client ID** and **Primary Client Secret** into the page, save,
   and click **Connect with LinkedIn**. Approve on LinkedIn; it sends you back
   to LifeKernl with the account connected.

If LinkedIn cannot send the browser back to this LifeKernl (the redirect URL points
somewhere else), approve anyway and paste the address you land on into *LinkedIn
could not send me back here*. A connection started from the page is good for 30
minutes and works once.

Pasting a token from **OAuth Token Tools** still works under *Paste an access
token instead*.

Then link the account to a project (Projects → the project → LinkedIn): that
stores a `social_account` link `linkedin:<account id>`, which is what Marketing
and Growth look for.

## Token lifetime and renewal

- Member access tokens last **60 days**.
- LinkedIn issues **refresh tokens only to approved Marketing Developer
  Platform partners** ("programmatic refresh tokens"). When the token answer
  carries one, LifeKernl keeps it and renews the access token on its own in the
  last 7 days.
- Without one (almost every self-serve app), renewing means approving again.
  LifeKernl checks every 6 hours and sends a notification **a week before** the token
  expires and once more if it does expire; the page shows the days left. Click
  **Reconnect / add account → Connect with LinkedIn**: the same member is
  updated in place, and its project links keep working.

## Company Pages (not supported)

Posting **as a Company Page** (author `urn:li:organization:<id>`) needs the
**Community Management API** and the scope `w_organization_social`. Unlike
Share on LinkedIn, it is not self-serve:

- Access is requested from the app's Products tab and LinkedIn reviews and vets
  each request. Apps start on a **Development tier** (500 calls per app and 100
  per member per day, integration to be finished within 12 months) and need a
  second review, with a screen recording and test credentials, for the
  **Standard tier**.
- It is "only available to registered legal organizations for commercial use
  cases": a verified business email (personal addresses fail the vetting), the
  organization's legal name, registered address, website and privacy policy,
  and a super admin of the associated Page verifying the application.
- The Development tier must be requested on a **new app with no other API
  products**, so it cannot be added to the app used for member posting.
- The member who authorizes must hold the ADMINISTRATOR,
  DIRECT_SPONSORED_CONTENT_POSTER or CONTENT_ADMIN role on the Page.

So LifeKernl cannot offer it as a click-to-enable option: each operator's
organization would have to be approved by LinkedIn for its own app. Once an
operator has such an app, the extension would need the organization scopes in
the consent request, a way to pick the Page (the member's organization roles),
and `urn:li:organization:<id>` as the post author; the `linkedin_accounts` table
already has `account_type = 'organization'` for it.

Sources (Microsoft Learn): *Authorization Code Flow*, *Programmatic Refresh
Tokens*, *Share on LinkedIn*, *Sign In with LinkedIn using OpenID Connect*,
*Community Management API overview*, *Community Management App Review*,
*Increasing Access* and *Posts API*, read on 2026-11-30.
