# slot_probe

A test instrument for the memory slots ([H-16](../../../docs/open-questions.md#retired-ids)): the probe identity with a canary over its own window and, built with `SLOT_PROBE_RANGE`, another over slots 91–255. Not a musical engine, never in the app's release catalog. Install it only on a spare project.

**Every slot is proven** [2026-12-19]: version 11 booted and played in slot 90, version 13 in slot 255 with the range canary over 91–254, their sines clean through long sessions, a heavy pattern and restarts. Slots 90–255 are the community's now ([memory-slots.md](../../../sdk/memory-slots.md#community-range)). Version 14 is back in slot 58, the probe identity's, the range canary off.

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, version 14, slot 58, CRC `982f3cc8` ([README](../README.md)). Version 11 was in slot 90 (CRC `93811e46`), 13 in slot 255 with the range canary (CRC `496066dc`) |
| Kind | synth (`trackmask` 240: bass, lead, arp, chord) |
| Own canary | at every note-on it checks its window: its code and constants against their checksum taken at boot (`initModule`), and a pattern written at boot over the rest of the window (its `.bss`, up to 8 bytes from the window's top) |
| Range canary | only built with `--define SLOT_PROBE_RANGE`: at boot it writes a pattern over slots 91–255 but its own (820 KB, ~1.7 ms), then checks it 512 bytes at a time, one chunk in each render of a sounding voice: a full pass in ~2.4 s of one held note, faster with more voices. **Never on a unit with an engine in one of those slots**: the fill overwrites it |
| P1 **sine** (0–191, latched at note-on) | intact: a sine at the note with TE's gains (level, pan, velocity, track) × the envelope |
| P1 **slot** (192–255) | intact: the slot it runs in, read from where its export table sits (not from `plug.json`), at a fixed level: each digit that many short 1 kHz beeps, a 0 one long 500 Hz beep, a pause between digits. Slot 58: 5 beeps, a pause, 8 (hold the key) |
| Broken | a failed check latches until a restart. From the next note-on, a buzz instead of the sine (a square chopped at ~21 Hz), and the slot mode beeps, buzzing, the slot found written first: its own for its window, else the range's slot |
| P2 | nothing |
| Presets | 0 sine, 1 slot. Installed presets are gone after a restart: turn P1 fully up for the slot mode |

Off the OP-Z (the simulator's host build, the lab) only the `.bss` pattern is checked and the slot reads 0 (one long low beep). `opz crashcheck` and `opz cycles` run the device build in its slot: the checksum and, with the define, the range there too. Worst block 105.9 cycles a sample a voice, 118.8 with the range canary, more on the device, whose DDR reads the bench doesn't time.

## Procedure

To test a slot again (another OS version): set its `memoryslot`, raise both versions past the counter in [../README.md](../README.md), add `--define SLOT_PROBE_RANGE` to the build only on a unit with no engine in 91–255.

1. **Back up** the OP-Z (the app's backup, and copy the content-mode disk). A crash at every boot would need update mode and maybe a factory reset ([device.md § Recovery ladder](../../../docs/device.md#recovery-ladder)): zoon's engine cleanup leaves `host_probe` alone (a zoon engine by name).
2. If `host_probe` is still placed on master from `load_meter`, take it off first (TE's chorus back) on the dev app's device page: this one is a synth.
3. `npm run opz -- build dev/engines/test/slot_probe` (the dev app offers the newest build of the probe identity: rebuild this one last), `npm run dev`, device page: install "test engine slot_probe". The install reads the slot back.
4. **Restart the OP-Z before playing it**: until then the old code runs under the new plug ([KB-4](../../../docs/known-bugs.md#kb-4-a-replaced-engine-runs-its-old-code-until-a-restart)). It should boot as usual. `npm run opz -- log --debug --verbose` during the boot shows the loader's lines: no `dlm:` error for `host_probe`, and `system.log` has its install CRC.
5. Place `host_probe` on the lead track, select it in the spare project.
6. P1 fully up, hold a key: the slot's number. A sine after the restart also proves it: the build only loads into its own slot's window.
7. P1 down: play, then use the OP-Z as usual for a long while with notes on this track now and then: patterns playing, a heavy one, other projects, sample packs, other engines, Bluetooth, a zoon backup, a few restarts. With the range canary, hold a note a few seconds now and then for a full pass. Clean sines: intact. A buzz: something wrote into a slot it watches, the slot mode beeps which (note what was happening, restart to re-arm).

Results: boots, plays and stays clean through all that: the slot runs and nothing else writes there (on this unit and OS). A buzz: something writes there. Silence with a `dlm:` error: the loader refuses the slot. A crash at boot: the OS can't take the slot (recover, step 1). Then move it back to slot 58 the same way, the range canary off: the registration moves on the re-import, like `buffer` v18 ([memory-slots.md § Windows](../../../sdk/memory-slots.md#windows)).
