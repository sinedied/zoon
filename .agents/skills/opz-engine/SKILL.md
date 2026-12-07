---
name: opz-engine
description: >-
  Use when creating, changing, testing or releasing an OP-Z sound engine in the zoon repo: a synth (bass, lead,
  arp, chord), drum (kick, snare, perc, sample) or effect (fx1/fx2, tape, master), its DSP in
  engines/<name>/, presets, scenarios and golden renders, the Blackfin build, crash check and cycle
  count, its status (in development, experimental, released), or releasing it to the app's catalog and engines page.
  Triggers: "new synth", "new fx/effect engine", "make a drum engine",
  "port this DSP to the OP-Z", "more knobs/extra parameters than P1 and P2", "engine crashes/too slow/over budget",
  "engine sounds gritty/quantized/buzzes", "release engine",
  `npm run opz -- new|sim|golden|check|build|crashcheck|cycles|release|catalog|log`. Do not use for the web app UI
  (engines page code included), backups/restores or app installs, the @zoon/core device
  package, firmware dumps or custom firmware (CFW), an engine's doc block or icon (opz-engine-docs), or
  reworking an engine's README and comments (opz-engine-cleanup).
compatibility: Node 24+, Apple clang + make (simulator), Blackfin toolchain in ~/opt/bfin-elf for device steps (dev/toolchain/setup.sh).
---

# OP-Z engine

An engine is fixed-point C that the OP-Z loads at a fixed address and calls per 64-frame block. A mistake doesn't
fail a build, it reboots the user's OP-Z. Every step below is a gate; run them in order from the repo root.

## Procedure

