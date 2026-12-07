# zoon engine SDK

Everything needed to write a synth, drum or effect engine for the OP-Z: the C headers, four templates, the linker script and the memory-slot allocations. The simulator is in [dev/sim](../sim/README.md), the Blackfin toolchain in [dev/toolchain](../toolchain/setup.sh), the commands in the dev CLI (`npm run opz -- --help`), the engines themselves in [engines/](../../engines/README.md).

| Path | What |
|---|---|
| [include/opz_engine.h](include/opz_engine.h) | The ABI: entry points, callback table, envelope record (level, stage, the gate as `OPZ_ADSR_GATE`), state budgets, export table, Q31 helpers |
| [include/opz_dsp.h](include/opz_dsp.h) | Fixed-point building blocks: parameters, TE's level/pan/velocity gains (`opz_voice_gains`, `opz_balance`), pitch, band-limited saw, sine, triangle, noise, one-pole and state-variable filters, soft clip, exp2, reciprocal |
| [include/opz_env.h](include/opz_env.h) | Stepping the host's envelopes: ADSR (synth tracks) and the drum envelope (AHD) with zoon's knob mapping |
| [include/opz_shape.h](include/opz_shape.h) | Waveshapers in Q15 for drive and destruction: a 16 × 16 multiply, gain, hard and soft clip, sine folder, bit crusher |
| [include/opz_tweak.h](include/opz_tweak.h) | Hidden tweak parameters and tables: constants tuned live in the lab, compiled to plug.json's values on the device |
| [templates/](templates/) | `synth`, `drum`, `fx`, and `master` (an in-place effect for the master track, `opz new --master`): `engine.c`, `plug.json`, `presets.json`, `tests/*.scn` with golden hashes, `README.md` |
| [ld/engine.ld.in](ld/engine.ld.in) | Links an engine into its slot window, export table first |
| [memory-slots.md](memory-slots.md) | Slot windows, the slots that are never ours, zoon's range and allocations |

## Workflow

```bash
npm run opz -- new mysynth --kind synth   # engines/mysynth/ from templates/synth, slot and plug id recorded
npm run opz -- sim engines/mysynth        # host simulator: scenarios, ABI and contract checks, WAVs in build/sim/renders/
npm run opz -- sim engines/mysynth --chain  # the same through the OS's filter, mixer, FX and master
npm run opz -- golden engines/mysynth     # accept the renders as golden hashes
npm run opz -- check engines/mysynth      # manifest, scenarios, goldens, device build (the CI command)
npm run opz -- build engines/mysynth      # build/mysynth.engine for the OP-Z, slot usage
npm run opz -- crashcheck engines/mysynth # what would crash an OP-Z, in the Blackfin simulator
npm run opz -- cycles engines/mysynth     # Blackfin cycles per sample against the CPU budget
npm run opz -- catalog engines/mysynth    # release checks, then dist/mysynth.engine and .wasm for the app
npm run opz -- wasm engines/mysynth       # the engine + host model as WebAssembly (what the lab plays)
npm run lab                               # the engine lab: play and tune it in the browser (packages/lab)
```

Every command prints `--help`, takes `--json` where it reports, and exits 0 (ok), 1 (failed), 2 (usage) or 3 (no Blackfin toolchain: run `dev/toolchain/setup.sh`).

## The engine ABI

An engine is a freestanding C module (no libc, no heap, no floating point) linked to a fixed address window, its **memory slot**. The OS reads the export table at the slot base (`0xfeed0ad1 0xad1facef`, then name/function pairs, then `{0, 0}`), looks up five functions by name and calls them from its audio path. One copy of the code serves every voice of every track that uses the engine.

| Entry point | When | What it does |
|---|---|---|
| `initModule(version, cb, *memRequest)` | once, at boot | keep `cb`; effects ask for a buffer in `*memRequest`; return non-zero |
| `init(state, track, arg2, mem, scratch)` | a voice's first note on the plug, or an FX track choosing it | clear `state` (it holds the previous plug's bytes) |
| `onNoteOn(note, velocity, state, params)` | a note starts | set up the voice; `render` may run before it returns |
| `onNoteOff(note, state)` | a note ends | usually nothing (the host releases the envelope); may come twice |
| `render(out, pitch, pitchSlope, state, params, env)` | instruments: per sounding voice, per block | **add** 64 stereo frames into `out` |
| `renderFX(params, pitchBend, state, in, out, gain)` | effects: per FX track, per block | write all of `out` from `in`; on master `out` is NULL: in place |

