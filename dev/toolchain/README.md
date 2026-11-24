# Blackfin toolchain

`setup.sh` builds the GNU cross toolchain that turns an engine into an OP-Z binary, and the instruction-set simulator
that `opz crashcheck` and `opz cycles` run it in. Everything else in the dev kit (the host simulator, `opz sim`,
`golden`, `check` without the device step) works without it; `build`, `crashcheck` and `cycles` exit with code 3 and
point here when it is missing.

```bash
dev/toolchain/setup.sh          # about 10 minutes on an M-series Mac; ~/opt/bfin-elf
dev/toolchain/setup.sh --help   # --prefix DIR, --work DIR, --jobs N, --clean
```

The commands look for it in `--toolchain DIR`, then `$OPZ_BFIN_TOOLCHAIN`, then `~/opt/bfin-elf`.

| Package | Version | SHA-256 of the release tarball (ftp.gnu.org, checked by the script) |
|---|---|---|
| binutils | 2.47 | `154ab23b60070e8f27013c22977f1129425d67d1e8acd6e13010e617811e4cff` |
| GCC | 15.3.0, C only, with `libgcc` | `fa59c1beef8995f27c4d71c1df227587189315d3e6faff1bb4306e61b0c530eb` |
| GDB (only `sim/`: `bfin-elf-run`) | 18.1 | `cd9fc3fe2b47743840e42c1592d3d87f8302eb18639c0b8b4ba0898002e2348f` |

It needs Homebrew's `gmp`, `mpfr`, `libmpc` and `isl` (installed if missing), `curl` and the Xcode command line tools.
It is idempotent: an installed tool of the right version is kept, downloads are reused once their hash matches. Sources
and builds go to `~/.cache/zoon/toolchain` (no spaces allowed in that path or the prefix: GNU's sub-configures break
on them).

Two fixes to the GDB 18.1 simulator, applied by the script, are needed on macOS/arm64:

1. `SIGNEXTEND` in `sim/bfin/bfin-sim.c` shifts a 32-bit value by `sizeof (long) * 8 - n`, which is undefined for
   64-bit `long`; clang on arm64 then decodes every signed immediate wrong and programs never exit. It is rewritten
   to shift a 32-bit value by `32 - n`.
2. The `stamp-modules` rule in `sim/Makefile.in` uses `{s/…/\1/;p}`, which BSD sed rejects silently, leaving the
   simulator without its modules (no traces, no devices, crashes in `--environment operating`). It becomes `p;}`.

Target notes: engines build with `-mcpu=bf592-none` (the classic Blackfin ISA, without silicon-anomaly workarounds;
the OP-Z's BF70x runs it), freestanding, linked with `libgcc` only. The C ABI passes arguments 1–3 in R0–R2 and the
rest on the stack, keeps R4–R7, P3–P5 and FP callee-saved, and prefixes C symbols with `_` (the OS finds functions by
the export table's strings, so that does not matter). In `bfin-elf-run` a program exits and writes through the
libgloss system calls (`EXCPT 0`), and `CYCLES` counts only while `SYSCFG.CCEN` is set: `dev/sim/device/crt0.S` does
both. The simulator counts one cycle per instruction, plus fixed extra cycles for branches, jumps, multi-register
pushes and pops, LINK and 32-bit multiplies (dev/sim/README.md § The device bench).
