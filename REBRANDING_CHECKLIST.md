# Rebranding checklist

`[x]` is done on the `rebrand/lifekernl` branches, not merged or published.
`[ ]` is pending. Numbers refer to [EXTERNAL_MIGRATION.md](./EXTERNAL_MIGRATION.md).

## Source code
- [x] Dashboard, API, MCP server identity, notifications, prompts, installers
- [x] `lifekernl` command, with `kernl` as an alias
- [x] `LIFEKERNL_*` settings, falling back to `KERNL_*`
- [x] New folders for new installs; old ones detected and kept
- [x] SDK, `create-extension` and command-line tools under both names
- [x] Updater accepts both file prefixes and both repository names
- [ ] Next steps, once 0.6.1 installs have moved on: rename release files, package, `/opt/kernl`

## Website
- [x] Pages, docs in three languages, footer notice, installers, `llms.txt`
- [ ] Run `install.ps1` on Windows
- [ ] Deploy (5)
- [ ] Record the films again (19)

## GitHub
- [x] Links, badges, clone commands, issue templates
- [ ] Rename (1), description and social image (2), workflows (3)

## Documentation
- [x] README, docs, changelog entry in both languages, `MIGRATION.md`
- [x] Release notes of past versions left as they were

## Docker and infrastructure
- [x] New project name for new installs; old installs unchanged
- [x] Optional, repeatable volume copy
- [x] systemd unit and alias

## Package registries
- [ ] npm names (9), Homebrew (8), Copr (13)

## Commercial extensions
- [x] Names and texts; ids, features, prices and licenses untouched
- [ ] Publish new versions of the extensions
- [ ] Deploy the store and rename its products

## External integrations
- [ ] OAuth consent names (15), Claude plugin (7), directories (11, 12)

## SEO
- [x] Titles, descriptions, canonical links, structured data with the former name
- [ ] Request indexing (16), matware.nl redirect (18)

## Social accounts
- [ ] Names, bios, images, pinned posts (17)

## Funding applications
- [ ] Tell each open application about the new name; do not submit them again

## Release and deployment
- [ ] Merge, choose the version, `scripts/release.sh` (4)
- [x] Update from 0.6.1: macOS (Apple Silicon) and deb
- [ ] Update from 0.6.1: macOS (Intel), Windows, rpm, tarball and Docker
- [ ] Update our own servers through `scripts/lifekernl.sh update`
