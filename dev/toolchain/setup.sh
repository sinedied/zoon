#!/usr/bin/env bash
# Build the Blackfin cross toolchain used to build zoon engines for the OP-Z:
#   binutils 2.47, GCC 15.3.0 (C only + libgcc) and the GDB 18.1 instruction-set simulator (bfin-elf-run).
#
# usage: dev/toolchain/setup.sh [--prefix DIR] [--work DIR] [--jobs N] [--clean]
#
#   --prefix DIR  install location (default: $OPZ_BFIN_TOOLCHAIN or ~/opt/bfin-elf)
#   --work DIR    download and build folder (default: ~/.cache/zoon/toolchain), must not contain spaces
#   --jobs N      parallel make jobs (default: number of CPUs)
#   --clean       remove the build folders and unpacked sources (not the downloads) when done
#
# Idempotent: every finished step leaves a stamp in the work folder and an installed tool is detected, so re-running
# only does what is missing. Release tarballs are checked against the SHA-256 below before use.
# Needs curl and a C/C++ compiler, with gmp, mpfr, mpc and isl: on macOS Homebrew's (installed if missing, and the Xcode
# command line tools), on Linux the system's (Debian/Ubuntu: apt-get install build-essential libgmp-dev libmpfr-dev
# libmpc-dev libisl-dev zlib1g-dev). Build time and the simulator fixes: dev/toolchain/README.md.
set -euo pipefail

BINUTILS_VERSION=2.47
BINUTILS_SHA256=154ab23b60070e8f27013c22977f1129425d67d1e8acd6e13010e617811e4cff
GCC_VERSION=15.3.0
GCC_SHA256=fa59c1beef8995f27c4d71c1df227587189315d3e6faff1bb4306e61b0c530eb
GDB_VERSION=18.1
GDB_SHA256=cd9fc3fe2b47743840e42c1592d3d87f8302eb18639c0b8b4ba0898002e2348f
MIRRORS=("https://ftp.gnu.org/gnu" "https://ftpmirror.gnu.org/gnu")

PREFIX="${OPZ_BFIN_TOOLCHAIN:-$HOME/opt/bfin-elf}"
WORK="$HOME/.cache/zoon/toolchain"
JOBS="$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 4)"
CLEAN=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix) PREFIX="$2"; shift 2 ;;
        --work) WORK="$2"; shift 2 ;;
        --jobs) JOBS="$2"; shift 2 ;;
        --clean) CLEAN=1; shift ;;
        -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
        *) echo "setup.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
    esac
done

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'setup.sh: %s\n' "$*" >&2; exit 1; }

case "$WORK$PREFIX" in *" "*) die "--work and --prefix must not contain spaces (GNU sub-configures break on them)" ;; esac

SRC="$WORK/src"
BUILD="$WORK/build"
STAMPS="$WORK/stamps-$(echo "$PREFIX" | shasum | cut -c1-8)"
mkdir -p "$SRC" "$BUILD" "$STAMPS" "$PREFIX"
export PATH="$PREFIX/bin:$PATH"

# --- prerequisites -----------------------------------------------------------------------------------------------
command -v curl >/dev/null || die "curl is required"
command -v cc >/dev/null || die "a C compiler is required (xcode-select --install)"
command -v make >/dev/null || die "make is required (xcode-select --install)"
SHA256="shasum -a 256"
command -v shasum >/dev/null || SHA256="sha256sum"

