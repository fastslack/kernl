#!/bin/bash
# Build a macOS .app bundle + a portable .tar.gz for LifeKernl.
#
# Usage:
#   PLATFORM=darwin-arm64 packaging/macos/build-app.sh   # Apple Silicon
#   PLATFORM=darwin-x64   packaging/macos/build-app.sh   # Intel
#
# Output:
#   ./Kernl-<version>-<arch>.app/             ready-to-install bundle
#   ./Kernl-<version>-<arch>-macos.tar.gz     compressed for distribution
#
# This script runs from any host with the staged native modules — the bun
# binary and node_modules are downloaded for the target arch by stage-payload.
# Code signing + notarization happen in CI on a real macOS runner; the
# tarball produced here is the input to that signing pipeline.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Default to the user's likely arch if PLATFORM unset; CI sets it explicitly.
PLATFORM="${PLATFORM:-darwin-arm64}"
case "$PLATFORM" in
  darwin-arm64) ARCH="arm64" ;;
  darwin-x64)   ARCH="x64" ;;
  *) echo "ERROR: PLATFORM must be darwin-arm64 or darwin-x64" >&2; exit 1 ;;
esac

# Stage shared payload — sets NAME, VERSION, STAGE_DIR, SRC_TREE, BUN_EXE.
# shellcheck source=../stage-payload.sh
PLATFORM="$PLATFORM" source "$SCRIPT_DIR/../stage-payload.sh"

# The artefact keeps its name: the updater of installs up to 0.6.1 looks for
# `Kernl-<version>-<arch>-macos.tar.gz`. What the user sees is DISPLAY_NAME.
APP_NAME="Kernl"
DISPLAY_NAME="LifeKernl"
APP_BUNDLE="$REPO_ROOT/packaging/out/${APP_NAME}-${VERSION}-${ARCH}.app"
mkdir -p "$REPO_ROOT/packaging/out"
TARBALL="$REPO_ROOT/packaging/out/${APP_NAME}-${VERSION}-${ARCH}-macos.tar.gz"

# ── Build the .app bundle structure ──────────────────────────────────
# Per Apple's bundle spec:
#   .app/Contents/Info.plist                 metadata
#   .app/Contents/MacOS/<exe>                main entry (must match Info.plist)
#   .app/Contents/Resources/                 everything else
rm -rf "$APP_BUNDLE"
mkdir -p \
  "$APP_BUNDLE/Contents/MacOS" \
  "$APP_BUNDLE/Contents/Resources"

# Wrapper shell script — the .app's executable. It cd's to per-user data,
# sources the user's .env if present, then exec's the bundled bun against
# the bundled JS. After launch, opens the dashboard in the default browser.
cat > "$APP_BUNDLE/Contents/MacOS/kernl" <<'WRAPPER'
#!/bin/bash
# LifeKernl launcher for macOS — invoked when the user double-clicks the
# .app bundle. Resolves resources relative to its own location so the .app
# is fully relocatable (you can rename it, move it out of /Applications,
# whatever).
set -e

APP_DIR="$(cd "$(dirname "$0")/../Resources" && pwd)"

# Called by its old name from a terminal: say so once, on stderr.
if [ "$(basename "$0")" = kernl ] && [ -t 2 ]; then
  echo "kernl: this command is now 'lifekernl'. The old name still works and will be retired in a later release." >&2
fi

# `lifekernl --version` — without starting a kernel.
case "${1:-}" in
  --version|-V|version)
    sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' "$APP_DIR/package.json" | head -1
    exit 0
    ;;
esac

# An install from before the rename keeps its `Kernl` folder: nothing is moved.
# A new one gets `LifeKernl`, with `Kernl` as a link to it, for whatever still
# looks there. A `LifeKernl` without a database never hides a `Kernl` with one.
SUPPORT="$HOME/Library/Application Support"
HOME_DIR="$SUPPORT/LifeKernl"
if [ ! -e "$HOME_DIR" ] && [ -d "$SUPPORT/Kernl" ]; then
  HOME_DIR="$SUPPORT/Kernl"
elif [ -f "$SUPPORT/Kernl/data/kernel.db" ] && [ ! -f "$HOME_DIR/data/kernel.db" ]; then
  HOME_DIR="$SUPPORT/Kernl"
fi
DATA_DIR="${KERNEL_DATA_DIR:-$HOME_DIR}"
CONFIG_DIR="$HOME_DIR/config"

