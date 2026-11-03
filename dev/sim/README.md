# opzsim and the device bench

Two ways to run an engine before it meets an OP-Z:

- **opzsim** (`src/`): the engine built for the host and driven by a scenario through op-zoo's model of the OP-Z
  engine host, with the ABI checks. Fast, renders WAVs, gives the golden hashes. `opz sim`, `opz golden`, `opz check`.
- **the device bench** (`device/`): the engine's Blackfin build run bare-metal in the GNU Blackfin simulator
  (`bfin-elf-run`), for crash checks and cycle counts. `opz crashcheck`, `opz cycles`.

Neither contains teenage engineering code or data: the host behaviour is our model of the interface described in
[dev/sdk/README.md](../sdk/README.md), the tables are generated from formulas.

## Building

```bash
make -C dev/sim                     # build/opzsim (Apple clang)
make -C dev/sim engine ENGINE_DIR=engines/NAME OUT=engines/NAME/build/sim/NAME.dylib
make -C dev/sim test                # host self-tests and the SDK templates against their goldens
make -C dev/sim wasm ENGINE_DIR=... OUT=FILE.wasm   # host + engine as WebAssembly (needs wasm-ld and wasi-libc)
```

An engine is built for the host freestanding, with `-nostdlib`: a libc call fails the link here as it would on the
device. The dev CLI runs these targets for you; `opz sim` writes `build/sim/NAME.dylib` and the renders into the
engine's own `build/` folder.

