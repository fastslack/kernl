# Actions outside this repository

None of these has been done. Each needs its owner. Private services (store,
relays, applications) are listed in the commercial repository.

## Order

The first four are a chain; the rest can happen in any order after them.

1. Rename the GitHub repository.
2. Merge the rename branch into `dev`.
3. Release.
4. Deploy the site.

The README, docs and site already point at `fastslack/lifekernl`, so publishing
any of them before step 1 publishes dead links.

## Actions

| # | Service | Now | Proposed | Depends on | Risk |
|---|---|---|---|---|---|
| 1 | GitHub repository | `fastslack/kernl` | `fastslack/lifekernl` | — | GitHub redirects web, git, API and release downloads, which is how 0.6.1 finds the update. **Never create another `fastslack/kernl`**: that ends the redirect and strands every older install. Forks, issues, stars and webhooks are kept. |
| 2 | GitHub description, topics, social preview | "Kernl" | LifeKernl positioning and image | 1 | none |
| 3 | GitHub Actions | — | check that release, ffmpeg and piper workflows run | 1 | Anything outside GitHub that trusts the repository by name (OIDC, signing) needs the new one. |
| 4 | Release | 0.6.1 | next version, with `scripts/release.sh` | 1, merge | Files keep their `kernl` names on purpose. Try an in-app update from 0.6.1 on each platform before announcing. |
| 5 | lifekernl.com | Kernl | branch `rebrand/lifekernl` of the site | 1, 4 | Its news page is built from this changelog, so build it after the release. |
| 6 | Cloudflare Worker and D1 behind the site | `kernl-site`, `kernl-download-stats` | keep | — | Invisible to visitors. Renaming creates a new Worker and an empty database. The README badge uses the second one's URL. |
| 7 | Claude plugin repository | `fastslack/kernl-claude-plugin` | `lifekernl-claude-plugin` (optional) | 1 | Keep the plugin id `kernl`: changing it disconnects installed copies. They receive the new texts only after a version bump. |
| 8 | Homebrew tap | cask `kernl` | add `lifekernl`, keep `kernl` with `cask_renames.json` | 4 | Deleting the old cask breaks `brew upgrade`. |
| 9 | npm | not published | publish the SDK and CLI under the new scope when decided | — | The npm package `kernl` belongs to an unrelated project. |
| 10 | Container images | `fastslack/mtw-request`, `whatsapp-bridge` | keep | — | Not named after the product. |
| 11 | Glama directory | `servers/fastslack/kernl` | re-index, then update the badge in the README | 1 | The badge breaks if the entry moves first. |
| 12 | Other MCP and software directories | Kernl | edit each listing | 1, 5 | Duplicates, if resubmitted instead of edited. |
| 13 | Fedora Copr (if used) | `matware/kernl` | keep while the package is `kernl` | 4 | Users subscribe by name. |
| 14 | Apple and Windows identity | `com.matware.kernl`, MSI UpgradeCode | keep | — | Changing them makes a second app and loses granted permissions. |
| 15 | Google, Microsoft and social OAuth apps | app name shown at consent | "LifeKernl" | — | Edit the display name only. Client id, secret and redirect addresses stay. Google may review a verified app again. |
| 16 | Search Console, analytics | property for lifekernl.com | request indexing | 5 | none, the domain does not change |
| 17 | Discord, TikTok, X, LinkedIn, YouTube | Kernl names and invite links | LifeKernl | 5 | Links to the old names stop working. |
| 18 | matware.nl | product page under `/kernl/` | LifeKernl, with a 301 | 5 | Lost ranking without the redirect. |
| 19 | Films and screenshots | say or show Kernl | record again | 4 | none |