# Put Homebrew on PATH before anything spawns a child process.
#
# A .app launched from Finder does not get the user's shell PATH — launchd
# hands it `/usr/bin:/bin:/usr/sbin:/sbin` and nothing else. Homebrew installs
# to /opt/homebrew/bin on Apple Silicon and /usr/local/bin on Intel, so
# `brew install ffmpeg` produced a binary this app could not see, and subtitle
# generation died on `spawn ffmpeg ENOENT` for people who had ffmpeg sitting
# right there. Running the same bundle from a terminal worked, which is the
# tell — and the reason this went unnoticed for as long as it did.
#
# Appended, not prepended: /usr/bin still wins, so this cannot shadow a system
# tool with whatever a tap happens to have installed. Both paths are added on
# both architectures — an Intel binary under Rosetta reads /usr/local, and a
# machine can carry both prefixes.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

mkdir -p "$DATA_DIR"/{data,logs} "$CONFIG_DIR"
if [ "$HOME_DIR" = "$SUPPORT/LifeKernl" ] && [ ! -e "$SUPPORT/Kernl" ] && [ ! -L "$SUPPORT/Kernl" ]; then
  ln -s LifeKernl "$SUPPORT/Kernl" 2>/dev/null || true
fi

# First-run config seed.
if [ ! -f "$CONFIG_DIR/.env" ] && [ -f "$APP_DIR/env.example" ]; then
  cp "$APP_DIR/env.example" "$CONFIG_DIR/.env"
fi

if [ -f "$CONFIG_DIR/.env" ]; then
  set -o allexport
  # shellcheck disable=SC1091
  . "$CONFIG_DIR/.env"
  set +o allexport
fi

# `LifeKernl.app/Contents/MacOS/lifekernl token` — print the API token and exit.
#
# The launcher hands the token to the browser it opens, but that is one browser
# on one machine. A second browser, a private window or a phone on the LAN all
# land on the login form, and "read a dotfile inside Application Support"
# assumes the user knows the file exists. Runs before the data dir is anchored
# and before anything is spawned, so it is instant and never starts a kernel.
if [ "${1:-}" = "token" ]; then
  if [ -n "${KERNEL_AUTH_TOKEN:-}" ]; then
    echo "$KERNEL_AUTH_TOKEN"
    exit 0
  fi
  if [ -f "$DATA_DIR/data/.kernel-auth-token" ]; then
    cat "$DATA_DIR/data/.kernel-auth-token"
    exit 0
  fi
  echo "lifekernl: no token yet — it is generated on the first boot." >&2
  echo "lifekernl: open LifeKernl once, then re-run this." >&2
  exit 1
fi

# Kernl.app and LifeKernl.app can sit side by side in /Applications, and both
# use the same data: two kernels on one database is how it gets damaged. When
# another copy is already running, open its dashboard and leave.
if [ -z "${KERNEL_DATA_DIR:-}" ]; then
  OTHER="$(pgrep -u "$(id -u)" -fl '\.app/Contents/Resources/mcp-server\.js' 2>/dev/null \
    | grep -iE '/(Life)?Kernl[^/]*\.app/Contents/Resources/mcp-server\.js' | grep -vF "$APP_DIR/mcp-server.js" | head -1 || true)"
  if [ -n "$OTHER" ]; then
    echo "lifekernl: another copy is already running with this data (pid ${OTHER%% *}). Quit it first to use this one." >&2
    open "http://localhost:${DASHBOARD_PORT:-3086}"
    exit 0
  fi
fi

# Bundled mtw-server + whatsapp-bridge (stage-payload.sh, section 2d). The
# kernel supervises them (src/core/bootstrap/sidecars.ts); these exports turn
# on its side of both bridges and point it at the sockets under the data dir.
# Absent from a bundle built before the binaries were published, in which
# case nothing changes.
if [ -x "$APP_DIR/bin/mtw-server/mtw-server" ]; then
  export LIFEKERNL_BINARY_INSTALL=1 BRIDGE_ENABLED=true RUST_BRIDGE_ENABLED=true
  export KERNEL_URL=ws://127.0.0.1:7741/ws
  export RUST_BRIDGE_SOCKET="$DATA_DIR/run/mtw-rust.sock"
  export LIFEKERNL_APP_DIR="$APP_DIR" LIFEKERNL_DATA_DIR="$DATA_DIR"
fi

# Anchor SQLite + workspaces under the per-user data dir.
cd "$DATA_DIR"

