# opzsim and the device bench

Two ways to run an engine before it meets an OP-Z:

- **opzsim** (`src/`): the engine built for the host and driven by a scenario through zoon's model of the OP-Z engine host, with the ABI checks. Fast, renders WAVs, gives the golden hashes. `opz sim`, `opz golden`, `opz check`.
- **the device bench** (`device/`): the engine's Blackfin build run bare-metal in the GNU Blackfin simulator (`bfin-elf-run`), for crash checks and cycle counts. `opz crashcheck`, `opz cycles`.

Neither contains teenage engineering code or data: the host behaviour is our model of the OS that [dev/docs/host.md](../docs/host.md) describes, around the ABI of [dev/docs/engines.md](../docs/engines.md), and the tables are generated from formulas.

## Building

```bash
make -C dev/sim                     # build/opzsim (Apple clang)
make -C dev/sim engine ENGINE_DIR=engines/NAME OUT=engines/NAME/build/sim/NAME.dylib
make -C dev/sim test                # host self-tests and the SDK templates against their goldens
make -C dev/sim wasm ENGINE_DIR=... OUT=FILE.wasm   # host + engine as WebAssembly (needs wasm-ld and wasi-libc)
```

An engine is built for the host freestanding, with `-nostdlib`: a libc call fails the link here as it would on the device. The dev CLI runs these targets for you. `opz sim` writes `build/sim/NAME.dylib` and the renders into the engine's own `build/` folder (`opz sim --chain`: through the OS's chain, as `<scenario>.chain.wav`).

