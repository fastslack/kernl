#!/usr/bin/env bash
#
# Cut a Kernl release.
#
# The process used to live only in shell history and in the shape of the commit
# graph: bump the version on dev, merge dev into stable, tag the merge, push.
# Miss a step and the failure is not local — `.github/workflows/release.yml`
# refuses to build when the tag and services/kernel/package.json disagree, and
# install.sh resolves download URLs from the tag while every packager derives
# them from package.json. A drift there produces a green build, a published
# release, and a 404 for anyone installing it.
#
# So this does the whole sequence, in order, with the checks that catch the
# mistakes that are expensive to find later.
#
# Usage:
#   scripts/release.sh 0.2.3            prepare locally, stop before pushing
#   scripts/release.sh 0.2.3 --push     …and push, which starts the CI build
#
# Both need a green release rehearsal for the current dev commit, pushed:
#   gh workflow run release.yml --ref dev     (builds all four, publishes nothing)
#   scripts/release.sh --cask 0.2.3     after CI: point the Homebrew cask at
#                                       the DMGs that were actually published,
#                                       then confirm lifekernl.com serves 0.2.3
#   scripts/release.sh --site 0.2.3     only the lifekernl.com check (retry)
#
# Preparing is deliberately separate from pushing. Pushing the tag publishes a
# release to everyone; everything before it is a local commit you can undo with
# `scripts/release.sh --undo 0.2.3`.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PKG="services/kernel/package.json"
LOCK="services/kernel/package-lock.json"
# Manifests that carry a version but are not the source of truth. They are not
# published anywhere and nothing reads them at runtime — but they sat at 0.1.0
# while the kernel reached 0.2.6, which makes a checkout look like three
# projects at three ages, and sends anyone debugging a version mismatch to the
# wrong file. Bumped here so "the version" stays one number.
EXTRA_MANIFESTS=(
  "services/dashboard/package.json"
  "services/dashboard/package-lock.json"
  "apps/desktop/package.json"
)
# The MCP registry entry: its version and the image tag it points at follow the
# release, or .github/workflows/mcp-registry.yml refuses to publish.
SERVER_JSON="server.json"
CASK="packaging/homebrew/kernl.rb"
REPO_SLUG="fastslack/kernl"
SITE_URL="${SITE_URL:-https://lifekernl.com}"   # overridable only to test --site
DEV_BRANCH="dev"
STABLE_BRANCH="stable"

die()  { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
ok()   { printf '\033[32m✓\033[0m %s\n' "$*"; }
step() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }
warn() { printf '\033[33m! %s\033[0m\n' "$*"; }

current_version() { node -p "require('./$PKG').version"; }

# Rewrites just the top-level "version" of a JSON file. `npm version` would do
# package.json and the lock together, but it also rewrites the whole lockfile
# from the registry, which turns a one-line release into an unreviewable diff.
set_json_version() {
  local file="$1" version="$2"
  node - "$file" "$version" <<'NODE'
const fs = require("node:fs");
const [file, version] = process.argv.slice(2);
const raw = fs.readFileSync(file, "utf8");
const data = JSON.parse(raw);
data.version = version;
// npm keeps a second copy for the root package; a lockfile that disagrees with
// its own package.json makes `npm ci` refuse to run.
if (data.packages && data.packages[""]) data.packages[""].version = version;
// Preserve the trailing newline the file already had.
fs.writeFileSync(file, JSON.stringify(data, null, 2) + (raw.endsWith("\n") ? "\n" : ""));
NODE
}

usage() {
  sed -n '2,28p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 2
}

