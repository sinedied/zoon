# Open questions

What zoon doesn't know yet about the OP-Z, with the evidence so far. The checks a person runs on a unit are listed in [checklist.md](checklist.md), the longer ones described under [Procedures](#procedures). Ids (Q-NN, Q-Z*, H-xx) stay the same so evidence can be traced: a settled id moves to [Retired ids](#retired-ids) with where its answer lives. Labels: [README](README.md#evidence-labels).

## Open

| Id | Question | Evidence so far | Settled by |
|---|---|---|---|
| **Q-39** | What happens when a write reloads the project open on the device (playback, current pattern, unsaved edits, its own save afterwards)? | after `loadProject` the write calls `0x80108644`, `0x801091ac` [code], unsaved edits likely lost [inferred]. zoon's restore writes it last today, with a warning ([content.md](content.md#project-files) rule 2) | [#3b](#3-restore-projects-over-the-file-service) |
| **Q-48** | Does the bootloader refuse a patched `os.ldr` (a CRC compared with a stored value), and which write route works? Does reinstalling TE's `.zfw` recover a unit after a bad `os.ldr`? | [firmware.md § CFW approach](firmware.md#cfw-approach) | Ghidra on `bootloader.ldr`, then a spare unit only |
| **Q-50** | Which bytes of a never-used pattern make the OS drop a written pattern? | patterns built on a device-written copy load, on a never-used one they stay dark [proven] ([content.md](content.md#project-files) rule 1) | bisect on a disposable project (a used pattern's copy, then change byte ranges) |
| **Q-24** | Why did a crash leave no `crash0N.log`, and does a crash dump reach the live log port? | `system.log` stopped, the unit rebooted, no exception line [proven, once]. The handler copies the port's ring into the crash record and restarts [code `0x8002c472`]: probably not [inferred] ([KB-7](known-bugs.md#kb-7-a-crash-can-leave-no-crash-log)) | the next crash with `opz log --debug --verbose --out FILE` running |
| — | Does `restart-into-content` switch to content mode on 1.2.45, once (not sticky)? | flag file `contentmode.plz` [code], text commands reach the OS [proven 2026-11-29] | [#1](#1-restart-into-content-switches-to-content-mode) |
| — | Is a MIDI project pull byte-identical to the content-mode file? | both are the last saved file [inferred] | [#2](#2-quick-midi-backup--content-mode-copy-byte-for-byte) |
| **Q-51** | Do staged copies stay in `user/inbox/` after a sync (flash space for big uploads)? | [inferred: they stay] ([device.md](device.md#storage)) | [#7](#7-console-reads-beyond-osldr-opz-firmware-read---experimental-all) |
| — | The file service over Bluetooth: link loss, a cable beside it, hashes against USB | works from a computer and a phone [proven] ([protocol.md](protocol.md#over-bluetooth-ble-midi)) | [#11](#11-the-file-service-over-bluetooth) |
| — | Is the state CRC current after on-device plug changes (a sampler recording, a plug removed)? | recomputed when the OS flags them [code], current after an install and a slot write [proven 2026-12-02] ([protocol.md](protocol.md#file-service-session)) | [#11](#11-the-file-service-over-bluetooth) step 6 |
| **Q-43** | Does content mode check project files on import? | not found in code. The app's disk flows are parked | [#5](#5-full-restore-order-disk-first-eject-then-midi) (device-written files only) |
| — | Do user samples restored through slot folders keep their plug ids? | id = crc32(path) [code], 12 of 12 ids match [proven]. The app's disk flows are parked | [#4](#4-user-samples-restored-through-content-mode-slot-folders-keep-their-plug-ids), [#5](#5-full-restore-order-disk-first-eject-then-midi) |
| — | TE's chain on the emulator, not compared yet: notes through a pattern (the sequencer layer, step-exact timing), pitch bend and FX-track notes, the tape and its ducker, TE's engines against host.md's bench levels | [firmware.md](firmware.md#running-tes-chain-on-an-emulator-reference-renders) | the emulator harness |

## Engine questions

| Id | Question | Blocks | Evidence so far | Settled by |
|---|---|---|---|---|
| **Q-32** | Who reads the tape-freeze byte (`sequencerSetValue(0)`)? | replacement tape engines | `tapetwo` and zoon's tape engines write `!playing` every block, stored in a sequencer field, no reader found in the app or the device OS [code] | A/B with an engine that never writes it |
| **Q-13** | Does mic/line input reach our FX? | FX on external input | yes per manual p.54–55, the input is summed into the FX input buffers [code] | hear it with a zoon FX on FX1 |
| **Q-16 (H-16)** | Are memory slots 90–255 safe? | more engine slots | nothing references `0x81C09000`–`0x826FFFFF` except the content-mode disk [code] | a probe engine with an audible canary in slots 90 and 255 |
| **Q-08** | Do flags `0x04`, `0x08`/`0x10` and `0x20` behave on the device as read? | engine manifests | [code, app + device] ([content.md § Flags](content.md#flags-one-byte-code-q-08)) | one test engine, flags 4 then 24, rollback by version bump. `0x20`: `rebound`'s sends sound squared |
| **Q-ph3** | Why did `ph3` v1 and `bonze` v9 hang the OP-Z (frozen screen, a buzz, no reboot, no log line)? | the mechanism behind rule 6 of [engines.md](engines.md#rules) (the rule stands on the evidence) | [below](#q-ph3-the-onnoteon-freezes) | [below](#q-ph3-the-onnoteon-freezes) |
| **Q-buffer** | Why do `buffer` v6–v13 freeze the OP-Z (a frozen screen, a buzz, no log line)? | how much CPU a tape effect may take, which code a tape effect must avoid | [below](#q-buffer-the-tape-effects-freezes) | [below](#q-buffer-the-tape-effects-freezes) |
| **Q-45/46** | L2 speed for engine data. Tasks' idle time (how far the overload line can move) | CPU mods, faster engines, effects' pool traffic ([cpu.md](cpu.md#effects-memory)) | probe engines built, idle counter read 0 [proven, wrong address?] | a probe engine (`load_probe` was built for Q-46 and removed without a result, git keeps it) |
| Q-35, Q-40, Q-42 | Notes > 127 (garbage `pitch`). Track bytes `+8/+11` (`+5` is most likely the FX timing, [content.md](content.md#project-files)). Chains 14 or 15 | engines and project editing | not yet checked | a hardware check each |

### Q-ph3: the `onNoteOn` freezes

- **ph3 v1** froze in two sessions [proven 2026-11-12, from `system.log`, each install's CRC and the boots: an update to a loaded engine runs from the next boot]. Its `onNoteOn` called `sequencerGetValue` (playing, step, tick, and the tempo across gaps), divided twice and wrote a record the track's voices share. The same code with the calls in `render` played 20 minutes of an accented pattern, and v3 played the pattern that froze v1 [inferred, 2026-11-12]. The getter is straight-line code (a jump table, loads, the tempo's 40–200 clamp, no loop or lock) [code].
- **bonze v9** froze at the first keys of a bass track (mono, legato, release 0, Mantra: a new vowel and rise at every note-on) after every boot, never in the simulator (about 4,200 cases of the device build, which never interrupts a note-on). Its `onNoteOn` called nothing but built the coefficients and rises its track's voices share (hardware loops, and since v9 a switch to a second rise buffer that `render` reads). v10, the same sound with that work in the track's next `render` and every loop and count capped, plays [inferred, 2026-12-01]. v4–v8 did that work in `onNoteOn` too, maybe never with these settings.
- `onNoteOn` runs in a task or inside a stolen voice's `Voice::render` [code]. A voice switching plugs is idle (stage 0, `0x8012e010`) before its pointers change and `init` runs, so no render meets the old plug's state [code].
- **ph3 v13** froze once, rarely, while its knobs were tweaked (no pattern or track change). Its `onNoteOn` makes no OS call and touches only its own voice (unchanged since v9), but a render between its stores could play a block of the new note's model on the last note's states. v14 marks the voice busy first and `render` skips it [inferred, 2026-12-02]. **v16** froze once more, as rarely (a headphone plugged in at that moment: the jack's code touches no engine [code]).
- **The soak** [num, 2026-12-02]: v16's device build ran 4,000,000 blocks (`opz crashcheck --soak`, each of its four models forced, every tweak at its minimum and at its maximum): random latches, knobs and LFO words, 475,000 note-ons with 337,000 steals, 168,000 of them started inside a render as `Voice::render` does, 7,500 on another plug's leftovers with `init` first, 59,000 followed by renders on their half-written states, one track or all four at once sharing the engine's statics. No hang, fault or stray write. The costliest render took 208 cycles per sample, the costliest block 148,000 cycles over 13 voices, half the OS's kill line.
- **ph3 v17–v19 haven't frozen** [proven 2026-12-07]: the rule holds in practice.
- **To settle the mechanism:** a test engine (probe identity) calling `sequencerGetValue` in `onNoteOn` on every note, on a spare unit (it may hang). bonze v9 with only v10's caps (its `onNoteOn` work kept) on the bass track that froze it, to tell the move from the caps. For ph3, a watch build (`OPZ_DIAG_TRIP` and `OPZ_DIAG_STACK`) played until it freezes: beeps through the buzz point at its cost or stack, silence at a hang outside them. It fits with only `render`'s block setup at `-Os` (10,180 of 10,240 bytes, the per-sample loops in their own functions at `-O2`): the same bits, 8 cycles per sample more (`OPZ_DIAG_OS` would cost 1.9 times).

### Q-buffer: the tape effect's freezes

- **The freezes:** v6–v8 mostly on the distortion key with P2 p-locked and two tracks playing, a few seconds in, on every model, TE's FX on or off. Once on v12 (a diagnostic build) on the freq shifter after track, pattern and mute changes. v13 twice, each after minutes of play with the sequencer running and other zoon engines on the other tracks, FX and master: the RAT with P1 moving inside its quarter (no key or model switch), the gater with P1/P2 tweaked and its key struck again. Never with buffer out.
- **Not a hang in its code:** its device build soaked 1.6 M blocks with the distortion forced on each model, v13 200,000 blocks of random events: no hang, fault or stray write [num]. **Not its stack:** v9–v10's watch (`OPZ_DIAG_STACK=1024`) never saw the last KB touched.
- **Its cost on a unit** is about twice the simulator's count, from the cold code cache measured with v11 [proven on a unit, 2026-12-06] ([cpu.md § How the numbers are made](cpu.md#how-the-numbers-are-made)). Counted so, v8's worst blocks took 200–320 by key, against TE's tape's ~25 [num]. v13 fits every key's worst block within 200 a sample with the cold cache counted.
- **A speculative-load hang?** The OS runs with dynamic branch prediction (SYSCFG `0x306`), self-nested interrupts and write-back cacheable data CPLBs over the SPI2, SMC and OTP windows [code]: the setup of a BF707 core hang on wrong-path loads (a published BF707 finding: a load through a P register holding a Q31 value in `0x40000000`–`0x47FFFFFF`, behind a mispredicted branch). P2's centre is such a value (`0x40404040`). v13, every executed branch of every key's cases replayed on its wrong side: no load through a data value within 8 instructions [num].
- **Not its CPU:** v13 froze at 174 (the gater) and 199 (the RAT) a sample with the cold cache counted and 9 pool lines a block, while `orbit` runs 306 on the tape and `space` 532 on FX1/FX2 (225 code lines, 355 pool lines a block), and neither ever froze [num, 2026-12-08].
- **What only buffer does:** it held SPI2- and MMR-range values in P registers at 107–127 branch and return sites of a block (`orbit` 10, `gater` none): its fade (`0x40000000`, Q31 0.5) and its ducker in callee-saved P3/P4 across the effect switch, every effect, the mix and the output, the RAT's filter coefficients (`0x40fb…0x46d8`) in P2 through its loop, and 5 data loads on the wrong side of indirect jumps and returns. Its device build had no `-mspecld-anomaly`, so loads sat right behind conditional branches. Second, since v6 (when the freezes began) its input loops (`take`, `peak_of`) issue two memory accesses per instruction to the pool in DDR, the pattern of a published BF707 core hang on an interrupt's return into such a loop, which CSYNC cures [num, inferred].
- **The test, v14** (2026-12-08): the first cause removed alone (`-mspecld-anomaly`, the fade in Q15, the ducker in Q15 through the mix, the RAT's coefficients kept in data registers, no idle tail call). Same sound (every golden unchanged), every key within 200. Clean over long sessions of v13's freezing cases: the first cause, proven. A freeze: v15 adds the second fix (single-issue input loops, CSYNC after them, `-mcsync-anomaly`).

## Host fidelity questions (zoon, [host.md](host.md))

zoon's own numbering (Q-Z*): what only an OP-Z can settle about the audio chain the simulator models. Those settled in code are in [Retired ids](#retired-ids), and what is left to hear is in the [hardware A/B checklist](#hardware-ab-checklist-host-fidelity) below.

| Id | Question | Blocks | Evidence so far | Settled by |
|---|---|---|---|---|
| **Q-Z1** | Does a render of `opzsim --chain` (or the lab) match the OP-Z's own output for the same notes and bytes, within a few dB per band? | trusting the lab for sound design | every stage read in code, the tables regenerated to ±1 LSB [code + num] | A/B items 1–3, 7, 8, 10, 12 |
| **Q-Z4** | Is `init`'s `mem` for instruments a per-voice 8 KB buffer (not the pack id), safe to use, kept between notes, not cleared between plugs? | big per-voice state (wavetables, delay lines) | the voice note-on passes `0x8156FAB8 + voice·0x2000` [code `0x8012d3e4`] ([host.md § Voices](host.md#voices-and-note-styles)) | A/B item 9 |
| **Q-Z5** | Is the filter page dead on sample plugs 144/145 (flag `0x04`, engine without a filter)? | flag docs | flag reader and `sampleplayergain` [code] | A/B item 6 (kick slot with plug 144) |
| **Q-Z7** | Which control writes the master's bytes 14/15 (compressor amount 182, attack 232 in every project), and what are a fresh project's mixer levels? | the master model's defaults | the compressor reads words 14/15 and the drive P2 of the master's **layer 1** (the pattern's stored sound, not step locks) [code `0x11900904 + 0x480 + 0x7d0/0x7d4/0x79c`], every project seen holds 182/232 [proven]. The `Synth` constructor zeroes the smoothed mixer levels, which glide up from 0 [code app] ([host.md § Master](host.md#master)) | read a fresh project, A/B item 8 |
| **Q-Z8** (with Q-47) | Does the Blackfin+ 32×32 fractional multiply round or truncate, and is it worth using on a device? | bit-exact models (not the sound), faster engines | read as floor by one analysis, as round by another [code]. A simulator patched for it gave −7…35 % cycles, never run on a device ([dev/toolchain/README.md](../toolchain/README.md)) | a probe engine comparing both on known operands |
| **Q-Z16** | Does the tape ducker act exactly one block after it is set, on the marked tracks' FX sends as a step and on their dry bus as a one-block ramp, but not on the tape input? Does it stay set after the tape's plug changes to one that never writes it (until a restart)? | click-free "replace" tape effects (`gater` mirrors the lag) | read before the tape renders, reset only by the boot-time Synth reset, not on a plug switch [code `0x80118a02`, `0x80117ce4`]. On the dry bus it joins the bus gain's target, reached linearly across the next block (not a step) [code `0x80118b16`, code app `Synth::render`]. Key 1 is the tape's ducker whatever track's effect writes it [code `0x8010990c`] ([host.md § Tape track](host.md#tape-track), [KB-2](known-bugs.md#kb-2-the-tape-ducker-is-reset-only-at-boot)) | the [tape effect check](../../.agents/skills/opz-engine/references/kinds.md#tape-effect-hardware-check), steps 3–5 |
| **Q-Z17** | Does selecting a plug on the tape send `onNoteOn(0xff)`? | a tape engine's plug-switch handling (zoon's ignore notes above 127) | the FX plug switch `0x8012ced0` [code]. Its pages part is settled: two pages with `gater` and `orbit` [proven 2026-12-07] (per-track page list `0x811131cc`, [host.md § Tape track](host.md#tape-track)) | a probe on the tape that sounds note 255 |
| **Q-Z18** | After a pattern change, does the OS track filter keep running on a `0x04` plug (on top of its own) when another engine played on its track in the last pattern, until one of its notes takes a voice the other plug held? Does picking another engine on that track, playing a note, then picking the plug again (or a restart) clear it? Does TE's `analoga` show it too? | `0x04` engines on tracks shared across patterns (`ph3`'s README), the simulator (its `flags` hold for a whole run) | the track's filter byte `0x1190576c + track`: 1 at boot, rewritten only when a voice switches plug [code `0x80117f2c`, `0x8012d39c`, `0x8012d42e`]. ph3 clicked through a second filter after pattern changes in a project that puts other engines on its track, never on its own [proven 2026-11-14, by ear], and through the OS filter it clicks in the simulator [num]. The app build can't settle it (it sets the byte only at boot, its voice note-on is empty) [code app] ([host.md](host.md#the-instrument-track-after-the-engine), [KB-1](known-bugs.md#kb-1-the-track-filter-sticks-after-a-pattern-change)) | two patterns on one track, `analoga` (or `ph3`) and a TE synth, resonance high: switch patterns back and forth and listen for the OS filter's resonance on the `0x04` plug, then the recovery |

## Hardware A/B checklist (host fidelity)

Compares the OP-Z with the simulator's chain. **Not run yet.** Nothing here writes the OP-Z except installing one test engine with the app's normal backed-up flow, on a **spare project** (never the start-up one).

**Rig.** OP-Z on USB: it is a USB-MIDI and a USB audio device. Record its USB audio at 44.1 kHz/24-bit with any DAW or `ffmpeg -f avfoundation`. Drive it with USB-MIDI from a script: notes on the track's channel, CC 1–16 = the four pages' encoders (every byte but portamento 12 and note style 17) as `2v + (v & 1)`, absolute. Fix the reference state first and write it down: volume knob at a marked position, mixer levels drum/synth 128, punch 0, master level 128, master P1 (chorus) 0 and P2 (drive) 0, FX sends 0, tempo 120, LFO depth 128 on the test track. Render the same MIDI sequence with `opzsim --chain` (`chain on`, the same bytes, `mixer` lines) and compare: level per octave band, envelope (RMS per block), pitch track, stereo balance.

**Tooling.** `npm run opz -- ab list|devices|snapshot|run SEQ|compare DIR` (`packages/cli/src/ab`, `--help`). `snapshot` is a read-only quick backup over the file service: take it right before a run. `run` sends a sequence's MIDI (only note on/off, CC 1–16, CC 123 and bend can be encoded, `--dry-run` prints them and sends nothing), records the OP-Z's USB audio with ffmpeg, renders the same sequence with `opzsim` and the OS chain (`--project` reads tempo, mixer, FX and master bytes from the spare project's file in a fresh backup) and writes `report.md` with PNG plots into the git-ignored `dev/ab-runs/`. Sequences: `levels` (#1, #4), `filter` (#2), `envelope` (#5), `lfo` (#3), `fx` and `master` (#8), each saying which tracks' MIDI channels must be enabled. `stress` is a hang repro (below), not a comparison. `--mixer D,S,P,M` gives the mixer as set by hand (the unit has no screen: set punch fully down, master and group levels only move the absolute level).

**Before a run:** the sequencer must be **stopped** (a playing pattern drowns the test notes), and the OP-Z must take MIDI in: `incoming_midi` true and `track_enable` true for the sequence's tracks in `config/midi.json` (the owner's unit had only kick and chord enabled, and channel 9 shared by arp, FX1 and module). Send one test note and check the recording before a sequence.

**Hang repro (`stress`).** For an engine that froze the OP-Z (`supersaw` v1, now `supasaw`, 2026-11-10: stuck on a high note, lead track only). About 2 minutes on the lead track (MIDI ch 6), one risky dimension per labelled segment with a silence between: notes 24…127, chords and 6 notes on 3 voices, fast retriggers, P1/P2 extremes and sweeps, ADSR extremes (release 255 under 16ths), the LFO at full depth and speed on pitch, P1 and P2, bend extremes and 5 ms jumps, level and pan sweeps, then the pitch extremes together on note 127. It ends with all notes off, bend 0 and every CC restored (P1/P2 128, LFO off).

1. Spare project, fresh backup (`opz ab snapshot`), the engine on the lead track, MIDI in enabled for it.
2. Verbose log on: `npm run opz -- verbose-log on` (TE's app closed).
3. `npm run opz -- ab run stress --engine engines/supasaw`. Each segment is printed as it starts.
4. On a freeze: note the time and the last segment printed, Ctrl-C (all notes off, the report is written), power off, boot update mode (hold SCREEN at power-on), copy `systeminfo/` read-only (crash logs, `system.log`). Share the run folder (`midi.log`, `device.wav`, `report.md`: levels per segment, flags where the OP-Z goes silent or sounds through a silence) and `systeminfo/`.

**Test engine.** [`dev/engines/test/host_probe`](../engines/test/host_probe/README.md) (the shared probe identity, not in the app's catalog: the dev app's device page installs it): P1 picks a mode at each note-on: a sine with the SDK's level/pan/velocity law and the host envelope (0–63), the same sine **ignoring** level, pan and velocity (64–127, item 4), a `mem` canary (128–191, item 9: 250 Hz when it writes, 1 kHz when it reads its pattern back, 125 Hz when `mem` is not one of the OS's per-voice buffers, then nothing is written) and white noise (192–255, item 2). Install on a synth track of the spare project, remove afterwards.

| # | What to record | Expect (host.md) | Checks |
|---|---|---|---|
| 1 | A4 held 2 s, level 128 / 255, velocity 1, 64, 127 | level × velocity linear, the simulator's peak within 0.5 dB after fixing the master level | Q-Z1 |
| 2 | white-noise mode, filter byte swept 0 → 255 over 8 s, resonance 0 and 112, the same on the bass track | LP 25 Hz … flat 120–135 … HP 20 kHz, Q 16 at resonance 112, bass track up to +12 dB below 1 kHz | Q-Z1 |
| 3 | LFO on P1 (sine, 255 depth) at speed 0, 64, 127 (synced, 120 BPM) and 192, 255 (free), LFO on pitch, square | 15.9 / 1 / 0.124 cycles per beat, 5.4 Hz, 86 Hz, ±191 cents | Q-Z1 |
| 4 | pan swept 0 → 255 and level 0 → 255 in both test-engine modes | the OS adds nothing: in "ignore" mode both knobs do nothing | Q-Z2 |
| 5 | one note per attack byte 0, 32, 64, 128 (sustain 255), then decay/release bytes 32, 64, 128 | attack to −0.1 dB: 0.8 ms, 32 ms, 131 ms, 2.1 s. Release T60: 0.63 s, 1.27 s, 2.8 s | Q-Z3 |
| 6 | plug 144 (UserSampler) on a drum track, filter byte 0 and 255 | no change if the page is dead | Q-Z5 |
| 7 | portamento bytes 1, 128, 255 on C3 → C5 and C3 → D3, legato and poly | glide 38 ms / 76 ms / 2 s whatever the interval, 16 ms legato at 0 | Q-Z1 |
| 8 | FX1 (delay) send 128 with FX1 byte 12 at 255 then 0, FX2 (fdnreverb) P1 0, 128, 255 and an impulse-like note (or reverb P1 179 and 240), master punch 0 → 255 with a loop playing, master P2 0 → 255 | dry kept / crossfaded, repeats × 0.75·P1, fdnreverb RT60 0.89 / 2.27 / 23 s (P2 alike) and first arrival at pre-delay + 1370 samples (FX `init` gets `arg2` 0), reverb RT60 ≈ 0.5 s / 1.6 s, compressor gain reduction rising with punch, drive saturating | Q-Z1, Q-Z6, Q-Z7 |
| 9 | canary mode: note A writes a pattern into `mem`, note B on the same voice reads it back and sounds a 1 kHz tone if it matches | tone on note B: per-voice buffer kept | Q-Z4 |
| 10 | the lab's demo sequence on the test engine and on TE's `saw013a`, captured and rendered | spectral difference small per band, note anything systematic | Q-Z1 |
| 11 | LFO saw (single) (shape 255) on level and on filter, depth 255, speed 32, level or filter at 0: notes in poly with more notes than voices (lead, long release), in mono, and a legato key while another is held | each note restarts one straight fall (linear amplitude on level, an exponential sweep in Hz on the filter) lasting one LFO period (125.6 ms at 120 BPM), stolen voices included (after their ~7 ms fade). The legato key does not restart it | host.md § LFO |
| 12 | FX1 dist (P1 0 and 128, P2 127 and 255), FX2 crush (P1 128, P2 128 and 255) and chorus2 (128/128) on a sine and on noise sent from the lead, dry level 255. An LFO on FX1's pan and level. MIDI bend on FX1's channel. Master chorus P1 0, 16, 255 on a mono loop | dist: +5.7 dB and odd harmonics at P1 0 on −12 dBFS, low cut above P2 128. crush: rate 1.33 kHz at P1 128, −2.6 dBFS spikes from −12 dBFS at P2 255. chorus2: L/R correlation 0.28, the delay sweeping 16–52 ms in 2.9 s. FX pan/level: centre and full, moved by the LFO. Bend: dist darker/cancelled down, crush slower and decorrelated. Master chorus: bypass at 0, mono → decorrelated at 255 | Q-Z1, Q-Z6, Q-Z13, Q-Z15 |
| 13 | the arpeggiator by ear (arp track, sequencer stopped unless said): style 6 with P2 at 100 and a held chord, then speed off and single notes. Playing, keys pressed early and late in a sixteenth, recorded against the metronome. A held chord while speed turns fully left. Full swing with a held note at 1/64, then at 1/32 | the P2 +36 on the soft note, not the bass, and with the arp off every note at P2 +36. Keys in ticks 0–3 of a sixteenth play at once, later ones on the next sixteenth, 1/4, 1/8 and triplet grids anchored to the step the arp started on, not the bar. The held notes go on at 1/4 until released. At 1/64 four notes, four silent, …, at 1/32 every note kept, odd sixteenths ~10 ticks late | Q-Z10, Q-Z11, Q-Z12 |

When an item passes, update [host.md](host.md) and the simulator, and upgrade the label to [proven] with the date.

## Procedures

The longer hardware checks of the [checklist](checklist.md). **Before every item**: TE's app closed, a fresh full backup (ids 0, 1, 3–12 over MIDI, and `projects/`, `config/`, every slot folder in content mode), **every user sample (flag 2) in a slot** (compare `plugs.json` with the slot map), a disposable project that is not the start-up one, one change per step. Write down time, firmware, result. Stop at the first surprise and restore.

Numbers 6, 9 and 10 left: the tape and master effect checks are in the opz-engine skill ([tape](../../.agents/skills/opz-engine/references/kinds.md#tape-effect-hardware-check), [master](../../.agents/skills/opz-engine/references/kinds.md#master-effect-hardware-check)), the rounding check is settled (Q-Z19, below).

### 1. `restart-into-content` switches to content mode

1. Normal mode, nothing playing. Send `F0 00 20 76 01 62 69` + ASCII `restart-into-content` + `F7` (check byte `0x69` = `~(20 + 2) & 0x7F`: [device.md](device.md#hidden-sysex-text-commands)).
2. Expect a restart into content mode ("OP-Z Disk", all track LEDs green) [notes; code: flag file `/yaffs2/contentmode.plz`, checked at `0x8002d244`].
3. Eject without changing anything. Expect a normal boot, and normal boots afterwards (the flag is not sticky).
4. If it boots into content mode again: eject once more and report. Update mode stays reachable. If nothing happens: the command is not handled on this build. Fall back to "hold TRACK".

### 2. Quick MIDI backup = content-mode copy, byte for byte

1. Normal mode, switch to project A, wait ≥ 10 s without touching the device. Pull ids 3–12 (+ 0, 1). SHA-256 each.
2. Power off. Content mode (hold TRACK). Copy `projects/project01…10.opz`. SHA-256. Eject without changes.
3. Expect all ten identical (342,848 B for 73.7, 342,844 for 71/72) [inferred: both are the last saved file]. Any difference: note which project and whether it was the open one (open projects change as used [proven]).

### 3. Restore projects over the file service

a. **Non-open project.** Back up project B (≠ the start-up project). Open B, add one note, switch to A, wait 10 s. Write B's backup (a device-written file) with A open. Read back id B+2: byte-identical. Switch to B: the note is gone, every pattern plays as in the backup. Expected [proven by H-P1 for one write]. b. **Open project** (Q-39). Same with B open and stopped. Watch: does the device reload at once, keep playing, change the current pattern, or overwrite the write with its own save later (read back after 10 s and after switching away)? Record everything. Until this passes, golden rule Never 10 stands. zoon's restore today writes the open project last, with a warning when the job ends: decide what it should do after this check. Rollback: write the pre-test backup of B again.

### 4. User samples restored through content-mode slot folders keep their plug ids

1. Content mode: copy a test sample `optest.aif` (OP-1 format, 44.1 kHz mono) into an **empty** slot folder, e.g. `samplepacks/1-kick/10/`. Eject.
2. Normal mode, pull `plugs.json` + slot map. Expect plug id = crc32(`samplepacks/user/optest.aif`), flags 2, in kick slot 10 [code: `FUN_80037df4`].
3. Simulate loss: content mode, delete `optest.aif` from its slot folder, eject. The plug and file should be gone [inferred: unassigned, then cleaned up]. Pull `plugs.json` to confirm.
4. Copy the same file (same name) into the same slot folder again, eject. Expect **the same plug id** and slot. Before step 3, put it on a pattern of a disposable project: that pattern plays it again now (the project names the plug id).
5. Cleanup: content mode, delete it from the slot folder, eject (the cleanup should delete it). Confirm in `plugs.json`.

### 5. Full restore order: disk first, eject, then MIDI

1. On a spare unit, or the main unit right after a verified full backup: change slots, a project, a user preset.
2. Content mode: copy back `projects/`, `config/userPresets.dat` and every user sample into its original slot folder (same file names). Delete `._*`. Eject (import + cleanup + restart).
3. Normal mode: push the backed-up `settings/slotConfiguration.json` (and reinstall zoon engines/patch if any).
4. Read back ids 0, 1, 3–12. Compare with the backup: slot map identical, user-sample plug ids identical, projects byte-identical. Content mode again (read-only): `userPresets.dat` identical. No user sample in no slot. Why this order: content mode can't reach the slot map, and a slot map that names samples not yet re-imported would point at missing plugs [inferred]. The cleanup must run before the final map.

### 7. Console reads beyond `os.ldr` (`opz firmware read --experimental-all`)

1. Update mode. `firmware frames` and `--dry-run` first: only ping, stats, list (`0x02`), read frames.
2. Stats (note `n_page_writes`), listing. Then read every listed file (skip folders, names ≤ 32 bytes).
3. Expect each size = listing size. A second read of a few files gives the same SHA-256. Known files match (`os.ldr` 1.2.45 hash, `settings/*.json` = the MIDI pulls of ids 0/1, projects = ids 3–12). Stats again: `n_page_writes` unchanged. Note whether `user/inbox/` holds old uploads (Q-51).
4. Any mismatch, silence or log line about errors: stop, power off with the knob, boot normally, report. The dump holds TE files (engines, presets): it never leaves `dev/dump/`.

### 8. Extra-parameter routes (param_probe)

Settles the unproven drum routes (portamento, note style, note-off, octave pages, filter page, LFO on pitch, sample pack) of [extra-params.md](../../.agents/skills/opz-engine/references/extra-params.md). Install `dev/engines/test/param_probe` (shared probe identity: [dev/engines/test](../engines/test/README.md), `npm run opz -- build dev/engines/test/param_probe`, then the dev app's device page, "test engine param_probe") on the kick track of a disposable project. Restart the OP-Z if `host_probe` was loaded. Every hit clicks, then plays a tone: `byte = 4 × (semitones above A2 = 110 Hz)` (a tuner on the USB audio, or `opz ab`). Sequencer stopped unless a step says otherwise. One change at a time.

| # | Do | Expect | Settles |
|---|---|---|---|
| 1 | key 1 (F), hold track + red dial (portamento) 0 → 100 % while it rings, then a pattern with the portamento step component (glide 1 … 8) on key 1 steps | the tone follows the dial (0 → byte 0 … 100 % → 255) at once. With the component, note whether each step's tone moves | portamento, whether the step component writes byte 12. **[proven 2026-12-05, v8]: the dial (its LED changes colour) leaves the tone at 110 Hz, byte 0: a drum engine never gets byte 12**, the step component untried |
| 2 | key 2 (F♯), hold track + blue dial through retrig, mono, gate, loop | the tone follows the dial through the bytes (no detents [code `0x801252c8`]). Write down the byte where the LED turns blue, yellow and red (expected 64, 128, 192: `(4 × byte) >> 8`) | note style's bytes |
| 3 | key 5 (A) held 1 s then released, in each note style, then a sequenced step with a long note length | 440 Hz while held, on release 220 Hz (`onNoteOff` came) or 330 Hz (only the gate byte cleared) or no change | note-off per style |
| 4 | key 3 (G) on steps with the velocity step component −4 … +3 and random, MIDI velocities 1, 64, 127 | byte = 2 × velocity. Write down the velocities (expected 4, 8, 16, 32, 64, the step's own 100, 108, 114, 120, 127) | velocity |
| 5 | key 4 (G♯) at every octave from −4 to +4 | byte = note + 64 = 120 + 24·octave (24, 48 … 216) if every page is delivered. Below 64 or above 191: a note outside MIDI 0–127 (Q-35). Silence: dropped | octave pages |
| 6 | key 6 (A♯), filter dial 0 → 255, resonance 0 and 255, key 7 (B) with the resonance dial | the tone follows the dial and is **never** muffled or resonant: the OS filter is skipped (flag `0x04`) | filter page, Q-08 |
| 7 | key 8 (C) on the kick, snare, perc and sample tracks (the plug in each) | 110, 175, 277, 440 Hz (bytes 0, 32, 64, 96) | track |
| 8 | key 9 (C♯) with an LFO on pitch (target 160–191), then saw (single) | 440 Hz moving ±191 cents, the one-shot rising up to +381 cents per hit | LFO on pitch |
| 9 | key 12 (E) with an LFO on attack (target 128–159), sine, speed 192 | the tone wobbles at 5.4 Hz around the attack byte | green page: the LFO reaches a remapped knob |
| 10 | key 10 (D) at 90 and 150 BPM, stopped then playing | byte = BPM. While playing, a click every sixteenth | sequencer clock |

Rollback: pick another sound in the slot. The probe stays installed as the shared test engine.

Run so far: item 1 (2026-12-05, `param_probe` v8 on the kick track). The routes of items 2, 3 and 5 work in `otoh` and `nioh` (play modes, octave pages −1…+2) [proven 2026-12-07], their exact bytes not recorded. Items 4, 6–10 open.

### 11. The file service over Bluetooth

Chrome or Edge on a computer first, then Chrome on Android and Bluefy on an iPhone. TE's app closed and the OP-Z connected to nothing else over Bluetooth (not in Audio MIDI Setup). No USB cable unless the step says so. Read only, except steps 3 and 6.

| # | Do | Expect | Settles |
|---|---|---|---|
| 1 | Press the Bluetooth button under the OP-Z (light flashes blue), then zoon → connect over bluetooth → pick the OP-Z | it is in the chooser, it connects (note any pairing prompt), the slots load | the GATT path, pairing |
| 2 | Back up without projects, then with projects (or stop after the first project), note both times | the same hashes as a USB backup taken just before. The times decide the "with projects" choice over Bluetooth | pulls, StateSync, speed |
| 3 | Install or update one engine from the sounds page, note the time, then push the same again | read-back passes, the second time it is skipped (skip probe) | pushes, keep-alives under load |
| 4 | Hold the Bluetooth button during a read | zoon says the OP-Z went away, nothing changed | link loss |
| 5 | Plug the USB cable in too, then back up over Bluetooth | it works as in 2 | a cable beside a Bluetooth session |
| 6 | With the dev app's console open (`[zoon]` lines): install or update one engine, then back up with projects, then record a sample on the OP-Z (or remove a user sample there) and read the OP-Z again | every session after the first opens "still bound" in under 1 s, no "state CRC … is not the settings'" line, "settings unchanged" when nothing changed, and a pull after the device-side change | session resume, settings cache, the state-CRC question |

Done (Chrome on a computer): 1, 2 without projects, 3 with two new engines (untimed, a few minutes in all) on 2026-11-27. 2 with projects (a bit under 5 minutes, so "with projects" stays offered over Bluetooth) and the skip probe in 3 on 2026-11-29. On 2026-12-02 (timings logged): every session opened right after another waited 6.1–6.5 s (USB and Bluetooth), the notifications reached 240 B, and a 19 KB install pushed in 1.65 s of a ~32 s install. Then 6 without its device-side change: every later session opened "still bound" in 0.00–0.92 s, the settings cache hit after reads, an install and a slot write, an install placed in a slot took ~6.6 s over Bluetooth, and a backup with projects ~3.8 minutes over USB (one session for the ten). A backup or install from a phone worked [proven 2026-12-07]. Left: the hashes against a USB backup in 2, then 4, 5 and the device-side change in 6.

If a step fails, note the zoon log and `systeminfo/system.log` (update mode): BLE lines ("sysexpos should be 0", "Ble message too big") say which side broke the packets. Nothing to roll back: step 3 is a normal install.

## Retired ids

Settled or dropped, with where the answer lives:

- **Q-01**: the calling convention and ABI ([engines.md](engines.md)). **Q-20 / H-R1**: an in-place plug runs on master [proven 2026-11-24, `push`] ([host.md § Master](host.md#master)). **H-R2**: an FX plug runs on the tape [proven 2026-12-02, `gater`] ([host.md § Tape track](host.md#tape-track)). **H-16**: Q-16's probe.
- **Q-22 / Q-33**: the power knob switched the OP-Z off after every freeze so far [proven 2026-12-07] ([device.md](device.md#processors)).
- **Q-25 / Q-27 (H-S1, H-S2)**: third-party packs one folder deep and engines getting a pack's slices: [code] yes, zoon has no sample-pack feature ([content.md § Samples](content.md#samples)).
- **Q-28**: never use the `import` op [code]. **Q-49**: uploads must be one folder deep [code, proven] ([protocol.md § Write rules](protocol.md#write-rules)). **Q-38**: projects are served as ids 3–12 and a write reloads the project [proven]. **Q-44**: the bank arrives part by part on `$0B` acks [proven] ([protocol.md § StateSync](protocol.md#statesync)).
- **Q-29**: the OS applies no pan on instrument tracks, the engine pans [code] ([host.md](host.md#pan-and-level-the-engines-job)).
- **Q-30**: which note style passes notes to a master plug: no master effect uses notes.
- **Q-31**: typing a plug id on tape or master (`0x80125d72`): not needed, the slot map reaches both.
- **Q-41**: whether a StateSync `$09` write persists: zoon writes projects through the file service ([protocol.md § StateSync](protocol.md#statesync)).
- **Q-52**: `os.ldr` is readable with console `0x19`, no key [proven] ([firmware.md](firmware.md#update-mode-console)).
- **H-6**: a re-pushed `plugs[]` patch brings presets back until the next restart [proven]. **H-7**: the boot file, never run (zoon doesn't write it). **H-9**: the `userPresets.dat` bake [proven] ([content.md § Presets](content.md#presets)). **H-P1**: a project write reloads it [proven] ([content.md § Project files](content.md#project-files)). **H-U1**: the first console read of `os.ldr` [proven 2026-11-02] ([firmware.md](firmware.md#update-mode-console)). **H-23**: the LFO's rates ([host.md § LFO](host.md#lfo)). **F-18**: 64 steps by chaining 4 patterns ([content.md](content.md#project-files)).
- **Q-Z2**: the OS applies no pan or level on instrument tracks, all 14 TE instruments apply them [code, code app `Synth::render`] ([host.md § Pan and level](host.md#pan-and-level-the-engines-job)). To hear: A/B item 4.
- **Q-Z3**: the envelope's stage machine and tables, the same in OS 1.3.3, the device's tables matching zoon's formulas to ±1 LSB [code, code app `updateParametersADSR`] ([host.md § Envelope](host.md#envelope)). To hear: A/B item 5.
- **Q-Z6**: master runs in place on the main mix (`out` NULL, `gain` 1), then the OS's filter and DC blocker on that buffer. An unwritten FX `out` is not silence: FX1 and FX2 share one nothing clears, the tape's is the instrument scratch buffer [code, code app `Synth::render`] ([host.md § FX tracks](host.md#fx-tracks), [§ Master](host.md#master)). To hear: A/B items 8, 12.
- **Q-Z9**: voice layer 0 plays the sequencer's steps, layer 1 live keys, each on 19 voices of its own [code app, device voice ranges] ([host.md § Voices and note styles](host.md#voices-and-note-styles)). Optional: keys over a running pattern with a full chord.
- **Q-Z10, Q-Z11, Q-Z12**: the arpeggiator's sound-byte change at the advanced step counter, its re-align and swing, in both builds [code, code app] ([host.md § Arpeggiator](host.md#arpeggiator)). To hear: A/B item 13.
- **Q-Z13**: FX1/FX2's pan and level targets pinned at every sequencer tick [code, code app `Synth::setTargetParameters`] ([host.md § FX tracks](host.md#fx-tracks)). To hear: A/B item 12. **Q-Z14**: the FX presets and chorus2's fallback bytes [code, files] (same section). **Q-Z15**: MIDI bend on an FX track's channel [code app `Sequencer::pitchBend`] (same section). To hear: A/B item 12.
- **Q-Z17** (its pages part): the tape shows two pages [proven 2026-12-07] ([host.md § Tape track](host.md#tape-track)). The note 255 part stays open.
- **Q-Z19**: the engine rounding mode, tie to even with `RND_MOD` clear, on lead and bass, with other engines and FX playing [proven 2026-12-01, `rnd_probe` v7] ([engines.md § Rules](engines.md#rules)). Other rounding instructions and Q-Z8's multiply were not tested. Its procedure (#10) went with it.
- **Q-47**: merged into Q-Z8.
- **Tape FX per project** (procedure 6's step 3: an effect's plug id written into a project's track 10 record, then removed from the tape's slot map): dropped with the app's feature (1826e86a). Unchecked: whether the OS runs a plug id only the project names (`FUN_80107e20` re-selects tracks 8–11 from the project [inferred]).
- The stalled sync that kept part of a job [proven 2026-11-18, one run] ([protocol.md § Write rules](protocol.md#write-rules) 5). The researched unit's `version.txt`: identify versions by hash ([firmware.md](firmware.md#update-mode-and-the-bootloader)).