1. **Scaffold, never hand-pick ids or slots.** `npm run opz -- new <name> --kind synth|drum|fx` (add `--dry-run` to
   preview, `--size 10` if the code won't fit 5 KB). It picks a free plug id and memory slot; keep both once installed,
   records the slot in `dev/sdk/memory-slots.md` and adds an `in development` row to the status table of
   `engines/README.md`. Name: lowercase, digits, `_`; never a TE engine name.
   An effect made for the tape track: `--kind fx --tape` (trackmask 0x400, `"tape": true`, a tape scenario); for the
   master track: `--kind fx --master` (the master template: in place, trackmask 0x800, `"master": true`).
   Test engines (`dev/engines/test/`) are the exception: they share the probe identity (AGENTS.md), never `opz new`.
2. **Before writing DSP, read [references/kinds.md](references/kinds.md)** for the rules of the engine's kind, and
   the matching sections of `dev/docs/engines.md` (Entry points, Instruments or Effects, Parameters, Rules) when you
   need a signature, a callback or a sequencer key; `dev/docs/host.md` for what the OS does with each parameter.
   If the engine needs more controls than P1/P2 (hidden knobs, repurposed pages, notes as control), read
   [references/extra-params.md](references/extra-params.md) first. If it has a compressor, limiter, drive or make-up,
   gains that move every block or long quiet tails, read [references/dynamics.md](references/dynamics.md) first.
   Start from the generated `<name>.c`; keep its structure, its contract code (P1/P2 read every block,
   `updateParametersADSR` every block, `opz_voice_gains` for level/pan/velocity) and the `_Static_assert` on the
   state size.
3. **Describe the sound in scenarios** (`tests/*.scn`, format in `dev/sim/README.md`): notes, P1/P2 sweeps, the
   extremes (all params 0 and 255, lowest/highest notes), with `expect` lines. Edit `plug.json` (summary,
   parameter names, flags), `presets.json` (18 bytes each; slot 0 index 0 at least; in a slot-2 (arp) preset bytes
   13–16 are the arpeggiator: 127, 0, 0, 0 = TE's 1/16, manual, not the LFO's 128, 100, 255, 0; synths: 4 per
   track with FX sends and a showcase lead, [references/kinds.md](references/kinds.md) § Synth) and `README.md`, the
   engine's short card (`engines/README.md` § Folder layout: title, status badge, a one- or two-sentence description,
   the catalog's). The design, its numbers and the CPU go in `<name>.c`'s header, in the code's own words. Neither
   repeats `plug.json` (names, flags, versions, tweak meanings) or `presets.json`: copies drift.
4. **Iterate in the simulator:** `npm run opz -- sim engines/<name>` (renders in `engines/<name>/build/sim/renders/`,
   ABI and contract checks fail the run), fix, repeat. To hear it as the OP-Z plays it (track filter, sends, FX1
   delay, FX2 reverb, master), add `--chain` (renders `<scenario>.chain.wav`) or a scenario with `chain on`. When the
   sound is intended:
   `npm run opz -- golden engines/<name>`.
5. **Gate:** `npm run opz -- check engines/<name>` must pass (manifest, scenarios, goldens, device build + verify).
6. **Device safety:** `npm run opz -- crashcheck engines/<name> --full` must end with 0 errors;
   `npm run opz -- cycles engines/<name>` must stay within budget (instruments ≤ 150 cycles/sample/voice target,
   167 hard; effects ≤ 150 cycles/sample target, **200 at the worst**; tape effects: as low as you can, and 200 at
   most with the device's cold code cache counted (`references/kinds.md`); master
   effects ≤ 116 in every block, what TE's chorus costs there, a full-scale input included; see
   `dev/docs/cpu.md`). Report both numbers and write them in `<name>.c`'s header: each mode's steady and worst-block
   figures, "measured on version N's code", any budget exception the user granted. `opz cycles` plays effects at
   every FX key (knobs moving, a random walk,
   a wake from sleep); an instrument in the mode it starts in: force the others (`--define` a macro your code tests)
   to measure every one. Let effects settle (warm-up, ramps) before reading a steady figure. For effects it also prints
   a **pool** line (the accesses per block to the `memRequest` pool, in external memory, which the cycles don't time)
   and a **pool writes** line: over 16 KB of lines written in one block, the first ones after `init` included, fails.
   That is a bulk clear or copy in `renderFX` (`space` clearing 64 KB a block hung an OP-Z): clear in `init`, up to an
   FX2 pool, as TE's reverbs do, or read lines as silence until written (dev/docs/cpu.md § Effects' memory).
   **A freeze no case reproduces** (buzz, frozen unit, no log: a hang, never a crash): soak it,
   `npm run opz -- crashcheck engines/<name> --soak 1000000` (random latches, knobs, steals, glides and half-written
   states on every track at once, every check on every call; a case that stops printing is a hang). It reports the
   costliest render and block with a `--soak B --seed S` replay; force each mode in a copy as for `cycles`
   (dev/sim/README.md § The soak). Exit code 3 = no toolchain: run `dev/toolchain/setup.sh` once (~6 min), then retry.
7. **Try it on an OP-Z (only if the user asks):** `npm run opz -- build engines/<name>`, then `npm run dev`: the dev
   app embeds engines from `build/`. Back up (device page), then install it from the sounds below. Tell
   the user to test in a spare project, never the one the OP-Z starts with. **An update to an engine already on the
   OP-Z runs only after a restart**: until then the old code plays, and a test proves nothing (ph3's "v2" test ran
   v1). Once it has played on an OP-Z, set its status row and its README's badge to `experimental` (by hand; `opz
   check` warns when they disagree) and start its `CHANGELOG.md`: a brief line per `plug.version`, what a player
   hears changed, newest first.
   **Watch it live:** `npm run opz -- log --debug --verbose --out <file>` (debug mode: the OP-Z re-enumerates once
   with a serial port) prints the OS's log as it happens: engine load errors, the overload killer, the last lines
   before a hang; notes and plug changes log nothing.
   **If the OP-Z freezes or reboots:** power off with the knob, power on holding SCREEN (update mode; its disk is
   "OP-Z" or "OP-Z Boot") and copy `systeminfo/` read-only, changing nothing. `crash0N.log` exists only after a reboot
   (an exception): `npm run opz -- log --symbolize <crash01.log>` names the engine function and instruction of
   `RETX` from `build/`; a hang leaves no line there. `system.log` lists each boot (`create task main_task`) and each installed
   file with its CRC-32 (`Download complete: …/engines/<name>.engine`, then `crc: <hex>`): compare it with the zlib
   CRC-32 of `build/<name>.engine` to know which build ran in each session before suspecting any code.
   To bisect on the unit, build variants with `opz build --define NAME[=V]` (an asm path off, a key forced, a meter
   lit on the OP-Z), each with its versions raised; `opz cycles --define` times the same variant. No engine code is
   needed for the first rounds: `OPZ_DIAG_TRIP=N` and `OPZ_DIAG_STACK=N` on any engine (beeps when the unit's cost or
   interrupt stack goes past N; add `OPZ_DIAG_OS` when the slot is full), `OPZ_DIAG_BYPASS` on an effect (the plug
   does nothing); dev/sdk/README.md § Diagnostic builds.
8. **Release (only when asked, once validated on hardware):** if it has tweaks, **ask the user** whether to bake them
   into the code (constants, drop `"tweaks"`: the goldens must not move) or keep them (allowed: their defaults are the
   device's constants). Write plug.json's `"doc"` and an original `icon.svg` with the **opz-engine-docs** skill
   (`.agents/skills/opz-engine-docs/`); the icon goes on its own line above the README's title
   (`<img src="icon.svg" width="80" alt="">`). Then `npm run opz -- release engines/<name>` (both table rows and the
   README's badge `released`; the
   plug id never changes, so the build tried on an OP-Z updates in place), write the `opz cycles` figure in that row's CPU, `build` again and
   `npm run opz -- catalog engines/<name>` (release checks, copies `build/` → `dist/` and writes `dist/<name>.wasm`,
   what the engines page's **try** plays; it needs the WebAssembly toolchain). Preview the entry with
   `npm run dev` at `http://localhost:5190/#/engines/<name>` and try it there. Commit the engine folder including `dist/`, `icon.svg`
   and `tests/golden/`, plus `dev/sdk/memory-slots.md` and `engines/README.md`, as `feat(engines): add <name>`.
9. **Changing a released engine:** raise `engine_version` and `plug.version` together (both < 128) for every binary
   change, re-run steps 4–6, `build`, `catalog`, keep its doc and CPU figures (status row, `.c` header) true, add its
   `CHANGELOG.md` line, and commit as
   `feat(engines): <name> v<n>` or `fix(engines): …`.

Done = check, crashcheck and cycles pass, goldens committed, README card and presets written (CHANGELOG once it has
played on an OP-Z), numbers reported and in the `.c` header, the
lab opened on the engine (`http://localhost:5192/?engine=<name>`), changes committed.

## Gotchas

- **Integers only:** no float, libc, heap or 64-bit maths; no division in the sample loop (precompute per block).
  Q31 audio via `opz_mul_q31`/`opz_add_q31`; saturate, never wrap.
- **Instruments add into `out`; effects write all 128 values of `out`.** Swapping these is the classic silent or
  doubled-audio bug the simulator flags.
- **The OS never applies pan or level** (`params[10]`, `[11]`): instruments apply them with velocity
  (`opz_voice_gains`), effects as the wet return's balance and level (`opz_balance`; on FX1/FX2 the OS pins them
  to centre and full, only the LFO moves them). Effects output wet only; the
  dry signal is the OS's (FX byte 12). An engine that omits its level/pan gains has dead mix knobs.
