# Rebranding report: Kernl → LifeKernl

27 December 2026. Branch `rebrand/lifekernl`, from `dev` at 85cbda70. Nothing has
been pushed, merged, released or deployed, and no external account was touched.

## Summary

The product is called LifeKernl everywhere a person or a client sees its name:
dashboard, API, MCP server, command line, installers, packages' texts, docs, site
and paid extensions. New installs use `lifekernl` for folders, service, settings
and Docker project. Existing installs keep theirs, and the old command, settings,
SDK import and service name keep working.

An install created with the pre-rename code was upgraded and rolled back with its
data, token, encryption key and customised agents intact.

Release files, the deb and rpm package and a few system folders are still called
`kernl` **on purpose**: 0.6.1 and earlier find their update by those names.

## Architecture before the rename

One repository holds the kernel (Bun, SQLite, a graph store), its dashboard, the
in-tree extensions, the extension SDK and all packaging. The site, the Claude
plugin and the paid extensions with their store are separate repositories. Four
names were in use: `Kernl` (product), `kernl` (command, paths, packages),
`KERNL_*` (settings) and `kernel` / `KERNEL_*` (the process). The last one is not
the brand and was left alone.

## Scope

| Repository | Branch state |
|---|---|
| core (this one) | committed on `rebrand/lifekernl` |
| site | committed on `rebrand/lifekernl` |
| Claude plugin | committed on `rebrand/lifekernl` |
| paid extensions, store, relays | committed on `rebrand/lifekernl` |

About 1,010 files change here, 244 in the paid repository. For the exact list:
`git diff --stat 85cbda70..rebrand/lifekernl`.

## Inventory and what was done with each class

| Class | Examples | Decision |
|---|---|---|
| Public branding | UI, emails, prompts, docs, metadata | changed |
| Internal identifiers | `KernlRelay`, comments, CSS and translation keys | left where nobody sees them |
| External dependencies | bundle id, OAuth clients, Stripe, Glama, plugin id | kept; see `EXTERNAL_MIGRATION.md` |
| Persistent data | tables, folders, volumes, browser storage keys, `.kernl` signatures | kept, or new name with the old one still read |
| Historical | applied migrations, past release notes | untouched |
| Infrastructure | Compose project, systemd unit, containers | new name for new installs only |

## Technical identifiers

| | New | Old |
|---|---|---|
| Command | `lifekernl` | `kernl`, wrapper with a notice in a terminal |
| Settings | `LIFEKERNL_*` | `KERNL_*`, read when the new one has no value |
| SDK | `@lifekernl/extension-sdk` | `@kernl/extension-sdk`, alias |
| Extension CLI | `lifekernl-ext` | `kernl-ext`, alias |
| systemd | `lifekernl.service` | `kernl.service`, alias |
| Script | `scripts/lifekernl.sh` | `scripts/kernl.sh`, shim |
| Compose project | `lifekernl`, from `.env.example` | `kernl-public`, still the default |
| Metrics | `lifekernl_*` | `kernl_*`, both published |
| MCP server name | `lifekernl` | — |

Kept because another party or stored data depends on them: `kernl://` schemas,
`com.kernl.*` ids, `.kernl` files, `X-Kernl-*` headers, `/.well-known/kernl`,
`kernl_*` tables, socket paths, peering and backup formats, browser storage keys,
`com.matware.kernl`, the MSI UpgradeCode, `/opt/kernl`, `/etc/kernl`.

## Compatibility

- **Settings:** `services/kernel/src/sdk/brand-env.ts` is the one place that
  decides. At startup the new names are also copied onto the old, so an extension
  built before the rename sees them.
- **Folders:** launchers and kernel use the old folder when it is the one with
  data. Nothing is moved and no configuration file is rewritten.
- **Updates:** both repository names and both file prefixes are accepted, so a
  later release can rename the files.

## Infrastructure

Compose, Dockerfiles, deb, rpm, macOS, Windows, tarball, Homebrew cask and CI are
updated. `scripts/migrate-docker-project.sh` copies volumes to the new project
name for those who want it. It never deletes.

## Database

No schema change, no migration added, no applied migration edited.

## Tests

| Check | Result |
|---|---|
| Kernel suite | 5,978 pass, 0 fail, 8 skipped |
| Dashboard | 1,516 pass, 0 fail; build and size check pass |
| Type check, extension boundary | pass |
| Login relay | 5 pass |
| Site | 68 pass |
| Store, relay, download counter | 216 pass |
| Paid extensions | pass, except 5 Studio tests that fail the same way without the rename (the local ffmpeg has no `drawtext`) |
| Upgrade from pre-rename code and back, same data | tasks, extensions, token and key intact; 34 of 34 edited agent prompts kept |
| rpm built, installed; systemd alias; volume copy | pass, in containers |
| macOS app (Apple Silicon) | built; signed ad hoc and packed in a DMG as CI does; upgrade from the 0.6.1 app, clean install, and stepping aside for a copy already running all pass |
| In-app update, macOS | the released 0.6.1 app updated itself to this build and kept its data |
| deb | built; upgrade from the released 0.6.1, clean install and removal pass on Debian 12, also through 0.6.1's own updater |
| `install.sh`, tarball path | fresh, upgrade and pre-rename install pass, in a container |

New tests: `brand-env.test.ts` (precedence, folders), `packaging-launchers.test.ts`
(runs the real launchers, and pins the names 0.6.1 depends on), and new cases in
`update-platform.test.ts` and `install-sh-release.test.ts`.

**Not tested:** the MSI was not built, `start.bat` and `install.ps1` were not run,
nor the Intel macOS app, nor a build signed and notarized with the real
certificate.

## Remaining uses of the old name

About 2,800 lines, classified by script and then by reading those that say
"Kernl": stored or protocol ids (881), tests (816), artefact names, paths and
Docker project (309), internal identifiers and comments (237), changelog (165),
"Kernl" as a word in legacy paths and explanations (122), tables, metrics and
package names (100), migrations (94), `KERNL_*` fallbacks (42), SDK alias (9).
No unintended use of the old brand was found. Films and screenshots were not
changed and still show it.

## Found on the way

`.env.example` shipped a placeholder API token and encryption key that a kernel
run from source, or with `docker-compose.full.yml`, accepted as real. Both are now
commented out, so the kernel generates its own. The changelog says how to check
an existing `.env`.

Testing the deb found a fault of this branch, now fixed: it had changed two
configuration files that `dpkg` guards. Where an admin had edited one, or deleted
the sudoers file, the update button of 0.6.1 failed and left the package half
configured. Both files are again byte for byte those of 0.6.1, a test keeps them
so, and the updater now keeps edited files without asking.

## Risks

- **Order.** Links already point at `fastslack/lifekernl`. Publishing before the
  GitHub rename breaks them.
- **The redirect.** A new repository called `fastslack/kernl` would cut every
  older install off from updates.
- **Compose.** Copying the new `.env.example` over an existing install's `.env`
  starts it on empty volumes. The file, the guide and the installer warn about it.
- **Two macOS apps** if the new one is dragged in by hand; they share data.
- **Two names in the file system** until a later release: the product is
  LifeKernl, the package is `kernl`.

## Manual actions

`EXTERNAL_MIGRATION.md` lists them in order; `REBRANDING_CHECKLIST.md` tracks
them. Two are decisions for the owner:

- **Version.** The files still say 0.6.1. The rename adds features and breaks
  nothing, which by the versioning used so far makes the next one 0.7.0.
  `scripts/release.sh` sets it.
- **Deprecation policy.** `MIGRATION.md` promises the old names until at least
  1.0. Confirm it before publishing.