# Open the dashboard once the kernel is up (background; doesn't block the
# kernel process which becomes the .app's foreground task).
#
# First run has no token the user could possibly know: the kernel generates one
# at boot and persists it next to the DB. Hand it over in the URL *fragment* —
# never sent to the server, so it stays out of logs — and the login page signs
# in with it and wipes it from the URL. Without this the first thing a new user
# sees is a login form asking for a secret nobody showed them.
#
# The readiness probe must be /api/health, not /api/manifest. Everything under
# /api/ requires the Bearer token except the three paths in AUTH_EXEMPT_PATHS
# (health, metrics, auth/verify), and this launcher does not pass
# KERNEL_ALLOW_UNAUTH — so the kernel mints a token and answers 401. `curl -sf`
# counts a 401 as failure, so this loop ran all 30 seconds and exited WITHOUT
# calling `open` at all: no browser, no hand-off, and the careful fragment
# logic below never executed once. Probe something that answers before auth.
(
  for _ in $(seq 1 30); do
    if curl -sf "http://localhost:${DASHBOARD_PORT:-3086}/api/health" >/dev/null 2>&1; then
      URL="http://localhost:${DASHBOARD_PORT:-3086}"
      TOKEN="${KERNEL_AUTH_TOKEN:-}"
      if [ -z "$TOKEN" ] && [ -f "$DATA_DIR/data/.kernel-auth-token" ]; then
        TOKEN="$(cat "$DATA_DIR/data/.kernel-auth-token")"
      fi
      if [ -n "$TOKEN" ]; then
        open "$URL/login#token=$TOKEN"
      else
        open "$URL"
      fi
      break
    fi
    sleep 1
  done
) &

# Keep a record of the boot.
#
# The wrapper has always created logs/ and nothing has ever written to it. The
# kernel logs to stdout, and stdout from a Finder launch goes nowhere — so a
# .app that failed to start left no trace at all, and the only way to see a
# boot was to know you could run this script from a terminal. That is a bad
# trade for a desktop app: the people most likely to hit a startup problem are
# the least likely to know that.
#
# tee rather than a plain redirect, so running this from a terminal still
# prints to the terminal. One rotation deep: the interesting log is almost
# always the current boot or the one before it, and an unbounded file in a
# user's Application Support directory is its own bug.
#
# 0600 because boot output can carry environment detail. The dashboard token
# is deliberately not in here — it travels in a URL fragment, which is exactly
# why that was chosen (see above) — but a log nobody expected to exist is the
# wrong place to be relaxed about permissions.
LOG_FILE="$DATA_DIR/logs/kernl.log"
[ -f "$LOG_FILE" ] && mv -f "$LOG_FILE" "$LOG_FILE.1"
: > "$LOG_FILE"
chmod 0600 "$LOG_FILE"
exec > >(tee -a "$LOG_FILE") 2>&1

exec "$APP_DIR/bun" "$APP_DIR/mcp-server.js" "$@"
WRAPPER
chmod 0755 "$APP_BUNDLE/Contents/MacOS/kernl"
# The command to type. The executable keeps its first name: launchd items, Dock
# entries and firewall rules made for it refer to the bundle's main executable.
ln -s kernl "$APP_BUNDLE/Contents/MacOS/lifekernl"