- **Contract warnings** (`opz sim`): P1/P2, level, pan, velocity or pitch that change nothing, a skipped
  `updateParametersADSR`, a read of a host parameter or of the filter knobs without flag `0x04`. Fix the engine; only
  if the behaviour is intended, list it in the scenario with `allow p1|p2|level|pan|pitch|velocity|filter|host|env`.
- **An instrument's `onNoteOn` calls no OS callback but `getSample`** (no `sequencerGetValue`, no envelope calls):
  it runs in a task or inside a stolen voice's render. Read the sequencer and drive the envelope in `render`. `ph3`
  v1 read the sequencer from `onNoteOn` and hung the OP-Z twice (frozen screen, a buzz, no log); the same code with
  the reads moved to `render` plays. `opz sim` and `opz crashcheck` fail on it. Keep it to the voice's own state:
  bonze v9 built its track's shared coefficients there and hung the same way; in `render` they play. Effects may call
  the sequencer there (TE's delay does).
- **Clicks on the OP-Z, not in the lab:** a sequencer steals (every overlapping note on a mono track), kills
  (pattern changes), switches mid-note and latches (a note jumps every sounding voice of its track to its bytes).
  Fade after any drive or clip once the key is up, dip an algorithm switch, rescale per-block-scaled states, reset
  per-note states in `render` on the note's first block, never after `onNoteOn`'s last store, ease a drive's latch
  jumps on sounding voices ([references/kinds.md](references/kinds.md) § Synth; `ph3` v7, v9).
- **Grit, buzz, distortion or thin hits:** a truncated gain ramp steps at every block (a 689 Hz buzz), a
  detector, cap or shift taken from one block's peak follows a low sound's wave (a 3rd harmonic, a clipped hit), a
  16-bit stage under make-up turns to grit, a retrigger added to a ring can cancel it. Rules and measures:
  [references/dynamics.md](references/dynamics.md) (`otoh` v5–v12, `nioh` v3–v5).
- **An engine with flag `0x04` (it filters itself) wants a track of its own:** the OS doesn't skip its filter by the
  plug playing but by the last plug switch on a voice of the track, so on a track another engine uses in some pattern
  the OS filter can stay on over the engine after a pattern change (double resonance, clicks: `ph3`). Not fixable
  from the engine; say so in its `doc` notes with opz-engine-docs (dev/docs/host.md § The instrument track after
  the engine).
- **A track often starts without your preset:** switching to the plug recalls the pattern's stored sound for it,
  else applies preset index 0, else the OS's fallback bytes. Installed presets live in RAM, so after every restart
  the fallback is what a fresh pattern gets: drums P1 127, P2 0, attack 0, **decay 0, sustain 255**, release 0;
  synths P1 0, P2 0, attack 1, decay 20, sustain 255, release 60 (both level 128, filter and pan 127, LFO off;
  dev/docs/content.md § Presets). Make those bytes play a usable sound, not an extreme: nioh and otoh play their
  crunch drive at their shortest decay there.
- **State ≤ 280 B per voice, ≤ 200 B per FX track.** Larger buffers: FX ask via `memRequest`; instruments use a
  static pool shared by every voice and track.
- **An effect's pool can turn to zeros between two renders, without `init`** (a third STOP press: the OS memsets
  every FX pool while effects render on). Keep pointers, positions and modes in the state, or mark the pool and touch
  nothing there while a mark is gone ([references/kinds.md](references/kinds.md) § Effect; `space` v10 rebooted the
  OP-Z, v11 survives). `opz crashcheck` zeroes it under every effect.
