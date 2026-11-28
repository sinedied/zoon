# vinyl

One-knob record wear for the whole mix, including the FX returns. **P1 Wear** adds three layers:

- **0–128:** Ramp up compression and darkening. No wow, flutter, or crackle.
- **129–192:** Ramp up wow and flutter. Compression and tone stay at their set maximums; no crackle.
- **193–255:** Ramp up crackle while the sequencer plays (the loop in the Workbench). Compression, tone, wow, and
  flutter stay at their set maximums even when stopped.

The [303 VinylSim](https://static.roland.com/manuals/sp-404mk2_reference_v550/en-US/7984244378561675.html)
treats compression, wow/flutter, and noise as separate controls. Here a hit pulls both channels down and the
mix rises back behind it. Wow follows the record's rotation at 33 1/3 RPM, while flutter is faster. The crackle is
a bed of tiny ticks, different in each channel, with rarer, louder pops. Each tick or pop is a short burst of noise
rather than a single digital click, heard through a band-pass like a cartridge's. Most ticks are quiet and a few
are loud, and the ticks come and go in dusty patches. Each pop has its own left-right balance and a low thump under
it. This is a synthetic record surface, not a copy of Roland's algorithm.

The Workbench exposes **Threshold** (−24 dBFS), **Ratio** (8:1 just above threshold, gentler at higher
levels), **Attack** (6.7 ms), and **Release** (120 ms). **Makeup Mode** defaults to Auto: it measures Vinyl's
output against the dry mix (a rough K-weighting over about 0.4 s, crackle left out) and keeps their loudness equal,
from −6 to +18 dB. It covers compression and tone together, holds through silence and eases in over the first
sixteenth of Wear, so Wear's return to zero meets the dry mix. Switch to Manual to use the fixed **Makeup** setting.
**Compression** scales the compressor's whole gain change, including a manual make-up.

**Tone** (default 60%) controls the blend of a 6 kHz low-pass. At Tone 100% and Wear 128 or higher, the mix is about 81%
filtered, with attenuation of 1.4 dB at 4 kHz, 2.5 dB at 6 kHz, 3.5 dB at 8 kHz, and 4.9 dB at 12 kHz.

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

Try Wear 128 on a drum break with P2 and punch off to hear just compression and tone. Above 192, set the separate
**Wow** and **Flutter** tweaks to zero to hear the crackle without pitch wobble.

Workbench listening prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.

CPU (`opz cycles`): 101 cycles per sample steady, 116 at the worst block (Wear jumping) and 118 at the costliest tweak
values (Wow at 1 %, Flutter at 0, or the crackle's extremes), a full-scale input included; 1.2 at P1 0. That is up to 2
over TE's chorus's 116, within the 120 agreed for Vinyl. Each block runs four Blackfin assembly passes, each with a C
reference that renders the same bits:
- the record: the mix into the line (both channels' top halves in one word), read back at wow and flutter's delay,
  then the tone. The delay is exact at the block's edges and a line between; each kind of read (within the last
  frame, from the line, held while the line fills) is one run of frames;
- the auto makeup's detector, on the mid signal in 16-bit lanes, its high-pass's low-pass moving every other frame.
  It skips a start's first block (the makeup follows one block later) and blocks at Wear 0;
- the crackle: both channels at once in 16-bit lanes, one step every two frames, the frame between their mean.
  A pop jumps out of the loop. The thump is worked out once a block, as a parabola through three points of its
  swing;
- the output: the record at the compressor's gain and the makeup, plus the crackle.

The compressor follows the block's peak of the line's 16-bit top halves; the makeup matches the loudness through a
log2 table. The output is within −93 dBFS of exact maths with the same detector and peak, its levels within 0.05 dB
of the first version (648 cycles). The per-block C is built for size (`Os`, an out-of-line multiply) so the engine
fits its 5 KB slot. 876 bytes of stack; the pool holds the 2 KB line and the crackle's 264-byte block.