# ── Mode: --cask ─────────────────────────────────────────────────────────────
# Runs AFTER the CI build. The cask pins the sha256 of each DMG, and those only
# exist once the artifacts are published — which is why it is a second commit
# rather than part of the release commit.
cask_mode() {
  local version="$1"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version must look like 1.2.3, got '$version'"
  command -v curl >/dev/null || die "curl is required"
  command -v shasum >/dev/null || command -v sha256sum >/dev/null || die "need shasum or sha256sum"

  local base="https://github.com/$REPO_SLUG/releases/download/v$version"
  local tmp; tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN

  # Two plain variables, not an associative array: macOS ships bash 3.2,
  # which has none, and --cask runs on the Mac that publishes the release.
  local sum_arm64="" sum_x64="" sum
  for arch in arm64 x64; do
    local file="Kernl-$version-$arch.dmg"
    step "Fetching $file"
    curl -fsSL --retry 3 -o "$tmp/$file" "$base/$file" \
      || die "could not download $file — is the release published and were the DMGs attached?"
    if command -v sha256sum >/dev/null; then
      sum="$(sha256sum "$tmp/$file" | cut -d' ' -f1)"
    else
      sum="$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1)"
    fi
    if [[ "$arch" == arm64 ]]; then sum_arm64="$sum"; else sum_x64="$sum"; fi
    ok "$arch  $sum"
  done

  step "Updating $CASK"
  # Anchored to the cask's own keys so this cannot wander into another string.
  sed -i.bak \
    -e "s|^  version \".*\"|  version \"$version\"|" \
    -e "s|^  sha256 arm:   \".*\"|  sha256 arm:   \"${sum_arm64}\"|" \
    -e "s|^         intel: \".*\"|         intel: \"${sum_x64}\"|" \
    "$CASK"
  rm -f "$CASK.bak"
  grep -E '^  version|sha256 arm|intel:' "$CASK"

  git add "$CASK"
  git commit -q -m "Point the cask at $version"
  ok "committed — push $DEV_BRANCH when you are ready"

  site_mode "$version"
}

