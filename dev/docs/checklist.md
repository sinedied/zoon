# Hardware checklist

What is still to check on a real OP-Z, one line each. Longer procedures are in [open-questions.md](open-questions.md#procedures). When a check passes, tick it here, update the doc it belongs to and label the fact [proven] with the date ([evidence labels](README.md#evidence-labels)).

Before any check: TE's app closed, a fresh backup, a disposable project (never the one the OP-Z starts with), one change at a time, and a restart after installing an engine ([golden safety rules](README.md#golden-safety-rules)).

## Restore and projects

- [x] **Restore the project open on the OP-Z** (Q-39, [#3b](open-questions.md#3-restore-projects-over-the-file-service)): it reloads at once and its unsaved edits are replaced, a restore while it plays stops the sequencer, the open pattern stays, and after switching away and back the file is still the restored one [proven 2026-12-09].
- [x] Restore non-open projects through the app, then play them on the device ([#3a](open-questions.md#3-restore-projects-over-the-file-service)): project 10 edited, restored over USB, plays as in the backup [proven 2026-12-09].
- [x] **The skip probe on a restored project**: right after a project write, the same push again is skipped, with no project read [proven 2026-12-09, USB: projects 10 and 1 (open) changed on the device, each pushed in 16.5 s then probed in 2.3 s, the 8 identical ones skipped in 2.3 s each].
- [ ] **TE's rdmt packs put back in a restore**: on an OP-Z without them, restore a backup whose slots use them, with TE's four files added in the restore panel. The packs install (app log: `packs added and verified`), their slots are placed, the kits play, and content mode lists them in their slot folders.
- [ ] A MIDI project pull is byte-identical to the content-mode copy ([#2](open-questions.md#2-quick-midi-backup--content-mode-copy-byte-for-byte)).

## Samples

The samples page (dev server, `#/samples`) saves the packs, to copy into a slot folder in content mode: [content.md § Pack format](content.md#pack-format).

- [ ] **A zoon drum kit** written to a drum slot folder imports on eject and plays every key with its region, pitch, gain and direction, and its play mode with the track's note style on retrig. Its `zoon_*` keys change nothing.
- [ ] **A zoon synth sample** written to a synth slot folder: its pitch matches its root, its loop holds while the key is held and lets go to the end on release.
- [ ] A changed pack dropped under a name the OP-Z already has is assigned as it was, not imported (zoon's names carry the pack's CRC to avoid it).
- [ ] A 48 kHz WAV dropped in content mode plays 1.47 semitones flat (the import doesn't resample it).

## Live state

`npm run opz -- live --follow --record live.jsonl` on a unit (TE's app closed), then the same over Bluetooth with the live screen ([protocol.md § The replica](protocol.md#the-replica-zoon)).

- [ ] **The burst and the bank**: a first run gets `$11 $14 $03 $04 $07 $0C` and the whole bank, each `$09` acked, and the snapshot's bytes match a project pull of the open project (its patterns, after a save).
- [ ] **A knob** sends `$0E` with the track's 18 bytes, a step edit a `$02` delta of type 0, both shown named in `opz live --follow`.
- [ ] **The page and the buttons**: `$06` changes with the dials' page (bits 6–7) and with shift, tempo, mixer, screen, stop, record, track and project held (bits 13–15, 21–25), a held step in bits 8–12. Note which are missing until something changes after a new session.
- [ ] **The track and play**: `$03` byte 1 follows the active track and play (bit 4), byte 0 the octave.
- [ ] **Another project**: a new `$07`, then a new bank (or zoon's `$08` 2 s later).
- [ ] **A clear or a copy** (types 1–6): zoon asks for the bank again and catches up.
- [ ] **Two clients**: with the live screen on, TE's app (or a second screen) gets no answer, and the zoon app's reads (the active project) fail with "did not answer".
- [ ] **Over Bluetooth**: the bank arrives (how long), and knob turns keep up.
- [ ] **The module**: `$14` as a module is plugged in and out (several, connected before its name), its name on the screen's module track.
- [ ] **The sampler**: `$1A` byte 4 bit 0 opens the screen's sampling panel, `$19`'s start and end follow the slice. The picture after zoon's `$15` (a flat `0x1F` line after a fresh boot), a new one pushed on a track change to another sample pack and after a sampling, each `$16` acked, over USB and Bluetooth.
- [ ] **`$1B`**: the sampler's input meter, and on master's dial page 2 the compressor's side-chain level.
- [ ] **Punch-in notes**: channel-13 notes over USB and Bluetooth with the default MIDI settings (`5 + 12 × target + key`), the screen's performance panel following the held keys. With MIDI out off: none.
- [ ] **Step components**: shift and a step with components sets `$06`'s selected step, the screen names the last one set.
- [ ] **The song**: `$07` byte 18 counts the chain's next entry while it plays, the screen marks the playing one.
- [ ] **Mic mode**: `$04` bit 28 and its level and FX bits, the tempo, project and mixer buttons doing nothing on the screen meanwhile.
- [ ] **The master chord and the lights**: the screen's chord clock and light spots against TE's app's on the same project (its lights panel and chord clock), and against the OP-Z's step keys on the lights track.

## Device

- [ ] `restart-into-content` switches to content mode once, not sticky ([#1](open-questions.md#1-restart-into-content-switches-to-content-mode)).
- [x] Console reads beyond `os.ldr` (`opz firmware read --experimental-all`), and whether `user/inbox/` keeps staged copies (Q-51): 284 of 285 listed files (66.3 MB, ~100 s) read with every size matching the listing, `os.ldr` and `os.crc32` re-read identical, `n_page_writes` unchanged. `user/inbox/` keeps them: 37 files, 7.4 MB [proven 2026-12-11] ([firmware.md](firmware.md#dumping-your-firmware-opz-firmware), [device.md](device.md#storage)).
- [ ] `npm run opz -- firmware info` in update mode: `0x02`, `0x35` and `0x07` answer with the texts of the disk's `version.txt` and `serial.txt`, `n_page_writes` unchanged ([firmware.md](firmware.md#update-mode-console)). Then mark them proven in the table.
- [ ] **H-U2, the console's rename and delete**: `npm run opz -- firmware stage --test` (normal mode), then `npm run opz -- firmware rename-test` (update mode): rename replaces the target and reads back, every test file deleted, nothing else in the listing changed. Then set `CONSOLE_WRITES_PROVEN` in `packages/core/src/firmware/protocol.ts` and mark `0x29`/`0x37` proven ([firmware.md § engine cleanup](firmware.md#the-engine-check-and-cleanup)).
- [x] **`buffer` v18 moved to slot 5**: a unit with v17 (slot 2) updated to v18, the install's read-back showing `engines/buffer.engine` in slot 5, and it plays after the restart [proven 2026-12-12] ([memory-slots.md](../sdk/memory-slots.md)).
- [ ] **zoon on unit X3CLATAG** (TE's unreleased engines registered): the recovery page's engine check finds no unofficial engine and lists `bode`, `dxfm`, `fmedit2`, `lead` and `swirl` as unreleased. Back up, then install and place `bonze` (slot 1, beside `bode`) and `buffer` v18 from the app. Restart: both play, and `opz log --debug --verbose` shows no `dlm:` error.
- [ ] The content-mode disk's name: "OP-Z Disk" ([device.md](device.md#boot-modes)) or "OP-Z" (the app's text)?
- [ ] At the next crash or hang, with `opz log --debug --verbose --out FILE` running: do its last lines or a crash dump reach the port, and is there a `crash0N.log` (Q-24, [KB-7](known-bugs.md#kb-7-a-crash-can-leave-no-crash-log))?

## Bluetooth

[#11](open-questions.md#11-the-file-service-over-bluetooth) has the steps.

- [ ] A Bluetooth backup's hashes equal a USB backup's taken just before.
- [ ] Holding the Bluetooth button during a read: zoon says the OP-Z went away, nothing changed.
- [ ] A USB cable plugged in during a Bluetooth session.
- [ ] After recording or removing a sample on the OP-Z, zoon pulls the settings again (the state CRC is refreshed).

## Engines and the host

- [ ] Flags `0x08`/`0x10` show the centre LED cue, and `0x20` makes the sends sound squared (`rebound`) (Q-08).
- [ ] After `gater` on tape, a TE effect in a tape slot doesn't leave the marked tracks ducked (Q-Z16, [KB-2](known-bugs.md#kb-2-the-tape-ducker-is-reset-only-at-boot)).
- [ ] A `0x04` plug and a TE synth on one track across two patterns: the OS filter's resonance on the `0x04` plug, then the recovery (Q-Z18, [KB-1](known-bugs.md#kb-1-the-track-filter-sticks-after-a-pattern-change)).
- [ ] Mic or line input heard through a zoon FX on FX1 (Q-13).
- [ ] `load_meter` (`dev/engines/test/load_meter`) on master in the pattern that freezes: the calibration, the readings while it plays, whether its beeps go on through a freeze (an overload) or stop (a hang), the headroom on P1 with the tape empty (Q-buffer).
- [ ] The drum routes left with `param_probe` ([#8](open-questions.md#8-extra-parameter-routes-param_probe)): the portamento step component, velocity, the filter page, the track, the LFO on pitch and on a remapped knob, the sequencer clock, notes past octave +2 (Q-35). The play modes and octave pages −1…+2 work (`otoh`, `nioh`) [proven 2026-12-07].
- [x] Memory slot 90: [`slot_probe`](../engines/test/slot_probe/README.md#procedure) beeps 90 and its sines stay clean through a long session and restarts (Q-16) [proven 2026-12-19]. Then back to slot 58.
- [x] Memory slots 91–255: [`slot_probe`](../engines/test/slot_probe/README.md#procedure) v13 runs in slot 255, and its sines stay clean through a long session, a heavy pattern and restarts (its range canary over 91–254, Q-16) [proven 2026-12-19]. Then back to slot 58.
- [ ] A fresh project's mixer levels, and which control writes the master's bytes 14/15 (Q-Z7).
- [ ] The hardware A/B of the simulator against the OP-Z, 13 items ([open-questions.md](open-questions.md#hardware-ab-checklist-host-fidelity): Q-Z1–Q-Z7, Q-Z13, Q-Z15), the arpeggiator by ear among them (item 13: Q-Z10–Q-Z12).
- [ ] Each new tape effect ([its check](../../.agents/skills/opz-engine/references/kinds.md#tape-effect-hardware-check)) and master effect ([its check](../../.agents/skills/opz-engine/references/kinds.md#master-effect-hardware-check)) gets its procedure once.

## Custom firmware (spare unit only)

- [ ] Reinstalling TE's `.zfw` recovers a unit after a deliberately bad `os.ldr`, then whether the bootloader refuses a patched OS (Q-48, [firmware.md](firmware.md#cfw-approach)).
