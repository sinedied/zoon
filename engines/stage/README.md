# stage

Stereo width for the whole mix that never changes its mono sum. Whatever Stage adds goes to the left channel and comes
off the right, so folding the output to mono gives back the original mix bit for bit.

**P1 Width** has two halves:
- **Up to half:** the side signal the mix already has, above the crossover, rises to **Width** (default 250 %). It's
  clean and uncoloured, but it only widens what is already stereo: a mono mix stays mono.
- **Second half:** **Space** adds a chorus made from the mid signal above the crossover: the side part of TE's master
  chorus. Four taps 23 ms late swing ±5.8 ms on slow sine LFOs (0.11 to 0.18 Hz), mixed as TE's chorus mixes them,
  less the part that would change the mono sum. Even a mono mix opens up and moves, and the bass stays put.

Lab tweaks:
- **Width** (100–400 %, default 250 %): the side signal at half P1 and up; 100 % leaves it as it is.
- **Space** (0–200 %, default 100 %): the chorus at full P1; 100 % is TE's chorus's side at full P1.
- **Depth** (0–150 %, default 100 %): the taps' sweep; 100 % is TE's ±5.8 ms.
- **Rate** (25–150 %, default 100 %): the LFOs' speed; 100 % is TE's.
- **Crossover** (40–400 Hz, default 220 Hz): the widening and Space fade out below it, 12 dB per octave, so the
  bass stays centred.

A mostly mono mix, like the lab loop, barely changes over the first half; Space is what widens it. A mono speaker
or a mono output can't reveal any of it: try headphones, or speakers set well apart.

Lab listening prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.

CPU (`opz cycles`): 83 cycles per sample steady, 95 at the worst block, a full-scale input and every tweak value
included; 1.3 at P1 0. That is under TE's chorus's 116. Each block runs three passes, each a Blackfin assembly loop
with a C reference that renders the same bits: the high-passed side and mid (the mid's top 16 bits go into the line
twice, as the high half of one word and the low half of the next, so a tap reads both points it interpolates between
in one load), the chorus two taps at a time (5 or 6 instructions a frame; the LFOs and delays once a block, each tap's
weights stepped across the block, moved a whole frame where its delay crosses one), then the mix. Per block it makes
384 accesses to its 8 KB line in the pool, about 45 distinct 32-byte lines, as many as TE's chorus (576 accesses to
about 45). After P1 leaves 0, Space waits 33 ms for the line to fill (P1's glide takes longer to reach half).
