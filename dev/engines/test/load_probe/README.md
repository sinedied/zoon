# load_probe

A test effect for FX1 and FX2 that finds how much CPU the OP-Z gives an effect before it hangs ([open-questions.md](../../../docs/open-questions.md)
Q-space, Q-46). It plays nothing but blips, makes no OS call, and does nothing until a note on its track arms it, so a
project saved with a high load still boots (a hang needs only a power cycle).

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, slot 58, version 4 ([README](../README.md)); shown as `load_probe` |
| Kind | effect: FX1, FX2 (`trackmask` 768), flags 24 (0x18): the centre LED cue on P1 and P2 (step 8) |
| Arming | any note 53–76 on its track (a key with the track selected); reset at every boot or plug selection |
| P1 **load** | 16 steps (its top 4 bits): step k burns k × 100 cycles per sample, 0 to 1,500, timed on the `CYCLES` counter (the same on any core) |
| P2 **memory** | 16 steps: step m reads and writes m KB of its pool per block, one word per 32-byte line along 64 KB (every access a cache miss); `space` makes ~12 KB |
| Blips | when the load step changes: one blip per step (step 0: one long blip) |
| CPU | 3 cycles per sample idle; armed, k × 100 + the memory walk (`opz cycles`: 801 at step 8, 1,501 at 15) |

## Procedure

1. Install it from the dev app's Sounds tab (test builds), restart the OP-Z.
2. In the project that hangs, put `load_probe` on the effect's track (FX2 for space), everything else as it was.
3. Select the track, press a key to arm it, set P2 (memory) to the effect's traffic, play.
4. Raise P1 one step at a time (count the blips), at each step playing, stopping and moving knobs for ~30 s.
5. Note the last step that held and the one that hung: the ceiling for that project, in cycles per sample.
