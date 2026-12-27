#!/bin/sh
# Install or update LifeKernl.
#
#   curl -fsSL https://raw.githubusercontent.com/fastslack/lifekernl/stable/install.sh | sh
#
# The same command does both, on purpose. An update path that differs from the
# install path is a second thing to document, a second thing to get wrong, and
# the reason people end up running a build from last week without knowing it.
# Re-run this and you are on the newest release; that is the whole contract.
#
# It reads the newest published LifeKernl release and picks the asset matching
# this machine. Package managers do the actual installing on Linux, because
# fighting dpkg or rpm over a file they own is how you get a half-installed
# system. macOS gets its .app replaced in place.
#
# POSIX sh, no bash-isms: this runs on whatever /bin/sh a fresh machine has.

set -eu

REPO="${LIFEKERNL_REPO:-${KERNL_REPO:-fastslack/lifekernl}}"
# The name the repository had before LifeKernl stopped being called Kernl.
# GitHub redirects between the two; asking for both means this script works
# whichever of them is current.
LEGACY_REPO="fastslack/kernl"
# The release list, not /releases/latest: "latest" is whatever GitHub last
# marked so, and the repo also publishes build inputs (whisper-v*, ffmpeg-v*,
# piper-v*). One of those took it on 2026-11-29 and this script found nothing
# to install for three days. Newest first, so the first LifeKernl one wins.
releases_of() { curl -fsSL "https://api.github.com/repos/$1/releases?per_page=30" 2>/dev/null || true; }

say()  { printf '  %s\n' "$*"; }
die()  { printf '\nlifekernl: %s\n' "$*" >&2; exit 1; }

need() {
  command -v "$1" >/dev/null 2>&1 || die "this needs $1, which is not installed."
}

need curl

printf '\nLifeKernl installer\n\n'

# ── Which release? ─────────────────────────────────────────────────────────
# No jq: a one-line install that requires installing something else first is
# not a one-line install. The tag is a plain string in the JSON.
say "Looking up the latest release…"
JSON="$(releases_of "$REPO")"
if [ -z "$JSON" ] && [ "$REPO" = "fastslack/lifekernl" ]; then
  REPO="$LEGACY_REPO"
  JSON="$(releases_of "$REPO")"
fi
[ -n "$JSON" ] || die "could not reach GitHub. Are you online?"

# The newest release that is LifeKernl's own: a v<digit> tag, neither draft nor
# prerelease, with at least one kernl or lifekernl package attached. Reads the
# API's JSON a field at a time (tag_name opens each release, its assets come
# after), so it needs neither jq nor the response's line layout. Plain [ \t]
# rather than [[:space:]]: mawk 1.3.3, still on some Debian boxes, lacks classes.
pick_release() {
  tr ',{}' '\n\n\n' | awk '
    function val(s) { sub(/^[^:]*:[ \t]*/, "", s); gsub(/["\r \t]/, "", s); return s }
    function take() {
      if (tag ~ /^v[0-9]/ && draft == "false" && pre == "false" && kernl) { print tag; found = 1; exit }
    }
    /"tag_name"[ \t]*:/ { take(); tag = val($0); draft = ""; pre = ""; kernl = 0; next }
    /"draft"[ \t]*:/ { draft = val($0); next }
    /"prerelease"[ \t]*:/ { pre = val($0); next }
    /"browser_download_url"[ \t]*:/ {
      name = val($0); sub(/.*\//, "", name)
      if (tolower(name) ~ /^(life)?kernl[-_]/) kernl = 1
    }
    END { if (!found) take() }'
}

TAG="$(printf '%s' "$JSON" | pick_release)"
[ -n "$TAG" ] || die "no published release found for $REPO yet."
VERSION="${TAG#v}"
say "Latest is $TAG"

case "$(uname -s)" in
  Darwin)
    PKG_JSON="/Applications/LifeKernl.app/Contents/Resources/package.json" ;;
  *) PKG_JSON="/opt/kernl/package.json" ;;
esac

# Already on it? Say so and stop — re-running should be safe and boring.
# Read from the package on disk: the launchers before LifeKernl start a kernel
# when asked for --version.
if [ -f "$PKG_JSON" ]; then
  CURRENT="$(sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' "$PKG_JSON" | head -1)"
  if [ -n "$CURRENT" ] && [ "$CURRENT" = "$VERSION" ]; then
    printf '\nAlready on %s. Nothing to do.\n\n' "$VERSION"
    exit 0
  fi
  [ -n "$CURRENT" ] && say "You have $CURRENT"
fi

# ── Which asset? ───────────────────────────────────────────────────────────
OS="$(uname -s)"
ARCH="$(uname -m)"

# Pick the asset by matching what the release actually published, rather than
# rebuilding its filename from a template. $JSON lists several releases, so
# only $TAG's own download URLs are considered.
#
# The template version broke on the very first real release: packages carry a
# package-release number the version string does not know about, so
# `kernl-0.2.0.rpm` was really `kernl-0.2.0-1.x86_64.rpm` and the download
# 404'd. Anything that reconstructs a name has to be kept in step with the
# packagers forever; matching a suffix does not.
pick_asset() {
  printf '%s' "$JSON" \
    | tr ',' '\n' \
    | sed -n 's/.*"browser_download_url"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | grep -F -- "/releases/download/$TAG/" \
    | grep -i -- "$1" \
    | head -1
}

case "$OS" in
  Linux)
    case "$ARCH" in
      x86_64|amd64) : ;;
      *) die "no Linux build for $ARCH yet — only x86_64." ;;
    esac
    # Prefer the packaging the machine already understands, so updates and
    # removal go through the tool that owns /opt/kernl.
    if command -v dpkg >/dev/null 2>&1; then
      URL="$(pick_asset '_amd64\.deb$')"; KIND="deb"
    elif command -v rpm >/dev/null 2>&1; then
      URL="$(pick_asset '\.x86_64\.rpm$')"; KIND="rpm"
    else
      die "no dpkg or rpm found. Grab a package from https://github.com/$REPO/releases/latest"
    fi
    ;;
  Darwin)
    case "$ARCH" in
      arm64)  URL="$(pick_asset 'arm64-macos\.tar\.gz$')" ;;
      x86_64) URL="$(pick_asset 'x64-macos\.tar\.gz$')" ;;
      *) die "no macOS build for $ARCH." ;;
    esac
    KIND="macos"
    ;;
  *)
    die "Windows is not installable from a shell script — download the .msi from
    https://github.com/$REPO/releases/latest"
    ;;
