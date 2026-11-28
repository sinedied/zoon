# grains

Turn **P1 Grains** up to blend overlapping grains into the stereo mix, from a faint shimmer to a stuttering smear.
Each grain replays the mix from about 40 or 53 ms earlier, alternating, including any delay or reverb already
playing. Grains always follows the live mix: it never holds or loops, so it falls silent shortly after the music
stops. It joins about 56 ms after leaving zero, once its buffer holds the longest lag.

Workbench tweaks, whose defaults give the sound above:

- **Grain Time** (12–60 ms, default 40) sets the grain length, from a buzz to distinct fragments.
- **Sync** (off, 1/16, 1/32, 1/64; default 1/64) replaces Grain Time with a note length at the OP-Z's tempo; a new grain starts
  every half note value. While the sequencer plays, grains start on its tick grid, within about 1.5 ms.
- **Delay** (default 40 ms) and **Alternate** (default 13.06 ms) set how far back every other grain replays the
  mix. Their difference sets the stutter; Alternate at zero replays a single lag, a rhythmic flutter echo.
- **Scatter** (default 0) adds a random extra lag to each grain, up to 40 ms, for a cloudier, less periodic texture.
- **Stereo** (up to 20 ms, default 2.7 ms) delays the right channel's grains for width.
- **Feedback** (up to 90%, default 30%) feeds the grains back into the buffer for denser smears.
- **Macro** (default 100%) lets P1 also shape the grains: below full P1, Grain Time is pulled toward 60 ms and Scatter
  and Stereo toward 0. At 100%, P1 goes from long, smooth, narrow grains to the tweaks' settings at the top. Full P1
  sounds the same at any Macro value.
- **Ready** (full or lag, default lag) sets when grains join after P1 leaves zero: once the whole buffer is recorded, or as soon as
  the longest lag a grain can read is (about 56 ms with the defaults, Stereo included).
- **Mix** (default 80%) sets the wet blend at full P1.
- **Level:** auto (default) keeps the dry mix's perceived loudness (a rough K-weighting, over about 0.4 s), from −12 to
  +6 dB, and holds it through silence. Fixed adds nothing: crossfading grains and their comb against the dry mix
  lose up to about 4 dB as P1 rises. Auto eases in over the lowest part of the mix, so P1's return to zero meets the
  dry mix.

The buffer holds about 93 ms; the lags are limited to fit it.

**Unoptimized, parked.** On the device build it costs about 377 cycles per sample at its committed defaults (456 at the
worst block), 3.3 times the master's budget of 116 (what TE's chorus costs there). Most of it is the per-sample grain
crossfade, read from 32-bit positions in the pool, the stereo and feedback paths, and the auto level's loudness
detectors. It was never installed on an OP-Z, so its slot (80) and plug id (62920) were released; choose free ones
before bringing it back to `engines/`.

First-pass master prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.
