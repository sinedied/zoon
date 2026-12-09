# load_meter

A test effect for the master track, for OS 1.2.45 only. It reads how much of each 64-frame block the OP-Z has spent when master's call ends, whether a block came late and whether the sequencer task falls behind, and beeps them every ~4 s. P1 burns a set load, up to the whole block. The mix passes untouched between the beeps. Made to tell the two kinds of freeze apart ([Q-buffer](../../../docs/open-questions.md#q-buffer-the-tape-effects-freezes)): through an overload the audio interrupt still runs and the beeps go on, through a hang (a stuck core, a call that never returns) one block loops (a buzz) and nothing beeps.

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, slot 58, version 10 ([README](../README.md)) |
| Kind | master effect (`trackmask` 2048, `"master": true`): in place on the main mix, in place of TE's chorus (116 cycles per sample: the project runs that much lighter with it) |
| How it measures | the audio interrupt stores the cycle counter at its entry (`0x81004CA4`, before the USB input and the mix), the sequencer task's backlog is its semaphore's count (`0x819CC898`) [code, [cpu.md § The audio path](../../../docs/cpu.md#the-audio-path)]. When master's call ends, the counter less the entry is the block's work so far: the USB input, the instruments, the tape, FX1, FX2, the burn and the interrupts nested in them. Read only, both in DDR |
| Report, every ~4 s | each part only when it applies, in this order: |
| long low tone | a block came late: two master calls over 1.5 blocks apart, the interrupt entering over 1/8 block late, or master's call ending past the block. The audio interrupt overran |
| long high tone | the sequencer task fell 2 or more blocks behind: the screen, the keys and the note-offs starve |
| digits | **high beeps** for the tens, a pause, **low beeps** for the units: the busiest block of the last 4 s when master's call ends, in hundredths of the block wall (580,499 cycles: 1 = 91 cycles per sample). 6 high, 3 low: 63. An empty project with TE's plugs reads 17 to 27 [proven 2026-12-09, version 9] |
| warble | in place of the digits: the entry time didn't read as one (another OS version?) |
| P1 **burn** | under 4 none. Above, P1 × 2,268 cycles a block (35 a sample, 0.4 of the reading a step: 255 takes 99.6 % of the block), burnt in master's call and counted in the reading: a heavier effect on master, set by hand. Version 9 burnt after the measure and at most 1,500 a sample: P1 changed nothing |
| P2 | the OS's drive: never read |
| CPU | 2.8 cycles per sample at P1 0 (`opz cycles`), plus the burn |

Without the cycle counter (the simulator's host build, the lab) nothing is read and nothing beeps: the mix passes bit for bit.

## Procedure

1. Install it from the dev app's device page (test builds), restart the OP-Z. After any freeze, check its CRC in `system.log` (`2787032f`).
2. **Calibrate**: a new project, nothing playing, `host_probe` on master, P1 at 0: the OS's own share. Then raise P1 slowly: the reading climbs with it (P1 128 adds ~50). Past 100 the long low tone: whether the OP-Z then freezes, and whether it comes back when the burn stops (the knob can't move once the tasks starve: likely a power-off), shows what an overload does.
3. **The freezing pattern**: `host_probe` on master in place of the chorus, P1 at 0, the tape effect that froze it on the tape. Play and listen to a few reports, then play→stop until it freezes. **Through the freeze**: beeps going on (a long low or high tone, then the digits) mean an overload, only a buzz means a hang.
4. **Headroom** (the tape empty): the reading while it plays, and over a few play→stop: 100 less it is the headroom (1 = 91 cycles per sample). P1 can stand in for the tape effect: P1 ≈ its cost per sample / 35. Compare with what the tape effect costs (`buffer` up to ~200 a sample on the device estimate, TE's `dist` ~464, `gater` ~105, `orbit` ~306).
