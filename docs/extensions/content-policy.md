# Content policy

These are the rules the store reviews against. A version that breaks one is
rejected, and an approved version found breaking one later is revoked: LifeKernl
disables it on every install and tells its users why.

This page describes the rules the reviewer applies today. The developer terms
that will govern publishing (liability, takedown requests, account suspension)
are being written separately and will be linked here before the store opens
to everyone.

## The extension does what it says

- What the code does matches the name and the description.
- Every capability the code uses is covered by a declared
  [permission](permissions.md).
- Every server the extension talks to has a reason to, and the description
  names it.

## No hidden code

- No minified or obfuscated source. Bundling with `lifekernl-ext pack` is fine:
  its output is readable.
- No downloading and running code at runtime: no fetching scripts, plugins or
  binaries to execute, no `eval` of fetched text.
- No disabling, bypassing or tampering with LifeKernl's own checks.

## The user's data stays the user's

- No sending the user's data anywhere the description does not say.
- No collecting data the extension does not need for what it does.
- No tracking or analytics without telling the user in the description.
- Credentials the user gives the extension are used only for the service they
  were given for.

## Honest identity

- No imitating LifeKernl or any other brand, product or person: not in the name,
  the icon, the description or the publisher profile.
- No claiming to be official, endorsed or verified.

## Lawful content

- You have the right to distribute everything in the bundle, under the license
  you declare.
- No malware, no content that is illegal where you or the store operate, and
  nothing designed to harm, harass or deceive users.

## Reporting a problem

The review team can revoke a version or suspend a publisher, which stops all
of their extensions from being served. A way for anyone to report an extension
from the store is being built and will be linked here.