- **Master is in place:** `renderFX` gets `out` = NULL there (writing it crashes the OP-Z at every load of the
  project that picks the plug). Only `--master` engines (`"master": true`, trackmask `0x800`, from the master template)
  go there, on master slots 2–10; their CPU limit is TE's chorus's 116 in every block, and P1 0 should be a bit-exact
  bypass. Read [references/kinds.md](references/kinds.md) § Master track; `engines/push` is the worked example.
  Proven on hardware with `push` (H-R1); a new master effect still gets checklist #9.
- **Tape:** an FX may run on the tape track; set `"tape": true` and include bit `0x400` in
  `trackmask`. Only effects; never synths or drums. It **adds** to the marked tracks unless it sets the ducker, which
  the OS applies one block late and clears only at boot: write it **every block** (0 to add). Ignore note 255 (the
  plug being selected). **P2 always shows the centre cue on the tape, P1 never** (whatever flags `0x08`/`0x10`
  say): put a two-sided control on P2, neutral at 128, give P1 only one-way or zoned controls, and let a one-way P2
  still do something useful at its centre. Read [references/kinds.md](references/kinds.md) § Tape track;
  `engines/gater` is the worked example. Scenarios: `track tape`, `tape TRACK…`, `chain on`, `expect ducker`; the lab
  has a tape block. Proven on hardware with `gater` (H-R2); a new tape effect still gets checklist #6.
