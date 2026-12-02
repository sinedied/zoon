# opzsim and the device bench

Two ways to run an engine before it meets an OP-Z:

- **opzsim** (`src/`): the engine built for the host and driven by a scenario through zoon's model of the OP-Z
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
engine's own `build/` folder (`opz sim --chain`: through the OS's chain, as `<scenario>.chain.wav`).

`make wasm` links the host (minus opzsim's `main`) and one engine with `wasm/websim.c`, the API of the engine
lab ([packages/lab](../../packages/lab/README.md)); `npm run opz -- wasm engines/NAME` runs it with the engine's generated
headers (tweaks and tables, `-DOPZ_TWEAKS_LIVE`) into `build/wasm/NAME.wasm`. The OS chain is reached through `host.h`:
`host_chain(on)`, `host_set_mixer(group, byte)`, `host_set_plug_flags(flags)`, `host_set_tempo(bpm)`,
`host_set_fx_timing(track, index)`, `host_set_fx_model(track, plug)` (FX1/FX2's effect, by TE's plug id: see
[The chain](#the-host-model)), and `host_set_param(track, index, byte)` for FX1 (8), FX2 (9) and master (11), after
`host_setup`. websim turns the note log off (`host_note_log(0)`: only scenarios' `expect note` read it, and in a long
session it would grow forever). Without the tools it stops and says what is missing (nothing else is affected). Setup
on macOS:

```bash
brew install llvm lld wasi-libc wasi-runtimes   # clang with wasm32, wasm-ld, the WASI sysroot, compiler-rt for wasm32
make -C dev/sim wasm-check                      # silent when everything is found
```

Elsewhere, or with [wasi-sdk](https://github.com/WebAssembly/wasi-sdk), set `WASM_CC`, `WASM_LD` and `WASI_SYSROOT`
(wasi-sdk: `bin/clang`, `bin/wasm-ld`, `share/wasi-sysroot`; CI pins a wasi-sdk release in
[ci.yml](../../.github/workflows/ci.yml)). Each build works in its own temporary folder next to its output and moves
the module into place once linked, so builds can run at the same time (the lab builds an effect alone and with
a source synth) and a failed one keeps the last good module. The module puts the C stack first in memory
(`--stack-first`): a stack overflow traps, as a crash, instead of overwriting the engine's globals.

| websim export | |
|---|---|
| `ws_setup(track, params)` | load the engine on a track (0–11) with 18 parameter bytes (or NULL); 0 ok, 2 engine refused |
| `ws_source(track, params)` | before `ws_setup`, in a build with a source synth: play it on an instrument track (4–7) with 18 bytes (or NULL) into the effect under test; 0 ok, −1 no source linked, −2 bad track |
| `ws_source_track()` | the source's track, or −1 |
| `ws_note(note, velocity)`, `ws_bend(cents)` | the engine track's notes (velocity 0 = off) and pitch bend; with a source, the source track's |
| `ws_track_note(track, note, velocity)` | a note on any track (an effect's own notes on 8/9, another instrument track) |
| `ws_track_bend(track, cents)` | pitch bend of any track, −200…200 (on FX1/FX2: the bend delay, reverb, dist and crush read) |
| `ws_panic()` | silence now: every voice freed (no release), held notes forgotten (the arpeggiator's too), the chain's FX1, FX2 and master state cleared (not an effect under test's buffer) |
| `ws_param(i, byte)`, `ws_track_param(track, i, byte)` | a parameter byte of the engine's track, or of any track (FX1 8, FX2 9, master 11: `host_set_param`) |
| `ws_param_word(track, i)` | the smoothed word the engine gets in the next block |
| `ws_engine_word(track, i)` | the word the engine got in the last block, after the LFO |
| `ws_tweak(i, value)`, `ws_tweak_get(i)`, `ws_tweak_count()` | the live tweak table (`opz_tweak()` in this build) |
| `ws_table(cell, value)`, `ws_table_get(cell)`, `ws_table_cells()` | the live tables (`opz_table()` in this build): every table's cells, table after table, row by row (`cell` = the table's offset + row × columns + column) |
| `ws_chain(on)` | the OS chain after the engine (`host_chain`): with it on, `ws_block` returns the master output |
| `ws_tape_mask(mask)` | the instrument tracks marked for tape (bit n = track n; default all): they feed an effect under test on tape, and its ducker ducks them |
| `ws_tape_ducker()` | the tape ducker the effect left (Q31, as `sequencerSetValue(1)` got it) |
| `ws_transport(play)`, `ws_playing()`, `ws_seq_step()` | the sequencer's play key (1 plays from the first step, 0 stops), whether it plays, and the step it plays (−1 stopped) |
| `ws_tape_step(step, note)` | the tape's 16-step grid: a note per step (−1 none) played on the tape track while the sequencer runs, each one step long (the lab's grid) |
| `ws_plug_flags(flags)`, `ws_mixer(group, byte)`, `ws_tempo(bpm)`, `ws_swing(byte)`, `ws_fx_timing(track, index)` | the chain's settings: plug flags (0x04, 0x20), mixer groups (0 drum, 1 synth, 2 punch, 3 master), tempo, the project's swing (127 none; the arpeggiator's), FX1/FX2 timing (0–23; FX2's fdn reverb takes it as pre-delay) |
| `ws_fx_model(track, plug)` | FX1 (8) or FX2 (9)'s effect in the chain, by TE's plug id (`host_set_fx_model`): 0 ok, −1 not in that track's list (unchanged). Clears its state and loads its bytes (`ws_fx_model_bytes`), as picking the plug on the OP-Z applies its preset |
| `ws_fx_model_bytes(plug)` | the 18 bytes that effect starts with (a pointer: read them into the knobs; a reset button calls `ws_fx_model` again); NULL if unknown |
| `ws_fx_engine(track, flags)` | FX1 (8) or FX2 (9) runs the zoon effect linked for it (`--fx1`/`--fx2`, `host_set_fx_engine`) with its plug flags (0x20 squared sends): init with the track, its buffer capped at the track's pool. The track keeps its bytes (give it the engine's preset); `ws_fx_model` puts a model back. 0, −1 none linked, −2 not FX1/FX2 or the engine under test's track, −3 refused |
| `ws_fx_engine_mem(track)` | the buffer that effect asked for (memRequest, bytes; it got at most FX1's 2 MB or FX2's 256 KB), −1 when the track runs a model |
| `ws_contract()`, `ws_contract_probes()`, `ws_contract_host()` | the engine contract checks opzsim warns about: a bit per problem, the probe renders so far, the OS-handled bytes render read |
| `ws_input()`, `ws_gain(q31)` | an effect's input for the next block (128 values) and its `gain` |
| `ws_loop_input()` | external audio (a loop) for the next block, 128 interleaved Q31 values: it plays in the lead track's place (with the chain on, through the lead's filter, sends, pan and level, added to the lead's voices); cleared after each block. The same buffer as `ws_input` |
| `ws_block()` | render one block: 128 interleaved Q31 values |
| `ws_errors()`, `ws_warnings()`, `ws_log()`, `ws_log_clear()` | the ABI checks: counts and the text opzsim prints |
| `ws_voice_count()`, `ws_voices_active()`, `ws_voice_level/stage/note(v)` | the track's voices and their envelopes |
| `ws_is_fx()`, `ws_track()`, `ws_time()` | what was loaded, frames rendered |

Call the reactor's `_initialize` first. Of the WASI imports, only `clock_time_get` matters (host timing stats); the
others can be stubs returning `ENOSYS` (52): the host prints nothing and reads no file in this build.

**An effect with a source synth.** To hear an effect under test fed by a synth, both engines link into one wasm:
`npm run opz -- wasm engines/FX --source engines/SYNTH` (`make wasm SOURCE_DIR=… SOURCE_GEN_DIR=…`) writes
`build/wasm/FX+SYNTH.wasm`. The source's entry points are renamed at compile time (`-DinitModule=opzsrc_initModule`,
…; its other globals must be `static`, as in every engine), it uses its tweak defaults, and the host loads it as
the engine of the instrument tracks. The page calls `ws_source(5, bytes)` then `ws_setup(8 or 9, fx bytes)` and
`ws_chain(1)`; `ws_note`/`ws_param`/`ws_bend` then reach the source track, `ws_track_param(8|9, …)` the effect, and
the source's FX1/FX2 send feeds it, exactly as `opzsim --source` (bit-identical). Without a source, an effect plays
its scenario `input` or `ws_loop_input`. A loop plays in the lead's place in either build, so `ws_source(5, …)` with
a loop mixes both.

**zoon effects on FX1/FX2.** `npm run opz -- wasm engines/NAME --fx1 engines/FX --fx2 engines/FX` (`make wasm
FX1_DIR=… FX2_DIR=…`, entry points renamed `opzfx1_*`, `opzfx2_*`; with `--source` too) writes
`NAME+fx1-FX+fx2-FX.wasm`: after `ws_setup`, `ws_fx_engine(8|9, flags)` runs them in the chain in place of TE's
models, with the same ABI checks as the engine under test (its gain is 1, its timing and contract stats are not
counted). Only effects the OP-Z offers on that track (trackmask `0x100` FX1, `0x200` FX2, or neither FX bit), never
the engine built; the same effect may be linked for both. Native opzsim has no such option.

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
| `--chain` | the OS's chain after the engine, as `chain on` |
| `--flags N` | the plug's flags (`opz` passes the manifest's) |
| `--fx1 MODEL`, `--fx2 MODEL` | FX1/FX2's effect in the chain, unless the scenario says `fx1`/`fx2`: FX1 `delay` (default), `reverb`, `dist`, `crush`, `fdnreverb`, `chorus2`; FX2 the same without `delay` (default `fdnreverb`; `fdn` = `fdnreverb`) |
| `--source PATH` | for an effect: a synth engine dylib playing the instrument tracks into it (required by a scenario's `source`; `opz sim` builds it) |
| `--no-check-add` | skip the probe renders |
| `--werror` | warnings fail the run (`opz` always passes it) |
| `-v` | log every event and callback |

Exit codes: 0 ok, 1 usage or scenario error, 2 engine refused (missing export, `render` and `renderFX` both or neither,
`initModule` returned 0), 3 an `expect` line failed, 4 an ABI rule was broken or the engine crashed (and any warning
with `--werror`).

## The host model

Our own model of the OS around an engine ([dev/docs/host.md](../docs/host.md) describes the OS; nothing here is TE
code). Engine-only renders (the default) are the engine's tracks summed; `chain on` adds the OS's chain after them.

| | opzsim |
|---|---|
| Timing | 44.1 kHz, 64-frame blocks; events take effect at the first block boundary at or after their time |
| Parameters | byte `b` → `b·0x808080 + (b >> 1)`; per block, params 0–11 move 1/64 of the way to their target (`w ← 63·(w>>6) + (t>>6) + (t>>25)`), 12–17 jump; a note-on latches all 18. Values at step 0 load unsmoothed. FX1/FX2's pan and level targets are pinned to centre and full (no mix page): only their LFO and a note's latch move them |
| LFO | the OS's track LFO on the smoothed words of tracks 1–8 (not arp) and FX1/FX2: the 8 targets, 12 shapes, bipolar depth (124–130 off), synced and free speeds, note-triggered shapes (bell … saw (single)) restarted at every voice start, a stolen voice's waiting note included (not on legato glides), and at every note on FX1/FX2 (each such evaluation also advances the LFO a block), and synced free-running ones at play; random draws from the OS's boot seed `0x56CE`, a first value at its first evaluation; tilt reads a flat unit. `render` and FX1/FX2's `renderFX` get the LFO'd words; the arp track gets the lead's words 14–17 |
| Voices | 2, 2, 2, 2, 2, 3, 2, 4 on kick … chord. Poly: the same note again, else the last free voice, else the oldest released, else the oldest. Note style (byte 17) 86–170 mono, 171–255 legato (the first voice; a held voice only glides: no `onNoteOn`; a live key's note-off (`key`) returns to the last live key still held, a step's or a mono note's releases); **bass is never poly**; drums 64–127 mono and a key's previous hit fades first. A busy voice fades (stage 5, ~7 ms) and the new note starts when it is idle |
| Pitch | the note's Q32 increment; portamento (byte 12: 64/rate s whatever the interval, legato 16 ms), a new note glides from the track's last note that started a voice (legato notes don't count); bend (±200 cents) and the LFO's vibrato (whole cents, floored); `pitchSlope = (end − start) >> 6`; the first block of a note slopes from its target (as the OS). Drum tracks: 1024 moved by the bend |
| `init` | instruments: on a voice's first note, `arg2` = the pack id (0 without `sample builtin`), `mem` = an 8 KB buffer per voice filled with `0x5a`; effects: once, with `mem` = the `memRequest` buffer capped by the track's pool and filled with `0x5a` (not cleared, as on the device). An effect requests what FX1 allows and clamps by `track` in `init`: a request above the track's pool is an info line (`-v`), above 2 MB a warning; only the pool is allocated, so a missing clamp overruns it |
| Instruments | every voice of a track adds into one interleaved stereo buffer; the voice is freed when its envelope stage is 0 after `render` |
| Effects | `renderFX(params, bend, state, in, out, gain)` with separate buffers on fx1, fx2 and tape; on **master** `out` is NULL, `gain` 1.0 and the result is read back from `in`. Notes on the FX track call `onNoteOn`/`onNoteOff`; a note released while another is held re-sends that one as `onNoteOn(note, 0, state, NULL)`. With the chain on, notes on FX1/FX2 reach their model as TE's plug: delay and fdnreverb set key 3 and take notes 53–76 as the FX timing |
| Envelopes | the OS's `updateParametersADSR` and `updateParametersAHD`: the attack-step and decay/release tables (formulas that match the device's to 1 LSB), every stage, release from any stage, the steal fade; `+0x14` is the gate, `+0x15` the release request |
| Arpeggiator | on the arp track, bytes 13–16 are speed, pattern, style and range ([host.md § Arpeggiator](../docs/host.md#arpeggiator)): with speed ≥ 4, its note-ons are held, not played; every sequencer tick (also stopped) it plays the pattern's next note through the normal note path (latch, voices, note style, portamento) for the track's note length (`note_length`, default 64 = 10 ticks; legato: two steps less a tick). Manual, up, down, up/down, down/up, random (its own generator), the six styles, the range's octave copies, the 25-tick reset, the sixteenth grid while playing, the project's swing (`swing`: notes of odd sixteenths 1–10 ticks late or early, dropped where the swung tick never comes) and the style's byte change on every note of the track. Not modelled: step components, parameter locks, transport start/stop ending its notes |
| Sequencer | `sequencerGetValue`: 2 FX timing (default 5 = 3/16), 3 its flag, 4 tempo (whole BPM), 5 playing, 6 global step (wraps at 16), 7 tick (24 per step, one ahead of the position played), 8 → 0, others −1; `seq` overrides any id. `sequencerSetValue` stores 1–3 (1, the tape ducker, is reset only when a render starts, as the OS only at boot) |
| Tables | `g_sine`, `g_sineTable`, `k_lp_table`, `rFilterCoeffs` (its edge columns 30 and 34 TE's constants), `releaseTable` in the device formats, from formulas, libm-free |
| Samples | `getSample` serves a one-second decaying sine for the pack of `sample builtin`, else NULL |
| Tape | an effect under test on `tape` gets the instrument tracks marked for tape (`tape`, default all) at full level; with the chain on, the ducker (`sequencerSetValue(1)`, the tape's whichever track's effect writes it) scales those tracks' FX sends by `1 − v` from the next block and ramps their dry bus gain there across that block (saturating: `v ≤ 0` ducks nothing), and its return goes through the tape filter, DC blocker and sends ([host.md § Tape track](../docs/host.md#tape-track)). Engine-only renders are the effect's output |
| Not modelled | `tapetwo` itself, the external input, mute, the volume knob, the IIR helpers, the overload killer, the second voice layer, plug switches on a track (the OS's track filter follows the last one, [host.md](../docs/host.md#the-instrument-track-after-the-engine); `flags` holds for the whole run) |

**The chain** (`chain on`, `opzsim --chain`, `host_chain(1)`): per instrument track the track filter (biquad on the
`rFilterCoeffs` grid, resonance drive, bass-track make-up; skipped with plug flag `0x04`, `flags`/`--flags`), the DC
blocker, the mixer's group level × 8, the FX1/FX2 sends (squared for FX1's delay or a plug with flag `0x20`) and the dry
crossfade by FX1/FX2's byte 12, the drum and synth buses and their soft clip; **FX1 = zoon's delay** (tempo-synced to
the FX timing, P1 feedback, P2 tone, bend ±64 BPM) and **FX2 = zoon's fdn reverb** (TE's `fdnreverb`, plug 43: six
feedback delay lines with allpasses, P1 decay, P2 damping and low cut, the FX timing as pre-delay; `fx2 reverb` or
`--fx2 reverb` for zoon's model of TE's `reverb`, plug 35: P1 decay, P2 low cut and early taps, bend tone), both
wet-only with pan as balance, then their filter and DC blocker. `fx1`/`fx2` (`--fx1`/`--fx2`, `host_set_fx_model`) pick
another effect from the OP-Z's slot lists, each zoon's model of TE's plug: **dist** (99: four 2×-rate drive stages, P1
drive, P2 low-pass then low cut, bend), **crush** (109: a sample-and-hold rate reducer with a level-dependent hold, P2
smoother resonant above 181, bend) and **chorus2** (13: two cross-mixed lines on a triangle LFO, P1 speed, P2 depth, at
full depth down to the line's oldest sample), plus reverb and fdnreverb on either track (each slot has its own state; a
model is offered on a track only if TE's memory request fits its pool). Then the master plug, zoon's **chorus** (39:
four LFO taps on the mono sum, master P1 = amount, 0 = bypass; skipped when an effect under test is on master), the
master filter, DC blocker, compressor (driven by the mixer's punch level) and the master level × drive (master P2). FX1,
FX2 and master tracks without a `preset` line get a project's bytes (FX1 delay 160/200, FX2 fdn reverb 114/52 with
filter 112 as TE sets them, reverb 179/127, chorus2 20/255; dry level 255, level 255) or TE's preset (dist 0/127, crush
90/136, both dry level 0: inserts), with the LFO off (`ws_fx_model_bytes` gives them; master P1 0, the chorus bypassed;
master compressor bytes 182/232). Mixer defaults: drum and synth 128, punch 48, master 128 (`mixer`). An effect under
test replaces the model on its track (or runs on tape or in place on master); the scenario's input plays as the lead
track, routed by the lead's sends. The output is the OP-Z's before its volume knob.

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
| **Contract** (probe renders on a few voices: one word moved across its range, the pitch doubled, two velocities): P1, P2, level, pan, velocity or pitch that change nothing; a render of a sounding voice without `updateParametersADSR`/`AHD`; a read of params 6, 7, 12–17; the filter knobs read without plug flag `0x04`, or unused with it. `allow NAME…` in a scenario skips one on purpose | warning |
| Voices still sounding at the end of the render | warning |
| An effect's `init` writing more than 4 KB of its buffer or taking over 1 ms (interrupts are masked there) | warning |
| A buffer request from an instrument, or above the largest pool (FX1/tape 2 MB) | warning |
| A scenario track outside the plug's trackmask | warning |

The add and globals checks render each voice three times from the same state (into buffers pre-filled with +2⁻⁷ and
−2⁻⁷, then into the track buffer) and compare the contributions; they also measure the loudest single voice.

## Scenario format (`.scn`)

One directive per line; `#` starts a comment (so write sharps as flats: `Eb4`, not `D#4`, or use MIDI numbers). Steps
are sixteenth notes at the scenario's tempo and may be fractional. Defaults: tempo 120, 16 steps, 1 s tail, the
engine's default track, every parameter byte 0 except sustain 255, filter 128, pan 128, level 200 and TE's "no LFO"
(depth 128, speed 100, target 255, shape 0), gain 1. The arp track's bytes 13–16 are TE's arp sounds' instead: 127, 0, 0,
0 (the arpeggiator on at 1/16, manual, style 1, range 0); `param lfo_depth 0` turns it off.

| Directive | |
|---|---|
| `tempo BPM` | 20–400; also what the tempo key returns |
| `steps N`, `tail SECONDS` | the render's length: N steps plus the tail |
| `track NAME` | the track of the lines that follow: `kick snare perc sample bass lead arp chord fx1 fx2 tape master` (or 1–12) |
| `preset b0 … b17` | the 18 parameter bytes, from the start, unsmoothed |
| `param NAME VALUE [STEP]` | one byte; without a step (or 0) from the start, else at that step (smoothed). Names: `p1 p2 attack decay sustain release fx1 fx2 filter resonance pan level portamento lfo_depth lfo_speed lfo_target lfo_shape note_style`, or 0–17 |
| `sweep NAME FROM TO START END` | a linear byte ramp between two steps |
| `note STEP NOTE LENGTH [VELOCITY]` | `NOTE` is 0–127 or a name (`C4` = 60, `Bb3`, `C-1` = 0); velocity 1–127, default 100. On the arp track with the arpeggiator on, a held note for it |
| `key STEP NOTE LENGTH [VELOCITY]` | as `note`, but a live key (the OS's voice layer 1) instead of a sequencer step: on a legato track its note-off goes back to the last live key still held (one voice pool serves both) |
| `note_length BYTE` | the track's note length setting: the arpeggiator's gate (3, 6, 10, 24, 48, 96, 192, 384 ticks by `BYTE >> 5`; default 64) |
| `bend STEP CENTS` | the track's pitch bend, −200…200 |
| `gain VALUE` | an effect's `gain`, 0–1 |
| `input KIND …` | an effect's input: `silence`, `sine F AMP`, `saw F AMP`, `noise AMP`, `sweep F0 F1 AMP`, `impulse EVERY_STEPS AMP` |
| `sample builtin` | the instrument tracks get a sample pack (its id as `init`'s `arg2`, served by `getSample`) |
| `seq ID VALUE` | `sequencerGetValue` returns VALUE for id 0–15 |
| `chain on\|off` | the OS's chain after the engine (filter, mixer, sends, FX1 delay, FX2 fdn reverb, master); default off |
| `fx1 MODEL`, `fx2 MODEL` | FX1/FX2's effect in the chain (the OP-Z's slot lists: FX1 `delay` (default), `reverb`, `dist`, `crush`, `fdnreverb`, `chorus2`; FX2 the same without `delay`, default `fdnreverb`); else `--fx1`/`--fx2`. The track starts from the model's bytes unless a `preset` line gives them; `param` lines apply on top |
| `source DIR` | for an effect: a synth engine folder (from the repository root) playing the instrument tracks (`track lead`, notes …) into it; `opz sim` builds it and passes `--source` |
| `flags N` | the plug's flags byte (`0x04` skips the track filter, `0x20` squares FX sends); else `--flags` |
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
| `expect ducker FROM TO MIN MAX` | every block between two steps left the tape ducker between MIN and MAX (fractions, −1…1; it acts on the next block) |
| `allow NAME…` | skip contract checks the engine breaks on purpose: `p1 p2 level pan pitch velocity filter host env` |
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
instrument and a pass-through effect (fx1 and master) must pass; the host model's own scenarios must pass (`envelope`:
release and attack times; `chain`: the FX returns sound after the voice is freed; `fx_chain`: an effect inside the
chain; `chain_fx`: dist and chorus2 on FX1/FX2 and the master chorus (`chain_fx_bad`: delay is refused on FX2);
`fx_note_timing`: a note on FX1 sets the delay's timing; `fx_source`: an effect fed by a source synth
(`fx_source_missing`: a `source` line without `--source` is refused); `tape_duck`, `tape_unmarked`: an effect on tape
that ducks fully silences the marked lead from the next block and leaves an unmarked one alone (`fx1_duck`: the same
effect on FX1 too); `fx_pool_clamp`: an effect requesting FX1's 2 MB and clamping by track runs on FX2 without a warning
(`fx_pool_huge`: above 2 MB warns); `fx_pinned`: FX1's level and pan bytes at 0 leave the return full and centred;
`arp`, `arp_off`, `arp_playing`, `arp_swing`: the arpeggiator's notes, grid and swing, and the arp track with it off;
`lfo_oneshot_poly`, `_filter`, `_mono`, `_legato`: the saw (single) LFO restarts at every voice start, stolen voices
included, and not on a legato glide; `note_off`: a mono or legato step's note-off releases, a legato live key's returns
to the held one; `fx_lfo_note`: a note on FX1 restarts its LFO); `tests/fxmodels.c` (the fdn reverb's onset, T60, stereo
and level against TE's; bend on the delay and reverb), `tests/fxcolor.c` (dist's gain, tone and bend laws, crush's
impulse, hold law, smoother and Nyquist resonance, chorus2's delays along its LFO, its zero-delay read and stereo, the
master chorus's bypass and widening, the track filter's blends into its flat columns, against TE's measured values) and
`tests/arpmodel.c` (every pattern's order, the eight speeds, the six styles, the range, the note lengths, the first
note, the reset, the grid while playing and swing) and `tests/lfomodel.c` (the saw (single) curve, its hold and restart,
bell and the triggered saw, random's first value) must pass; each contract fixture (`latch_p1`, `no_gains`,
`self_filter` with and without flag `0x04`, `no_pitch`, `no_env_call`, `no_velocity`) must fail; then every template
scenario must pass and match its golden.

## The device bench

`opz crashcheck` and `opz cycles` build the engine for its slot (as `opz build`, but into `build/bench/engine/`: never
`build/<name>.engine`, which the dev app installs, so a measured variant (`--define`, `--slot`, the C references) can't
reach an OP-Z), then generate `bench.h` (the cases,
the engine's layout, the tables) and `image.c` (the slot image, byte for byte) into `build/bench/`, link them with
`device/driver.c`, `checks.S` and `crt0.S` (`driver.ld.in`: the driver below the slot windows at `0x80000000`, the
image at its slot base) and run `bfin-elf-run` with the NULL page unmapped. Like the OS, the driver finds the entry
points through the export table, zero-fills `.bss`, calls `initModule`, then per case `init`, `onNoteOn`, and `render`
or `renderFX` for each block, reading the `CYCLES` counter around each call.

Every call goes through `bench_call` (`checks.S`) on a painted 8 KB stack of its own, with L0–L3, LC0/LC1 = 0 and known
values in R4–R7, P3–P5 and FP, as the OS's interrupt entry leaves them. After each call the driver checks those
registers and SP, the guards after each state area, the envelope records, the output buffer, the FX buffer and the
guards on both sides of the input (on master the main mix, written in place, with the OS's data around it), and that
`params` and the FX input are unchanged; after each case, the engine's code and constants and the rest of its
slot window. The simulator stops on misaligned accesses, the NULL page, unmapped memory and illegal instructions;
`opz` names the case and function. `crashcheck` also renders on states `onNoteOn` has only partly written.

The host side is the same envelope model as opzsim's, in integers; the tempo key returns 120. Cycle counts are one per
instruction or parallel bundle, plus fixed extra cycles for a few (GDB's `sim/bfin`: a jump 5; a conditional branch
taken 5 if predicted, 9 if not, and 9 when predicted but not taken; a multi-register push 14 and pop 11; LINK 3,
UNLINK 2; a 32-bit `*=` 3); it models no pipeline stalls or memory timing: read them as a floor, and keep a margin.
In hot code, prefer branch-free selects (`IF CC Rx = Ry`) and single-register pushes.

For effects, a case can set the FX timing (the key) before its first block, silence the input for part of every
period or make it full scale (`fxKey`, `quiet`, `loud` in `cases.ts`; master effects get two loud cases, the whole mix
at its loudest): `opz cycles` and `opz crashcheck` play every one of the 24 keys with the
knobs moving, a long random walk of P1, P2 and keys with jumps, and a wake case (sound, then 1,080 silent blocks: a
reverb's tail dies and the effect sleeps, then sound, a new key and the knobs at once). Last, every effect has its
pool zeroed under it without `init`, rendering on, as the OS does on a third STOP press ([host.md § The FX
pools](../docs/host.md#the-fx-pools); `wipe` in `cases.ts`): front to back over 13 blocks, 1/4096 of it first, then
doubling (the cut lands inside an effect's first bytes), then all at once. Then the plug is selected again every
24 blocks while it plays, as switching plugs on a playing track does (`reinit`): the FX record's state and the pool
keep what the plug before left there (random words here), then `init` and `onNoteOn(255)` between two renders, at
full P1 and with the knobs moving (full scale on master). An effect offered only on
tape plays its cases on track 10; one offered only on master on track 11, as the OS calls it there: `out` NULL (a
write through it hits the unmapped NULL page), the result read back from `in` (hashed instead of `out`, and not
checked as read-only), and its pool guarded at master's 16 KB.

**The soak.** `opz crashcheck … --soak BLOCKS [--seed S] [--jobs N]` replaces the cases with random ones, for a freeze
no case reproduces (a hang: the audio interrupt never returns, the OP-Z buzzes, no log). The driver (`run_soak`) draws
every event from the case's seed (xorshift32): all 18 bytes latched at once, single bytes, raw words anywhere in
0..0x7FFFFFFF (the LFO), knobs turning at any speed (sustain one time in four), note-ons on random voices (a busy one
fades first, as the OS's steal, and its note starts once it is idle: from a task before the next block, or from
inside that voice's render as the OS's `Voice::render` does, before the other voices render; one note-on in 64 finds
another plug's leftovers in the state and gets `init` first, as a voice switching plugs), note-offs (some twice),
glides without a note-on, pitch words up to 0xB66E2BE5 with any slope, and one note-on in eight followed by renders on its half-written
states. Effects get notes, the OS's re-sends, bend extremes, a loud or silent input, plug re-selects and pool wipes.
Every check of a case runs on every call. Cases are 20,000 blocks, case i on seed S + i; its tracks and starting
preset come from the seed too (`soakCases` in `cases.ts`): an instrument plays on one of its tracks with that track's
voices, or on all of them at once, their voices sharing the engine's statics as on the OP-Z. Each case runs in its
own simulator, N at a time (default: half the cores; `build/bench/soak-jN/`). A "P" line every 256 blocks shows the
case is alive: one silent for 2 minutes is stopped as a hang, after its last block printed. The report names the
costliest render call (cycles, block, voice, track, the parameter bytes then) and block, the totals (notes, steals,
renders on half-written states), and a replay command: `--soak B --seed S --jobs 1` plays the first B blocks of seed
S's case again, bit for bit. A ph3-sized synth soaks about 300 blocks a second per job.

**Pool traffic.** The simulator times no memory, and an effect's `memRequest` pool is in the OP-Z's external memory.
For effects, `opz cycles` also builds the engine natively with `-fsanitize=thread` and no sanitizer runtime
(`make -C dev/sim pool`): every load and store calls `pool/pool.c`'s counters, which count the accesses and distinct
32-byte lines falling in the pool per block, at the costliest FX key with the knobs moving, and the distinct lines
each block writes over every block from the first after `init` and the 8 after it zeroes the pool as the OS can
(and those `init` writes): `opz cycles` fails past 16 KB written in a block, a bulk clear or copy in the audio
callback, which costs far more on the OP-Z than here. The C build counts, not vectorised (the sanitizer doesn't see
NEON's interleaving stores): an asm kernel touches the same lines in fewer, wider accesses. (`bfin-elf-run --trace-core` can't count them: it misses
the loads and stores of parallel bundles.)

**Diagnostic builds.** `opz build`, `opz cycles` and `opz crashcheck` take `--define NAME[=VALUE]` (repeatable): a C macro for a
variant of the engine (an asm path off, a key forced, a meter), built and timed as the real one; the pool counter
gets it too.

**Inline asm.** opzsim and the goldens run an engine's C code natively, so they never run a `#if defined(__bfin__)`
asm path: only its C fallback. The device bench hashes every rendered block's output per case (FNV-1a, outside the
timed calls; `outHash` in `opz cycles --json`). Build the engine with the asm turned off (a macro the asm's `#if`
tests, set with `--define`, or a copy with each `#if defined(__bfin__)` around asm made `#if 0`) and compare: the same
hashes on every case mean the asm renders the fallback's bits on the device build. A copy that outgrows its slot (the
fallbacks are larger) links into a bigger one with `--slot N` (the hashes don't depend on the address). `opz cycles`
plays effects at every FX key; for an instrument whose keys or types pick different loops, force each one in a copy
and compare them all.

**Hearing the device build.** `opz cycles … --dump DIR` (with `--binary` too) also writes each case's output as a
WAV in `DIR` (`NN-<case>.wav`, 32-bit stereo, 44.1 kHz; a gap between retriggers is silence): the bits the device
build renders, to compare against opzsim's renders or another engine's at the same bytes. The driver prints each
block outside the timed calls (`BENCH_DUMP`), so the cycle counts don't move; the run takes longer.

**Engines without source.** `opz cycles --binary FILE.engine [--kind …] [--track fx1|fx2|tape]` runs an `.engine` file
as it is: its image comes from the file's LDR blocks, into a temporary directory removed after the run (so a TE engine
from a local backup never lands in the repository). The simulator runs the classic Blackfin ISA only: TE's engines are
built for the BF70x and use Blackfin+ instructions (32-bit immediates and absolute addresses in 64-bit opcodes,
loop setups with an immediate count), so they stop on an illegal instruction. For them, `opz estimate FILE.engine`
disassembles the file with Ghidra (headless, the Blackfin+ extension) and counts `render`'s or `renderFX`'s hardware
loops in issue slots (one per instruction or parallel bundle); results in [dev/docs/cpu.md](../docs/cpu.md).
A build of the simulator with the few Blackfin+ instructions TE's synths use (64-bit immediate and absolute loads and
stores, the immediate loop setup, 32 × 32 multiplies, an add with carry; not in the repository) ran `analoga`,
`saw013a`, `cluster`, `digital`, `chord` and `volt` for [host.md § TE's synths' levels](../docs/host.md#tes-synths-levels-measured)
(their cycle counts mean nothing there). It also showed a stock-simulator flaw: in a parallel bundle the GNU
simulator writes the 32-bit ALU result (slot 0) before the other two slots read their registers, where the device
reads the old value (`R0 = R2 - R3 (S) || [P5++] = R0` stores the new `R0`). `ph3`'s output hashes are the same with
the write deferred; other engines are unchecked, so a bench result the device contradicts could come from it.

| Budget per sample | |
|---|---|
| instruments, per voice | target 150; the OS kills notes above ~167 sustained or ~188 in one block with 19 voices sounding |
| effects | target 150, at most 200 in any block (effects run after the timed instrument stage, in the same 580,499-cycle block); on the tape as low as you can ([dev/docs/cpu.md](../docs/cpu.md)) |