An instrument exports `render`, an effect `renderFX`, never both; `OPZ_EXPORTS_INSTRUMENT()` or `OPZ_EXPORTS_FX()` on the engine's last line emits the table.

**Audio.** 44.1 kHz, 64-frame blocks, interleaved stereo Q31 (128 values: L, R, L, R…), 400 MHz Blackfin. With TE's gains (`opz_voice_gains`: level × velocity × track × key) a full-scale voice peaks at −8 dBFS at most (level 255, velocity 127, bass) and around −13 dBFS on lead at level 200 (`OPZ_VOICE_PEAK` is −12 dBFS).

**Pitch.** `pitch` is a Q32 phase increment per sample (`f = pitch × 44100 / 2³²`) with portamento, bend, vibrato and tuning applied; add `pitchSlope` every sample to glide to the next block. It can pass Nyquist (up to ~0xB66E2BE5): clamp what you derive from it. With the legato note style a new note only moves `pitch` (no `onNoteOn`), so never latch a frequency at note-on. On drum tracks `pitch` is a fixed unity rate (1024, moved by the global tuning and bend) and the note number gives the drum's pitch: the 24 keys send MIDI 53–76, each octave press adds ±24.

**Parameters.** `params` holds 18 Q31 words, each anywhere in 0…0x7FFFFFFF (`opz_param_from_byte(b)` for a knob byte; smoothing, the LFO and step locks give any value, and a word can jump the whole range in one block). The engine reads **P1 and P2 every block** in `render`, hands **attack–release** to the host envelope every block and applies **level and pan** with velocity itself (`opz_voice_gains`); the OS runs filter/resonance (its track filter, unless plug flag `0x04`), the envelope stages, LFO, portamento, note styles and sends, and never applies pan or level ([dev/docs/host.md](../docs/host.md#the-engine-contract) has the whole chain and the contract). Read `params` during the call only. In an effect's `onNoteOn` it can be NULL.

| i | | i | | i | |
|---|---|---|---|---|---|
| 0 | P1 | 6 | FX1 send | 12 | portamento (FX tracks: dry level) |
| 1 | P2 | 7 | FX2 send | 13 | LFO depth |
| 2 | attack | 8 | filter | 14 | LFO speed |
| 3 | decay | 9 | resonance | 15 | LFO target |
| 4 | sustain | 10 | pan (FX: the return's balance) | 16 | LFO shape |
| 5 | release | 11 | level | 17 | note style (0–85 poly, 86–170 mono, 171–255 legato) |

**Envelope.** The host owns an envelope record per voice and moves its stages; the engine calls `cb->updateParametersADSR(env, params[2..5])` once per block (the only place a note-off reaches the envelope) and steps the level every sample (`opz_env_tick`). The host frees the voice when the stage reaches 0: an engine that ignores the envelope holds its voices forever. A note on a busy voice first fades it (stage 5, ~7 ms) and starts when it is idle. Drum engines use the drum envelope instead (`updateParametersAHD` with positions along the hit, `opz_ahd_layout`, `opz_ahd_tick`); note-offs don't touch it.

**Effects.** `in` is what the tracks send (read-only); `out` is separate and every value must be written. The OS runs the FX track's filter and a DC blocker after the engine and adds the return to the mix at unity, so by TE's convention an effect outputs **only the wet signal**, applies `params[11]` × `gain` itself and uses `params[10]` as the left/right balance of the return (left = min(2(1 − p), 1), right = min(2p, 1)); on FX1/FX2 the OS pins pan to centre and level to full (no mix page) and only the track's LFO moves them, on tape they are the track's bytes; the dry signal is the OS's, set by the FX track's byte 12 (dry level: 255 keeps it, 0 crossfades it into the effect). `init` runs with interrupts masked: never clear a big buffer there. `mem` (the `memRequest` buffer, capped by the pool: FX1 2 MB, FX2 256 KB, tape 2 MB, master 16 KB) is not cleared between plugs: request what FX1 allows and clamp by `track`. `track` tells where it runs (8 FX1, 9 FX2, 10 tape, 11 master).

**Tape effects** (`"tape": true`, trackmask `0x400`; `opz new <name> --kind fx --tape`): `in` is the tracks marked for tape at full level; params are the tape's smoothed bytes (no LFO), and the tape has two pages only (P1, P2 with a centre cue, filter, resonance; FX1/FX2 sends, pan, level), so bytes 2–5 and 12–17 only come from a preset. The OS **adds** the return to the mix; to **replace** the marked tracks, set the ducker (`sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), v)`): it scales their dry signal and sends by `1 − v` from the **next** block, so output `in × e × …` with `e` the value set one block earlier. The OS clears the ducker only at boot: **write it every block** (0 for an effect that adds, as the FX template does on tape). Selecting the plug calls `init` then `onNoteOn(OPZ_NOTE_PLUG_SWITCH, …)`: ignore notes above 127. The FX timing key of index 10 is saved with the pattern (TE's tape keeps its black key's loop length there). An optional `"pattern"` in plug.json (up to 16 steps, each a tape key 0–23 or `null`) is the 16-step grid zoon starts with, in the lab and on the app's engines page (the device never reads it; the lab's **save as default** writes it): give one to an effect that only shows itself from a sequence, as gater's trance gate. [dev/docs/host.md § Tape track](../docs/host.md#tape-track); [engines/gater](../../engines/gater) is the worked example.

**Callbacks** (`cb`, keep it in a global): `sequencerGetValue(OPZ_SEQ_KEY(id, index))` for the tempo (4, whole BPM), playing (5), step (6), tick (7), FX timing (2); `sequencerSetValue`; the shared tables (`g_sine` 8,193 × Q31, `g_sineTable` 256 × int16, `k_lp_table` 129 one-pole coefficients, `rFilterCoeffs` 5 × [9][65] biquads, `releaseTable`) that cost an engine no slot memory; `getSample` (sample packs, device only).

### Rules

1. Everything (code, constants, data, `.bss`) fits the slot window: 5, 10 or 50 KB. `opz build` prints the usage.
2. Per-voice data lives in `state`: **280 bytes per voice, 200 per FX track** (`OPZ_VOICE_STATE_BYTES`, `OPZ_FX_STATE_BYTES`; keep the `_Static_assert`). The bytes after them are the OS's. Globals are shared by every voice: only the callback pointer and constant tables belong there. Bigger per-voice buffers: a static pool in the slot, indexed from `state`.
3. Integer maths only: Q31 audio, saturating (`opz_add_q31`, never wrap). Per sample use the `opz_*` helpers (one to six instructions); a plain `(int64_t)a * b` is a slow library call. No division per sample (`opz_div_one_by`, `opz_recip_q31` per block); a division by 0 does not trap on the Blackfin, it returns garbage.
4. CPU: an instrument may use about **150 cycles per sample per voice** (~167 sustained and ~188 in one block before the OS starts killing notes, with all 19 voices sounding); an effect the same: target 150 per sample, 200 at the worst. `opz cycles` measures it.
5. Never raise an exception: a NULL or wild pointer, a misaligned 16/32-bit access, an illegal instruction, `EXCPT` reboot the OP-Z. Never run `CLI`/`STI`, `RAISE`, `IDLE`, `RTI`, cache flushes or system-register writes. Hand back R4–R7, P3–P5, FP, SP, and L0–L3 at 0. At most 1 KB of stack per call, no recursion. `opz crashcheck` checks all of it.
6. `render` can run in the middle of `onNoteOn`: compute into locals and store so that every intermediate state is safe to render. `onNoteOff` can come twice, from the audio interrupt: keep it idempotent.
7. Accept every parameter word and every pitch word: derive indices with shifts or clamps.

## Engine file

`opz build` links the engine with `bfin-elf-gcc -mcpu=bf592-none -O2 -ffreestanding` into its window and packs the ELF into the LDR stream the OS loader reads (`packages/core/src/engine/ldr.ts`, also used by the app):

```text
header: u16 flags, u8 checksum (the 16 bytes XOR to 0), u8 0xAD, u32 target, u32 count, u32 argument
FIRST|IGNORE (0x5000) at 0x11A00000, no payload, argument = offset of the FINAL header
data blocks (flags 0)    export table at the slot base, then code, constants, data
FILL blocks (0x0100)     .bss, value 0
FINAL (0x8000) at 0x11A00000
```

The loader refuses a bad marker or checksum, any block outside the window, a missing export table or export. `verifyEngine(bytes, manifest)` runs the same checks plus zoon's slot rules (`opz verify`).

### Diagnostic builds

For an engine that freezes or reboots an OP-Z, `opz build --define NAME[=V]` (and `opz cycles` and `opz crashcheck --define`) builds variants without touching the engine's code; the normal build is byte for byte the same. Each variant is a binary change: raise `engine_version` and `plug.version` before installing it, and restart the OP-Z.

| Define | The plug on the OP-Z |
|---|---|
| `OPZ_DIAG_BYPASS` | effects: is there and does nothing: `init` and `renderFX` return at once (FX: silent return; master: the mix untouched). A freeze then is the OS's or the plug's, not the engine's code |
| `OPZ_DIAG_TRIP=N` | plays as built, each `renderFX` or `render` (each voice's) timed with the cycle counter; the first call over N cycles per sample trips: **low beeps** (689 Hz) follow, one per 100 cycles per sample (3: 300–399) |
| `OPZ_DIAG_STACK=N` | plays as built; the bottom N bytes of the OS's interrupt stack (8 KB of L1 under `0x11801FF8`) are painted before each call and read back after it, nested interrupts during the call included (N = 1024: about 10 cycles per sample); one of them used, or a call starting within them: **high beeps** (2.8 kHz), one per 256 bytes left, at least one |
| `OPZ_DIAG_OS` | the whole engine at `-Os`: room for a wrapper in a full slot (slower C, the asm as it is) |

`OPZ_DIAG_TRIP` and `OPZ_DIAG_STACK` combine, on effects and instruments. After a trip the beeps come in groups of 0.17 s every 5.4 s until the OP-Z restarts. An effect stays off: with the plug selected, the beeps are its return (on master each beep replaces the mix; the mix plays between). An instrument plays on, each of its sounding voices adding the beeps at -30 dBFS: play a note to hear them. The wrapper takes 190 bytes (`OPZ_DIAG_TRIP`) to 320 (both): a full slot needs `OPZ_DIAG_OS` too, which slows every loop (ph3 v16: 9,792 of 10,240 bytes with both watches, but 1.9 times the cycles, mean 257 per sample instead of 140), so the watch then times a heavier engine than the one it stands for. Each engine also offers `<NAME>_NO_ASM` (the C references, the same bits). Read the device's cost with `OPZ_DIAG_TRIP` set low (it trips on the first block: the beeps count it).

**The OS's log, live:** `npm run opz -- log --debug --verbose --out FILE` puts the OP-Z in debug mode (its USB device comes back with a serial port) and prints every line the OS logs: engine load errors (`dlm: …`), the overload killer (`cpu overload: kill notes`), and the last lines before a hang. Notes and plug changes log nothing, and an engine can't log yet. After a reboot, `npm run opz -- log --symbolize crash01.log` (update mode's `systeminfo/`) names the engine, function and instruction the exception hit, from the engine's `build/` (right only if the OP-Z runs that build). Details: [dev/docs/device.md § Live log](../docs/device.md#live-log-over-usb-debug-mode).

## Manifest and presets

`plug.json` is an `EngineManifest` and `presets.json` a `Preset[]` (both in `packages/core/src/engine/manifest.ts`; `validateManifest` and `validatePresets` in `validate.ts`). Plug ids: zoon's 62000–62999; `opz new` picks one and the engine keeps it after install (the OP-Z updates a plug in place only under its id). A never-installed engine parked under `dev/engines/inactive/` releases its repository plug-id allocation. A release (`opz release`, `opz catalog`) needs a `doc` block for the app's engines page and an `icon.svg` (tweaks may stay): [engines/README.md § The engines page](../../engines/README.md#the-engines-page). `engine_version` and `plug.version` are one byte on the device: keep them below 128 and raise both with every binary change, or the OP-Z keeps the old one. Flags: `0x01` insert-type FX, `0x04` the engine filters itself (the knobs are yours), `0x08`/`0x10` P1/P2 bipolar (an LED cue only), `0x20` an FX1/FX2 effect gets the sends squared (as TE's delay); never `0x02`. A preset is `slot` (synth track: 0 bass, 1 lead, 2 arp, 3 chord; drums and effects 0), `index` 0–13 (index 0 is what a track gets when it switches to the plug), an 11-character `name`, `default_octave` −4…4 and the 18 parameter bytes in `params` order. Bytes 13–16 are the LFO (TE's "no LFO": 128, 100, 255, 0), except in **slot 2 (arp)**, where they are the arpeggiator: **127, 0, 0, 0** (TE's 1/16, manual, style 1, range 0; `opz check` warns about the LFO's bytes there).

## Tweaks

An engine has two knobs, but many numbers behind them (voice count, curves, ranges). **Tweaks** are those numbers, tuned by ear in the lab (`npm run lab`) while the engine plays, then frozen into the device build. List them in `plug.json` (at most 32, integers):

```json
"tweaks": [
  { "name": "voices", "default": 7, "min": 1, "max": 9, "unit": "saws", "description": "saws per voice" },
  { "name": "phase", "default": 0, "min": 0, "max": 1, "labels": ["free", "reset"] }
]
```

`name` (lowercase, digits, `_`), `default`, `min`, `max` are required; `step`, `unit`, `labels` (one per value), `decimals` (0–3: `2200` with 1 reads `220.0`) and `description` only change how the lab shows them. Read them through [include/opz_tweak.h](include/opz_tweak.h):

```c
#include "opz_tweak.h"
int32_t n = opz_tweak(OPZ_TWEAK_VOICES);   /* per block or per note, never per sample */
```

The dev CLI generates `opz_tweak_defs.h` (`OPZ_TWEAK_<NAME>` indices and the defaults) into `build/gen/` before every build. On the OP-Z and in opzsim `opz_tweak()` is the default, a constant the compiler folds: no memory, no cycles, and golden renders don't move when you play with the lab. In the lab's WebAssembly build (`-DOPZ_TWEAKS_LIVE`, `opz wasm`) it reads a table the page writes (`ws_tweak`). Two rules follow: derive everything the sample loop needs from tweaks per block (a live value is a memory load, and a division computed from it is a division on the device too), and accept every value from `min` to `max`. P1 and P2 can act as macros over tweaks (P1 sweeps a range whose ends are tweaks). When the sound is right, the lab writes the values back into `plug.json` as the new defaults; re-run `opz sim` and `opz golden` (the device sound changed). A release may keep them (their defaults are the device's constants) or bake them in: replace each `opz_tweak()` with its constant and drop `"tweaks"` (the goldens must not move).

## Tables

When the hidden numbers come in rows (one sound per key, a waypoint per model…), list them as a **table** in `plug.json` `"tables"` (at most 4 tables, 32 columns and 128 rows each, 1,024 cells per table, 2,048 in all):

```json
"tables": [
  {
    "name": "kit",
    "description": "one sound per key",
    "follow": "key",
    "rows": ["deep kick", "punch kick"],
    "columns": [
      { "name": "model", "min": 0, "max": 5, "labels": ["kick", "snare", "clap", "tom", "hat", "perc"] },
      { "name": "hz", "min": 20, "max": 5000, "unit": "Hz" },
      { "name": "tone_t", "min": 1, "max": 30000, "unit": "ms", "decimals": 1 }
    ],
    "values": [
      [0, 45, 2200],
      [0, 55, 900]
    ]
  }
]
```

`name` as a tweak's (`tweak`, `table` and `col` are reserved), one label per row, the columns as tweaks without a default, `values[row][column]` within each column's range; `description` and `follow` only change the lab: with `"follow": "key"` it shows the row of the last drum key played, `(note − 53) mod 24` (at least 24 rows; rows past 24 from its row menu), else a row menu. Read a cell through [include/opz_tweak.h](include/opz_tweak.h):

```c
#include "opz_tweak.h"
int32_t hz = opz_table(KIT, key, HZ);                    /* table "kit", column "hz" */
int32_t v = opz_table_at(KIT, key, OPZ_COL_KIT_TONE_T);  /* the column as a number, for a loop */
```

The dev CLI generates the sizes (`OPZ_TABLE_KIT_ROWS`, `_COLS`), the column indices (`OPZ_COL_KIT_HZ`) and the values into the same `opz_tweak_defs.h`. On the OP-Z and in opzsim a table is a constant array in the slot (`int8_t` or `int16_t` when every column's range fits, else `int32_t`): no more than the C table it replaces, no cycles beyond the load. In the lab it is live (`ws_table`): the **tables** section shows a row's columns as knobs, edits reach the engine at its next `opz_table()`, and **save as defaults** writes the values back into `plug.json` (each row on one line). The same rules as tweaks follow: read cells per note or per block, accept any value in a column's range, and keep the row below `_ROWS` yourself (`render` can run while `onNoteOn` is half done). Changed values change the device's sound: `opz sim`, listen, `golden`, `check`, `crashcheck` and `cycles` again. [engines/tonic](../../engines/tonic) keeps its kit and its P2 paths in two tables.

## Sources

This SDK started from third-party code under the MIT license ([THIRD_PARTY_NOTICES.md](../../docs/THIRD_PARTY_NOTICES.md)) and is checked against the OP-Z firmware and hardware. No teenage engineering code, engines, firmware or data.
