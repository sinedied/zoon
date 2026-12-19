# Toolchains

The Blackfin toolchain builds an engine for the OP-Z, [wasi-sdk](#webassembly) its WebAssembly module for the lab and the engines page's player.

`setup.sh` builds the GNU cross toolchain that turns an engine into an OP-Z binary, and the instruction-set simulator that `opz crashcheck` and `opz cycles` run it in. Everything else in the dev kit (the host simulator, `opz sim`, `golden`, `check` without the device step) works without it. `build`, `crashcheck` and `cycles` exit with code 3 and point here when it is missing.

```bash
dev/toolchain/setup.sh          # into ~/opt/bfin-elf
dev/toolchain/setup.sh --help   # --prefix DIR, --work DIR, --jobs N, --clean
```

It takes about 6 minutes on an Apple Silicon Mac, up to 20 on slower machines. The commands look for the toolchain in `--toolchain DIR`, then `$OPZ_BFIN_TOOLCHAIN`, then `~/opt/bfin-elf`.

It builds binutils, GCC (C only, with `libgcc`) and GDB's simulator (only `sim/`: `bfin-elf-run`) from the ftp.gnu.org release tarballs: their versions and the SHA-256 each tarball is checked against are the constants at the top of [setup.sh](setup.sh), and so are the configure options. On macOS it needs Homebrew's `gmp`, `mpfr`, `libmpc` and `isl` (installed if missing), `curl` and the Xcode command line tools. On Linux it uses the system's (Debian and Ubuntu: `apt-get install build-essential curl libgmp-dev libmpfr-dev libmpc-dev libisl-dev zlib1g-dev`): zoon-community's CI builds it so and caches it. A Linux build and a macOS build make the same `.engine` bytes, which is what lets that CI check a community engine's committed `dist/` against a fresh build. It is idempotent: an installed tool of the right version is kept, downloads are reused once their hash matches. Sources and builds go to `~/.cache/zoon/toolchain` (no spaces allowed in that path or the prefix: GNU's sub-configures break on them). It ends by printing the three versions: `bfin-elf-run --version` reads "GNU simulator (SIM) 18.1". With the fixes below, the simulator's own Blackfin testsuite (DejaGnu's `runtest`, then `make check-sim` without `-j` in `~/.cache/zoon/toolchain/build/sim`) gives 617 pass: its 204 failures are tests that don't compile, as they include libgloss's `blackfin.h`, which this C-only toolchain doesn't install.

Three patches to the GDB 18.1 simulator are applied by the script: the first two are needed on macOS/arm64, the third makes it faster everywhere.

1. `SIGNEXTEND` in `sim/bfin/bfin-sim.c` shifts a 32-bit value by `sizeof (long) * 8 - n`, which is undefined for 64-bit `long`: clang on arm64 then decodes every signed immediate wrong and programs never exit. It is rewritten to shift a 32-bit value by `32 - n`: `((bs32) ((bu32) (v) << (32 - (n))) >> (32 - (n)))`.
2. The `stamp-modules` rule uses `{s/…/\1/;p}`, which BSD sed rejects silently, leaving `sim/bfin/modules.c` empty: the simulator then has no modules (no traces, no devices, a crash in `--environment operating`). It becomes `p;}`, in `sim/Makefile.in` before configure (the script) or in `sim/Makefile` after it (by hand).
3. With tracing off, the decoders in `sim/bfin/bfin-sim.c` still build each instruction's trace text: `sprintf` in `decode_dsp32mac_0` and `decode_dsp32mult_0`, the immediates' `*_str` macros (`fmtconst_str`), the parallel bundles' `trace_prefix`. That is about a third of the host time of a soak or a bench. The script makes each one run only when `TRACE_ANY_P (cpu)`: the programs' output and `--trace-insn` are unchanged, the testsuite gives the same results, and `opz crashcheck` and `opz cycles` take about 35% less time. Its stamp (`sim-patched-v2-ok`) makes an install without it rebuild the simulator once.

## Code generation

- Flags (`BFIN_CFLAGS` in [packages/cli/src/engine/device.ts](../../packages/cli/src/engine/device.ts)): `-mcpu=bf592-none -O2 -ffreestanding -fno-builtin`, linked `-nostdlib` with `libgcc` only. `bf592-none` is the classic Blackfin ISA without silicon-anomaly workarounds: GCC has no BF70x entry, and the OP-Z's BF70x (Blackfin+) runs the classic ISA. An engine may add GCC's `-mspecld-anomaly` or `-mcsync-anomaly` back with plug.json's `"cflags"` (device builds only, nothing else allowed): loads kept out of a conditional branch's fall-through shadow (rule 10 of [engines.md](../docs/engines.md#rules), `buffer` from v14). `-mcsync-anomaly` pads only the CSYNC and SSYNC GCC emits itself, never one in inline asm: `buffer` v15 built without it is the same file.
- Prefer the `__builtin_bfin_*` fractional operations (the SDK's `opz_*` helpers wrap them): a plain `(int64_t)a * b >> 31` calls `___muldi3` (tens of cycles), and a 64-bit division pulls ~1.2 KB of `___divdi3` into the slot.
- Calling convention, GCC's matching TE's engines [proven, Q-01]: arguments 1–3 in R0–R2, the rest on the stack (`SP+0x0C`…), the result in R0, R4–R7, P3–P5 and FP callee-saved, C symbols prefixed with `_` (the OS finds functions by the export table's strings, so that does not matter).
- TE's engines use the Blackfin+ 32×32 multiply (`Rd = Ra * Rb (T)`), which GCC doesn't emit and the GNU simulator doesn't run. A simulator patched for it gave −7…35 % cycles on engines built to use it [num], never run on a device (Q-47): zoon's builds don't use it.
- In `bfin-elf-run` a program exits and writes through the libgloss system calls (`EXCPT 0`, `P0` = the call: 1 exit, 5 write), and `CYCLES` counts only while `SYSCFG.CCEN` is set: `dev/sim/device/crt0.S` does both. The simulator counts one cycle per instruction, plus fixed extra cycles for branches, jumps, multi-register pushes and pops, LINK and 32-bit multiplies ([dev/sim/README.md § The device bench](../sim/README.md#the-device-bench)).

## WebAssembly

`wasi-sdk.sh` installs [wasi-sdk](https://github.com/WebAssembly/wasi-sdk) (clang, wasm-ld, the WASI sysroot and compiler-rt in one release) from its GitHub release, checked against the SHA-256 at the top of the script, which pins the version for everyone: zoon's and zoon-community's CI run it and cache the result by its hash.

```bash
dev/toolchain/wasi-sdk.sh          # into ~/opt/wasi-sdk (macOS arm64 and x86_64, Linux x86_64 and arm64)
dev/toolchain/wasi-sdk.sh --help   # --prefix DIR
```

`dev/sim/Makefile` uses it from `$OPZ_WASI_SDK`, then `~/opt/wasi-sdk`, before Homebrew's LLVM ([sim/README.md § Building](../sim/README.md#building)). It is the reference for the committed `dist/<name>.wasm`: with debug sections stripped at link time, its macOS and Linux releases build the same module, byte for byte, which `opz community verify` checks a community engine's against. Raising the version is one edit of the script, then `opz wasm <engine> --dist` for every engine.

