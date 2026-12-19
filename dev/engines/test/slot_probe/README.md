# slot_probe

A test instrument for the unproven memory slots ([Q-16, H-16](../../../docs/open-questions.md#open)): the probe identity built into slot 255, with a canary over its own window and another over every other unproven slot (91–254). Not a musical engine, never in the app's release catalog. Install it only on a spare project.

**Slot 90 is proven** [2026-12-19]: version 11 booted there, beeped 90, and its sines stayed clean through a long session and restarts. It is the community's now ([memory-slots.md](../../../sdk/memory-slots.md#community-range)). Version 13 tests the rest at once: slot 255 runs it, and the range canary sees any write into 91–254.

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, version 13, slot 255 (window `0x81CD7400`–`0x81CD87FF`, CRC `496066dc`). Version 11 was in slot 90, 12 in slot 58 ([README](../README.md)). Only the probe identity may take a slot above 90, never in a release (`isProbeIdentity` in `packages/core/src/engine/slots.ts`) |
| Kind | synth (`trackmask` 240: bass, lead, arp, chord) |
| Own canary | at every note-on it checks its window: its code and constants against their checksum taken at boot (`initModule`), and a pattern written at boot over the rest of the window (its `.bss`, 2,892 bytes, up to 8 bytes from the window's top) |
| Range canary | at boot it writes a pattern over slots 91–254 (`0x81C0A400`–`0x81CD73FF`, 820 KB, ~1.7 ms), then checks it 512 bytes at a time, one chunk in each render of a sounding voice: a full pass in ~2.4 s of one held note, faster with more voices |
| P1 **sine** (0–191, latched at note-on) | intact: a sine at the note with TE's gains (level, pan, velocity, track) × the envelope |
| P1 **slot** (192–255) | intact: the slot it runs in, read from where its export table sits (not from `plug.json`), at a fixed level: each digit that many short 1 kHz beeps, a 0 one long 500 Hz beep, a pause between digits. Slot 255: 2 beeps, a pause, 5, a pause, 5 (~3.4 s: hold the key) |
| Broken | a failed check latches until a restart. From the next note-on, a buzz instead of the sine (a square chopped at ~21 Hz), and the slot mode beeps, buzzing, the slot found written first: 255 for its own window, else the range's slot |
| P2 | nothing |
| Presets | 0 sine, 1 slot |

Off the OP-Z (the simulator's host build, the lab) only the `.bss` pattern is checked and the slot reads 0 (one long low beep). `opz crashcheck` and `opz cycles` run the device build in slot 255: the checksum and the range there too. `opz build --define SLOT_PROBE_NO_RANGE` builds it without the range canary. Worst block 118.8 cycles a sample a voice (105.9 without the range), more on the device, whose DDR reads the bench doesn't time.

## Procedure

1. **Back up** the OP-Z (the app's backup, and copy the content-mode disk). A crash at every boot would need update mode and maybe a factory reset ([device.md § Recovery ladder](../../../docs/device.md#recovery-ladder)): zoon's engine cleanup leaves `host_probe` alone (a zoon engine by name).
2. If `host_probe` is still placed on master from `load_meter`, take it off first (TE's chorus back) on the dev app's device page: version 13 is a synth.
3. `npm run opz -- build dev/engines/test/slot_probe` (the dev app offers the newest build of the probe identity: rebuild this one last), `npm run dev`, device page: install "test engine slot_probe". The install reads slot 255 back. The app refuses to write to a unit with an engine it doesn't know, and any engine in 91–254 is one, so an install that goes through also means the fill overwrites no engine.
4. **Restart the OP-Z before playing it**: until then the old code runs under the new plug ([KB-4](../../../docs/known-bugs.md#kb-4-a-replaced-engine-runs-its-old-code-until-a-restart)). It should boot as usual. `npm run opz -- log --debug --verbose` during the boot shows the loader's lines: no `dlm:` error for `host_probe`, and `system.log` has its install CRC `496066dc`.
5. Place `host_probe` on the lead track, select it in the spare project.
6. Preset 1 (**slot**), hold a key: 2 beeps, 5, 5. It runs from slot 255, and the hold ran a first full pass of the range.
7. Preset 0 (**sine**): play, then use the OP-Z as usual for a long while with notes on this track now and then: patterns playing, other projects, sample packs, other engines, Bluetooth, a zoon backup, a few restarts. Hold a note a few seconds now and then so the range gets a full pass. Clean sines: every unproven slot intact. A buzz: something wrote into one: preset 1 beeps which (note what was happening, restart to re-arm).

Results for Q-16: boots, beeps 255 and stays clean through all that: slot 255 runs and nothing else writes into 91–255 (on this unit and OS), so they open like slot 90. Buzzing beeps of a slot: something writes there. Silence with a `dlm:` error: the loader refuses slot 255. A crash at boot: recover (step 1), then try `--define SLOT_PROBE_NO_RANGE` (versions raised) to tell slot 255 from the range's fill.

## Back to slot 58

Version 12 was this folder in slot 58: set `memoryslot` back to 58, raise both versions past the counter in [../README.md](../README.md), build, install, restart. The registration moves on the re-import, like `buffer` v18 ([memory-slots.md § Windows](../../../sdk/memory-slots.md#windows)). The same probe then beeps 5 and 8: a control (a buzz there too would mean the probe, not the slot).