`make wasm` links the host (minus opzsim's `main`) and one engine with `wasm/websim.c`, the API of the engine lab ([packages/lab](../../packages/lab/README.md)), whose comments document each `ws_*` export. `npm run opz -- wasm engines/NAME` builds it with the engine's generated headers (tweaks and tables, `-DOPZ_TWEAKS_LIVE`) into `build/wasm/NAME.wasm`. The OS chain is reached through `host.h`'s `host_*` setters, after `host_setup`. Without the tools it stops and says what is missing (nothing else is affected). Setup:

```bash
dev/toolchain/wasi-sdk.sh    # the pinned wasi-sdk, CI's, into ~/opt/wasi-sdk (macOS and Linux)
make -C dev/sim wasm-check   # silent when everything is found
make -C dev/sim wasm-cc      # the compiler the builds use
```

The Makefile takes the wasi-sdk in `$OPZ_WASI_SDK` or `~/opt/wasi-sdk` first ([toolchain/README.md § WebAssembly](../toolchain/README.md#webassembly)), else Homebrew's LLVM (`brew install llvm lld wasi-libc wasi-runtimes`), and `WASM_CC`, `WASM_LD` and `WASI_SYSROOT` override both. The committed `dist/<name>.wasm` must come from the pinned wasi-sdk: another LLVM builds the same engine into other bytes, and `opz community verify` warns. The link drops debug sections (`--strip-debug`): wasi-sdk's libraries carry the paths of the machine that built them, different in its macOS and Linux releases, so without them a module is the same on both. Each build works in its own temporary folder next to its output and moves the module into place once linked, so builds can run at the same time (the lab builds an effect alone and with a source synth) and a failed one keeps the last good module. The module puts the C stack first in memory (`--stack-first`): a stack overflow traps, as a crash, instead of overwriting the engine's globals.

**An effect with a source synth.** To hear an effect under test fed by a synth, both engines link into one wasm: `npm run opz -- wasm engines/FX --source engines/SYNTH` (`make wasm SOURCE_DIR=… SOURCE_GEN_DIR=…`) writes `build/wasm/FX+SYNTH.wasm`. The source's entry points are renamed at compile time (`-DinitModule=opzsrc_initModule`, …: its other globals must be `static`, as in every engine), it uses its tweak defaults, and the host loads it as the engine of the instrument tracks (`ws_source`), bit-identical to `opzsim --source`. Without a source, an effect plays its scenario `input` or `ws_loop_input`.

**zoon effects on FX1/FX2.** `npm run opz -- wasm engines/NAME --fx1 engines/FX --fx2 engines/FX` (`make wasm FX1_DIR=… FX2_DIR=…`, entry points renamed `opzfx1_*`, `opzfx2_*`, with `--source` too) writes `NAME+fx1-FX+fx2-FX.wasm`: `ws_fx_engine` runs them in the chain in place of TE's models, with the same ABI checks as the engine under test (their gain is 1, their timing and contract stats are not counted). Only effects the OP-Z offers on that track (trackmask `0x100` FX1, `0x200` FX2, or neither FX bit), never the engine built, and the same effect may be linked for both. Native opzsim has no such option.

## Running opzsim

```bash
dev/sim/build/opzsim -e engines/NAME/build/sim/NAME.dylib -o out.wav -j report.json --track kick scenario.scn
```

`opzsim --help` lists the options. `opz sim` passes the manifest's trackmask and flags, and `--werror`. Exit codes: 0 ok, 1 usage or scenario error, 2 engine refused (missing export, `render` and `renderFX` both or neither, `initModule` returned 0), 3 an `expect` line failed, 4 an ABI rule was broken or the engine crashed (and any warning with `--werror`).

## The host model

Our own model of the OS around an engine: [dev/docs/host.md](../docs/host.md) describes the OS (nothing here is TE code), and the model follows it: parameter words and smoothing, the envelope's stage machine and tables, voices and note styles, pitch, the LFO, the arpeggiator with the project's swing, the tape ducker and, with `chain on`, the chain after the engines. Engine-only renders (the default) are the engine's tracks summed and stay the golden basis. Where the model differs from the OS, and its defaults:

| | opzsim |
|---|---|
| Timing | 44.1 kHz, 64-frame blocks. Events take effect at the first block boundary at or after their time, and parameter values at step 0 load unsmoothed |
| Voices | one voice layer: `key` lines are live keys only for the legato return, on the sequencer's voices |
| Pitch | the first block of a note slopes from its target, as the OS's. Drum tracks: 1024 moved by the bend |
| LFO | tilt (gyro) reads a flat unit |
| `init` | instruments: on a voice's first note, `arg2` = the pack id (0 without a `sample` line), `mem` = an 8 KB buffer per voice filled with `0x5a`. Effects: once, with `mem` = the `memRequest` buffer capped by the track's pool and filled with `0x5a` (not cleared, as on the device). An effect requests what FX1 allows and clamps by `track` in `init`: a request above the track's pool is an info line (`-v`), above 2 MB a warning. Only the pool is allocated, so a missing clamp overruns it |
| Effects | separate `out` buffers on fx1, fx2 and tape. On **master** `out` is NULL, `gain` 1.0 and the result is read back from `in`. Notes on the FX track call `onNoteOn`/`onNoteOff`, and a note released while another is held re-sends that one as `onNoteOn(note, 0, state, NULL)`. With the chain on, notes on FX1/FX2 reach their model as TE's plug: delay and fdnreverb set key 3 and take notes 53–76 as the FX timing |
| Arpeggiator | random draws from its own generator. The track's note length is `note_length` (default 64 = 10 ticks) |
| Sequencer | `sequencerGetValue`: 2 FX timing (default 5 = 3/16), 3 its flag, 4 tempo (whole BPM), 5 playing, 6 global step (wraps at 16), 7 tick (24 per step, one ahead of the position played), 8 → 0, others −1. `seq` overrides any id. `sequencerSetValue` stores 1–3 (1, the tape ducker, is reset only when a render starts, as the OS only at boot) |
| Tables | `g_sine`, `g_sineTable`, `k_lp_table`, `rFilterCoeffs` (its edge columns 30 and 34 TE's constants), `releaseTable` in the device formats, from formulas, libm-free |
| Genomes | before `initModule`, the 32 bytes of `--genome`, a scenario's `genome` line or the lab's `ws_genome` go into a genome engine's block (`opz_genome`, found by `dlsym` or linked); an error on an engine without one |
| Samples | `getSample` serves one slice for the pack of a `sample` line, for every note, else NULL: `sample builtin`'s one-second decaying 440 Hz sine, or the frames of `sample file` (or the lab's, `ws_sample_data`). Its `rate` is unity, its `knobs` 8192, its loop points 0 |
| Tape | an effect under test on `tape` gets the instrument tracks marked for tape (`tape`, default all) at full level. Engine-only renders are the effect's output |

**Not modelled:** the second voice layer, `tapetwo` itself, the external input and the module, track gain bytes and mutes (FX returns at gain 1), the volume knob (the output is the OP-Z's before it), the overload killer, the IIR helpers (a warning), plug switches on a track (the OS's track filter follows the last one, [host.md](../docs/host.md#the-instrument-track-after-the-engine), and `flags` holds for the whole run), the delay's muted start, the OS's shared FX `out` (an unwritten `out` is an error instead), and the arpeggiator's step components, parameter locks and transport start and stop ending its notes.

**The chain** (`chain on`, `opzsim --chain`, `host_chain(1)`) runs [host.md § The instrument track after the engine](../docs/host.md#the-instrument-track-after-the-engine) per instrument track (the track filter skipped with plug flag `0x04`, `flags`/`--flags`, the sends squared for FX1's delay or a plug with flag `0x20`), the drum and synth buses, then FX1 and FX2, each zoon's model of a TE plug ([host.md § FX tracks](../docs/host.md#fx-tracks)) and its filter and DC blocker, then the master plug, zoon's model of TE's **chorus** (39, skipped when an effect under test is on master), and the master stage ([§ Master](../docs/host.md#master)). FX1 runs **delay** (34) and FX2 **fdnreverb** (43) by default. `fx1`/`fx2` (`--fx1`/`--fx2`, `host_set_fx_model`) pick another from the OP-Z's slot lists: **reverb** (35), **dist** (99), **crush** (109), **chorus2** (13) and fdnreverb on either track, each slot with its own state (a model is offered on a track only if TE's memory request fits its pool: delay is FX1's only). FX1, FX2 and master tracks without a `preset` line get a project's bytes (FX1 delay 160/200, FX2 fdnreverb 114/52 with filter 112 as TE sets them, reverb 179/127, chorus2 20/255, dry level 255, level 255) or TE's preset (dist 0/127, crush 90/136, both dry level 0: inserts), with the LFO off (`ws_fx_model_bytes` gives them), master P1 0 (the chorus bypassed) and master compressor bytes 182/232. Mixer defaults: drum and synth 128, punch 48, master 128 (`mixer`). An effect under test replaces the model on its track (or runs on tape, or in place on master), and the scenario's input plays as the lead track, routed by the lead's sends.

### ABI checks

| Check | Result |
|---|---|
| A write past the 280-byte voice state or the 200-byte FX state (256-byte guard) | error |
| `render` overwrites `out` instead of adding into it | error |
| `render` gives a different output from the same state and envelope (per-voice data in globals) | error |
| `renderFX` leaves part of `out` unwritten, or writes into `in` (fx1, fx2, tape) | error |
| A write into `params` | error |
| A crash in any entry point (NULL, e.g. `out` on master or `params` in an effect's `onNoteOn`) | error, exit 4 |
| One voice louder than −6 dBFS (a full-scale oscillator through TE's gains, −8 dBFS, + 2 dB) | warning |
| **Contract** (probe renders on a few voices: one word moved across its range, the pitch doubled, two velocities): a P1, P2, level, pan, velocity or pitch that changes nothing, a render of a sounding voice without `updateParametersADSR`/`AHD`, a read of params 6, 7 or 12–17, or the filter knobs read without plug flag `0x04` (or unused with it). `allow NAME…` in a scenario skips one on purpose | warning |
| Voices still sounding at the end of the render | warning |
| An effect's `init` writing more of its buffer than an FX2 pool (`OPZ_FX2_POOL_BYTES`, 256 KB: TE's fdnreverb clears 239 KB there) or taking over 1 ms (interrupts are masked there) | warning |
| A buffer request from an instrument, or above the largest pool (FX1/tape 2 MB) | warning |
| A scenario track outside the plug's trackmask | warning |

The add and globals checks render each voice three times from the same state (into buffers pre-filled with +2⁻⁷ and −2⁻⁷, then into the track buffer) and compare the contributions. They also measure the loudest single voice.

## Scenario format (`.scn`)

One directive per line. `#` starts a comment (so write sharps as flats: `Eb4`, not `D#4`, or use MIDI numbers). Steps are sixteenth notes at the scenario's tempo and may be fractional. Defaults: tempo 120, 16 steps, 1 s tail, the engine's default track, every parameter byte 0 except sustain 255, filter 128, pan 128, level 200 and TE's "no LFO" (depth 128, speed 100, target 255, shape 0), gain 1. The arp track's bytes 13–16 are TE's arp sounds' instead: 127, 0, 0, 0 (the arpeggiator on at 1/16, manual, style 1, range 0). `param lfo_depth 0` turns it off.

| Directive | |
|---|---|
| `tempo BPM` | 20–400, also what the tempo key returns |
| `genome HEX` | a genome engine's 32 bytes (64 hex digits), written into its genome block before `initModule` ([engines.md § Genome engines](../docs/engines.md#genome-engines)). opzsim's `--genome HEX` (`opz sim --genome`, `--genomes N`) wins over it. Without either, the engine plays its reference genome |
| `steps N`, `tail SECONDS` | the render's length: N steps plus the tail |
| `track NAME` | the track of the lines that follow: `kick snare perc sample bass lead arp chord fx1 fx2 tape master` (or 1–12) |
| `preset b0 … b17` | the 18 parameter bytes, from the start, unsmoothed |
| `param NAME VALUE [STEP]` | one byte: without a step (or 0) from the start, else at that step (smoothed). Names: `p1 p2 attack decay sustain release fx1 fx2 filter resonance pan level portamento lfo_depth lfo_speed lfo_target lfo_shape note_style`, or 0–17 |
| `sweep NAME FROM TO START END` | a linear byte ramp between two steps |
| `note STEP NOTE LENGTH [VELOCITY]` | `NOTE` is 0–127 or a name (`C4` = 60, `Bb3`, `C-1` = 0), velocity 1–127, default 100. On the arp track with the arpeggiator on, a held note for it |
| `key STEP NOTE LENGTH [VELOCITY]` | as `note`, but a live key (the OS's voice layer 1) instead of a sequencer step: on a legato track its note-off goes back to the last live key still held (one voice pool serves both) |
| `note_length BYTE` | the track's note length setting: the arpeggiator's gate (3, 6, 10, 24, 48, 96, 192, 384 ticks by `BYTE >> 5`, default 64) |
| `bend STEP CENTS` | the track's pitch bend, −200…200 |
| `gain VALUE` | an effect's `gain`, 0–1 |
| `input KIND …` | an effect's input: `silence`, `sine F AMP`, `saw F AMP`, `noise AMP`, `sweep F0 F1 AMP`, `impulse EVERY_STEPS AMP` |
| `sample builtin` \| `sample file PATH [FROM TO]` | the instrument tracks get a sample pack (its id as `init`'s `arg2`, served by `getSample`): a built-in sine, or a WAV or AIFF file (8 to 32-bit or float, any rate, AIFF-C `sowt` too) as the OP-Z holds a synth sample: its channels averaged to mono, resampled to 44.1 kHz, its first 6 s. `PATH` is relative to the scenario's folder and has no spaces. `FROM TO` (seconds) keep a part of it |
| `seq ID VALUE` | `sequencerGetValue` returns VALUE for id 0–15 |
| `chain on\|off` | the OS's chain after the engine (filter, mixer, sends, FX1 delay, FX2 fdn reverb, master), default off |
| `fx1 MODEL`, `fx2 MODEL` | FX1/FX2's effect in the chain (the OP-Z's slot lists: FX1 `delay` (default), `reverb`, `dist`, `crush`, `fdnreverb` (or `fdn`), `chorus2`, and FX2 the same without `delay`, default `fdnreverb`), else `--fx1`/`--fx2`. The track starts from the model's bytes unless a `preset` line gives them, and `param` lines apply on top |
| `source DIR` | for an effect: a synth engine folder (from the repository root) playing the instrument tracks (`track lead`, notes …) into it: `opz sim` builds it and passes `--source` |
| `flags N` | the plug's flags byte (`0x04` skips the track filter, `0x20` squares FX sends), else `--flags` |
| `tape TRACK…\|all\|none` | the instrument tracks marked for tape (default all): what feeds an effect under test on `track tape`, and what its ducker ducks (chain only) |
| `mixer drum\|synth\|punch\|master BYTE` | the project's mixer levels (chain only) |
| `transport STEP play\|stop` | the sequencer clock (keys 5–7) |
| `swing BYTE` | the project's swing, 127 none (123–131 none): the arpeggiator's notes in odd sixteenths move 1–10 ticks, late above 127, early below (scenario notes keep their steps) |
| `expect sound FROM TO` | RMS above −60 dBFS between two steps |
| `expect silence FROM TO` | peak below −90 dBFS between two steps |
| `expect idle STEP` | every voice freed by that step |
| `expect busy STEP` | a voice still sounding at that step |
| `expect note STEP NOTE` | the track played NOTE at that step (within a block): a scenario note or the arpeggiator's |
| `expect notes FROM TO COUNT` | the track played COUNT notes between two steps |
| `expect ducker FROM TO MIN MAX` | every block between two steps left the tape ducker between MIN and MAX (fractions, −1…1: it acts on the next block) |
| `allow NAME…` | skip contract checks the engine breaks on purpose: `p1 p2 level pan pitch velocity filter host env` |
| `expect unchanged` | the effect's output identical to its input |
| `expect peak_below DBFS [FROM TO]` | the whole render, or between two steps |
| `expect voice_peak_below DBFS` | the loudest single voice (instruments) |

## Golden renders

Each scenario `tests/NAME.scn` has `tests/golden/NAME.sha256`: the SHA-256 of its WAV (`<hash>  NAME.wav`). `opz golden <engine>` writes them for the scenarios that pass, `opz check` fails on any difference. A changed hash means the engine sounds different: listen to `build/sim/renders/NAME.wav` before accepting it. The SDK templates carry their goldens, so an engine fresh from `opz new` passes `opz check` until its code changes.

## Self-tests

`make test` runs `tests/run.sh`: each fixture engine in `tests/fixtures/` breaks one rule of the ABI or the engine contract and must get the exit code run.sh lists, the clean fixtures and the host model's own scenarios must pass, the model tests (`tests/fxmodels.c`, `fxcolor.c`, `arpmodel.c`, `lfomodel.c`) check zoon's models against TE's measured values, and every SDK template scenario must pass and match its golden. Each fixture's, scenario's and model test's first comment says what it checks.

## The device bench

`opz crashcheck` and `opz cycles` build the engine for its slot (as `opz build`, but into `build/bench/engine/`: never `build/<name>.engine`, which the dev app installs, so a measured variant (`--define`, `--slot`, the C references) can't reach an OP-Z), then generate `bench.h` (the cases, the engine's layout, the tables) and `image.c` (the slot image, byte for byte) into `build/bench/`, link them with `device/driver.c`, `checks.S` and `crt0.S` (`driver.ld.in`: the driver below the slot windows at `0x80000000`, the image at its slot base) and run `bfin-elf-run` with the NULL page unmapped. Like the OS, the driver finds the entry points through the export table, zero-fills `.bss`, calls `initModule`, then per case `init`, `onNoteOn`, and `render` or `renderFX` for each block, reading the `CYCLES` counter around each call.

Every call goes through `bench_call` (`checks.S`) on a painted 8 KB stack of its own, with L0–L3, LC0/LC1 = 0 and known values in R4–R7, P3–P5 and FP, as the OS's interrupt entry leaves them. After each call the driver checks those registers and SP, the guards after each state area, the envelope records, the output buffer, the FX buffer and the guards on both sides of the input (on master the main mix, written in place, with the OS's data around it), that `params` and the FX input are unchanged, and on an effect offered on the tape that its state word at `0x18` is 0 (TE's tape reads it after a plug switch: [KB-8](../docs/known-bugs.md#kb-8-tes-tape-starts-on-the-last-tape-plugs-state)). After each case it checks the engine's code and constants and the rest of its slot window. The simulator stops on misaligned accesses, the NULL page, unmapped memory and illegal instructions, and `opz` names the case and function.

The host side is the same envelope model as opzsim's, in integers, and the tempo key returns 120. Instruments get a sample pack as `init`'s `arg2`: `getSample` serves one 0.74 s slice (a 220 Hz triangle with noise, loop points over its middle half) for every note but every eighth call, NULL then, as for a pack the OS hasn't loaded. Cycle counts are one per instruction or parallel bundle, plus fixed extra cycles for a few (GDB's `sim/bfin`: a jump 5, a conditional branch taken 5 if predicted and 9 if not, 9 when predicted but not taken, a multi-register push 14 and pop 11, LINK 3, UNLINK 2, a 32-bit `*=` 3). It models no pipeline stalls or memory timing: read them as a floor, and keep a margin. In hot code, prefer branch-free selects (`IF CC Rx = Ry`) and single-register pushes. The budgets: [cpu.md § The audio path](../docs/cpu.md#the-audio-path).

**Cases.** `packages/cli/src/engine/cases.ts` holds them, and `opz cycles --help` and `opz crashcheck --help` sum them up (an effect's pool zeroed under it without `init` is the OS's third STOP press: [host.md § The FX pools](../docs/host.md#the-fx-pools)). An effect offered only on tape plays its cases on track 10, one offered only on master on track 11, as the OS calls it there: `out` NULL (a write through it hits the unmapped NULL page), the result read back from `in` (hashed instead of `out`, and not checked as read-only), and its pool guarded at master's 16 KB.

**The soak.** `opz crashcheck --soak` (usage in its `--help`) replaces the cases with random ones, for a freeze no case reproduces (a hang: the audio interrupt never returns, the OP-Z buzzes, no log). The driver's `run_soak` draws the events from each case's seed (its comment in `device/driver.c` lists them), `soakCases` in `cases.ts` the case's tracks and starting preset. Each case runs in its own simulator (`build/bench/soak-jN/`), and a "P" line every 256 blocks shows it is alive. One note-on in eight is also rendered on 4 of its half-written states, picked by a generator of their own (`trnd`) so the events stay the seed's. `--deep` (`SOAK_DEEP` in the driver) renders every one of them, each prefix, suffix, all but one and only one of the words `onNoteOn` changed, and hashes the output as `opz cycles` does: the same events, to confirm a freeze. A ph3-sized synth soaks about 800 blocks a second per job, 600 with `--deep` [num].

**The trace audit.** `opz crashcheck --trace` (usage in its `--help`) checks the two OP-Z hangs no simulator reproduces ([engines.md](../docs/engines.md#rules) rules 10 and 12). The crash cases, cut to a few blocks (no half-written note-ons), split over `--jobs` simulators (`build/bench/trace-jN/`), each run with `--trace-insn --trace-register` and its trace streamed into an audit (`packages/cli/src/engine/trace-audit.ts`) in a worker thread of its own (`trace-worker.ts`). The audit keeps the P and I registers as the trace writes them. It walks each executed branch's other side, and each return or indirect jump's previous target when it goes elsewhere, for 8 instructions, and reports a load through a register holding an address in the SPI2, SMC or MMR windows (an error) or outside L1, L2 and DDR (a warning). It reads each store inside a hardware loop at the address it writes: one into `0x81000000`–`0x81FFFFFF` (the FX pool and the slot windows, external memory on the OP-Z) must be followed by a CSYNC or SSYNC before the engine returns to the OS (a call to the OS's callbacks before it doesn't count). `helix` takes about two minutes on 16 cores [num].

**Pool traffic.** The simulator times no memory, and an effect's `memRequest` pool is in the OP-Z's external memory. For effects, `opz cycles` also builds the engine natively with `-fsanitize=thread` and no sanitizer runtime (`make -C dev/sim pool`, with the `--define`s too): every load and store calls `pool/pool.c`'s counters, which count the accesses and distinct 32-byte lines falling in the pool per block, at the costliest FX key with the knobs moving, and the distinct lines each block writes over every block from the first after `init` and the 8 after it zeroes the pool as the OS can (and those `init` writes). `opz cycles` fails past 16 KB written in a block, a bulk clear or copy in the audio callback, which costs far more on the OP-Z than here. The C build counts, not vectorised (the sanitizer doesn't see NEON's interleaving stores): an asm kernel touches the same lines in fewer, wider accesses. (`bfin-elf-run --trace-core` can't count them: it misses the loads and stores of parallel bundles.)

**Diagnostic builds.** `opz build`, `opz cycles` and `opz crashcheck` take `--define` for a variant of the engine: [dev/sdk/README.md](../sdk/README.md#diagnostic-builds).

**Inline asm.** opzsim and the goldens run an engine's C code natively, so they never run a `#if defined(__bfin__)` asm path: only its C fallback. The device bench hashes every rendered block's output per case (FNV-1a, outside the timed calls, `outHash` in `opz cycles --json`). Build the engine with the asm turned off (a macro the asm's `#if` tests, set with `--define`, or a copy with each `#if defined(__bfin__)` around asm made `#if 0`) and compare: the same hashes on every case mean the asm renders the fallback's bits on the device build. A copy that outgrows its slot (the fallbacks are larger) links into a bigger one with `--slot N` (the hashes don't depend on the address). `opz cycles` plays effects at every FX key. For an instrument whose keys or types pick different loops, force each one in a copy and compare them all.

**Hearing the device build.** `opz cycles … --dump DIR` (with `--binary` too) writes each case's output as a WAV: the bits the device build renders, to compare against opzsim's renders or another engine's at the same bytes. The driver prints each block outside the timed calls (`BENCH_DUMP`), so the cycle counts don't move, and the run takes longer.

**Engines without source.** `opz cycles --binary FILE.engine [--kind …] [--track fx1|fx2|tape|master]` runs an `.engine` file as it is: its image comes from the file's LDR blocks, into a temporary directory removed after the run (so a TE engine from a local backup never lands in the repository). The simulator runs the classic Blackfin ISA only: TE's engines are built for the BF70x and use Blackfin+ instructions (32-bit immediates and absolute addresses in 64-bit opcodes, loop setups with an immediate count), so they stop on an illegal instruction. For them, `opz estimate FILE.engine` disassembles the file with Ghidra (headless, the Blackfin+ extension) and counts `render`'s or `renderFX`'s hardware loops in issue slots (one per instruction or parallel bundle), results in [dev/docs/cpu.md](../docs/cpu.md). A build of the simulator with the few Blackfin+ instructions TE's synths use (64-bit immediate and absolute loads and stores, the immediate loop setup, 32 × 32 multiplies, an add with carry, not in the repository) ran `analoga`, `saw013a`, `cluster`, `digital`, `chord` and `volt` for [host.md § TE's synths' levels](../docs/host.md#tes-synths-levels-measured) (their cycle counts mean nothing there). It also showed a stock-simulator flaw: in a parallel bundle the GNU simulator writes the 32-bit ALU result (slot 0) before the other two slots read their registers, where the device reads the old value (`R0 = R2 - R3 (S) || [P5++] = R0` stores the new `R0`). `ph3`'s output hashes are the same with the write deferred. Other engines are unchecked, so a bench result the device contradicts could come from it.
