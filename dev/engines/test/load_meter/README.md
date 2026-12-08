# load_meter

A test effect for the master track, for OS 1.2.45 only. It reads how much of each 64-frame block the OP-Z has spent when master's turn comes, whether a block came late and whether the sequencer task falls behind, and beeps them every ~4 s. P1 burns a set load to find a pattern's headroom. The mix passes untouched between the beeps. Made to tell the two kinds of freeze apart ([Q-buffer](../../../docs/open-questions.md#q-buffer-the-tape-effects-freezes)): through an overload the audio interrupt still runs and the beeps go on, through a hang (a stuck core, a call that never returns) one block loops (a buzz) and nothing beeps.

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, slot 58, version 9 ([README](../README.md)) |
| Kind | master effect (`trackmask` 2048, `"master": true`): in place on the main mix, in place of TE's chorus (116 cycles per sample: the project runs that much lighter with it) |
| How it measures | the audio interrupt stores the cycle counter at its entry (`0x81004CA4`, before the USB input and the mix), the sequencer task's backlog is its semaphore's count (`0x819CC898`) [code, [cpu.md § The audio path](../../../docs/cpu.md#the-audio-path)]. At master's turn, the counter less the entry is the block's work so far: the USB input, the instruments, the tape, FX1, FX2 and the interrupts nested in them. Read only, both in DDR |
| Report, every ~4 s | each part only when it applies, in this order: |
| long low tone | a block came late: two master calls over 1.5 blocks apart, the interrupt entering over 1/8 block late, or master's turn past the block. The audio interrupt overran |
| long high tone | the sequencer task fell 2 or more blocks behind: the screen, the keys and the note-offs starve |
| digits | **high beeps** for the tens, a pause, **low beeps** for the units: the busiest block of the last 4 s at master's turn, in hundredths of the block wall (580,499 cycles: 1 = 91 cycles per sample). 6 high, 3 low: 63 |
| warble | in place of the digits: the entry time didn't read as one (another OS version?) |
| P1 **burn** | under 16 none. Above, `(P1 >> 4) × 100` cycles per sample burnt after the measure (100 at 16, 1,500 at 255): a heavier effect on master, set by hand |
| P2 | the OS's drive: never read |
| CPU | 2.6 cycles per sample at P1 0 (`opz cycles`), plus the burn |

Without the cycle counter (the simulator's host build, the lab) nothing is read and nothing beeps: the mix passes bit for bit.

## Procedure

1. Install it from the dev app's device page (test builds), restart the OP-Z. After any freeze, check its CRC in `system.log` (`93d58467`).
2. **Calibrate**: a new project, nothing playing, `host_probe` on master, P1 at 0: the OS's own share (a few hundredths). Note it.
3. **The freezing pattern**: `host_probe` on master in place of the chorus, P1 at 0, the tape effect that froze it on the tape. Play and listen to a few reports, then play→stop until it freezes. **Through the freeze**: beeps going on (a long low or high tone, then the digits) mean an overload, only a buzz means a hang.
4. **Headroom** (the tape empty): P1 one step up (16, 32, …: 100 cycles per sample each) while it plays, a few play→stop each. The first step with a long low tone, or the one that freezes, is over the headroom left at master's turn. Compare with what the tape effect costs (`buffer` up to ~200 a sample on the device estimate, TE's `dist` ~464, `gater` ~105, `orbit` ~306).