# ── Mode: --site ─────────────────────────────────────────────────────────────
# lifekernl.com is not redeployed per release: its Worker reads the newest
# GitHub release on each request (cached 5 minutes) and writes it into the
# page and the /download/<platform> redirects. That only works while the
# Worker can reach the GitHub API — unauthenticated, Cloudflare's shared IPs
# exhaust the 60/hour budget and the site silently keeps an old answer. So a
# release is not done until the site says so: poll until it serves the new tag.
site_mode() {
  local version="$1" tag="v$1"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version must look like 1.2.3, got '$version'"
  command -v curl >/dev/null || die "curl is required"
  local wait="${SITE_WAIT:-600}" deadline=$((SECONDS + ${SITE_WAIT:-600})) got=""

  step "Waiting for $SITE_URL to serve $tag (up to ${wait}s)"
  while :; do
    got="$(curl -fsS --max-time 10 "$SITE_URL/download/latest.json?release=$version" 2>/dev/null \
      | sed -n 's/.*"tag":"\([^"]*\)".*/\1/p')"
    [[ "$got" == "$tag" ]] && break
    if (( SECONDS >= deadline )); then
      local raw; raw="$(curl -sS --max-time 10 "$SITE_URL/download/latest.json" 2>&1 | head -c 200)"
      die "$SITE_URL still serves '${got:-nothing}' instead of $tag after ${wait}s.
  /download/latest.json answered: $raw
  {\"error\":\"unavailable\"} means the site Worker cannot reach GitHub — usually the
  API rate limit. Check its secret: cd ../lifekernl.com && npx wrangler secret put GITHUB_TOKEN"
    fi
    sleep 20
  done
  ok "$SITE_URL/download/latest.json → $tag"

  local page; page="$(curl -fsS --max-time 10 "$SITE_URL/?release=$version" \
    | sed -n 's/.*data-release="version">\([^<]*\)<.*/\1/p' | head -1)"
  [[ "$page" == "$tag" ]] || die "the home page shows '${page:-nothing}', not $tag"
  ok "home page shows $tag"

  local loc; loc="$(curl -sS -o /dev/null --max-time 10 -w '%{redirect_url}' "$SITE_URL/download/linux")"
  [[ "$loc" == *"/download/$tag/"* ]] || die "/download/linux redirects to '$loc', not a $tag asset"
  ok "/download/linux → ${loc##*/}"

  # Downloads follow the release on their own; /news is static and only
  # changes when the site is redeployed, so a missing entry is a reminder.
  local code; code="$(curl -sS -o /dev/null --max-time 10 -w '%{http_code}' "$SITE_URL/news/$version")"
  if [[ "$code" == "200" ]]; then
    ok "/news/$version is published"
  else
    warn "/news/$version answers $code — redeploy lifekernl.com (./deploy.sh) to publish the release notes"
  fi
}

# ── Mode: --undo ─────────────────────────────────────────────────────────────
# Only safe while nothing has been pushed; that is exactly the window this is
# for, so it refuses once the tag exists on the remote.
undo_mode() {
  local version="$1" tag="v$1"
  if git ls-remote --exit-code --tags origin "$tag" >/dev/null 2>&1; then
    die "$tag is already on the remote — undoing it would rewrite published history"
  fi
  step "Removing local $tag and the release commits"
  git tag -d "$tag" 2>/dev/null || warn "no local tag $tag"
  git checkout -q "$STABLE_BRANCH"
  git reset --hard -q "origin/$STABLE_BRANCH"
  git checkout -q "$DEV_BRANCH"
  git reset --hard -q "origin/$DEV_BRANCH"
  ok "back to the pushed state of $DEV_BRANCH and $STABLE_BRANCH"
}

# ── Main ─────────────────────────────────────────────────────────────────────
[[ $# -ge 1 ]] || usage
case "${1:-}" in
  --cask) [[ $# -eq 2 ]] || usage; cask_mode "$2"; exit 0 ;;
  --site) [[ $# -eq 2 ]] || usage; site_mode "$2"; exit 0 ;;
  --undo) [[ $# -eq 2 ]] || usage; undo_mode "$2"; exit 0 ;;
  -h|--help) usage ;;
esac

VERSION="$1"; shift
PUSH=0
SKIP_TESTS=0
SKIP_REHEARSAL=0
for arg in "$@"; do
  case "$arg" in
    --push) PUSH=1 ;;
    --skip-tests) SKIP_TESTS=1 ;;   # for a re-run after tests already passed
    --no-rehearsal) SKIP_REHEARSAL=1 ;;   # last resort; see the rehearsal check
    *) die "unknown option: $arg" ;;
  esac
done

TAG="v$VERSION"

step "Checks"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] \
  || die "version must look like 1.2.3 or 1.2.3-rc.1, got '$VERSION'"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[[ "$BRANCH" == "$DEV_BRANCH" ]] || die "run this from $DEV_BRANCH (currently on $BRANCH)"

[[ -z "$(git status --porcelain)" ]] \
  || die "working tree is dirty — commit or stash first, so the release commit contains only the version bump"

git show-ref --verify --quiet "refs/heads/$STABLE_BRANCH" \
  || die "no local $STABLE_BRANCH branch — create it from origin/$STABLE_BRANCH first"

CURRENT="$(current_version)"
[[ "$CURRENT" != "$VERSION" ]] || die "$PKG is already $VERSION"
# Sort check rather than a numeric compare so 0.2.10 > 0.2.9 holds.
[[ "$(printf '%s\n%s\n' "$CURRENT" "$VERSION" | sort -V | tail -1)" == "$VERSION" ]] \
  || die "$VERSION is older than the current $CURRENT"

git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && die "tag $TAG already exists locally"
if git ls-remote --exit-code --tags origin "$TAG" >/dev/null 2>&1; then
  die "tag $TAG already exists on the remote"
fi

# A local stable left behind (0.5.0 found it 360 commits back) would take the
# release merge on an old base, and its push would be refused. Catch up while
# it is only behind; stop if it went its own way.
git fetch -q origin "$STABLE_BRANCH" || die "could not fetch origin/$STABLE_BRANCH"
if ! git merge-base --is-ancestor "origin/$STABLE_BRANCH" "$STABLE_BRANCH"; then
  git merge-base --is-ancestor "$STABLE_BRANCH" "origin/$STABLE_BRANCH" \
    || die "local $STABLE_BRANCH and origin/$STABLE_BRANCH have diverged — reconcile them first"
  git update-ref "refs/heads/$STABLE_BRANCH" "origin/$STABLE_BRANCH" "$(git rev-parse "$STABLE_BRANCH")"
  ok "$STABLE_BRANCH fast-forwarded to origin/$STABLE_BRANCH"
fi

# lifekernl.com/news is built from both changelogs and refuses to publish a
# version that is missing from either, so the entry has to exist, dated, in
# English and in Spanish before the tag does.
for f in CHANGELOG.md CHANGELOG.es.md; do
  grep -qE "^## \[${VERSION//./\\.}\] - [0-9]{4}-[0-9]{2}-[0-9]{2}" "$f" 2>/dev/null \
    || die "$f has no '## [$VERSION] - YYYY-MM-DD' entry — write it (and its translation) first"
done
ok "on $DEV_BRANCH, clean, $CURRENT → $VERSION, $TAG is free"

# The tag is the first time CI builds the four packages for real. Every red
# release so far (v0.2.6, v0.3.0, v0.3.2) failed there for something a
# rehearsal would have shown: a version that did not match the tag, and an
# extension-boundary baseline that only held on the bun the developer ran.
# `gh workflow run release.yml --ref dev` builds and smoke-tests all four
# platforms without publishing, so require a green one for this exact commit
# — not for an older one: other work keeps landing on dev between the
# rehearsal and the tag. The bump commit made below only touches "version"
# fields, which is why the commit before it is the one that has to be green.
if [[ "$SKIP_REHEARSAL" -eq 0 ]]; then
  step "Release rehearsal"
  command -v gh >/dev/null || die "gh is required to check the release rehearsal (or pass --no-rehearsal)"
  HEAD_SHA="$(git rev-parse HEAD)"
  git fetch -q origin "$DEV_BRANCH"
  [[ "$(git rev-parse "origin/$DEV_BRANCH")" == "$HEAD_SHA" ]] \
    || die "$DEV_BRANCH is not pushed as-is (origin/$DEV_BRANCH differs) — push it, then rehearse: gh workflow run release.yml --ref $DEV_BRANCH"
  GREEN="$(gh run list --repo "$REPO_SLUG" --workflow release.yml --event workflow_dispatch \
    --commit "$HEAD_SHA" --status success --limit 1 --json url -q '.[0].url // ""')"
  if [[ -z "$GREEN" ]]; then
    RUNNING="$(gh run list --repo "$REPO_SLUG" --workflow release.yml --event workflow_dispatch \
      --commit "$HEAD_SHA" --limit 1 --json status,url -q '.[0] | select(.status != "completed") | .url' 2>/dev/null || true)"
    [[ -n "$RUNNING" ]] && die "the rehearsal for ${HEAD_SHA:0:7} is still running: $RUNNING — wait for it to go green"
    die "no green release rehearsal for ${HEAD_SHA:0:7} — run: gh workflow run release.yml --ref $DEV_BRANCH, wait for it, then re-run this"
  fi
  ok "rehearsal green for ${HEAD_SHA:0:7}: $GREEN"
else
  warn "skipping the release rehearsal check — the tag will be the first full build of this commit"
fi

if [[ "$SKIP_TESTS" -eq 0 ]]; then
  step "Type-check and tests"
  # CI's version-check catches a version that drifted; nothing there catches a
  # release that does not run. Ten minutes here beats a published bad build.
  ( cd services/kernel && npx tsc --noEmit ) || die "type-check failed"
  ( cd services/kernel && bun test ) || die "tests failed"
  ok "green"
fi

step "Bumping to $VERSION"
set_json_version "$PKG" "$VERSION"
[[ -f "$LOCK" ]] && set_json_version "$LOCK" "$VERSION"
git add "$PKG" ${LOCK:+"$LOCK"}
for m in "${EXTRA_MANIFESTS[@]}"; do
  [[ -f "$m" ]] || continue
  set_json_version "$m" "$VERSION"
  git add "$m"
done
if [[ -f "$SERVER_JSON" ]]; then
  set_json_version "$SERVER_JSON" "$VERSION"
  node - "$SERVER_JSON" "$VERSION" <<'NODE'
const fs = require("node:fs");
const [file, version] = process.argv.slice(2);
const raw = fs.readFileSync(file, "utf8");
const data = JSON.parse(raw);
for (const p of data.packages ?? []) {
  if (p.registryType === "oci") p.identifier = p.identifier.replace(/:[^:/]+$/, `:${version}`);
}
fs.writeFileSync(file, JSON.stringify(data, null, 2) + (raw.endsWith("\n") ? "\n" : ""));
NODE
  git add "$SERVER_JSON"
fi
git commit -q -m "Release $VERSION"
ok "$(git log --oneline -1)"

step "Merging $DEV_BRANCH into $STABLE_BRANCH"
git checkout -q "$STABLE_BRANCH"
# --no-ff so the release is always a merge commit, which is what the tag points
# at in every previous release and what makes `git log stable` read as a list
# of releases rather than of individual changes.
if ! git merge --no-ff -q "$DEV_BRANCH" -m "Merge branch '$DEV_BRANCH' into $STABLE_BRANCH"; then
  # A conflict here is almost always a fix cherry-picked onto stable between
  # releases (a README, the deployment guide) that dev then took further. That
  # is safe to settle with dev's side only when stable's version of the file is
  # one dev already had: then dev's is simply newer. Anything else is a change
  # only stable has, and the release stops rather than drop it.
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    want="$(git rev-parse -q --verify "$STABLE_BRANCH:$path" 2>/dev/null || echo none)"
    known=0
    if [[ "$want" != none ]]; then
      while IFS= read -r c; do
        if [[ "$(git rev-parse -q --verify "$c:$path" 2>/dev/null)" == "$want" ]]; then known=1; break; fi
      done < <(git rev-list "$DEV_BRANCH" -- "$path")
    fi
    if ((known)); then
      git checkout -q --theirs -- "$path" && git add -- "$path"
      ok "conflict in $path: $STABLE_BRANCH had an older version of $DEV_BRANCH's file — took $DEV_BRANCH's"
    else
      git merge --abort; git checkout -q "$DEV_BRANCH"
      die "merging into $STABLE_BRANCH conflicts on $path, and $STABLE_BRANCH's version is not one $DEV_BRANCH ever had — bring that change into $DEV_BRANCH first (scripts/release.sh --undo $VERSION to start over)"
    fi
  done < <(git diff --name-only --diff-filter=U)
  git commit -q --no-edit
fi
git diff --quiet "$DEV_BRANCH" HEAD \
  || warn "$STABLE_BRANCH now differs from $DEV_BRANCH in: $(git diff --name-only "$DEV_BRANCH" HEAD | tr '\n' ' ')— changes only $STABLE_BRANCH has"
git tag -a "$TAG" -m "Kernl $VERSION"
ok "tagged $TAG at $(git rev-parse --short HEAD)"
git checkout -q "$DEV_BRANCH"

if [[ -f CHANGELOG.md ]] && grep -q '^## \[Unreleased\]' CHANGELOG.md; then
  warn "CHANGELOG.md still has an [Unreleased] section — it has not been rolled into a version since 0.2.0-rc.1"
fi

if [[ "$PUSH" -eq 1 ]]; then
  step "Pushing"
  git push origin "$DEV_BRANCH"
  git push origin "$STABLE_BRANCH"
  git push origin "$TAG"
  ok "pushed — the release workflow builds from $TAG"
  echo
  echo "  Watch:  https://github.com/$REPO_SLUG/actions"
  echo "  Then:   scripts/release.sh --cask $VERSION"
else
  step "Ready, nothing pushed"
  cat <<EOF
  Everything is local. To publish:

      git push origin $DEV_BRANCH && git push origin $STABLE_BRANCH && git push origin $TAG

  That tag starts the build in .github/workflows/release.yml, which attaches
  the rpm/deb/dmg/msi artifacts to the GitHub release. Once it finishes:

      scripts/release.sh --cask $VERSION

  To throw all of this away while it is still local:

      scripts/release.sh --undo $VERSION
EOF
fi
