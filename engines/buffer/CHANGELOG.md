# buffer changelog

- **19**: switching the tape back to teenage engineering's tape while playing no longer can leave its loop stuck (after an effect played about a minute). Same sound. Restart the OP-Z after the update.
- **18**: memory slot 5 instead of 2, where some OP-Z units register teenage engineering's unreleased `dxfm`, which overwrote buffer at every start. Same sound. Restart the OP-Z after the update.
- **17**: released: v15's code (v16's test build never played). Same sound.
- **16**: a test build: v15 without the sync after the input loops, to learn whether the loops alone ended the freezes. Same sound.
- **15**: its frequent freezes gone: the input loops, which run even with no effect, never store to the tape beside another memory access. Same sound. A heavy pattern still froze with it, as with any tape effect.
- **14**: a first attempt at the remaining freezes (no register holds a value the OP-Z's processor may load from ahead of a branch, built with GCC's workaround for that). Same sound. It still froze.
- **13**: every key within the CPU budget on the OP-Z, an effect starting the block after its note, the RAT lighter (no diodes' knee), the filter's cutoff within 3.5 cents.
- **9–12**: diagnostic builds for the freezes.
- **8**: the play modes in thirds, as the dial's LED shows them.
- **7**: no loop mode (the tape's dial has three).
- **6**: the output tamed: the blend through one soft clip, a limiter holding each effect to the tracks' peak, no jump at a start or an end.
- **5**: the delays, the filter, the freq shifter and the fades cheaper, the same sound.
- **4**: the delays' P2 ends only the repeats, no hard clipping, a Juno chorus, the gater's windows, a shuffler and a freeze that sound like themselves.
- **3**: two-sided P2s on the delays, lofi, roll, freeze and scratch.
- **2**: the key map, slow, the static filter, straight centres.
