#!/usr/bin/env bash
# Writes the three winget manifests for a published Kernl release, in the
# layout microsoft/winget-pkgs expects:
#
#   packaging/out/winget/manifests/m/Matware/Kernl/<version>/
#     Matware.Kernl.yaml                (version)
#     Matware.Kernl.installer.yaml      (the .msi, its SHA-256, its upgrade code)
#     Matware.Kernl.locale.en-US.yaml   (what the package is)
#
# The hash comes from the release's own SHA256SUMS, so run this only after the
# release is published. Submitting is a separate, public step: open a PR with
# that folder against microsoft/winget-pkgs (or `komac submit`), and check it
# locally first on Windows with `winget validate --manifest <folder>`.
#
# Usage: packaging/winget/make-manifests.sh 0.6.0
set -euo pipefail

version="${1:?usage: make-manifests.sh <version>}"
version="${version#v}"
repo="fastslack/kernl"
id="Matware.Kernl"
# From 0.6.0 the installer is named -setup.msi: 0.5.2's updater looks for the
# old name and, not finding it, refuses an upgrade its helper could not finish.
if [ "$(printf '%s\n' 0.6.0 "$version" | sort -V | head -1)" = "0.6.0" ]; then
  msi="kernl-${version}-windows-x64-setup.msi"
else
  msi="kernl-${version}-windows-x64.msi"
fi
url="https://github.com/${repo}/releases/download/v${version}/${msi}"

root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${root}/packaging/out/winget/manifests/m/Matware/Kernl/${version}"

sums="$(curl -fsSL "https://github.com/${repo}/releases/download/v${version}/SHA256SUMS")"
sha="$(printf '%s\n' "$sums" | awk -v f="$msi" '$2 == f || $2 == "*"f { print toupper($1) }')"
if [[ ! "$sha" =~ ^[0-9A-F]{64}$ ]]; then
  echo "make-manifests: no SHA-256 for ${msi} in the v${version} SHA256SUMS" >&2
  exit 1
fi

# The MSI's UpgradeCode never changes between versions (packaging/windows/product.wxs);
# winget uses it to tell an installed Kernl from another product.
upgrade_code="$(sed -n 's/.*UpgradeCode="\([^"]*\)".*/\1/p' "${root}/packaging/windows/product.wxs" | head -1)"
if [[ -z "$upgrade_code" ]]; then
  echo "make-manifests: no UpgradeCode in packaging/windows/product.wxs" >&2
  exit 1
fi

release_date="$(gh release view "v${version}" --repo "$repo" --json publishedAt --jq '.publishedAt[:10]' 2>/dev/null || date -u +%F)"

mkdir -p "$out"

cat > "${out}/${id}.yaml" <<YAML
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.version.1.10.0.schema.json
PackageIdentifier: ${id}
PackageVersion: ${version}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.10.0
YAML

cat > "${out}/${id}.installer.yaml" <<YAML
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.installer.1.10.0.schema.json
PackageIdentifier: ${id}
PackageVersion: ${version}
InstallerLocale: en-US
MinimumOSVersion: 10.0.17763.0
InstallerType: wix
Scope: machine
InstallModes:
- interactive
- silent
- silentWithProgress
UpgradeBehavior: install
ReleaseDate: ${release_date}
AppsAndFeaturesEntries:
- DisplayName: Kernl
  Publisher: Matware
  UpgradeCode: '{${upgrade_code}}'
Installers:
- Architecture: x64
  InstallerUrl: ${url}
  InstallerSha256: ${sha}
ManifestType: installer
ManifestVersion: 1.10.0
YAML

cat > "${out}/${id}.locale.en-US.yaml" <<YAML
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.defaultLocale.1.10.0.schema.json
PackageIdentifier: ${id}
PackageVersion: ${version}
PackageLocale: en-US
Publisher: Matware
PublisherUrl: https://matware.nl
PublisherSupportUrl: https://github.com/${repo}/issues
PackageName: Kernl
PackageUrl: https://lifekernl.com
License: Apache-2.0
LicenseUrl: https://github.com/${repo}/blob/stable/LICENSE
Copyright: Copyright (c) Matware
ShortDescription: Self-hosted AI agent teams that work on your own tasks, mail and calendar, over MCP.
Description: |-
  Kernl is a self-hosted platform where AI agents work in offices you can watch in 3D.
  They draft, research and build on your own data (tasks, mail, calendar, contacts, finance),
  and nothing leaves without your approval. Any LLM client can reach the same data over MCP.
  With a local model, nothing leaves your machine.
Moniker: kernl
Tags:
- ai-agents
- llm
- mcp
- mcp-server
- privacy
- self-hosted
ReleaseNotesUrl: https://lifekernl.com/news/${version}
ManifestType: defaultLocale
ManifestVersion: 1.10.0
YAML

echo "winget manifests for ${version}:"
ls -1 "$out"
