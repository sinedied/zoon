# vinyl

One-knob record wear for the whole mix, including the FX returns. **P1 Wear** adds three layers:

- **0–128:** Ramp up the squash and the band-limit (the top rolled off, the bass in mono). No wow, flutter, or
  crackle.
- **129–192:** Ramp up wow and flutter. The squash and the band stay at their set maximums; no crackle.
- **193–255:** Ramp up crackle while the sequencer plays (the loop in the Lab). The squash, the band, wow, and
  flutter stay at their set maximums even when stopped.

The [303 VinylSim](https://static.roland.com/manuals/sp-404mk2_reference_v550/en-US/7984244378561675.html)
treats compression, wow/flutter, and noise as separate controls. Its compression is what people chase: the loud
parts pulled down, the quiet ones lifted into one dense block, the level swelling back over most of a bar. Here the
squash follows the mix's loudness, not its peaks, so the kick keeps its weight, and part of the mix stays
uncompressed under it. The band narrows at the top and the bass goes mono, as a record is cut, so the middle sits
forward. Wow follows the record's rotation at 33 1/3 RPM, while flutter is faster. The crackle is
a bed of tiny ticks, different in each channel, with rarer, louder pops. Each tick or pop is a short burst of noise
rather than a single digital click, heard through a band-pass like a cartridge's. Most ticks are quiet and a few
are loud, and the ticks come and go in dusty patches. Each pop has its own left-right balance and a low thump under
it. This is a synthetic record surface, not a copy of Roland's algorithm.

The squash's tweaks:
- **Threshold:** where it starts, on the dry mix's K-weighted loudness, measured each block (−30 dBFS; a full-scale
  sine is 0).
- **Ratio:** the slope above the knee (6:1).
- **Knee:** how gently it starts around the threshold (10 dB).
- **Attack** and **Release:** how fast the gain reduction grows and how long it takes to come back (5.9 ms, 280 ms).
  The attack lets the start of each hit through before the gain drops.
- **Parallel:** the part of the record left uncompressed under it (20 %). It keeps the kick's weight. At 0 % a low
  threshold can squash more than the auto makeup's +18 dB can restore.
- **Compression:** scales the whole gain change, including a manual makeup.

**Makeup Mode** defaults to Auto. Auto measures Vinyl's output against the dry mix (a rough K-weighting over about
0.4 s, crackle left out) and keeps it **Loudness** louder (+2.5 dB), from −6 to +18 dB. It covers the squash and the
band together, holds through silence, and eases in with Wear (the first sixteenth for the match, the first half for
the Loudness), so Wear's return to zero meets the dry mix. Switch to Manual to use the fixed **Makeup** setting.

The band's tweaks:
- **Top:** a one-pole low-pass (6 dB/oct), closing from open at Wear 0 to its cutoff at Wear 128 (10.3 kHz).
- **Mono:** the side signal below it is taken out, with Wear's first half, as a record is cut (150 Hz; 0 off).

On the lab's loop at Wear 128, the crest factor drops from 10.9 to 10.4 dB (denser), yet the hits stand out
from their body a little more than dry (6.4 dB against 5.9). The gain moves by about 3.5 dB on each hit and swells
back between them. The mix comes out 2.3 dB louder, the mids (0.5–2 kHz) come forward by about 1.3 dB, the low end
drops 0.5 dB, and 8 kHz drops 1.1 dB. A high-pass at the bottom was tried and left out: even
at 20 Hz, its phase shift raised the kick's peak and made the mix less dense.

The crackle's tweaks:
- **Crackle:** its level.
- **Ticks:** the ticks a second in each channel at full Wear (150).
- **Tick Length:** how long a tick rings, from a spike to a crunchy grain (0.3 ms).
- **Low Cut** and **High Cut:** the pickup's band (800 Hz to 7 kHz). A lower High Cut is warmer.
- **Stereo:** 0 % plays the same crackle in both channels, 100 % gives each its own.
- **Bursts:** the dusty patches. At 0 % the tick rate is steady; at 100 % the ticks come and go every 50 to 240 ms.
- **Density:** the pops a second at full Wear.
- **Pops:** their level in dB against the loudest tick (+6).
- **Thump:** the low thump under each pop, a 70 Hz decaying swing (30 %).

Try Wear 128 on a drum break with P2 and punch off to hear just the squash and the band. Above 192, set the separate
**Wow** and **Flutter** tweaks to zero to hear the crackle without pitch wobble.

Released at version 3, which plays on an OP-Z's master; versions 2 and 3 rebuilt version 1 (a diagnostic round on
plug switches, then the normal build). P1 zero is a bit-exact bypass after settling.

CPU (`opz cycles`): 101 cycles per sample steady, 116 at the worst block (Wear jumping) and 117 at the costliest tweak
values (Wow at 1 %, Flutter at 0, or the crackle's extremes), a full-scale input included; 1.2 at P1 0. That is up to 1
over TE's chorus's 116, within the 120 agreed for Vinyl. Each block runs four Blackfin assembly passes, each with a C
reference that renders the same bits:
- the record: the mix into the line (both channels' top halves in one word), read back at wow and flutter's delay,
  then the top's low-pass (its coefficient moving a step each frame) and the mono bass (a one-pole on the side signal
  at 16.16 bits, taken out of the top halves). The delay is exact at the block's edges and a line between; each kind
  of read (within the last frame, from the line, held while the line fills) is one run of frames;
- the loudness detector, on the mid signal in 16-bit lanes, its high-pass's low-pass moving every other frame. It
  skips a start's first block (the squash and the makeup follow one block later) and blocks at Wear 0;
- the crackle: both channels at once in 16-bit lanes, one step every two frames, the frame between their mean.
  A pop jumps out of the loop. The thump is worked out once a block, as a parabola through three points of its
  swing;
- the output: the record at the squash's gain and the makeup, plus the crackle.

The squash is worked out once a block in C, from the detector's dry loudness: a log2 table, the knee and ratio in
log2 of energy, the gain reduction smoothed there, and back through `opz_exp2_q16`. The makeup matches the loudness
through the same table. The per-block C is built for size (`Os`, an out-of-line multiply) so the engine fits its 5 KB
slot. 880 bytes of stack; the pool holds the 2 KB line and the crackle's 264-byte block.
