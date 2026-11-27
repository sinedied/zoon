# grains

Turn **P1 Grains** up to blend overlapping grains into the stereo mix, from a faint shimmer to a stuttering smear.
Each grain replays the mix from about 39 or 52 ms earlier, alternating, including any delay or reverb already
playing. Grains always follows the live mix: it never holds or loops, so it falls silent shortly after the music
stops. It joins about 93 ms after leaving zero, once its buffer is full.

Workbench tweaks, whose defaults give the sound above:

- **Grain Time** (12–60 ms, default 46) sets the grain length, from a buzz to distinct fragments.
- **Delay** (default 39.18 ms) and **Alternate** (default 13.06 ms) set how far back every other grain replays the
  mix. Their difference sets the stutter; Alternate at zero replays a single lag, a rhythmic flutter echo.
- **Scatter** (default 0) adds a random extra lag to each grain, up to 40 ms, for a cloudier, less periodic texture.
- **Pitch** (±12 semitones) replays grains faster or slower. A grain must not overtake the live mix or outlive the
  buffer, so a large shift with long grains pushes their lags back.
- **Stereo** (up to 20 ms) delays the right channel's grains for width.
- **Feedback** (up to 90%) feeds the grains back into the buffer: denser smears, and pitch shifts that keep climbing
  or falling.
- **Mix** (default 79%) sets the wet blend at full P1.

The buffer holds about 93 ms; the lags are limited to fit it.

First-pass master prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.
