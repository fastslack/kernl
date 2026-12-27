#!/bin/sh
# LifeKernl — launcher for the portable Linux tarball.
#
# The tarball's counterpart of /usr/bin/lifekernl in the packages, and it exists
# for the same reason. The kernel resolves data/ against its working directory
# (config.ts: `sqlite.path = ./data/kernel.db`), so running bin/mcp-server.js
# from inside this folder kept the database here — and the in-app update
# replaces this folder, then deletes the old copy once the new one works.
# Anchoring to the per-user data dir keeps the two apart.
#
# POSIX sh: this is the first thing that runs on a fresh machine.

set -eu

# Called by its old name from a terminal: say so once, on stderr.
if [ "$(basename "$0")" = kernl ] && [ -t 2 ]; then
  echo "kernl: this command is now 'lifekernl'. The old name still works and will be retired in a later release." >&2
fi

# Follow symlinks before taking dirname: `ln -s .../kernl-x.y.z/lifekernl
# ~/.local/bin/lifekernl` is the obvious way to put this on PATH, and without this
# APP_DIR became ~/.local/bin and the exec below looked for ~/.local/bin/bin/bun.
# A readlink loop rather than `readlink -f`, which is not POSIX.
SELF="$0"
while [ -L "$SELF" ]; do
  LINK="$(readlink "$SELF")"
  case "$LINK" in
    /*) SELF="$LINK" ;;
    *)  SELF="$(dirname "$SELF")/$LINK" ;;
  esac
done
APP_DIR="$(cd "$(dirname "$SELF")" && pwd -P)"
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

mkdir -p "$DATA_DIR/data" "$DATA_DIR/logs" "$CONFIG_DIR"
if [ -z "${KERNEL_DATA_DIR:-}" ]; then link_legacy "$DATA_DIR"; fi
link_legacy "$CONFIG_DIR"

# Per-user .env, same file the packages read.
if [ -f "$CONFIG_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$CONFIG_DIR/.env"
  set +a
fi

# `lifekernl token` — print the API token and exit.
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
  exit 1
fi

# Data from before this launcher existed sits in the install folder. Say where
# it is rather than starting over with an empty database next to it.
if [ -f "$APP_DIR/data/kernel.db" ] && [ ! -f "$DATA_DIR/data/kernel.db" ]; then
  echo "lifekernl: found a database inside the install folder ($APP_DIR/data)." >&2
  echo "lifekernl: move it so updates cannot touch it:" >&2
  echo "lifekernl:   mv \"$APP_DIR/data\"/* \"$DATA_DIR/data/\"" >&2
fi

# Bundled mtw-server + whatsapp-bridge (stage-payload.sh, section 2d). The
# kernel supervises them (src/core/bootstrap/sidecars.ts); these exports turn
# on its side of both bridges and point it at the sockets under the data dir.
# Absent from a payload built before the binaries were published, in which
# case nothing changes.
if [ -x "$APP_DIR/bin/mtw-server/mtw-server" ]; then
  export LIFEKERNL_BINARY_INSTALL=1 BRIDGE_ENABLED=true RUST_BRIDGE_ENABLED=true
  export KERNEL_URL=ws://127.0.0.1:7741/ws
  export RUST_BRIDGE_SOCKET="$DATA_DIR/run/mtw-rust.sock"
  export LIFEKERNL_APP_DIR="$APP_DIR" LIFEKERNL_DATA_DIR="$DATA_DIR"
fi

cd "$DATA_DIR"
exec "$APP_DIR/bin/bun" "$APP_DIR/bin/mcp-server.js" "$@"
