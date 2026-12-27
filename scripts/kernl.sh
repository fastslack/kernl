#!/usr/bin/env bash
# Deprecated name of scripts/lifekernl.sh. Kept because installs, notes and the
# update hint of kernels from before the rename still call it.
[[ -t 2 ]] && echo "scripts/kernl.sh is now scripts/lifekernl.sh; this name keeps working for now." >&2
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lifekernl.sh" "$@"