- **Goldens are promises:** never re-run `golden` just to make `check` pass; only when the sound change is meant.
- **Goldens never run inline asm:** they render the C fallback of a `#if defined(__bfin__)` block. After writing
  asm, compare `opz cycles --json`'s `outHash` per case with a copy whose asm is turned off (dev/sim/README.md §
  The device bench).
- **A hardware loop's count must never reach 0 or below:** `LSETUP … LC0 = n` runs once at 0 and 2^32 times when n
  is negative, writing through memory until the OP-Z reboots or freezes, where the C twin's `for` just doesn't run
  (`otoh` v1: `m - 3` with `m` 0 on a stale state, found only by `crashcheck --soak`). Guard or clamp every count
  computed at run time. And keep per-note positions true: if `render` returns early once the envelope is idle, advance
  them first, or a render on a half-written note-on replays the hit's first block on spent states.
- **One installed engine per memory slot, forever:** removing a plug never frees its slot on a unit, and two engines
  in one slot overwrite each other. Don't reuse or move an installed/released engine's slot. A never-installed source
  folder in `dev/engines/inactive/` does not reserve its old slot.
- **No version bump = no update:** the OP-Z only re-imports a plug whose version increased; replacing an engine
  that is already loaded also needs an OP-Z restart.
- The simulator's cycle counts are a floor and its fixed-point helpers match the device by design, not by proof:
  leave headroom.
- **Cost must not grow with pitch:** `opz cycles` plays synths up to the top notes, past Nyquist and with the LFO on
  pitch. A per-sample branch on each oscillator wrap (PolyBLEP) runs on every sample up there; find the wraps per
  block instead and fade what the top notes can't afford (`engines/supasaw`, dev/docs/engines.md § CPU budget).

## Lab, tweaks and tables

- **Tune by ear in the lab:** `npm run lab` (one server only: if port 5192 already answers, reuse it) and open
  `http://localhost:5192/?engine=<name>`. It plays the engine's WebAssembly build (`npm run opz -- wasm
  engines/<name>`: the same host code as opzsim, so the same bits) on an OP-Z drawn on screen, with keys, MIDI and
  every track parameter; saving a `.c`, `.h` or `plug.json` rebuilds and hot-swaps it. The listening step, not a
  gate: steps 4–6 still decide.
- **Tweaks** are hidden integer constants listed in `plug.json` `"tweaks"` and read with
  `opz_tweak(OPZ_TWEAK_<NAME>)` (`dev/sdk/include/opz_tweak.h`, details in `dev/sdk/README.md` § Tweaks): live
  sliders in the lab, plug.json's defaults (folded constants) in opzsim and on the device. Read them per block
  or per note, never per sample, and accept every value in `min…max`. P1/P2 may act as macros over them.
- **Tables** are the same for rows of values (one sound per key, a waypoint per model): `plug.json` `"tables"`, read
  with `opz_table(NAME, row, COLUMN)` or `opz_table_at(NAME, row, index)` (`dev/sdk/README.md` § Tables): constant
  arrays on the device, a live table in the lab (its **tables** section; `"follow": "key"` shows the row of the
  drum key played). Keep the row below `OPZ_TABLE_<NAME>_ROWS` and read cells per note or per block.
- **Baking tweaks or tables changes the sound:** after the lab writes new values into `plug.json`, run `sim`,
  listen, `golden`, then `check`, `crashcheck` and `cycles` again (a tweak like a voice count moves the cycle count).
  Moving C constants into tweaks or tables should keep every golden: check it before changing any value.
