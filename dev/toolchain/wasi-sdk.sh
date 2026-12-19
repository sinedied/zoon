#!/usr/bin/env bash
# Install the WebAssembly toolchain that builds the engines' player modules (dist/<name>.wasm) and the lab's:
#   wasi-sdk 34 (clang, wasm-ld, the WASI sysroot and compiler-rt in one release), the one zoon's and zoon-community's
#   CI use. A module built with it is the same, byte for byte, on macOS and Linux: what verify compares dist/ against.
#
# usage: dev/toolchain/wasi-sdk.sh [--prefix DIR]
#
#   --prefix DIR  install location (default: $OPZ_WASI_SDK or ~/opt/wasi-sdk), where dev/sim/Makefile looks first
#
# Idempotent: an installed wasi-sdk of this version is kept. The release tarball is checked against the SHA-256 below,
# its download kept in ~/.cache/zoon/toolchain. Needs curl and tar. macOS (arm64, x86_64) and Linux (x86_64, arm64).
# The CIs cache it by this file's hash: raising the version here is the one place to do it.
set -euo pipefail

WASI_SDK_VERSION=34.0
RELEASES="https://github.com/WebAssembly/wasi-sdk/releases/download"

PREFIX="${OPZ_WASI_SDK:-$HOME/opt/wasi-sdk}"
WORK="$HOME/.cache/zoon/toolchain"

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix) PREFIX="$2"; shift 2 ;;
        -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
        *) echo "wasi-sdk.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
    esac
done

die() { printf 'wasi-sdk.sh: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) PLATFORM=arm64-macos; SHA256=9c59398106b417f8f14913380fdf0097a8cc0ff4af9eb3ce0065a859e88d49e9 ;;
    Darwin-x86_64) PLATFORM=x86_64-macos; SHA256=87d27fa8adc68dee59bfbf2e22a6d34ef717c34d6bf1d8af2a56fc929d9ce0eb ;;
    Linux-x86_64) PLATFORM=x86_64-linux; SHA256=b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4 ;;
    Linux-aarch64|Linux-arm64) PLATFORM=arm64-linux; SHA256=f7e243dff54d60bcc576e94d6166b69f410f2500ae4a9ceef34315be10e77971 ;;
    *) die "no wasi-sdk release for $(uname -s) $(uname -m)" ;;
esac

if [ "$(head -n 1 "$PREFIX/VERSION" 2>/dev/null)" = "$WASI_SDK_VERSION" ] && [ -x "$PREFIX/bin/clang" ]; then
    echo "wasi-sdk $WASI_SDK_VERSION already in $PREFIX"
    exit 0
fi

command -v curl >/dev/null || die "curl is required"
SHA="shasum -a 256"
command -v shasum >/dev/null || SHA="sha256sum"

NAME="wasi-sdk-$WASI_SDK_VERSION-$PLATFORM.tar.gz"
TARBALL="$WORK/$NAME"
mkdir -p "$WORK"
if [ "$($SHA "$TARBALL" 2>/dev/null | cut -d' ' -f1)" != "$SHA256" ]; then
    echo "==> downloading $NAME"
    curl -fsSL --retry 3 -o "$TARBALL.part" "$RELEASES/wasi-sdk-${WASI_SDK_VERSION%%.*}/$NAME"
    [ "$($SHA "$TARBALL.part" | cut -d' ' -f1)" = "$SHA256" ] || { rm -f "$TARBALL.part"; die "$NAME: SHA-256 mismatch"; }
    mv -f "$TARBALL.part" "$TARBALL"
fi

echo "==> installing into $PREFIX"
mkdir -p "$(dirname "$PREFIX")"
TMP="$(mktemp -d "$PREFIX.XXXXXX")"
chmod 755 "$TMP"
trap 'rm -rf "$TMP"' EXIT
tar -xzf "$TARBALL" --strip-components=1 -C "$TMP"
rm -rf "$PREFIX"
mv "$TMP" "$PREFIX"
trap - EXIT

"$PREFIX/bin/clang" --version | head -n 1
