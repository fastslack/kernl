# Review process

Every version of a community extension is reviewed by a person before users
can install it.

## 1. Upload and automatic checks

`lifekernl-ext publish` uploads the bundle. Before anything else, the store checks
that:

1. the bundle opens, the manifest is valid, and no file escapes the bundle;
2. the digest in the manifest matches the files;
3. your signature verifies with one of your active keys;
4. the slug and id follow the [naming rules](manifest.md#identity);
5. the extension is free;
6. the SDK major is one the current LifeKernl speaks;
7. the version is higher than your last approved one.

If any of these fails, the version is marked **checks failed** and the command
prints why. Fix it and upload the same version number again.

The store also scans the code (see [Permissions](permissions.md#what-the-reviewer-compares)).
The scan never fails a version; it prepares the list the reviewer reads.

Each publisher can upload 10 times in 24 hours. Bundles can be up to 25 MB
compressed.

## 2. Review

The version waits in the queue, oldest first. The reviewer sees your manifest,
permissions, the scan, every file, and the difference from your last approved
version, and checks that:

- what the code does matches the description;
- every capability in the scan is covered by a declared permission;
- there is no obfuscated code and no code downloaded at runtime;
- the extension does not exfiltrate data: every host it talks to has a reason
  and is in the description;
- it does not imitate LifeKernl or another brand;
- the declared license is real and you may distribute what the bundle holds.

The aim is an answer within 5 business days. A patch release that changes no
permissions and no dependencies can be reviewed from the difference alone, so
it is usually faster.

## 3. The decision

- **Approved.** The store signs the exact bundle you uploaded. It appears in
  the catalog of every LifeKernl, marked **Reviewed by LifeKernl**, with your name.
  Users who have the extension and automatic updates on get it on their own,
  unless it asks for new permissions; then they are asked first.
- **Rejected.** The reviewer writes why. You see the note in the developer
  portal (and by email when the store can send it). Fix it and upload a new
  version number.

## 4. After approval: revocation

If an approved version turns out to break the [content policy](content-policy.md),
the review team revokes it with a reason. Every LifeKernl that has it disables it
at its next check and shows the user the reason. A user can re-enable it on
their own responsibility; it then runs as unverified. Publishing a fixed
version that passes review replaces it.