if [ "$(uname -s)" = "Darwin" ]; then
    command -v brew >/dev/null || die "Homebrew is required on macOS (https://brew.sh)"
    missing=()
    for pkg in gmp mpfr libmpc isl; do
        brew list --versions "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
    done
    if [ ${#missing[@]} -gt 0 ]; then
        log "brew install ${missing[*]}"
        brew install "${missing[@]}"
    fi
    GCC_DEPS=(--with-gmp="$(brew --prefix gmp)" --with-mpfr="$(brew --prefix mpfr)"
              --with-mpc="$(brew --prefix libmpc)" --with-isl="$(brew --prefix isl)")
    SED_I=(sed -i '')
else
    if command -v dpkg >/dev/null; then
        missing=()
        for pkg in libgmp-dev libmpfr-dev libmpc-dev libisl-dev zlib1g-dev; do
            dpkg -s "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
        done
        [ ${#missing[@]} -eq 0 ] || die "missing ${missing[*]}: sudo apt-get install ${missing[*]}"
    fi
    GCC_DEPS=()
    SED_I=(sed -i)
fi

# --- downloads ---------------------------------------------------------------------------------------------------
fetch() { # fetch <path under gnu/> <sha256>
    local path="$1" sum="$2" file
    file="$SRC/$(basename "$path")"
    if [ -f "$file" ] && [ "$($SHA256 "$file" | cut -d' ' -f1)" = "$sum" ]; then
        return 0
    fi
    for mirror in "${MIRRORS[@]}"; do
        log "download $mirror/$path"
        if curl -fL --retry 3 -o "$file.part" "$mirror/$path"; then
            mv "$file.part" "$file"
            break
        fi
    done
    [ -f "$file" ] || die "could not download $path"
    local got
    got="$($SHA256 "$file" | cut -d' ' -f1)"
    if [ "$got" != "$sum" ]; then
        rm -f "$file"
        die "SHA-256 mismatch for $(basename "$file"): got $got, expected $sum"
    fi
}

unpack() { # unpack <tarball> <dir>
    if [ ! -d "$SRC/$2" ]; then
        log "unpack $1"
        tar -xJf "$SRC/$1" -C "$SRC"
    fi
}

# --- binutils ----------------------------------------------------------------------------------------------------
if [ -x "$PREFIX/bin/bfin-elf-ld" ] && "$PREFIX/bin/bfin-elf-ld" --version | head -1 | grep -q " $BINUTILS_VERSION"; then
    echo "binutils $BINUTILS_VERSION: installed"
else
    fetch "binutils/binutils-$BINUTILS_VERSION.tar.xz" "$BINUTILS_SHA256"
    unpack "binutils-$BINUTILS_VERSION.tar.xz" "binutils-$BINUTILS_VERSION"
    rm -rf "$BUILD/binutils" && mkdir -p "$BUILD/binutils" && cd "$BUILD/binutils"
    log "binutils $BINUTILS_VERSION: configure"
    "$SRC/binutils-$BINUTILS_VERSION/configure" --target=bfin-elf --prefix="$PREFIX" --disable-nls --disable-werror \
        --disable-gdb --disable-sim --with-system-zlib >configure.log
    log "binutils $BINUTILS_VERSION: build (make -j$JOBS)"
    make -j"$JOBS" MAKEINFO=true >build.log 2>&1 || { tail -40 build.log; die "binutils build failed ($BUILD/binutils/build.log)"; }
    make install MAKEINFO=true >install.log 2>&1 || { tail -20 install.log; die "binutils install failed"; }
fi

# --- gcc ---------------------------------------------------------------------------------------------------------
if [ -x "$PREFIX/bin/bfin-elf-gcc" ] && [ "$("$PREFIX/bin/bfin-elf-gcc" -dumpversion)" = "$GCC_VERSION" ] \
    && [ -n "$("$PREFIX/bin/bfin-elf-gcc" -print-libgcc-file-name 2>/dev/null)" ] \
    && [ -f "$("$PREFIX/bin/bfin-elf-gcc" -print-libgcc-file-name)" ]; then
    echo "gcc $GCC_VERSION: installed"
else
    fetch "gcc/gcc-$GCC_VERSION/gcc-$GCC_VERSION.tar.xz" "$GCC_SHA256"
    unpack "gcc-$GCC_VERSION.tar.xz" "gcc-$GCC_VERSION"
    rm -rf "$BUILD/gcc" && mkdir -p "$BUILD/gcc" && cd "$BUILD/gcc"
    log "gcc $GCC_VERSION: configure"
    "$SRC/gcc-$GCC_VERSION/configure" --target=bfin-elf --prefix="$PREFIX" --enable-languages=c --without-headers \
        --with-newlib --disable-nls --disable-shared --disable-threads --disable-libssp --disable-libquadmath \
        --disable-libgomp --disable-libatomic --disable-multilib --with-system-zlib "${GCC_DEPS[@]}" >configure.log
    log "gcc $GCC_VERSION: build (make -j$JOBS, the long step)"
    make -j"$JOBS" all-gcc all-target-libgcc MAKEINFO=true >build.log 2>&1 \
        || { tail -40 build.log; die "gcc build failed ($BUILD/gcc/build.log)"; }
    make install-gcc install-target-libgcc MAKEINFO=true >install.log 2>&1 \
        || { tail -20 install.log; die "gcc install failed"; }
fi

# --- simulator (gdb's sim/bfin only) -----------------------------------------------------------------------------
if [ -x "$PREFIX/bin/bfin-elf-run" ] && "$PREFIX/bin/bfin-elf-run" --version 2>/dev/null | grep -q "$GDB_VERSION" \
    && [ -f "$STAMPS/sim-patched-v2-ok" ]; then
    echo "bfin-elf-run (GDB $GDB_VERSION sim): installed"
else
    fetch "gdb/gdb-$GDB_VERSION.tar.xz" "$GDB_SHA256"
    unpack "gdb-$GDB_VERSION.tar.xz" "gdb-$GDB_VERSION"
    SIMSRC="$SRC/gdb-$GDB_VERSION/sim/bfin/bfin-sim.c"
    # Fix 1: SIGNEXTEND shifts by sizeof(long)*8-n (undefined; clang on arm64 decodes every signed immediate wrong).
    if grep -q 'HOST_LONG_WORD_SIZE - (n)' "$SIMSRC"; then
        log "patch sim/bfin/bfin-sim.c SIGNEXTEND"
        perl -0pi -e 's/\(\(\(bs32\)\(v\) << \(HOST_LONG_WORD_SIZE - \(n\)\)\) >> \(HOST_LONG_WORD_SIZE - \(n\)\)\)/((bs32) ((bu32) (v) << (32 - (n))) >> (32 - (n)))/' "$SIMSRC"
        grep -q '(bu32) (v) << (32 - (n))' "$SIMSRC" || die "SIGNEXTEND patch did not apply"
    fi
    # Fix 2: BSD sed rejects `{s/…/\1/;p}` in the stamp-modules rule and the module list comes out empty.
    if grep -q '\\1/;p}' "$SRC/gdb-$GDB_VERSION/sim/Makefile.in"; then
        log "patch sim/Makefile.in stamp-modules sed"
        "${SED_I[@]}" 's|\\1/;p}|\\1/;p;}|' "$SRC/gdb-$GDB_VERSION/sim/Makefile.in"
    fi
    # Fix 3, speed: with tracing off, the decoders still build the trace text (sprintf in dsp32mac and dsp32mult, the
    # immediates' *_str, the parallel bundles' prefix), a third of a soak's host time. Now built only when tracing.
    if ! grep -q 'INSN_SPRINTF' "$SIMSRC"; then
        log "patch sim/bfin/bfin-sim.c trace text"
        perl -0pi -e '
            s{^(#define \w+_str\(x\)\t)fmtconst_str (\([^)\n]*\))$}{$1(TRACE_ANY_P (cpu) ? fmtconst_str $2 : "")}mg;
            s{\n(static void\ndecode_dsp32mac_0 \()}{\n/* The dsp32mac and dsp32mult trace text, built only when tracing prints it. */\n#define INSN_SPRINTF(...) (TRACE_ANY_P (cpu) ? sprintf (__VA_ARGS__) : 0)\n\n$1};
            s{buf \+= sprintf \(buf,}{buf += INSN_SPRINTF (buf,}g;
            s{(\n {6})(trace_prefix \(sd, cpu, NULL_CIA, pc, TRACE_LINENUM_P \(cpu\),\n\t+NULL, 0, "\|\| )}{$1if (TRACE_ANY_P (cpu))$1  $2};
        ' "$SIMSRC"
        [ "$(grep -c 'TRACE_ANY_P (cpu) ? fmtconst_str' "$SIMSRC")" = 14 ] \
            && [ "$(grep -c 'buf += INSN_SPRINTF (buf,' "$SIMSRC")" = 18 ] && grep -q '^#define INSN_SPRINTF' "$SIMSRC" \
            && perl -0ne 'exit !/if \(TRACE_ANY_P \(cpu\)\)\n {8}trace_prefix/' "$SIMSRC" \
            || die "trace text patch did not apply"
    fi
    rm -rf "$BUILD/sim" && mkdir -p "$BUILD/sim" && cd "$BUILD/sim"
    log "gdb $GDB_VERSION sim: configure"
    "$SRC/gdb-$GDB_VERSION/configure" --target=bfin-elf --prefix="$PREFIX" --disable-nls --disable-werror \
        --disable-gdb --disable-gdbserver --disable-binutils --disable-ld --disable-gas --disable-gprof \
        --disable-libctf --disable-gprofng --enable-sim --with-system-zlib >configure.log
    make configure-sim MAKEINFO=true >configure-sim.log 2>&1 || { tail -20 configure-sim.log; die "sim configure failed"; }
    log "gdb $GDB_VERSION sim: build"
    make -j"$JOBS" all-sim MAKEINFO=true >build.log 2>&1 || { tail -40 build.log; die "sim build failed ($BUILD/sim/build.log)"; }
    grep -q 'extern MODULE_INIT_FN sim_install_' sim/bfin/modules.c 2>/dev/null || die "sim/bfin/modules.c lists no modules (fix 2 failed)"
    make install-sim MAKEINFO=true >install.log 2>&1 || { tail -20 install.log; die "sim install failed"; }
    touch "$STAMPS/sim-patched-v2-ok"
fi

# --- smoke test --------------------------------------------------------------------------------------------------
log "smoke test"
SMOKE="$WORK/smoke"
mkdir -p "$SMOKE"
cat >"$SMOKE/t.c" <<'EOF'
int __attribute__((used)) mul(int a, int b) { return (int)(((long long)a * b) >> 31); }
EOF
"$PREFIX/bin/bfin-elf-gcc" -mcpu=bf592-none -O2 -ffreestanding -c "$SMOKE/t.c" -o "$SMOKE/t.o"
"$PREFIX/bin/bfin-elf-objdump" -d "$SMOKE/t.o" >/dev/null
rm -rf "$SMOKE"

if [ "$CLEAN" = 1 ]; then
    log "clean $BUILD and the unpacked sources"
    rm -rf "$BUILD" "$SRC/binutils-$BINUTILS_VERSION" "$SRC/gcc-$GCC_VERSION" "$SRC/gdb-$GDB_VERSION"
fi

echo
echo "bfin-elf toolchain ready in $PREFIX"
"$PREFIX/bin/bfin-elf-gcc" --version | head -1
"$PREFIX/bin/bfin-elf-ld" --version | head -1
"$PREFIX/bin/bfin-elf-run" --version 2>/dev/null | head -1 || true