`make wasm` links the host (minus opzsim's `main`) and one engine with `wasm/websim.c`, a small API for an in-browser
preview (`ws_setup`, `ws_note`, `ws_param`, `ws_block`). It needs clang with the wasm32 target, `wasm-ld`
(`brew install lld`) and a WASI sysroot (`brew install wasi-libc`, or wasi-sdk; override `WASM_CC`, `WASM_LD`,
`WASI_SYSROOT`); without them it stops and says what is missing (nothing else is affected).

## Running opzsim

```bash
dev/sim/build/opzsim -e engines/NAME/build/sim/NAME.dylib -o out.wav -j report.json --track kick scenario.scn
```

| Option | |
|---|---|
| `-e PATH` | the engine dylib (instrument or effect, from its exports) |
| `-o PATH` | the render as a 32-bit stereo WAV, 44.1 kHz (what golden hashes are computed on) |
| `-j PATH` | a JSON report: levels, expectations, errors, warnings |
| `-t NAME` | the track for scenarios that name none (default `lead`, effects `fx1`) |
| `--trackmask M` | the plug's trackmask: a warning for tracks outside it |
| `--no-check-add` | skip the probe renders |
| `--werror` | warnings fail the run (`opz` always passes it) |
| `-v` | log every event and callback |

Exit codes: 0 ok, 1 usage or scenario error, 2 engine refused (missing export, `render` and `renderFX` both or neither,
`initModule` returned 0), 3 an `expect` line failed, 4 an ABI rule was broken or the engine crashed (and any warning
with `--werror`).

## The host model

| | opzsim |
|---|---|
| Timing | 44.1 kHz, 64-frame blocks; events take effect at the first block boundary at or after their time |
| Parameters | byte `b` → `b·0x808080 + (b >> 1)`; per block, params 0–11 move 1/64 of the way to their target (`w ← 63·(w>>6) + (t>>6) + (t>>25)`), 12–17 jump; a note-on sets all 18 to their target. Values at step 0 load unsmoothed |
| Voices | 2, 2, 2, 2, 2, 3, 2, 4 on kick … chord; a free voice, else the oldest released, else the oldest. A busy voice fades (stage 5) and the new note starts when it is idle. Note style (byte 17) 86–170 mono (always the first voice), 171–255 legato (a note while the first voice is held only moves its pitch: no `onNoteOn`) |
| Pitch | synth tracks: the note's Q32 increment with the bend (±200 cents), `pitchSlope = (end − start) >> 6`; drum tracks: 1024 moved by the bend |
| `init` | instruments: on a voice's first note, `arg2` = `mem` = the pack id (0 without `sample builtin`); effects: once, with `mem` = the `memRequest` buffer capped by the track's pool and filled with `0x5a` (not cleared, as on the device) |
| Instruments | every voice of a track adds into one interleaved stereo buffer; the voice is freed when its envelope stage is 0 after `render` |
| Effects | `renderFX(params, bend, state, in, out, gain)` with separate buffers on fx1, fx2 and tape; on **master** `out` is NULL and the result is read back from `in`. Notes on the FX track call `onNoteOn`/`onNoteOff`; a note released while another is held re-sends that one as `onNoteOn(note, 0, state, NULL)` |
| Envelopes | `updateParametersADSR`: attack (until 0.99), decay to sustain, sustain, release, fade, freed below ≈ −66 dB; rate curves are fits to the device's. `updateParametersAHD`: attack, hold, decay on positions, freed past the decay's end |
| Sequencer | `sequencerGetValue`: 2 FX timing, 3 its flag, 4 tempo (whole BPM), 5 playing, 6 global step (wraps at 16), 7 tick (24 per step, one ahead of the position played), 8 → 0, others −1; `seq` overrides any id. `sequencerSetValue` stores 1–3 |
| Tables | `g_sine`, `g_sineTable`, `k_lp_table`, `rFilterCoeffs`, `releaseTable` in the device formats, from formulas, libm-free |
| Samples | `getSample` serves a one-second decaying sine for the pack of `sample builtin`, else NULL |
| Not modelled | the OS's track filter, LFO, portamento, pan and level, sends, the IIR helpers |

Everything that reaches the audio is integer or libm-free double maths built with `-ffp-contract=off`: renders are the
same on every machine, so golden hashes are exact.

### ABI checks

| Check | Result |
|---|---|
| A write past the 280-byte voice state or the 200-byte FX state (256-byte guard) | error |
| `render` overwrites `out` instead of adding into it | error |
| `render` gives a different output from the same state and envelope (per-voice data in globals) | error |
| `renderFX` leaves part of `out` unwritten, or writes into `in` (fx1, fx2, tape) | error |
| A write into `params` | error |
| A crash in any entry point (NULL, e.g. `out` on master or `params` in an effect's `onNoteOn`) | error, exit 4 |
| One voice louder than `OPZ_VOICE_PEAK` + 1 dB | warning |
| Voices still sounding at the end of the render | warning |
| An effect's `init` writing more than 4 KB of its buffer or taking over 1 ms (interrupts are masked there) | warning |
| A buffer request from an instrument, or above the track's pool | warning |
| A scenario track outside the plug's trackmask | warning |

The add and globals checks render each voice three times from the same state (into buffers pre-filled with +2⁻⁷ and
−2⁻⁷, then into the track buffer) and compare the contributions; they also measure the loudest single voice.

## Scenario format (`.scn`)

One directive per line; `#` starts a comment (so write sharps as flats: `Eb4`, not `D#4`, or use MIDI numbers). Steps
are sixteenth notes at the scenario's tempo and may be fractional. Defaults: tempo 120, 16 steps, 1 s tail, the
engine's default track, every parameter byte 0 except sustain 255, filter 128, pan 128, level 200, gain 1.

| Directive | |
|---|---|
| `tempo BPM` | 20–400; also what the tempo key returns |
| `steps N`, `tail SECONDS` | the render's length: N steps plus the tail |
| `track NAME` | the track of the lines that follow: `kick snare perc sample bass lead arp chord fx1 fx2 tape master` (or 1–12) |
| `preset b0 … b17` | the 18 parameter bytes, from the start, unsmoothed |
| `param NAME VALUE [STEP]` | one byte; without a step (or 0) from the start, else at that step (smoothed). Names: `p1 p2 attack decay sustain release fx1 fx2 filter resonance pan level portamento lfo_depth lfo_speed lfo_target lfo_shape note_style`, or 0–17 |
| `sweep NAME FROM TO START END` | a linear byte ramp between two steps |
| `note STEP NOTE LENGTH [VELOCITY]` | `NOTE` is 0–127 or a name (`C4` = 60, `Bb3`, `C-1` = 0); velocity 1–127, default 100 |
| `bend STEP CENTS` | the track's pitch bend, −200…200 |
| `gain VALUE` | an effect's `gain`, 0–1 |
| `input KIND …` | an effect's input: `silence`, `sine F AMP`, `saw F AMP`, `noise AMP`, `sweep F0 F1 AMP`, `impulse EVERY_STEPS AMP` |
| `sample builtin` | the instrument tracks get a sample pack (its id as `init`'s `arg2`, served by `getSample`) |
| `seq ID VALUE` | `sequencerGetValue` returns VALUE for id 0–15 |
| `transport STEP play\|stop` | the sequencer clock (keys 5–7) |
| `expect sound FROM TO` | RMS above −60 dBFS between two steps |
| `expect silence FROM TO` | peak below −90 dBFS between two steps |
| `expect idle STEP` | every voice freed by that step |
| `expect unchanged` | the effect's output identical to its input |
| `expect peak_below DBFS` | the whole render |
| `expect voice_peak_below DBFS` | the loudest single voice (instruments) |

## Golden renders

Each scenario `tests/NAME.scn` has `tests/golden/NAME.sha256`: the SHA-256 of its WAV (`<hash>  NAME.wav`).
`opz golden <engine>` writes them for the scenarios that pass, `opz check` fails on any difference. A changed hash means
the engine sounds different: listen to `build/sim/renders/NAME.wav` before accepting it. The SDK templates carry their
goldens, so an engine fresh from `opz new` passes `opz check` until its code changes.

## Self-tests

`make test` runs `tests/run.sh`: each fixture engine in `tests/fixtures/` breaks one rule (missing export, state
overflow, overwriting `out`, per-voice globals, an envelope that never ends, a too-loud voice, an effect leaving `out`
half written, writing through `out` on master, reading `params` in `onNoteOn`) and must get its exit code; a clean
instrument and a pass-through effect (fx1 and master) must pass; then every template scenario must pass and match its
golden.

## The device bench

`opz crashcheck` and `opz cycles` build the engine for its slot (as `opz build`), then generate `bench.h` (the cases,
the engine's layout, the tables) and `image.c` (the slot image, byte for byte) into `build/bench/`, link them with
`device/driver.c`, `checks.S` and `crt0.S` (`driver.ld.in`: the driver below the slot windows at `0x80000000`, the
image at its slot base) and run `bfin-elf-run` with the NULL page unmapped. Like the OS, the driver finds the entry
points through the export table, zero-fills `.bss`, calls `initModule`, then per case `init`, `onNoteOn`, and `render`
or `renderFX` for each block, reading the `CYCLES` counter around each call.

Every call goes through `bench_call` (`checks.S`) on a painted 8 KB stack of its own, with L0–L3, LC0/LC1 = 0 and known
values in R4–R7, P3–P5 and FP, as the OS's interrupt entry leaves them. After each call the driver checks those
registers and SP, the guards after each state area, the envelope records, the output buffer and the FX buffer, and
that `params` and the FX input are unchanged; after each case, the engine's code and constants and the rest of its
slot window. The simulator stops on misaligned accesses, the NULL page, unmapped memory and illegal instructions;
`opz` names the case and function. `crashcheck` also renders on states `onNoteOn` has only partly written.

The host side is the same envelope model as opzsim's, in integers; the tempo key returns 120. Cycle counts are one per
instruction (the simulator models no stalls or memory timing): read them as a floor, and keep a margin.

| Budget per sample | |
|---|---|
| instruments, per voice | target 150; the OS kills notes above ~167 sustained or ~188 in one block with 19 voices sounding |
| effects | target 600 (effects run after the timed instrument stage, in the same 580,499-cycle block) |
