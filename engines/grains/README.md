# grains

Turn **P1 Grains** up to blend overlapping grains into the stereo mix, from a faint shimmer to a stuttering smear.
Each grain replays the mix from about 39 or 52 ms earlier, alternating, including any delay or reverb already
playing. Grains always follows the live mix: it never holds or loops, so it falls silent shortly after the music
stops. It joins about 93 ms after leaving zero, once its buffer is full.

Workbench tweaks: **Grain Time** (12–60 ms, default 46) sets the grain length, from a buzz to distinct fragments.
**Mix** (default 79%) sets the wet blend at full P1.

First-pass master prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.
