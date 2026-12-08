# load_probe

A test effect for FX1 and FX2 that finds how much CPU the OP-Z gives an effect before it hangs ([open-questions.md](../../../docs/open-questions.md#engine-questions) Q-46). It outputs silence and does nothing until a key on its track arms it, so a project saved with it still boots (a hang needs only a power cycle).

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, slot 58, version 5 ([README](../README.md)); shown as `load_probe` |
| Kind | effect: FX1, FX2 (`trackmask` 768), flags 16 (0x10): the centre LED cue on P2 |
| Keys | the load: key k (0 .. 23, notes 53–76) burns k × 50 cycles per sample (0 to 1,150), timed on the `CYCLES` counter (the same on any core). The key stays lit, as TE's delay shows its time (the FX timing written in `onNoteOn` as TE's delay does; never read or written in `renderFX`) |
| P2 **memory** | left of the centre: none; right of it: 12 KB read and written per block, one word per 32-byte line along 64 KB (every access a cache miss), about `space`'s traffic |
| P1 | unused |
| CPU | 3 cycles per sample idle; armed, k × 50 plus the memory walk (`opz cycles`: 1,101 at key 22) |

## Procedure

1. Install it from the dev app's device page (test builds), restart the OP-Z.
2. In the project that hangs, put `load_probe` on the effect's track (FX2 for space), everything else as it was.
3. Select the track, set P2 right of its centre (the memory traffic), play.
4. Press keys from the left, one at a time (each adds 50 cycles per sample), at each playing, stopping and moving knobs for ~30 s.
5. Note the last key that held and the one that hung: the ceiling for that project is between them (key × 50 cycles per sample).
