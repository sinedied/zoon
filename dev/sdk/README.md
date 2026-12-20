# zoon engine SDK

The C side of zoon's engines: the headers, four templates, the linker script and the memory-slot allocations. They implement the engine ABI of [dev/docs/engines.md](../docs/engines.md) and keep the engine contract of [dev/docs/host.md](../docs/host.md#the-engine-contract) (what the OS does with each parameter, and what every engine must handle). The commands are in [dev/README.md § Building engines](../README.md#building-engines) and `npm run opz -- --help`, the whole procedure in the [opz-engine skill](../../.agents/skills/opz-engine/SKILL.md). The simulator is in [dev/sim](../sim/README.md), the Blackfin toolchain in [dev/toolchain](../toolchain/README.md), the engines in [engines/](../../engines/README.md).

| Path | What |
|---|---|
| [include/opz_engine.h](include/opz_engine.h) | The ABI in C: entry points, callback table, envelope record (level, stage, the gate as `OPZ_ADSR_GATE`), state budgets, export table, Q31 helpers |
| [include/opz_dsp.h](include/opz_dsp.h) | Fixed-point building blocks: parameters, TE's level/pan/velocity gains (`opz_voice_gains`, `opz_balance`), pitch, band-limited saw, sine, triangle, noise, one-pole and state-variable filters, exp2, reciprocal |
| [include/opz_env.h](include/opz_env.h) | Stepping the host's envelopes: ADSR (synth tracks) and the drum envelope (AHD) with zoon's knob mapping |
| [include/opz_shape.h](include/opz_shape.h) | Waveshapers in Q15 for drive and destruction: a 16 × 16 multiply, hard and soft clip, sine folder |
| [include/opz_tweak.h](include/opz_tweak.h) | Hidden tweak parameters and tables: constants tuned live in the lab, compiled to plug.json's values on the device |
| [include/opz_genome.h](include/opz_genome.h) | A genome engine's 32 bytes, different on every OP-Z (plug.json `"genome": true`): the block the install fills with a hash of the unit's serial number ([engines.md § Genome engines](../docs/engines.md#genome-engines)) |
| [templates/](templates/) | `synth`, `drum`, `fx`, and `master` (an in-place effect for the master track, `opz new --master`): `engine.c`, `plug.json`, `presets.json`, `tests/*.scn` with golden hashes, `README.md` |
| [ld/engine.ld.in](ld/engine.ld.in) | Links an engine into its slot window, export table first |
| [versions/](versions/) | Immutable copies of the SDK used to check published engines |
| [memory-slots.md](memory-slots.md) | Slot windows, the slots that are never ours, zoon's range and allocations |

## Release SDKs

The lab and normal commands build with the working SDK. A release can record its SDK as a top-level integer in `plug.json`, for example `"sdk_version": 1`. This is build metadata, not an OP-Z version. `opz release` adds the current number to a community engine on first release. Zoon's own engines need no pin.

`opz community verify` requires a known pin. It rebuilds the engine with that snapshot's headers, linker script and Blackfin flags in `build/verify/<version>/`, leaving the development build and `dist/` alone. To reproduce a step, add `--release-sdk` to `opz build`, `check`, `cycles` or `crashcheck`. This also works on explicitly pinned zoon engines. A missing pin on a zoon engine means the working SDK.

The `.engine` must still match byte for byte. The compiler, simulator, bench and safety checks stay current. The player links the engine with today's host and, for effects, its source synth. Different `.wasm` bytes are a warning, not a reason to republish an old engine.

**Publishing an update:** `opz catalog` and `opz wasm --dist` require the current SDK for pinned engines. `opz catalog engines/<name> --list` reports an outdated pin and the number to use. Only change it when preparing a new release. Raise both device versions for a changed binary, rebuild, test and publish as usual.

**Changing the SDK:** SDK 1 is the published SDK at `354b5714`. SDK 2 includes the genome header and the optimized helpers. For a new version, copy `dev/sdk/include/` and `dev/sdk/ld/` into a new `dev/sdk/versions/<number>/`. In [sdk.ts](../../packages/cli/src/engine/sdk.ts), append the number, flags and digest to `snapshots` and advance `CURRENT_SDK`. If flags change, give the working SDK and the new snapshot a new flags object. Never change a previous snapshot or its flags. Get the working digest from the repo root:

```bash
node --input-type=module -e 'import { sdkDigest, workingSdk } from "./packages/cli/src/engine/sdk.ts"; console.log(sdkDigest(workingSdk))'
```

Run `npm test -- packages/cli/test/engine/community.test.ts` and `npm run opz -- community verify` with the community engines linked. Existing pins and binaries stay as they are.

## The contract in C

What each point of the ABI ([engines.md](../docs/engines.md)) and of the engine contract takes in the SDK. The templates use all of it: start from one.

| Contract point | The SDK |
|---|---|
| The export table: `render` or `renderFX`, never both | `OPZ_EXPORTS_INSTRUMENT()` or `OPZ_EXPORTS_FX()` on the engine's last line |
| State: 280 bytes per voice, 200 per FX track (rule 8), cleared in `init` | `OPZ_VOICE_STATE_BYTES`, `OPZ_FX_STATE_BYTES` with the templates' `_Static_assert`, `opz_clear(state, bytes)` (a loop the compiler can't turn into a `memset` call: there is no libc) |
| Parameter words, any value | `OPZ_P_*` indices, `opz_param_from_byte(b)` (a knob byte's word), `opz_param_q31`, `opz_param_u16`, `opz_param_bipolar` (flags `0x08`/`0x10`) |
| Level, pan and velocity (instruments) | `opz_voice_gains`, per block, with `opz_velocity_q31`, `opz_track_gain` and `opz_key_gain` from the note: TE's level × velocity × track × key gains. A full-scale voice then peaks at −8 dBFS at most (level 255, velocity 127, bass) and around −13 dBFS on lead at level 200 (`OPZ_VOICE_PEAK` is −12 dBFS) |
| An effect's return: TE's balance × level × `gain` | `opz_balance` |
| The envelope, every block | `cb->updateParametersADSR(env, params[2..5])`, then `opz_env_tick` per sample (the record's `OPZ_ADSR_*` fields). Drums: `updateParametersAHD` with `opz_ahd_layout` and `opz_ahd_tick` |
| `pitch` every block, never latched | `opz_note_inc` (a MIDI note's increment, as the OS computes it), `opz_transpose` (per block, saturated below Nyquist), oscillators that take the Q32 increment |
| Q31 maths, saturating, no division per sample (rules 2, 7) | `opz_mul_q31`, `opz_add_q31` and the other `opz_*` helpers, one to six Blackfin instructions each where a plain `(int64_t)a * b` is a slow library call. `opz_recip_q31` and `opz_div_one_by` per block |
| Sequencer keys | `OPZ_SEQ_KEY(id, index)` with `OPZ_SEQ_TEMPO`, `OPZ_SEQ_PLAYING`, `OPZ_SEQ_STEP`, `OPZ_SEQ_TICK`, `OPZ_SEQ_FX_TIMING`, `OPZ_SEQ_HAS_FX_TIMING`, `OPZ_SEQ_TAPE_DUCKER`, `OPZ_SEQ_TAPE_FREEZE`. The tape's ducker: `sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), v)` every block |
| A plug switch on an FX, tape or master track | `onNoteOn(OPZ_NOTE_PLUG_SWITCH, …)`: ignore notes above 127 |
| Effects' pools (request FX1's, clamp by `track`) | `OPZ_FX1_POOL_BYTES`, `OPZ_FX2_POOL_BYTES`, `OPZ_TAPE_POOL_BYTES`, `OPZ_MASTER_POOL_BYTES` |
| Drum keys and pitch | `OPZ_DRUM_FIRST_KEY` (53), `OPZ_DRUM_UNITY_PITCH` (1024) |

Worked examples beyond the templates: [engines/gater](../../engines/gater) on the tape, [engines/push](../../engines/push) on master.

## Engine file

`opz build` compiles the engine with `bfin-elf-gcc` ([flags](../toolchain/README.md#code-generation)), links it into its window ([ld/engine.ld.in](ld/engine.ld.in): the linker refuses an overflow and `opz build` prints the usage) and packs the ELF into the LDR stream the OS loader reads, with `packages/core/src/engine/ldr.ts` (the app uses it too). The stream's format and the loader's checks: [dev/docs/engines.md § File format and loader](../docs/engines.md#file-format-and-loader). `verifyEngine(bytes, manifest)` runs the same checks plus zoon's slot rules (`opz verify`).

## Diagnostic builds

For an engine that freezes or reboots an OP-Z, `opz build --define NAME[=V]` (and `opz cycles` and `opz crashcheck --define`) builds variants without touching the engine's code. The normal build is byte for byte the same. Each variant is a binary change: raise `engine_version` and `plug.version` before installing it, and restart the OP-Z.

| Define | The plug on the OP-Z |
|---|---|
| `OPZ_DIAG_BYPASS` | effects: is there and does nothing: `init` and `renderFX` return at once (FX: silent return, master: the mix untouched). A freeze then is the OS's or the plug's, not the engine's code |
| `OPZ_DIAG_TRIP=N` | plays as built, each `renderFX` or `render` (each voice's) timed with the cycle counter. The first call over N cycles per sample trips: **low beeps** (689 Hz) follow, one per 100 cycles per sample (3: 300–399) |
| `OPZ_DIAG_STACK=N` | plays as built. The bottom N bytes of the OS's interrupt stack (8 KB of L1 under `0x11801FF8`) are painted before each call and read back after it, nested interrupts during the call included (N = 1024: about 10 cycles per sample). One of them used, or a call starting within them: **high beeps** (2.8 kHz), one per 256 bytes left, at least one |
| `OPZ_DIAG_OS` | the whole engine at `-Os`: room for a wrapper in a full slot (slower C, the asm as it is) |

`OPZ_DIAG_TRIP` and `OPZ_DIAG_STACK` combine, on effects and instruments. After a trip the beeps come in groups of 0.17 s every 5.4 s until the OP-Z restarts. An effect stays off: with the plug selected, the beeps are its return (on master each beep replaces the mix, the mix plays between). An instrument plays on, each of its sounding voices adding the beeps at -30 dBFS: play a note to hear them. The wrapper takes 190 bytes (`OPZ_DIAG_TRIP`) to 320 (both): a full slot needs `OPZ_DIAG_OS` too, which slows every loop (ph3 v16: 9,792 of 10,240 bytes with both watches, but 1.9 times the cycles, mean 257 per sample instead of 140), so the watch then times a heavier engine than the one it stands for. Each engine also offers `<NAME>_NO_ASM` (the C references, the same bits). Read the device's cost with `OPZ_DIAG_TRIP` set low (it trips on the first block: the beeps count it).

The OS's own log, live over USB, and the crash log's symbols (`opz log --symbolize`, right only if the OP-Z runs that build): [dev/docs/device.md § Live log](../docs/device.md#live-log-over-usb-debug-mode).

## Manifest and presets

`plug.json` is an `EngineManifest` and `presets.json` a `Preset[]` (both in `packages/core/src/engine/manifest.ts`, `validateManifest` and `validatePresets` in `validate.ts`). Plug ids: zoon's 62000–62999. `opz new` picks one and the engine keeps it after install (the OP-Z updates a plug in place only under its id). A never-installed engine parked under `dev/engines/inactive/` releases its repository plug-id allocation. A release (`opz release`, `opz catalog`) needs a `doc` block for the app's engines page ([format](../../.agents/skills/opz-engine-docs/references/doc-format.md)) and an `icon.svg` (tweaks may stay). `engine_version` and `plug.version` are one byte on the device: keep them below 128 and raise both with every binary change, or the OP-Z keeps the old one. Flags: `0x01` insert-type FX, `0x04` the engine filters itself (the knobs are yours), `0x08`/`0x10` P1/P2 bipolar (an LED cue only), `0x20` an FX1/FX2 effect gets the sends squared (as TE's delay), never `0x02`.

An effect offered on the tape track declares `"tape": true` with trackmask bit `0x400` (`opz new <name> --kind fx --tape`), one for the master track `"master": true` with bit `0x800` (`--master`, the in-place template). A tape effect may give an optional `"pattern"` (up to 16 steps, each a tape key 0–23 or `null`): the 16-step grid zoon starts with, in the lab and on the app's engines page. The device never reads it, and the lab's **save as default** writes it. Give one to an effect that only shows itself from a sequence, as gater's trance gate.

A preset is `slot` (synth track: 0 bass, 1 lead, 2 arp, 3 chord, drums and effects 0), `index` 0–13 (index 0 is what a track gets when it switches to the plug), an 11-character `name`, `default_octave` −4…4 and the 18 parameter bytes in `params` order. Bytes 13–16 are the LFO (TE's "no LFO": 128, 100, 255, 0), except in **slot 2 (arp)**, where they are the arpeggiator: **127, 0, 0, 0** (TE's 1/16, manual, style 1, range 0, and `opz check` warns about the LFO's bytes there).

## Tweaks

An engine has two knobs, but many numbers behind them (voice count, curves, ranges). **Tweaks** are those numbers, tuned by ear in the lab (`npm run lab`) while the engine plays, then frozen into the device build. List them in `plug.json` (at most 32, integers):

```json
"tweaks": [
  { "name": "voices", "default": 7, "min": 1, "max": 9, "unit": "saws", "description": "saws per voice" },
  { "name": "phase", "default": 0, "min": 0, "max": 1, "labels": ["free", "reset"] }
]
```

`name` (lowercase, digits, `_`), `default`, `min`, `max` are required. `step`, `unit`, `labels` (one per value), `decimals` (0–3: `2200` with 1 reads `220.0`) and `description` only change how the lab shows them. Read them through [include/opz_tweak.h](include/opz_tweak.h):

```c
#include "opz_tweak.h"
int32_t n = opz_tweak(OPZ_TWEAK_VOICES);   /* per block or per note, never per sample */
```

The dev CLI generates `opz_tweak_defs.h` (`OPZ_TWEAK_<NAME>` indices and the defaults) into `build/gen/` before every build. On the OP-Z and in opzsim `opz_tweak()` is the default, a constant the compiler folds: no memory, no cycles, and golden renders don't move when you play with the lab. In the lab's WebAssembly build (`-DOPZ_TWEAKS_LIVE`, `opz wasm`) it reads a table the page writes (`ws_tweak`). Two rules follow: derive everything the sample loop needs from tweaks per block (a live value is a memory load, and a division computed from it is a division on the device too), and accept every value from `min` to `max`. P1 and P2 can act as macros over tweaks (P1 sweeps a range whose ends are tweaks). When the sound is right, the lab writes the values back into `plug.json` as the new defaults. Re-run `opz sim` and `opz golden` (the device sound changed). A release may keep them (their defaults are the device's constants) or bake them in: replace each `opz_tweak()` with its constant and drop `"tweaks"` (the goldens must not move).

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

`name` as a tweak's (`tweak`, `table` and `col` are reserved), one label per row, the columns as tweaks without a default, `values[row][column]` within each column's range. `description` and `follow` only change the lab: with `"follow": "key"` it shows the row of the last drum key played, `(note − 53) mod 24` (at least 24 rows, rows past 24 from its row menu), else a row menu. Read a cell through [include/opz_tweak.h](include/opz_tweak.h):

```c
#include "opz_tweak.h"
int32_t hz = opz_table(KIT, key, HZ);                    /* table "kit", column "hz" */
int32_t v = opz_table_at(KIT, key, OPZ_COL_KIT_TONE_T);  /* the column as a number, for a loop */
```

The dev CLI generates the sizes (`OPZ_TABLE_KIT_ROWS`, `_COLS`), the column indices (`OPZ_COL_KIT_HZ`) and the values into the same `opz_tweak_defs.h`. On the OP-Z and in opzsim a table is a constant array in the slot (`int8_t` or `int16_t` when every column's range fits, else `int32_t`): no more than the C table it replaces, no cycles beyond the load. In the lab it is live (`ws_table`): the **tables** section shows a row's columns as knobs, edits reach the engine at its next `opz_table()`, and **save as defaults** writes the values back into `plug.json` (each row on one line). The same rules as tweaks follow: read cells per note or per block, accept any value in a column's range, and keep the row below `_ROWS` yourself (`render` can run while `onNoteOn` is half done). Changed values change the device's sound: `opz sim`, listen, `golden`, `check`, `crashcheck` and `cycles` again. [engines/tonic](../../engines/tonic) keeps its kit and its P2 paths in two tables.

## Sources

This SDK started from third-party code under the MIT license ([THIRD_PARTY_NOTICES.md](../../docs/THIRD_PARTY_NOTICES.md)) and is checked against the OP-Z firmware and hardware. No teenage engineering code, engines, firmware or data.