# Info.plist — minimum keys macOS needs to recognise the bundle.
cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>            <string>${DISPLAY_NAME}</string>
  <key>CFBundleDisplayName</key>     <string>${DISPLAY_NAME}</string>
  <key>CFBundleIdentifier</key>      <string>com.matware.kernl</string>
  <key>CFBundleVersion</key>         <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key> <string>${VERSION}</string>
  <key>CFBundleExecutable</key>      <string>kernl</string>
  <key>CFBundleIconFile</key>        <string>kernl.icns</string>
  <key>CFBundlePackageType</key>     <string>APPL</string>
  <!-- 13.0, not 11.0. The vendored Bun is built against a 13.0 deployment
       target, so the app has never been able to launch on 11 or 12 whatever
       this key claimed; the bundled whisper-cli and ffmpeg are built to the
       same floor. A plist that under-states the requirement does not make an
       old Mac work, it just moves the failure from Finder ("requires macOS
       13") to a dyld error nobody can read. -->
  <key>LSMinimumSystemVersion</key>  <string>13.0</string>
  <key>LSUIElement</key>             <false/>
  <key>NSHighResolutionCapable</key> <true/>
  <key>NSHumanReadableCopyright</key> <string>© 2026 Matware. Licensed under Apache-2.0.</string>
</dict>
</plist>
EOF

# Pack the runtime tree under Contents/Resources/ so the wrapper can reach
# everything via $APP_DIR. Using `cp -a` preserves the executable bit on bun.
cp "$SRC_TREE/bin/$BUN_EXE"      "$APP_BUNDLE/Contents/Resources/bun"
cp "$SRC_TREE/bin/mcp-server.js" "$APP_BUNDLE/Contents/Resources/"
[ -d "$SRC_TREE/bin/static" ]     && cp -a "$SRC_TREE/bin/static"     "$APP_BUNDLE/Contents/Resources/"
[ -d "$SRC_TREE/bin/extensions" ] && cp -a "$SRC_TREE/bin/extensions" "$APP_BUNDLE/Contents/Resources/"
# whisper.cpp + its dylibs, as ONE flat directory beside mcp-server.js.
# media-tools.ts resolves it relative to the bundled entry point, which is
# what makes the same code work here, in /opt/kernl/bin on Linux, and at the
# zip root on Windows. Do not split the dylibs out into a lib/ folder: the GPU
# backends are dlopen-ed and the loader looks beside the executable.
[ -d "$SRC_TREE/bin/whisper" ]    && cp -a "$SRC_TREE/bin/whisper"    "$APP_BUNDLE/Contents/Resources/"
# ffmpeg + ffprobe, same idea, their own directory. Every subtitle engine
# extracts its audio with ffmpeg, so without this the .app cannot produce a
# subtitle at all — which is precisely what it did until now, since macOS also
# hides Homebrew from a Finder-launched app.
[ -d "$SRC_TREE/bin/ffmpeg" ]     && cp -a "$SRC_TREE/bin/ffmpeg"     "$APP_BUNDLE/Contents/Resources/"
# tor + libevent, flat: the binary loads the dylib from @executable_path. CI
# signs every Mach-O under Contents, so it gets signed with the rest.
[ -d "$SRC_TREE/bin/tor" ]        && cp -a "$SRC_TREE/bin/tor"        "$APP_BUNDLE/Contents/Resources/"
# mtw-server + whatsapp-bridge, kept under bin/ because that is where the
# wrapper above and the kernel's sidecar stage look for them, with the
# mtw.toml template beside them in bin/ (a payload staged before the template
# moved there has it at its root). Present only when stage-payload found the
# release assets.
if [ -d "$SRC_TREE/bin/mtw-server" ] && [ -d "$SRC_TREE/bin/whatsapp-bridge" ]; then
  mkdir -p "$APP_BUNDLE/Contents/Resources/bin"
  cp -a "$SRC_TREE/bin/mtw-server"      "$APP_BUNDLE/Contents/Resources/bin/"
  cp -a "$SRC_TREE/bin/whatsapp-bridge" "$APP_BUNDLE/Contents/Resources/bin/"
  if [ -f "$SRC_TREE/bin/mtw.binary.toml" ]; then
    cp  "$SRC_TREE/bin/mtw.binary.toml" "$APP_BUNDLE/Contents/Resources/bin/"
  else
    cp  "$SRC_TREE/mtw.binary.toml"     "$APP_BUNDLE/Contents/Resources/bin/"
  fi
fi
cp -a "$SRC_TREE/node_modules" "$APP_BUNDLE/Contents/Resources/"
cp -a "$SRC_TREE/dashboard"    "$APP_BUNDLE/Contents/Resources/"
cp -a "$SRC_TREE/assets"       "$APP_BUNDLE/Contents/Resources/"
cp    "$SRC_TREE/package.json" "$APP_BUNDLE/Contents/Resources/"
cp    "$REPO_ROOT/packaging/rpm/files/env.example" "$APP_BUNDLE/Contents/Resources/env.example"

# Icon: a committed .icns, not one rendered here.
#
# The previous version needed iconutil AND ImageMagick, and quietly ran
# `touch kernl.icns` when either was missing. The macOS runners have neither,
# so every .app ever built carried an empty file where its icon should be —
# Info.plist pointed at kernl.icns and Finder found nothing. Nothing failed,
# which is exactly why nobody noticed.
ICNS_SRC="$REPO_ROOT/packaging/icons/kernl.icns"
if [ ! -f "$ICNS_SRC" ]; then
  echo "ERROR: missing $ICNS_SRC — the application icon is not optional." >&2
  exit 1
fi
cp "$ICNS_SRC" "$APP_BUNDLE/Contents/Resources/kernl.icns"

# ── Tarball for distribution ─────────────────────────────────────────
# cd into the directory that actually holds the bundle — it lives in
# packaging/out/, not at the repo root, so tar'ing basename from $REPO_ROOT
# fails with "Cannot stat". Deriving the directory from $APP_BUNDLE keeps the
# two in step if the output location ever moves.
( cd "$(dirname "$APP_BUNDLE")" && tar czf "$TARBALL" "$(basename "$APP_BUNDLE")" )

# Cleanup staging.
rm -rf "$STAGE_DIR"

echo ""
echo "✓ macOS bundle built: $APP_BUNDLE"
echo "  size:               $(du -sh "$APP_BUNDLE" | cut -f1)"
echo "✓ Distribution tar:   $TARBALL"
echo "  size:               $(du -sh "$TARBALL" | cut -f1)"
echo ""
echo "User instructions (no signing yet):"
echo "  tar xzf $(basename "$TARBALL")"
echo "  cp -R $(basename "$APP_BUNDLE") /Applications/LifeKernl.app"
echo "  # First launch: right-click → Open (bypass Gatekeeper warning)"
echo "  # Subsequent launches: just double-click"
echo ""
echo "For signed/notarized .app + .dmg, run from CI on a macOS runner —"
echo "see .github/workflows/release.yml."
