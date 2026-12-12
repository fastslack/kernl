#!/usr/bin/env bash
# Build a native Piper bundle for the host it runs on.
#
# Why we build Piper at all: upstream's macOS "aarch64" release asset
# (rhasspy/piper 2023.11.14-2, piper_macos_aarch64.tar.gz) is an x86_64 build —
# its binary and every dylib in it say `Mach-O 64-bit x86_64`. On an Apple
# Silicon Mac without Rosetta it is refused at spawn with EBADARCH, and the
# voice chain falls through to a paid engine. piper-phonemize's macOS aarch64
# asset has the same defect, and the piper-tts Python wheel for arm64 ignores
# the espeak-ng data dir it is given (it looks in the CI runner's build tree),
# so there is no native build to download. rhasspy/piper is archived; nothing
# upstream is going to fix it.
#
# The recipe is upstream's own CMake, in two stages so every input is pinned:
#   1. piper-phonemize (builds espeak-ng) against onnxruntime 1.14.1 — the
#      version upstream ships. onnxruntime comes from its NuGet package, which
#      carries headers and an arm64 dylib; the GitHub release URL that
#      piper-phonemize hard-codes no longer resolves.
#   2. piper itself, pointed at the stage-1 install.
#
# Output: <out>/piper/ — the same layout as upstream's archive (piper, its
# dylibs, espeak-ng-data/), so the kernel unpacks it exactly like before.
#
# Usage: packaging/piper/build-piper.sh <work-dir> <out-dir>
# Needs cmake >= 3.13 and a C/C++ toolchain. macOS only for now: Linux and
# Windows keep using upstream's assets, which are native.

set -euo pipefail

WORK="${1:?work dir}"
OUT="${2:?out dir}"

PIPER_REF="${PIPER_REF:-2023.11.14-2}"
# piper's CMake pulls piper-phonemize from `master`; pin the commit instead.
PHONEMIZE_REF="${PHONEMIZE_REF:-ba3cc06c5248215928821f1393b2b854a936991a}"
ORT_VERSION="${ORT_VERSION:-1.14.1}"
ORT_NUPKG_SHA256="${ORT_NUPKG_SHA256:-3a277421efce94b5f91f4a5dc8efc1add99b4c01f547279d81098ffb4fafbb6d}"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)  ORT_RID="osx.10.14-arm64" ;;
  Darwin-x86_64) ORT_RID="osx.10.14-x64" ;;
  *) echo "build-piper.sh: unsupported host $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac

# Same floor as the rest of the payload: the vendored Bun needs macOS 13.
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
# fmt, spdlog and espeak-ng declare cmake_minimum_required below 3.5, which
# CMake 4 refuses outright.
export CMAKE_POLICY_VERSION_MINIMUM=3.5

mkdir -p "$WORK" "$OUT"
WORK="$(cd "$WORK" && pwd)"
OUT="$(cd "$OUT" && pwd)"
JOBS="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"

# ── onnxruntime ─────────────────────────────────────────────────────────
ORT_DIR="$WORK/onnxruntime"
if [ ! -f "$ORT_DIR/lib/libonnxruntime.$ORT_VERSION.dylib" ]; then
  curl -fsSL -o "$WORK/ort.nupkg" \
    "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/$ORT_VERSION/microsoft.ml.onnxruntime.$ORT_VERSION.nupkg"
  echo "$ORT_NUPKG_SHA256  $WORK/ort.nupkg" | shasum -a 256 -c -
  rm -rf "$WORK/ort-x" "$ORT_DIR"
  unzip -q "$WORK/ort.nupkg" -d "$WORK/ort-x"
  mkdir -p "$ORT_DIR/include" "$ORT_DIR/lib"
  cp "$WORK/ort-x/build/native/include/"* "$ORT_DIR/include/"
  cp "$WORK/ort-x/runtimes/$ORT_RID/native/libonnxruntime.dylib" "$ORT_DIR/lib/libonnxruntime.$ORT_VERSION.dylib"
  ln -sf "libonnxruntime.$ORT_VERSION.dylib" "$ORT_DIR/lib/libonnxruntime.dylib"
fi

# ── piper-phonemize (+ espeak-ng) ───────────────────────────────────────
PP_SRC="$WORK/piper-phonemize"
PP_INSTALL="$WORK/pp-install"
if [ ! -d "$PP_SRC/.git" ]; then
  git clone -q https://github.com/rhasspy/piper-phonemize "$PP_SRC"
fi
git -C "$PP_SRC" checkout -q "$PHONEMIZE_REF"
cmake -B "$WORK/pp-build" -S "$PP_SRC" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$MACOSX_DEPLOYMENT_TARGET" \
  -DONNXRUNTIME_DIR="$ORT_DIR" \
  -DCMAKE_INSTALL_PREFIX="$PP_INSTALL"
cmake --build "$WORK/pp-build" --config Release -j "$JOBS"
cmake --install "$WORK/pp-build"

# ── piper ───────────────────────────────────────────────────────────────
P_SRC="$WORK/piper"
if [ ! -d "$P_SRC/.git" ]; then
  git clone -q --branch "$PIPER_REF" --depth 1 https://github.com/rhasspy/piper "$P_SRC"
fi
cmake -B "$WORK/p-build" -S "$P_SRC" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$MACOSX_DEPLOYMENT_TARGET" \
  -DPIPER_PHONEMIZE_DIR="$PP_INSTALL" \
  -DCMAKE_INSTALL_PREFIX="$WORK/p-install"
cmake --build "$WORK/p-build" --config Release -j "$JOBS"
cmake --install "$WORK/p-build"

# ── Collect ─────────────────────────────────────────────────────────────
# Flat, like upstream: the binary, its dylibs and espeak-ng-data side by side.
rm -rf "$OUT/piper"
mkdir -p "$OUT/piper"
cp "$WORK/p-install/piper" "$OUT/piper/"
cp -a "$WORK/p-install/espeak-ng-data" "$OUT/piper/"
cp "$WORK/p-install/libtashkeel_model.ort" "$OUT/piper/" 2>/dev/null || true
# piper's install step leaves its libraries behind; they are piper-phonemize's
# (espeak-ng, onnxruntime, piper_phonemize). -a keeps the soname symlinks,
# which is what the @rpath/lib*.1.dylib load commands name.
cp -a "$PP_INSTALL/lib/"*.dylib "$OUT/piper/"
# Look beside me, not at wherever this was built. The libraries too: each
# loads its siblings through @rpath.
for f in "$OUT/piper/piper" "$OUT/piper/"*.dylib; do
  [ -L "$f" ] && continue
  install_name_tool -delete_rpath "$PP_INSTALL/lib" "$f" 2>/dev/null || true
  install_name_tool -add_rpath @loader_path "$f" 2>/dev/null || true
done
# install_name_tool invalidates the ad-hoc signature; arm64 refuses to run an
# unsigned binary at all. A real Developer ID signature, when the CI has one,
# replaces this one.
for f in "$OUT/piper/piper" "$OUT/piper/"*.dylib; do
  [ -L "$f" ] || codesign --force --sign - "$f"
done

echo "── bundle"
file "$OUT/piper/piper"
otool -L "$OUT/piper/piper"
du -sh "$OUT/piper"
