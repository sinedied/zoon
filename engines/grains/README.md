# grains

Turn **P1 Freeze** up to smear the stereo mix with overlapping grains. Only at full clockwise (255)
does Freeze hold the last 93 ms of the mix, including any delay or reverb already playing. Turn down
even one step to resume capturing live audio, or all the way to zero to return to the dry mix.

Try grabbing a chord just before it ends, or catch a drum hit and change what's playing while it's held.
It's a texture, not a synced beat repeat. It needs to hear a full slice after turning up from zero before
it can hold.

Workbench tweaks: **Grain Time** (12–60 ms, default 46) controls the grain length, **Scatter** controls
how far grain starts wander in the held slice (0 repeats one position), and **Smear Mix** controls the
wet blend below maximum P1 (0 leaves the mix dry until Freeze engages).

First-pass master prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.
