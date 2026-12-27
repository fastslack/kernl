#!/bin/bash
# LifeKernl launcher — sets up per-user data dir, sources optional config,
# execs the bundled bun runtime against the bundled kernel.

set -e

APP_DIR="/opt/kernl"
# `lifekernl --version` — without starting a kernel.
case "${1:-}" in
  --version|-V|version)
    sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' "$APP_DIR/package.json" | head -1
    exit 0
    ;;
esac

# The per-user directories. An install from before the rename keeps the `kernl`
# ones it has: nothing is moved. A new install gets `lifekernl`, with `kernl` as
# a link to it, for whatever still looks there. A `lifekernl` without a database
# never hides a `kernl` that has one.
pick_dir() { # <parent> [<file that marks the one in use>]
  if [ ! -e "$1/lifekernl" ] && [ -d "$1/kernl" ]; then echo "$1/kernl"
  elif [ -n "${2:-}" ] && [ -f "$1/kernl/$2" ] && [ ! -f "$1/lifekernl/$2" ]; then echo "$1/kernl"
  else echo "$1/lifekernl"; fi
}
link_legacy() { # <directory in use>
  [ "$(basename "$1")" = lifekernl ] || return 0
  LEGACY="$(dirname "$1")/kernl"
  [ -e "$LEGACY" ] || [ -L "$LEGACY" ] || ln -s lifekernl "$LEGACY" 2>/dev/null || true
}
DATA_DIR="${KERNEL_DATA_DIR:-$(pick_dir "$HOME/.local/share" data/kernel.db)}"
CONFIG_DIR="$(pick_dir "${XDG_CONFIG_HOME:-$HOME/.config}" .env)"

# First-run init — creates the data tree the kernel writes to.
mkdir -p "$DATA_DIR"/{data,logs}
mkdir -p "$CONFIG_DIR"
if [ -z "${KERNEL_DATA_DIR:-}" ]; then link_legacy "$DATA_DIR"; fi
link_legacy "$CONFIG_DIR"

# Per-user .env — defaults to the system template on first run, then the
# user owns it. Idempotent; never overwrites an existing file.
if [ ! -f "$CONFIG_DIR/.env" ] && [ -f /etc/kernl/env.example ]; then
  # The packaged template keeps the text it had before the rename (build-deb.sh).
  sed -e '1,8s/^# Kernl —/# LifeKernl —/' -e '1,8s#~/.config/kernl/#~/.config/lifekernl/#' \
      -e '1,8s/restart kernl$/restart lifekernl/' /etc/kernl/env.example > "$CONFIG_DIR/.env"
  echo "lifekernl: created default config at $CONFIG_DIR/.env" >&2
fi

# Source the .env so DASHBOARD_PORT, KERNEL_AUTH_TOKEN, etc. are visible
# to the kernel without it having to know about /etc/kernl.
if [ -f "$CONFIG_DIR/.env" ]; then
  set -o allexport
  # shellcheck disable=SC1091
  . "$CONFIG_DIR/.env"
  set +o allexport
fi

# `lifekernl token` — print the API token and exit.
#
# The launcher hands the token to the browser it opens, but that covers exactly
# one browser on one machine. Opening the dashboard from a second browser, a
# private window, or a phone on the LAN lands on a login form, and the only
# answer used to be "read this dotfile", which assumes the user knows the file
# exists and where the data dir went. One command, printable, pipeable.
if [ "${1:-}" = "token" ]; then
  if [ -n "${KERNEL_AUTH_TOKEN:-}" ]; then
    echo "$KERNEL_AUTH_TOKEN"
    exit 0
  fi
  TOKEN_FILE="$DATA_DIR/data/.kernel-auth-token"
  if [ -f "$TOKEN_FILE" ]; then
    cat "$TOKEN_FILE"
    exit 0
  fi
  echo "lifekernl: no token yet — it is generated on the first boot." >&2
  echo "lifekernl: start the kernel once (systemctl --user start lifekernl), then re-run this." >&2
  exit 1
fi

# Bundled mtw-server + whatsapp-bridge (stage-payload.sh, section 2d), shipped
# in /opt/kernl/bin by both the rpm and the deb. The kernel supervises them
# (src/core/bootstrap/sidecars.ts); these exports turn on its side of both
# bridges and point it at the sockets under the data dir. Absent from a
# package built before the binaries were published, in which case nothing
# changes.
if [ -x "$APP_DIR/bin/mtw-server/mtw-server" ]; then
  export LIFEKERNL_BINARY_INSTALL=1 BRIDGE_ENABLED=true RUST_BRIDGE_ENABLED=true
  export KERNEL_URL=ws://127.0.0.1:7741/ws
  export RUST_BRIDGE_SOCKET="$DATA_DIR/run/mtw-rust.sock"
  export LIFEKERNL_APP_DIR="$APP_DIR" LIFEKERNL_DATA_DIR="$DATA_DIR"
fi

# The kernel resolves data/* relative to its working directory (see
# config.ts: `sqlite.path = ./data/kernel.db`). Anchor it to the per-user
# data dir so each Linux account gets its own isolated DB.
cd "$DATA_DIR"

# Bun reads BUN_INSTALL/_HOME but the vendored binary doesn't need an
# install dir — it just runs the JS. Quiet down its install attempts.
export BUN_INSTALL="$APP_DIR"

# The dashboard requires a Bearer token. When the user hasn't pinned one, the
# kernel generates and persists it on first boot — and then the login screen
# asks for a secret nobody ever showed them. Point at it. (On first run the
# file doesn't exist yet; the kernel prints the token itself as it generates
# it, which is what the journalctl line covers.)
if [ -z "${KERNEL_AUTH_TOKEN:-}" ]; then
  TOKEN_FILE="$DATA_DIR/data/.kernel-auth-token"
  echo "lifekernl: dashboard at http://localhost:${DASHBOARD_PORT:-3086} — it will ask for an API token." >&2
  if [ -f "$TOKEN_FILE" ]; then
    echo "lifekernl:   your token:  $(cat "$TOKEN_FILE")" >&2
    echo "lifekernl:   (stored in $TOKEN_FILE)" >&2
  else
    echo "lifekernl:   one is being generated now — it's in the log below, and in $TOKEN_FILE" >&2
    echo "lifekernl:   once it's up, print it with:  lifekernl token" >&2
  fi
  echo "lifekernl:   print it any time with:  lifekernl token" >&2
  echo "lifekernl:   pin your own with KERNEL_AUTH_TOKEN in $CONFIG_DIR/.env" >&2
fi

exec "$APP_DIR/bin/bun" "$APP_DIR/bin/mcp-server.js" "$@"
