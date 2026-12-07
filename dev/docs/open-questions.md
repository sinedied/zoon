# Open questions and hardware checklist

The unknowns that matter for zoon, and the hardware checks that settle them. Numbers (Q-NN, H-xx) are op-free's
(`research/OPEN_QUESTIONS.md`) so evidence can be traced. When a check passes, update the doc it belongs to and
upgrade the label to [proven] with the date. Labels: [README](README.md#evidence-labels).

## Open questions

| Id | Question | Blocks | Evidence so far | Settled by |
|---|---|---|---|---|
| **Q-48** | Does the bootloader compare its hardware CRC of `/yaffs2/os.ldr` with a stored value and refuse a patched OS? Which write route works (update package, plain ZIP, `firmware_auto.zip`, console `0x11`)? | all CFW | `opz.crc32` = decimal CRC-32 of `opz.ldr` [proven]; "BF arm CRC"/"CRC: 0x%08x" strings around the boot load [code]; expected value's source not read | Ghidra on `bootloader.ldr` first; then **only on a spare unit**, after the recovery proof below |
| — | Does reinstalling TE's `.zfw` recover a unit after a deliberately bad `os.ldr`? | all CFW | update mode runs before the OS [code] | Spare unit only |
| **Q-50** | Which bytes of a never-used pattern make the OS drop a written pattern? | project patching, tape-FX-per-project | patterns built on a copy of a device-written pattern load (incl. foreign plug ids, long notes); built on a never-used one they stay dark, via file service and content mode [proven] | Bisect on a disposable project (`copy_pattern` of a used pattern, then change byte ranges) |
| **Q-39** | What happens when the project open on the device is reloaded by a write (playback, current pattern, unsaved edits)? | restoring the open project | reload calls `0x80108644`, `0x801091ac` after `loadProject` [code]; unsaved edits likely lost [inferred] | Checklist #3b |
| **Q-41** | Does a StateSync `$09` bank write persist without `debug-save`? | live pattern edits (not planned) | receiver sets no dirty flag [code]; notes saw persistence after `debug-save` + reload [notes] | Not needed by zoon (file-service writes) |
| **Q-43** | Does content mode check project files on import? | content-mode project restore | not found in code | Checklist #5 (device-written files only) |
| **Q-51** | Do staged copies stay in `user/inbox/` after a sync (flash space for big uploads)? | large restores | finalise copies, then two yaffs calls that are not unlink [inferred: stays] | `0x21` listing in update mode before/after a push (checklist #7) |
| — | Does a stalled sync apply anything? A two-engine update hung on `patch.json` (zoon's old upload window, fixed 2026-11-18); after a power cycle the OP-Z had the **first engine's new plug version** | whether a stopped push can leave a half-applied install | files are finalised and `patch.json` imported only after the last queued file arrived; `$55` aborts [code `0x80128324`, `0x80127338`]; the observation [proven 2026-11-18, one run] contradicts it. Since 2026-12-02 zoon ends a stalled sync (`$52` 0) and serves the job again, 3 tries, as TE's app does: safe either way, a file already finalised is skipped by its CRC [code] | `systeminfo/system.log` (update mode) after a deliberately stopped two-engine push: which `Download complete` and import lines appear |
| — | Does `restart-into-content` switch to content mode on 1.2.45, once (not sticky)? | one-tap content mode in the app | flag file `contentmode.plz` [code]; text commands reach the OS since the check-byte fix [proven 2026-11-29: `enable-verbose-log`, `enable-debug`] | Checklist #1 |
| — | Does a crash dump reach the live log port before the restart? | `opz log` catching crashes live | the exception handler logs the dump, copies the port's outgoing ring into the crash record and restarts, above the USB interrupt [code `0x8002c472`]: probably not [inferred] | The next crash with `opz log --debug` running: compare with `crash01.log` |
| — | Do the file service and StateSync work over Bluetooth, and how fast? | the Bluetooth link, the "with projects" choice over it | the OS registers a BLE central as a MIDI entity and passes its SysEx to the USB handler [code `0x801308d4`]; the fake OP-Z behind the packet rules backs up and installs [proven by test]; a backup without projects and two engine installs worked on a real OP-Z [proven 2026-11-27]; a full backup with projects took a bit under 5 minutes, and an identical re-install is skipped [proven 2026-11-29]; the OP-Z's notifications reach 240 B, so 240-byte writes, and a 19 KB engine push took 1.65 s [proven 2026-12-02] | Checklist #11 (4, 5, 6, Android, Bluefy) |
| — | Is the state CRC in `$34` and the idle `$33` current after on-device plug changes? | the settings cache (skips both pulls when it matches) | it is crc32 of `plugs.json` then `slotConfiguration.json` as served, before and after an install and a slot write [proven 2026-12-02: the cache hit each time]; recomputed at binding, after a sync, and when the OS flags a plug change (sampler recording, plug removal) [code `0x8012bd30`, `0x80127208`]. A stale CRC would hide a change made on the device | Checklist #11 step 6 (its last part) |
| — | Is a MIDI project pull byte-identical to the content-mode file? | trusting quick backups | both are the last saved file [inferred] | Checklist #2 |
| — | Do user samples restored through slot folders keep their plug ids (crc32 of path), so restored projects and slot maps find them? | full restore | import path and id = crc32(path) [code]; 12 of 12 ids match [proven] | Checklist #4, #5 |
| **H-7** | Does the boot file `settings/plugs_patch.json` bring presets back after one restart, without crashing? | presets that survive a restart without content mode | same import function as runtime pushes [code, proven at runtime] | Push a one-plug boot file, restart, count solid white keys; rollback `{"plugs":[]}` |
| **Q-30** | Which note style passes notes to a master plug? | notes as control on master | master's call goes through the same FX dispatch as FX1/FX2/tape (`0x801198b0` → `0x8012ce7a`) [code]; an in-place plug runs there (H-R1, below) [proven] | A master effect that reacts to notes |
| ~~H-R2~~ | ~~Does an FX plug on the tape track run and sound right?~~ **Yes** [proven, 2026-12-02]: `gater` in a tape slot played on the user's OP-Z many times since 2026-11-23 and worked as intended | effects on tape slots 2–10 | tape `renderFX` has separate `in`/`out`, 2 MB pool, smoothed params, two pages; the ducker acts one block late and is reset only at boot ([host.md § Tape track](host.md#tape-track)) [code] | Checklist #6 for each new tape effect |
| **Q-32** | Who reads the tape-freeze byte (`sequencerSetValue(0)`)? | replacement tape engines | `tapetwo` writes `!playing` every block; stored in a sequencer field; no reader found in the app or the device OS [code]. zoon's tape engines write `!playing` too | A/B with an engine that never writes it |
| **Q-31** | Which held button + shift lets 3 key presses type a plug id and select it, bypassing the slot map? | choosing plugs on tape/master without the slot map | digit entry exists on device and app (`0x80125d72`) [code] | Try candidate buttons on tape (read-only gesture) |
| **Q-13** | Does mic/line input reach our FX? | FX on external input | yes per manual p.54–55; input is summed into the FX input buffers [code] | Hear it with a zoon FX on FX1 |
| **Q-16 (H-16)** | Are memory slots 90–255 safe? | more engine slots | nothing references `0x81C09000`–`0x826FFFFF` except the content-mode disk [code] | Probe engine with an audible canary in slots 90 and 255 |
| **Q-08** | Do flags `0x04`, `0x08`/`0x10` behave on the device as read? | engine manifests | [code, app + device] | One test engine, flags 4 then 24, rollback by version bump |
| **Q-25/Q-27 (H-S1/H-S2)** | Does a third-party pack written one folder deep + our plug load and play; does our engine get its slices? | curated sample packs | [code] yes; first run failed on a two-level path (Q-49) | Tiny test kit at `samplepacks/<ours>.aif`, empty slot, skip probe, rollback by `remove` |
| **Q-22/Q-33** | After a hang, does the power knob still cut power (PSoC)? | any risky test | OS never answers the PSoC in a hang [code]; units came back after power-off [proven] | Ask before tests that may hang |
| **Q-ph3** | Why did `ph3` v1 and `bonze` v9 hang the OP-Z (frozen screen, a buzz, no reboot, no log line)? ph3's `onNoteOn` called `sequencerGetValue` (playing, step, tick, and the tempo across gaps), divided twice and wrote a record the track's voices share; bonze's called nothing, but built the coefficients and rises its track's voices share (hardware loops, and since v9 a switch to a second rise buffer that `render` reads to pick each grain's). | the mechanism behind rule 6 of [engines.md](engines.md#rules) (the rule itself stands on the evidence) | From `system.log`, each install's CRC and the boots (an update to a loaded engine runs from the next boot) [proven 2026-11-12]: v1 froze in two sessions; the same code with the calls in `render` played 20 minutes of an accented pattern, and v3 played the pattern that froze v1. The getter is straight-line code (a jump table, loads, the tempo's 40–200 clamp; no loop, no lock) [code]. bonze v9 froze at the first keys of a bass track (mono, legato, release 0, Mantra: a new vowel and rise at every note-on) after every boot, never in the simulator (about 4,200 cases of the device build, which never interrupts a note-on); v10, the same sound with that work in the track's next `render` and every loop and count capped, plays [inferred, 2026-12-01]. bonze v4–v8 did that work in `onNoteOn` too, maybe never with these settings. `onNoteOn` runs in a task or inside a stolen voice's `Voice::render` [code]. `ph3` v13 froze once, rarely, while its knobs were tweaked (no pattern or track change; a freeze leaves no log): its `onNoteOn` makes no OS call and touches only its own voice, unchanged since v9, but a render between its stores could play a block of the new note's model on the last note's states; v14 marks the voice busy first and `render` skips it, so a freeze on v14 rules that window out [inferred, 2026-12-02]. v16 froze once more, as rarely (a headphone plugged in at that moment; the jack's code touches no engine [code]). Its device build then soaked 4,000,000 blocks (`opz crashcheck --soak`; v16, each of its four models forced, every tweak at its minimum and at its maximum): random latches, knobs and LFO words, 475,000 note-ons with 337,000 steals, 168,000 of them started inside a render as `Voice::render` does, 7,500 on another plug's leftovers with `init` first, 59,000 followed by renders on their half-written states, one track or all four at once sharing the engine's statics: no hang, fault or stray write; the costliest render 208 cycles per sample, the costliest block 148,000 cycles over 13 voices, half the OS's kill line [proven in the simulator, 2026-12-02]. A voice switching plugs is idle (stage 0, `0x8012e010`) before its pointers change and `init` runs, so no render meets the old plug's state [code] | A test engine (probe identity) calling `sequencerGetValue` in `onNoteOn` on every note, on a spare unit (it may hang); bonze v9 with only v10's caps (its `onNoteOn` work kept) on the bass track that froze it, to tell the move from the caps; for ph3, a watch build (`OPZ_DIAG_TRIP` and `OPZ_DIAG_STACK` now watch instruments) played until it freezes: beeps through the buzz would point at its cost or stack, silence at a hang outside them. It fits with only `render`'s block setup at `-Os` (10,180 of 10,240 bytes; the per-sample loops are their own functions at `-O2`): the same bits, 8 cycles per sample more (`OPZ_DIAG_OS` would cost 1.9 times) |
| **Q-buffer** | Why did `buffer` v6–v8 freeze the OP-Z (a frozen screen, a buzz, no log line)? Mostly on the distortion key with P2 p-locked and two tracks playing, a few seconds in, on every model, TE's FX on or off; once on v12 (a diagnostic build) on the freq shifter after track, pattern and mute changes | how much CPU a tape effect may take | Not a hang in its code: its device build soaked 1.6 M blocks with the distortion forced on each model, v13 200,000 blocks of random events, no hang, fault or stray write [proven in the simulator]. Not its stack: v9–v10's watch (`OPZ_DIAG_STACK=1024`) never saw the last KB touched. On a unit it costs about twice the simulator's count: v11 timed the fuzz at ~200 cycles a sample on a cold code cache, ~100 warm, ~0.73 cycles a sample per distinct 32-byte line of code a block runs (the instruments and the OS evict the effect's code between blocks) [proven on a unit, 2026-12-06]; counted so, v8's worst blocks took 200–320 by key, against TE's tape's ~25 [estimate]. The OS also runs with dynamic branch prediction (SYSCFG `0x306`), self-nested interrupts and write-back cacheable data CPLBs over the SPI2, SMC and OTP windows [code]: the setup of a BF707 core hang on wrong-path loads (atticusmas/bf707-speculative-hang: a load through a P register holding a Q31 value in `0x40000000`–`0x47FFFFFF`, behind a mispredicted branch); P2's centre is such a value (`0x40404040`). v13, every executed branch of every key's cases replayed on its wrong side: no load through a data value within 8 instructions [simulator]. v13 fits every key's worst block within 200 a sample with the cold cache counted | v13 on a unit: the distortion with P2 p-locks, the freq shifter through track, pattern and mute changes, several minutes each. A freeze there points away from its CPU and its own branches (to the OS's, or the speculative hang through code it can't see) |
| **Q-24** | Why did a hardware crash leave no `crash0N.log`? | crash diagnosis | `system.log` stops, unit reboots, no exception line [proven] | Next crash: copy `systeminfo/` read-only; with `opz log --debug --verbose --out FILE` running, its last lines |
| **Q-45/46/47** | L2 speed for engine data; tasks' idle time (how far the overload line can move); Blackfin+ multiply on device | CPU mods, faster engines; effects' pool traffic ([cpu.md](cpu.md#effects-memory)) | probe engines built; idle counter read 0 [proven, wrong address?] | Probe engines (`opz_test_l2`, `opz_test_load`) |
| Q-35, Q-40, Q-42 | Notes > 127 (garbage `pitch`); track bytes `+8/+11` (`+5` is most likely the FX timing, [content.md](content.md#project-files)); chains 14 or 15 | engines and project editing | see op-free | as listed there |
| — | The researched unit's `version.txt` says OS 1.2.43 and bootloader 1.1.35, while its `os.ldr` hashes as 1.2.45's `opz.ldr` and its SPI bootloader is the March 2020 build | version detection for backups and CFW | [proven] both | Identify versions by hash, never by `version.txt` |

**Answered, for reference**: Q-29 the OS applies no pan on instrument tracks: the engine pans, so the sends
receive the panned signal [code, [host.md](host.md#pan-and-level-the-engines-job)]; Q-38 projects are served as ids 3–12 and a write reloads the project [proven];
Q-44 the bank arrives part by part on `$0B` acks [proven]; Q-49 uploads must be one folder deep [code + proven];
Q-28 never use the `import` op [code]; Q-52 `os.ldr` is readable with console `0x19`, no key [proven].

## Host fidelity questions (zoon, [host.md](host.md))

zoon's own numbering (Q-Z*): what only an OP-Z can settle about the audio chain the simulator models. The
[hardware A/B checklist](#hardware-ab-checklist-host-fidelity) below runs them.

| Id | Question | Blocks | Evidence so far | Settled by |
|---|---|---|---|---|
| **Q-Z1** | Does a render of `opzsim --chain` (or the lab) match the OP-Z's own output for the same notes and bytes, within a few dB per band? | trusting the lab for sound design | every stage read in code, the tables regenerated to ±1 LSB [code + num] | A/B items 1–3, 10 |
| **Q-Z2** | The OS applies no pan/level on instrument tracks: an engine that ignores `params[10]`/`[11]` has dead pan and level knobs | the engine contract | no read in the OS's instrument path; all 14 TE instruments apply them [code]; the app build's track loop reads only words 6–9 (10/11 only for the external input) [code app `Synth::render`] | A/B item 4 |
| **Q-Z3** | Are the envelope times as computed: attack byte 64 ≈ 131 ms, 128 ≈ 2.1 s, 255 ≈ 9 minutes; release 128 ≈ 2.8 s (T60)? | envelope model, presets | tables and stage machine read; per-sample step seen in TE's `saw013a` [code]; code side settled: OS 1.3.3 runs the same stage machine and tables, and the device's tables match zoon's formulas to ±1 LSB [code; code app `updateParametersADSR`]. Only the end-to-end check is left | A/B item 5 |
| **Q-Z4** | Is `init`'s `mem` for instruments a per-voice 8 KB buffer (not the pack id), safe to use, kept between notes, not cleared between plugs? | big per-voice state (wavetables, delay lines) | the voice note-on passes `0x8156FAB8 + voice·0x2000` [code `0x8012d3e4`] | A/B item 9 |
| **Q-Z5** | Is the filter page dead on sample plugs 144/145 (flag `0x04`, engine without a filter)? | flag docs | flag reader and `sampleplayergain` [code] | A/B item 6 (on kick slot with plug 144) |
| ~~H-R1 (Q-20)~~ | ~~Does an in-place (`out = NULL`) plug run on master?~~ **Yes** [proven, 2026-11-24]: `push` v1 in master slot 2 played on the user's OP-Z and worked as intended | master effects on master slots 2–10 | | Checklist #9 for each new master effect |
| **Q-Z6** | Which buffer does the OS mix for TE's master `chorus`, which writes `in` in place and never `out`? Is "untouched `out` = silence" still true on FX1/FX2? | master effects (H-R1) | **part 1 settled** [code, both builds]: master runs in place on the main mix (`out` NULL, `gain` 1), then the OS filters and DC-blocks that buffer. **Part 2 answered in code: no**: FX1 and FX2 share one `out` nothing clears (FX1 re-adds FX2's last filtered return, FX2 FX1's current one), the tape's is the instrument scratch buffer [code app `Synth::render`; device buffers `0x11901a04`, `0x11901e04`]. TE's own effects write all of it; left: hearing it | A/B item 8 |
| **Q-Z7** | Which control writes the master's bytes 14/15 (compressor amount 182, attack 232 in every project), and what are a new project's mixer levels? | the master model's defaults | the compressor reads them [code]; the user's projects [proven]; narrowed: it reads words 14/15 and the drive P2 of the master's **layer 1** (the pattern's stored sound, not step locks) [code `0x11900904 + 0x480 + 0x7d0/0x7d4/0x79c`]; the `Synth` constructor zeroes the smoothed mixer levels, which glide up from 0 [code app] | read a fresh project; A/B item 8 |
| **Q-Z8** | Does the Blackfin+ 32×32 fractional multiply round or truncate? | bit-exact models (not the sound) | read as floor by one analysis, as round by another [code] | a probe engine comparing both on known operands |
| ~~Q-Z9~~ | ~~What plays on voice layer 1 (live keys while the sequencer plays?), and does it share the 19-voice budget?~~ **Live keys, on 19 voices of their own** [code] | voice counts in the simulator | layer 0 = the sequencer's steps (drones too), layer 1 = live keys (`Sequencer::triggerNote`/`noteOn` → `playNote(…, layer)`); each layer has its own 22-voice range (19 used), latched words, targets, smoothing and LFOs and never steals the other's voices; they share bend, the track's last note and the CPU budget; the track filter uses layer 0's LFO'd words for both [code app; device voice ranges `0x815C7ACC`] | optional: keys over a running pattern with a full chord |
| **Q-Z10** | Does a style's sound-byte change land on the note after its step (style 6: P2 +36 on the soft note), and does every note on the arp track get P2 +36 with style 6 selected and the arpeggiator off? | the arpeggiator's sound in style 6, and the arp track with it off | both are what `playNote` does with the step counter it reads [code `0x80031DB8`]; **settled at code level, both builds**: `applyArpeggioParameters` runs in `playNote` on every note of track 6, at the already-advanced counter [code `0x8010CC40`; code app]. Only the audible check is left | style 6, P2 at 100, a held chord: hear the bass and soft notes; then speed off and single notes |
| **Q-Z11** | When playing, does a key in ticks 0–3 of a sixteenth play at once and a later one wait for the next sixteenth; are 1/4, 1/8 and triplet grids anchored to the step where the arp started rather than the bar? | the arp's timing against the sequencer | the driver's re-align rule [code `0x80032A38`]; **settled at code level, both builds** (ticks 4–9 wait for `clock ≡ 0`, 10–23 anchor at the next sixteenth), plus a 1/64 quirk: keys at ticks 10–14 first fire at tick 14 [code; code app]. Only the recording is left | record the arp against the metronome with keys pressed early and late in a step |
| **Q-Z12** | Do notes held when the arpeggiator is switched off keep arpeggiating (at 1/4) until released, and does swing move and, at 1/64 or 1/32T, drop arp notes in odd sixteenths? | edge cases of the arp | **settled at code level, both builds**: the driver never tests byte 13 (held notes go on at `L` = 96); swing moves odd sixteenths' notes by `g` = 1–10 ticks and drops them where the swung phase never comes (1/64: `g` ≥ 6 or ≤ −7; 1/32T: ≥ 8 or ≤ −9), also while stopped [code `0x80032C0E`, `0x80108436`]; the simulator models it (`swing`). The UI's swing value for a byte is unknown | hold a chord, turn speed fully left; full swing at 1/64 with a held note: 4 notes, 4 silent, …; at 1/32 every note kept, odd sixteenths ~10 ticks late |
| **Q-Z13** | Do FX1/FX2's pan and level stay at centre and full (the OS pins them at every sequencer tick), moved only by the LFO and, briefly, by a note on the FX track? | FX engines' pan/level contract (the simulator pins them) | `setTargetParameters` pins both layer-0 targets at every call, i.e. every tick [code `0x80117808`; code app `Synth::setTargetParameters`, both builds]; a note's latch writes the bytes' pan/level, which glide back; TE's guide shows no mix page on FX1/FX2. Only the audible check is left | A/B item 12 (LFO on pan and level of FX1) |
| ~~Q-Z14~~ | ~~Does picking dist, delay or reverb on a fresh pattern pull the return down until a note on the FX track restarts the LFO? And which bytes does chorus2 (no preset) get?~~ **No; the OS's fallback bytes** [code + files] | FX defaults in the simulator and the bench | the OS applies presets from `plugPresets.dat`, whose dist, crush, delay and reverb carry the "no LFO" bytes 128/100/255/0 (the JSON's `0, 127, 255, 255` is their pre-7.31 encoding); chorus2 gets `fallbackParameters` (FX1: P1 127, P2 127, filter 127, resonance 0, level 255, dry level 0, LFO off; FX2: P1 179, P2 0); a plug switch sends note 255, which restarts no LFO [code: table `0x81018F30`; code app `PlugManager::loadPresets`, `PatternContainer::applyPreset`] | optional: the LFO page after picking crush |
| **Q-Z15** | How does MIDI pitch bend on an FX track's channel scale into `renderFX`'s `pitchBend`? | dist's, crush's, delay's and reverb's bend, an FX engine's bend | the handler stores it per FX track [code `0x8012d024`]; the app: `sat(1.05·(v − 8192)/8192)` for the 14-bit `v` (±1.0 in the wheel's last 2.4 %), the same word instruments get; the global channel bends tracks 1–8 only [code app `Sequencer::pitchBend`]; the device's `0x0666…` multiply near `0x80107fe0` is very likely that +5 % [inferred] | A/B item 12 |
| **Q-Z16** | Does the tape ducker act exactly one block after it is set, on the marked tracks' FX sends as a step and on their dry bus as a one-block ramp, but not on the tape input; and does it stay set after the tape's plug changes to one that never writes it (until a restart)? | click-free "replace" tape effects (`gater` mirrors the lag) | read before the tape renders, reset only by the boot-time Synth reset, not on a plug switch [code `0x80118a02`, `0x80117ce4`]; the step was refuted for the dry bus: the ducker joins the bus gain's target, reached linearly across the next block [code `0x80118b16`; code app `Synth::render`]; key 1 is the tape's ducker whatever track's effect writes it [code `0x8010990c`] | Checklist #6 items 4–6 |
| **Q-Z17** | Does the tape track show only two pages (P1, P2, filter, resonance with the centre cue on P2 and filter; FX1, FX2, pan, level), and does selecting a plug send `onNoteOn(0xff)`? | which bytes a tape engine can own | per-track page list `0x811131cc`, FX plug switch `0x8012ced0` [code] | Checklist #6 item 3 |
| **Q-Z18** | After a pattern change, does the OS track filter keep running on a `0x04` plug (on top of its own) when another engine played on its track in the last pattern, until one of its notes takes a voice the other plug held? Does picking another engine on that track, playing a note, then picking the plug again (or a restart) clear it? Does TE's `analoga` show it too? | `0x04` engines on tracks shared across patterns (`ph3`'s README), the simulator (its `flags` hold for a whole run) | the track's filter byte `0x1190576c + track`: 1 at boot, rewritten only when a voice switches plug [code `0x80117f2c`, `0x8012d39c`, `0x8012d42e`]; ph3 clicked through a second filter after pattern changes in a project that puts other engines on its track, never on its own [proven 2026-11-14, by ear]; ph3 through the OS filter clicks in the simulator [num]; the app build can't settle it (it sets the byte only at boot; its voice note-on is empty) [code app] | Two patterns on one track, `analoga` (or `ph3`) and a TE synth, resonance high: switch patterns back and forth and listen for the OS filter's resonance on the `0x04` plug; then the recovery |
| ~~Q-Z19~~ | ~~Does tie-to-even rounding stay the same across tracks and with other engines and FX playing?~~ **Yes in all tested contexts** [proven 2026-12-01] | the simulator's tie-to-even mode in engine renders | `rnd_probe` v7 gave **1 beep** on lead and bass, including with other engines and FX playing: `RND_MOD` clear and the tested half-register multiply rounded the tie to even, matching the simulator | Checklist #10 complete; other rounding instructions not independently tested |

## Hardware A/B checklist (host fidelity)

Compares the OP-Z with the simulator's chain. **Not run yet.** Nothing here writes the OP-Z except installing one
test engine with the app's normal backed-up flow, on a **spare project** (never the start-up one).

**Rig.** OP-Z on USB: it is a USB-MIDI and a USB audio device. Record its USB audio at 44.1 kHz/24-bit with any DAW
or `ffmpeg -f avfoundation`; drive it with USB-MIDI from a script (notes on the track's channel, CC 1–18 = the
parameter bytes as `2v + (v & 1)`, absolute; see op-free `research/param-paths.md`). Fix the reference state first
and write it down: volume knob at a marked position, mixer levels drum/synth 128, punch 0, master level 128, master
P1 (chorus) 0 and P2 (drive) 0, FX sends 0, tempo 120, LFO depth 128 on the test track. Render the same MIDI
sequence with `opzsim --chain` (`chain on`, the same bytes, `mixer` lines) and compare: level per octave band,
envelope (RMS per block), pitch track, stereo balance.

**Tooling.** `npm run opz -- ab list|devices|snapshot|run SEQ|compare DIR` (packages/cli/src/ab). `snapshot` is a
read-only quick backup over the file service (a zoon backup zip the app restores from, plus each project file
for `--project`); take it right before a run. `run` sends a sequence's MIDI
(only note on/off, CC 1–16, CC 123 and bend can be encoded; `--dry-run` prints them and sends nothing), records the
OP-Z's USB audio with ffmpeg, renders the same sequence with `opzsim` and the OS chain (`--project` reads tempo,
mixer, FX and master bytes from the spare project's file in a fresh backup) and writes `report.md` with PNG plots
into the git-ignored `dev/ab-runs/`. Sequences: `levels` (#1, #4), `filter` (#2), `envelope` (#5), `lfo` (#3), `fx`
and `master` (#8); each says which tracks' MIDI channels must be enabled. `stress` is a hang repro (below), not a
comparison. `--mixer D,S,P,M` gives the mixer as
set by hand (the unit has no screen: set punch fully down; master and group levels only move the absolute level).

**Before a run** (learned on 2026-11-05, first attempt stopped): the sequencer must be **stopped** (a playing
pattern drowns the test notes), and the OP-Z must take MIDI in: `incoming_midi` true and `track_enable` true for
the sequence's tracks in `config/midi.json` (the user's unit had only kick and chord enabled, and channel 9 shared
by arp, FX1 and module). Send one test note and check the recording before a sequence.

**Hang repro (`stress`).** For an engine that froze the OP-Z (`supersaw` v1, now `supasaw`, 2026-11-10: stuck on a high
note, lead track only). About 2 minutes on the lead track (MIDI ch 6), one risky dimension per labelled segment with a
silence between: notes 24…127, chords and 6 notes on 3 voices, fast retriggers, P1/P2 extremes and sweeps, ADSR extremes
(release 255 under 16ths), the LFO at full depth and speed on pitch, P1 and P2, bend extremes and 5 ms jumps, level and
pan sweeps, then the pitch extremes together on note 127. It ends with all notes off, bend 0 and every CC restored
(P1/P2 128, LFO off).

1. Spare project, fresh backup (`opz ab snapshot`), the engine on the lead track, MIDI in enabled for it.
2. Verbose log on: `npm run opz -- verbose-log on` (TE's app closed).
3. `npm run opz -- ab run stress --engine engines/supasaw`. Each segment is printed as it starts.
4. On a freeze: note the time and the last segment printed, Ctrl-C (all notes off, the report is written), power
   off, boot update mode (hold SCREEN at power-on), copy `systeminfo/` read-only (crash logs, `system.log`). Share
   the run folder (`midi.log`, `device.wav`, `report.md`: levels per segment, flags where the OP-Z goes silent or
   sounds through a silence) and `systeminfo/`.

**Test engine.** `dev/engines/test/host_probe` (the probe plug id 62901, slot 58; `opz_` is an ordinary engine prefix; not in
the app's catalog, so installing it needs its own route): P1 picks a mode
at each note-on: a sine with the SDK's level/pan/velocity law and the host envelope (0–63), the same sine
**ignoring** level, pan and velocity (64–127, item 4), a `mem` canary (128–191, item 9: 250 Hz when it writes,
1 kHz when it reads its pattern back, 125 Hz when `mem` is not one of the OS's per-voice buffers, then nothing is
written) and white noise (192–255, item 2). Install on a synth track of the spare project; remove afterwards.

| # | What to record | Expect (host.md) | Settles |
|---|---|---|---|
| 1 | A4 held 2 s, level 128 / 255, velocity 1, 64, 127 | level × velocity linear; the simulator's peak within 0.5 dB after fixing the master level | Q-Z1 |
| 2 | white-noise mode, filter byte swept 0 → 255 over 8 s, resonance 0 and 112; the same on the bass track | LP 25 Hz … flat 120–135 … HP 20 kHz; Q 16 at resonance 112; bass track up to +12 dB below 1 kHz | Q-Z1 |
| 3 | LFO on P1 (sine, 255 depth) at speed 0, 64, 127 (synced, 120 BPM) and 192, 255 (free); LFO on pitch, square | 15.9 / 1 / 0.124 cycles per beat; 5.4 Hz, 86 Hz; ±191 cents | Q-Z1 |
| 4 | pan swept 0 → 255 and level 0 → 255 in both test-engine modes | the OS adds nothing: in "ignore" mode both knobs do nothing | Q-Z2 |
| 5 | one note per attack byte 0, 32, 64, 128 (sustain 255), then decay/release bytes 32, 64, 128 | attack to −0.1 dB: 0.8 ms, 32 ms, 131 ms, 2.1 s; release T60: 0.63 s, 1.27 s, 2.8 s | Q-Z3 |
| 6 | plug 144 (UserSampler) on a drum track, filter byte 0 and 255 | no change if the page is dead | Q-Z5 |
| 7 | portamento bytes 1, 128, 255 on C3 → C5 and C3 → D3, legato and poly | glide 38 ms / 76 ms / 2 s whatever the interval; 16 ms legato at 0 | Q-Z1 |
| 8 | FX1 (delay) send 128 with FX1 byte 12 at 255 then 0; FX2 (fdnreverb) P1 0, 128, 255 and an impulse-like note (or reverb P1 179 and 240); master punch 0 → 255 with a loop playing; master P2 0 → 255 | dry kept / crossfaded; repeats × 0.75·P1; fdnreverb RT60 0.89 / 2.27 / 23 s (P2 alike) and first arrival at pre-delay + 1370 samples (FX `init` gets `arg2` 0), reverb RT60 ≈ 0.5 s / 1.6 s; compressor gain reduction rising with punch; drive saturating | Q-Z1, Q-Z6, Q-Z7 |
| 9 | canary mode: note A writes a pattern into `mem`, note B on the same voice reads it back and sounds a 1 kHz tone if it matches | tone on note B: per-voice buffer kept | Q-Z4 |
| 10 | the lab's demo sequence on the test engine and on TE's `saw013a`, captured and rendered | spectral difference small per band; note anything systematic | Q-Z1 |
| 11 | LFO saw (single) (shape 255) on level and on filter, depth 255, speed 32, level or filter at 0: notes in poly with more notes than voices (lead, long release), in mono, and a legato key while another is held | each note restarts one straight fall (linear amplitude on level, an exponential sweep in Hz on the filter) lasting one LFO period (125.6 ms at 120 BPM), stolen voices included (after their ~7 ms fade); the legato key does not restart it | host.md § LFO |
| 12 | FX1 dist (P1 0 and 128, P2 127 and 255), FX2 crush (P1 128, P2 128 and 255) and chorus2 (128/128) on a sine and on noise sent from the lead, dry level 255; an LFO on FX1's pan and level; MIDI bend on FX1's channel; master chorus P1 0, 16, 255 on a mono loop | dist: +5.7 dB and odd harmonics at P1 0 on −12 dBFS, low cut above P2 128; crush: rate 1.33 kHz at P1 128, −2.6 dBFS spikes from −12 dBFS at P2 255; chorus2: L/R correlation 0.28, the delay sweeping 16–52 ms in 2.9 s; FX pan/level: centre and full, moved by the LFO; bend: dist darker/cancelled down, crush slower and decorrelated; master chorus: bypass at 0, mono → decorrelated at 255 | Q-Z1, Q-Z6, Q-Z13, Q-Z15 |

When an item passes, update [host.md](host.md) and the simulator, and upgrade the label to [proven] with the date.

## Hardware checklist for zoon's experimental features

**Before every item**: TE's app closed; a fresh full backup (MIDI: ids 0, 1, 3–12; content mode: `projects/`,
`config/`, every slot folder); **every user sample (flag 2) in a slot** (compare `plugs.json` with the slot map);
a disposable project that is not the start-up one; one change per step; write down time, firmware, result. Stop at
the first surprise and restore.

### 1. `restart-into-content` switches to content mode

1. Normal mode, nothing playing. Send `F0 00 20 76 01 62 69` + ASCII `restart-into-content` + `F7` (check byte
   `0x69` = `~(20 + 2) & 0x7F`: [device.md](device.md#hidden-sysex-text-commands)).
2. Expect a restart into content mode ("OP-Z Disk", all track LEDs green) [notes; code: flag file
   `/yaffs2/contentmode.plz`, checked at `0x8002d244`].
3. Eject without changing anything. Expect a normal boot, and normal boots afterwards (the flag is not sticky).
4. If it boots into content mode again: eject once more and report; update mode stays reachable. If nothing
   happens: the command is not handled on this build; fall back to "hold TRACK".

### 2. Quick MIDI backup = content-mode copy, byte for byte

1. Normal mode, switch to project A, wait ≥ 10 s without touching the device. Pull ids 3–12 (+ 0, 1); SHA-256 each.
2. Power off; content mode (hold TRACK); copy `projects/project01…10.opz`; SHA-256; eject without changes.
3. Expect all ten identical (342,848 B for 73.7, 342,844 for 71/72) [inferred: both are the last saved file].
   Any difference: note which project and whether it was the open one (open projects change as used [proven]).

### 3. Restore projects over the file service

a. **Non-open project.** Back up project B (≠ the start-up project). Open B, add one note, switch to A, wait 10 s.
   Write B's backup (a device-written file) with A open. Read back id B+2: byte-identical. Switch to B: the note is
   gone, every pattern plays as in the backup. Expected [proven by H-P1 for one write].
b. **Open project** (Q-39). Same with B open and stopped. Watch: does the device reload at once, keep playing,
   change the current pattern, or overwrite the write with its own save later (read back after 10 s and after
   switching away)? Record everything. Until this passes, the app must refuse to write the open project.
Rollback: write the pre-test backup of B again.

### 4. User samples restored through content-mode slot folders keep their plug ids

1. Content mode: copy a test sample `optest.aif` (OP-1 format, 44.1 kHz mono) into an **empty** slot folder, e.g.
   `samplepacks/1-kick/10/`. Eject.
2. Normal mode, pull `plugs.json` + slot map. Expect plug id = crc32(`samplepacks/user/optest.aif`), flags 2, in
   kick slot 10 [code: `FUN_80037df4`].
3. Simulate loss: content mode, delete `optest.aif` from its slot folder, eject; the plug and file should be gone
   [inferred: unassigned, then cleaned up]. Pull `plugs.json` to confirm.
4. Copy the same file (same name) into the same slot folder again, eject. Expect **the same plug id** and slot.
   Before step 3, put it on a pattern of a disposable project: that pattern plays it again now (the project names
   the plug id).
5. Cleanup: content mode, delete it from the slot folder, eject (the cleanup should delete it); confirm in
   `plugs.json`.

### 5. Full restore order: disk first, eject, then MIDI

1. On a spare unit, or the main unit right after a verified full backup: change slots, a project, a user preset.
2. Content mode: copy back `projects/`, `config/userPresets.dat` and every user sample into its original slot
   folder (same file names); delete `._*`; eject (import + cleanup + restart).
3. Normal mode: push the backed-up `settings/slotConfiguration.json` (and reinstall zoon engines/patch if any).
4. Read back ids 0, 1, 3–12; compare with the backup: slot map identical, user-sample plug ids identical, projects
   byte-identical; content mode again (read-only): `userPresets.dat` identical; no user sample in no slot.
Why this order: content mode can't reach the slot map, and a slot map that names samples not yet re-imported would
point at missing plugs [inferred]; the cleanup must run before the final map.

### 6. Tape becomes an FX (H-R2: proven with `gater`, 2026-12-02; run it for each new tape effect; then per project)

1. Install a tested zoon FX (trackmask incl. `0x400`; `gater` once built) into **tape slot 2** (dry run
   first). Read back. On the tape track, count the pages (expect two, Q-Z17).
2. On a disposable project: tape + black key 2; mark two tracks for tape (shift + track on tape); play. Expect our
   effect on the marked tracks; tape + black key 1 restores `tapetwo`.
3. Per project: read that (non-open) project, set track 10's record `+0` (active plug id) to the FX's id **only in
   patterns the device wrote** (Q-50), write it, verify by read-back, switch to it. Expect tape = our FX in those
   patterns. Then repeat with the FX **removed from tape's slot map**: does the OS still run a plug id that only the
   project names (`FUN_80107e20` re-selects tracks 8–11 from the project) [inferred]?
4. With `gater` (the first effect built for tape) on the marked tracks, play mode retrig: nothing programmed, the tracks
   pass as without tape (same loudness); the dry signal is replaced, not doubled (level 255: silence on a silence step;
   level 0: the tracks as without tape; 128: half and half); no click when the plug is selected, at play and stop, or
   when the level moves; mute tape: the marked tracks come back dry.
5. Program tape steps with notes on different keys: each note acts as its key says while it lasts (white: 1/2, 3/2,
   hold, reverse, 2nd half, tremolo, silence, each black key the white one on its left at 50 %; the upper octave 1/2,
   3/2 and hold on the left side from F and on the right side from E, mirrored) and the gate rests after it; P1 moves
   where the halves split (a 3/2 on one step is a step and a half open, as a hold then a 1/2, with no gap); live keys
   gate too with the sequencer stopped; the steps stay with the pattern after a restart. A tape note can be shorter
   than a step: the sequencer's default step duration sets it [proven, 2026-11-23]. Does a note's gate end where the
   sequencer ends the note, and do holds on consecutive steps (same key) join with no gap (the note-off and next
   note-on order at a step's edge)? Is the mirrored upper octave easy to play?
   The play mode (hold tape + the blue dial: three modes, no loop [proven, 2026-12-05]) reaches gater (that the dial
   writes byte 17 is inferred), each mode where its LED shows it (thirds, gater v18): green retrig lets the marked
   tracks through, blue mono (the preset) cuts them while no note plays and the sequencer runs (they pass while it is
   stopped), yellow gate ducks them on each window; turning it causes no click. With
   P2 right of its centre each window opens hard and releases over the closed part after it. The reverse rises
   and cuts without a click; the tremolo waves smoothly, one cycle a step.
6. Back to `tapetwo` (tape + black key 1) and to another zoon effect on tape: the marked tracks are not left
   ducked (Q-Z16); restart and recheck.
Rollback: write the original project; tape + black key 1; restore the slot map.

### 7. Console reads beyond `os.ldr` (`opz firmware read --experimental-all`)

1. Update mode. `firmware frames` and `--dry-run` first: only ping, stats, list (`0x02`), read frames.
2. Stats (note `n_page_writes`), listing; then read every listed file (skip folders, names ≤ 32 bytes).
3. Expect each size = listing size; a second read of a few files gives the same SHA-256; known files match
   (`os.ldr` 1.2.45 hash; `settings/*.json` = the MIDI pulls of ids 0/1; projects = ids 3–12). Stats again:
   `n_page_writes` unchanged. Note whether `user/inbox/` holds old uploads (Q-51).
4. Any mismatch, silence or log line about errors: stop, power off with the knob, boot normally, report.
   The dump holds TE files (engines, presets): it never leaves `dev/firmware-dump/`.

### 8. Extra-parameter routes (param_probe)

Settles the unproven drum routes (portamento, note style, note-off, octave pages, filter page, LFO on pitch, sample
pack) of [extra-params.md](../../.agents/skills/opz-engine/references/extra-params.md). Install `dev/engines/test/param_probe`
(shared probe identity: [dev/engines/test](../engines/test/README.md); `npm run opz -- build
dev/engines/test/param_probe`, then the dev app's device page, "test engine param_probe") on the kick track of a
disposable project; restart the OP-Z if `host_probe` was loaded. Every hit clicks, then plays a tone: `byte = 4 ×
(semitones above A2 = 110 Hz)` (a tuner on the USB audio, or `opz ab`). Sequencer stopped unless a step says
otherwise; one change at a time.

| # | Do | Expect | Settles |
|---|---|---|---|
| 1 | key 1 (F); hold track + red dial (portamento) 0 → 100 % while it rings; then a pattern with the portamento step component (glide 1 … 8) on key 1 steps | the tone follows the dial (0 → byte 0 … 100 % → 255) at once; with the component, note whether each step's tone moves | portamento; whether the step component writes byte 12. **[proven 2026-12-05, v8]: the dial (its LED changes colour) leaves the tone at 110 Hz, byte 0: a drum engine never gets byte 12**; the step component untried |
| 2 | key 2 (F♯); hold track + blue dial through retrig, mono, gate, loop | the tone follows the dial through the bytes (no detents [code `0x801252c8`]); write down the byte where the LED turns blue, yellow and red (expected 64, 128, 192: `(4 × byte) >> 8`) | note style's bytes |
| 3 | key 5 (A) held 1 s then released, in each note style; then a sequenced step with a long note length | 440 Hz while held; on release 220 Hz (`onNoteOff` came) or 330 Hz (only the gate byte cleared) or no change | note-off per style |
| 4 | key 3 (G) on steps with the velocity step component −4 … +3 and random; MIDI velocities 1, 64, 127 | byte = 2 × velocity; write down the velocities (expected 4, 8, 16, 32, 64, the step's own 100, 108, 114, 120, 127) | velocity |
| 5 | key 4 (G♯) at every octave from −4 to +4 | byte = note + 64 = 120 + 24·octave (24, 48 … 216) if every page is delivered; below 64 or above 191 = a note outside MIDI 0–127 (Q-35); silence = dropped | octave pages |
| 6 | key 6 (A♯), filter dial 0 → 255, resonance 0 and 255; key 7 (B) with the resonance dial | the tone follows the dial and is **never** muffled or resonant: the OS filter is skipped (flag `0x04`) | filter page, Q-08 |
| 7 | key 8 (C) on the kick, snare, perc and sample tracks (the plug in each) | 110, 175, 277, 440 Hz (bytes 0, 32, 64, 96) | track |
| 8 | key 9 (C♯) with an LFO on pitch (target 160–191), then saw (single) | 440 Hz moving ±191 cents; the one-shot rising up to +381 cents per hit | LFO on pitch |
| 9 | key 12 (E) with an LFO on attack (target 128–159), sine, speed 192 | the tone wobbles at 5.4 Hz around the attack byte | green page: the LFO reaches a remapped knob |
| 10 | key 10 (D) at 90 and 150 BPM, stopped then playing | byte = BPM; while playing, a click every sixteenth | sequencer clock |

Rollback: pick another sound in the slot; the probe stays installed as the shared test engine.

Run so far: item 1 (2026-12-05, `param_probe` v8 on the kick track); items 2–10 open.

### 9. An effect on master (H-R1: proven with `push` v1, 2026-11-24; run it for each new master effect)

1. Install a tested master effect (`"master": true`, trackmask `0x800`; `push`) into **master slot 2** (dry run
   first). Read back. Restart the OP-Z (a new engine loads at boot).
2. On a **disposable project**: master + black key 2. Expect no change at all with P1 0 (the preset's P1): the mix as
   through TE's chorus at 0, no click on the switch. Count the master's pages (expect one: P1, P2, filter, resonance).
3. Play a loop with loud and quiet parts; turn P1 up slowly: quiet parts and tails come up, peaks come down; at 255
   the dynamics are squeezed; back to 0, the mix is as before. P2 is still the OS's drive, filter/resonance the OS's.
4. Leave it playing for minutes with P1 high, with every track and FX1/FX2 busy (the OS's heaviest load): no glitch,
   no freeze. Stop and start the sequencer, change patterns, change projects and come back.
5. Restart the OP-Z with that project open (it loads with the plug picked): it must start and play normally.
6. Master + black key 1: TE's chorus is back, the mix as before.
Note `system.log`'s CRC of the installed `push.engine` against the build (SKILL step 7) if anything misbehaves.
Rollback: master + black key 1 in the project; restore the slot map.

### 10. The rounding mode in an engine's context (rnd_probe, Q-Z19)

**Result [proven 2026-12-01]:** the user tested the rounding build v7 on lead and bass, including with other engines
and FX playing, and reported **1 beep in every condition**: `ASTAT.RND_MOD` was clear and the half-register multiply
rounded `0x4000 × 1` to 0 (tie to even), matching the simulator. Both checklist items passed; Q-Z19 is settled
for these contexts.
This tests the mode bit and one multiply, not every rounding instruction or Q-Z8's 32×32 multiply.

Install `dev/engines/test/rnd_probe` (shared probe identity, version 7: [dev/engines/test](../engines/test/README.md);
`npm run opz -- build dev/engines/test/rnd_probe`, then the dev app's device page, `host_probe` labelled
`test engine rnd_probe`) on a **disposable
project**, and restart the OP-Z (a replaced engine runs only after a restart).

| # | Do | Expect | Settles |
|---|---|---|---|
| 1 | the lead track, plug `host_probe` (the rounding build); hold any key 2 s | 1 to 4 beeps at 880 Hz (count them): 1 = to even (the simulator is right), 2 = up (`RND_MOD` set), 3 = up with the bit clear, 4 = the bit set but to even | Q-Z19 |
| 2 | the same with the sequencer playing a pattern on other tracks (TE's engines and FX running), and on the bass track | the same count | whether the mode changes with the OS's load or the track |

Rollback: pick another sound in the slot; the probe stays installed as the shared test engine.

### 11. The file service over Bluetooth

Chrome or Edge on a computer first, then Chrome on Android and Bluefy on an iPhone. TE's app closed and the OP-Z
connected to nothing else over Bluetooth (not in Audio MIDI Setup); no USB cable unless the step says so. Read only,
except steps 3 and 6.

| # | Do | Expect | Settles |
|---|---|---|---|
| 1 | Press the Bluetooth button under the OP-Z (light flashes blue); zoon → connect over bluetooth → pick the OP-Z | it is in the chooser; it connects (note any pairing prompt); the slots load | the GATT path, pairing |
| 2 | Back up without projects, then with projects (or stop after the first project); note both times | the same hashes as a USB backup taken just before; the times decide the "with projects" choice over Bluetooth | pulls, StateSync, speed |
| 3 | Install or update one engine from the sounds page; note the time; then push the same again | read-back passes; the second time it is skipped (skip probe) | pushes, keep-alives under load |
| 4 | Hold the Bluetooth button during a read | zoon says the OP-Z went away; nothing changed | link loss |
| 5 | Plug the USB cable in too, then back up over Bluetooth | it works as in 2 | a cable beside a Bluetooth session |
| 6 | With the dev app's console open (`[zoon]` lines): install or update one engine, then back up with projects; then record a sample on the OP-Z (or remove a user sample there) and read the OP-Z again | every session after the first opens "still bound" in under 1 s; no "state CRC … is not the settings'" line; "settings unchanged" when nothing changed, and a pull after the device-side change | session resume, settings cache, the state-CRC question |

Done (Chrome on a computer): 1, 2 without projects, 3 with two new engines (untimed, a few minutes in all) on
2026-11-27; 2 with projects (a bit under 5 minutes, so "with projects" stays offered over Bluetooth) and the skip
probe in 3 on 2026-11-29. On 2026-12-02 (timings logged): every session opened right after another waited 6.1–6.5 s
(USB and Bluetooth), the notifications reached 240 B, and a 19 KB install pushed in 1.65 s of a ~32 s install. Then
6 without its device-side change: every later session opened "still bound" in 0.00–0.92 s, the settings cache hit
after reads, an install and a slot write, an install placed in a slot took ~6.6 s over Bluetooth, and a backup with
projects ~3.8 minutes over USB (one session for the ten). Left: the hashes against a USB backup in 2, then 4, 5, the
device-side change in 6, Android and Bluefy.

If a step fails, note the zoon log and `systeminfo/system.log` (update mode): BLE lines ("sysexpos should be 0", "Ble
message too big") say which side broke the packets. Nothing to roll back: step 3 is a normal install.
