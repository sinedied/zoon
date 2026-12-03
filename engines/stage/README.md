# stage

Stereo width for the whole mix that never changes its mono sum. Whatever Stage adds goes to the left channel and comes
off the right, so folding the output to mono gives back the original mix bit for bit.

**P1 Width** has two halves:
- **Up to half:** the side signal the mix already has, above the crossover, rises to **Width** (default 250 %). It's
  clean and uncoloured, but it only widens what is already stereo: a mono mix stays mono.
- **Second half:** **Space** adds a diffuse side made from the mid signal above the crossover. It's a copy through
  four allpass filters of 1–4 ms (3–11 ms at full Size, with prime lengths), so even a mono mix opens up. Each channel
  gets a dense, tight ripple instead of the regular notches a plain short delay makes; longer, it turns room-like.

Lab tweaks:
- **Width** (100–400 %, default 250 %): the side signal at half P1 and up; 100 % leaves it as it is.
- **Space** (0–400 %, default 100 %): the diffuse side at full P1; at 100 % as loud as the mid above the crossover.
- **Size** (25–100 %, default 35 %): the allpass lengths; smaller is tighter, closer to a phase spread than a room.
- **Crossover** (40–400 Hz, default 120 Hz): the widening and Space fade out below it, 12 dB per octave, so the
  bass stays centred.

A mostly mono mix, like the lab loop, barely changes over the first half; Space is what widens it. A mono speaker
or a mono output can't reveal any of it: try headphones, or speakers set well apart.

Released at version 5: version 3 played on an OP-Z's master; version 5 widens Space's range and sets these
defaults (version 4, a chorus for Space, was dropped: its 23 ms taps doubled kicks' attacks). P1 zero is a bit-exact
bypass after settling.

CPU (`opz cycles`): 98 cycles per sample steady, 108 at the worst block, a full-scale input and every tweak value
included; 1.1 at P1 0. That is under TE's chorus's 116. Each block runs three passes, each a Blackfin assembly loop
with a C reference that renders the same bits: the high-passed side and mid, the four allpass filters (each on a
line exactly as long as its delay, in circular addressing), then the mix. Per block it makes 256 reads and 256 writes
to its 8 KB of lines in the pool, about 33 distinct 32-byte lines (the chorus makes 576 accesses to about 45).
In the lab, moving Size restarts the lines: Space drops out for up to 11 ms.