esac

[ -n "${URL:-}" ] || die "release $TAG has no build for this platform.
    See https://github.com/$REPO/releases/tag/$TAG"
ASSET="${URL##*/}"
TMP="$(mktemp -d)"
# shellcheck disable=SC2064
trap "rm -rf '$TMP'" EXIT INT TERM

# Through lifekernl.com/download/<tag>/<file>, which counts the download and
# redirects to this same file on GitHub. Should the site be unreachable, the
# GitHub URL is tried directly: counting must never cost anyone an install.
# A fork skips it and goes straight to its own releases.
COUNTED=""
case "$REPO" in
  fastslack/lifekernl|"$LEGACY_REPO") COUNTED="https://lifekernl.com/download/$TAG/$ASSET?ref=install-github" ;;
esac

say "Downloading $ASSET"
{ [ -n "$COUNTED" ] && curl -fsSL -o "$TMP/$ASSET" "$COUNTED"; } \
  || curl -fsSL -o "$TMP/$ASSET" "$URL" \
  || die "could not download $ASSET.
    The release may not carry a build for this platform:
    https://github.com/$REPO/releases/tag/$TAG"

# ── Install ────────────────────────────────────────────────────────────────
# sudo only when not already root, so this works in a container too.
SUDO=""
[ "$(id -u)" -eq 0 ] || SUDO="sudo"

case "$KIND" in
  deb)
    say "Installing (you may be asked for your password)…"
    $SUDO dpkg -i "$TMP/$ASSET" >/dev/null 2>&1 \
      || $SUDO apt-get install -y -f >/dev/null 2>&1 \
      || die "dpkg failed. Try: sudo dpkg -i $TMP/$ASSET"
    ;;
  rpm)
    say "Installing (you may be asked for your password)…"
    # `install` upgrades an existing package in both dnf and rpm.
    $SUDO rpm -Uvh "$TMP/$ASSET" >/dev/null 2>&1 \
      || die "rpm failed. Try: sudo rpm -Uvh $TMP/$ASSET"
    ;;
  macos)
    say "Installing to /Applications…"
    tar xzf "$TMP/$ASSET" -C "$TMP" || die "could not unpack $ASSET"
    APP="$(find "$TMP" -maxdepth 2 -name '*.app' -print -quit)"
    [ -n "$APP" ] || die "no .app inside $ASSET"
    # Replace rather than merge: leftovers from an older layout inside a
    # bundle are their own class of bug, and the user's data lives in
    # ~/Library/Application Support, not in here.
    #
    # Always as LifeKernl.app, whatever name the tarball gives its bundle, so a
    # re-run replaces the app instead of leaving one more copy beside it. The
    # Kernl.app of an install from before the rename is the same application
    # and goes too, once the new one is in place; its data stays where it is
    # and the new one opens it.
    if pgrep -u "$(id -u)" -f '/Applications/(Life)?Kernl[^/]*\.app/Contents/Resources/mcp-server\.js' >/dev/null 2>&1; then
      die "LifeKernl is running. Quit it first, then run this again."
    fi
    $SUDO rm -rf /Applications/LifeKernl.app
    $SUDO cp -a "$APP" /Applications/LifeKernl.app || die "could not copy into /Applications"
    for old in /Applications/Kernl.app /Applications/Kernl-[0-9]*.app; do
      [ -d "$old" ] && $SUDO rm -rf "$old"
    done
    ;;
esac

printf '\nLifeKernl %s installed.\n' "$VERSION"
case "$KIND" in
  macos)
    printf 'Open it from /Applications.\n'
    # Say this BEFORE they double-click and get told the developer cannot be
    # verified — a security warning nobody warned you about reads as "this is
    # malware", and the reflex is to delete it. Checked rather than assumed, so
    # the notice disappears by itself the day the release is signed.
    if ! codesign --verify --deep --strict /Applications/LifeKernl.app >/dev/null 2>&1; then
      printf '\n'
      printf 'Note: this build is not signed by Apple, so the first launch is blocked.\n'
      printf 'To allow it: System Settings → Privacy & Security → scroll down →\n'
      printf '"Open Anyway". You only do this once.\n'
    fi
    printf '\n'
    ;;
  *)
    CMD=lifekernl
    command -v lifekernl >/dev/null 2>&1 || CMD=kernl   # a release from before the rename
    printf 'Start it with:  %s\n\n' "$CMD" ;;
esac
