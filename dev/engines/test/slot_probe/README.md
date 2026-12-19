# slot_probe

A test instrument for the unproven memory slots ([Q-16, H-16](../../../docs/open-questions.md#open)): the probe identity built into one of them, with a canary over its whole 5 KB window. Not a musical engine, never in the app's release catalog. Install it only on a spare project.

**Slot 90 is proven** [2026-12-19]: version 11 booted there, beeped 90, and its sines stayed clean through a long session and restarts. It is the community's now ([memory-slots.md](../../../sdk/memory-slots.md#community-range)). Version 12 is back in slot 58, the probe identity's. To test another slot (91–255, slot 255 next), set its `memoryslot`, raise both versions past the counter in [../README.md](../README.md), and follow the procedure below with that slot's number.

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, version 12, slot 58 (slot 90 for version 11, window `0x81C09000`–`0x81C0A3FF`, CRC `93811e46`) ([README](../README.md)). Only the probe identity may take a slot above 90, never in a release (`isProbeIdentity` in `packages/core/src/engine/slots.ts`) |
| Kind | synth (`trackmask` 240: bass, lead, arp, chord) |
| Canary | at every note-on it checks its window: its code and constants against their checksum taken at boot (`initModule`), and a pattern written at boot over the rest of the window (its `.bss`, 3,168 bytes, up to 8 bytes from the window's top). Anything else writing into the slot breaks one. A failed check latches until a restart |
| P1 **sine** (0–191, latched at note-on) | intact: a sine at the note with TE's gains (level, pan, velocity, track) × the envelope |
| P1 **slot** (192–255) | the slot it runs in, read from where its export table sits (not from `plug.json`), at a fixed level: each digit that many short 1 kHz beeps, a 0 one long 500 Hz beep, a pause between digits. Slot 90: 9 beeps, a pause, a long low beep (~2.4 s: hold the key) |
| Broken | a buzz instead of either: a square chopped at ~21 Hz |
| P2 | nothing |
| Presets | 0 sine, 1 slot |

Off the OP-Z (the simulator's host build, the lab) only the pattern is checked and the slot reads 0 (one long low beep). `opz crashcheck` runs the device build in slot 90: the checksum there too.

## Procedure

1. **Back up** the OP-Z (the app's backup, and copy the content-mode disk). A crash at every boot would need update mode and maybe a factory reset ([device.md § Recovery ladder](../../../docs/device.md#recovery-ladder)): zoon's engine cleanup leaves `host_probe` alone (a zoon engine by name).
2. If `host_probe` is still placed on master from `load_meter`, take it off first (TE's chorus back) on the dev app's device page: version 11 is a synth.
3. `npm run opz -- build dev/engines/test/slot_probe` (the dev app offers the newest build of the probe identity: rebuild this one last), `npm run dev`, device page: install "test engine slot_probe". The install reads slot 90 back.
4. **Restart the OP-Z before playing it**: until then the old code runs under the new plug, and `load_meter`'s (an effect) hung the unit when played as this synth ([KB-4](../../../docs/known-bugs.md#kb-4-a-replaced-engine-runs-its-old-code-until-a-restart)). It should boot as usual. `npm run opz -- log --debug --verbose` during the boot shows the loader's lines: no `dlm:` error for `host_probe`, and `system.log` has its install CRC `93811e46`.
5. Place `host_probe` on the lead track, select it in the spare project.
6. Preset 1 (**slot**), hold a key: 9 beeps, a pause, a long low beep. It runs from slot 90.
7. Preset 0 (**sine**): play, then use the OP-Z as usual for a long while with notes on this track now and then: patterns playing, other projects, sample packs, other engines, Bluetooth, a zoon backup, a few restarts. Clean sines: the window intact. A buzz: something wrote into slot 90 (note what was happening, restart to re-arm).

Results for Q-16: boots, beeps 90 and stays clean through all that: slot 90 runs and nothing else writes there (on this unit and OS). A buzz: something writes there. Silence with a `dlm:` error: the loader refuses the slot. A crash at boot: the OS can't take the slot (recover, step 1).

## Back to slot 58

Version 12, this folder's: `npm run opz -- build dev/engines/test/slot_probe`, install, restart. The registration moves on the re-import, like `buffer` v18 ([memory-slots.md § Windows](../../../sdk/memory-slots.md#windows)). The same probe then beeps 5 and 8: a control (a buzz there too would mean the probe, not the slot).
