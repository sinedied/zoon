# vinyl

One-knob record wear for the whole mix, including the FX returns. **P1 Wear** adds three layers:

- **0–128:** Ramp up compression and darkening. No wow, flutter, or crackle.
- **129–192:** Ramp up wow and flutter. Compression and tone stay at their set maximums; no crackle.
- **193–255:** Ramp up crackle while the sequencer plays (the loop in the Workbench). Compression, tone, wow, and
  flutter stay at their set maximums even when stopped.

The [303 VinylSim](https://static.roland.com/manuals/sp-404mk2_reference_v550/en-US/7984244378561675.html)
treats compression, wow/flutter, and noise as separate controls. Here a hit pulls both channels down and the
mix rises back behind it. Wow follows the record's rotation at 33 1/3 RPM, while flutter is faster. Randomly
sized ticks and pops have short, filtered tails. This is a synthetic record surface, not a copy of Roland's
algorithm.

The Workbench exposes **Threshold** (−24 dBFS), **Ratio** (8:1 just above threshold, gentler at higher
levels), **Attack** (6.7 ms), and **Release** (120 ms). **Makeup Mode** defaults to Auto: it measures Vinyl's
output against the dry mix (a rough K-weighting over about 0.4 s, crackle left out) and keeps their loudness equal,
from −6 to +18 dB. It covers compression and tone together, holds through silence and eases in over the first
sixteenth of Wear, so Wear's return to zero meets the dry mix. Switch to Manual to use the fixed **Makeup** setting.
**Compression** scales the compressor's whole gain change, including a manual make-up.

**Tone** (default 60%) controls the blend of a 6 kHz low-pass. At Tone 100% and Wear 128 or higher, the mix is about 81%
filtered, with attenuation of 1.4 dB at 4 kHz, 2.5 dB at 6 kHz, 3.5 dB at 8 kHz, and 4.9 dB at 12 kHz.

Try Wear 128 on a drum break with P2 and punch off to hear just compression and tone. Above 192, set the separate
**Wow** and **Flutter** tweaks to zero to hear **Crackle** and **Density** without pitch wobble.

Workbench listening prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.

CPU (`opz cycles`): 102 cycles per sample steady, 118 at the worst block (Wear jumping) and 119 at the costliest tweak
values (Wow at 1 %, Flutter at 0), a full-scale input included; 1.2 at P1 0. That is up to 3 over TE's chorus's 116,
within the 120 agreed for Vinyl. Each block runs four Blackfin assembly passes, each with a C reference that renders
the same bits:
- the record: the mix into the line (both channels' top halves in one word), read back at wow and flutter's delay,
  then the tone. The delay is exact at the block's edges and a line between; each kind of read (within the last
  frame, from the line, held while the line fills) is one run of frames;
- the auto makeup's detector, on the mid signal in 16-bit lanes, its high-pass's low-pass moving every other frame.
  It skips a start's first block (the makeup follows one block later) and blocks at Wear 0;
- the crackle: the same random numbers and pops, its pickup in 16 × 16 products;
- the output: the record at the compressor's gain and the makeup, plus the crackle.

The compressor follows the block's peak of the line's 16-bit top halves; the makeup matches the loudness through a
log2 table. The output is within −93 dBFS of exact maths with the same detector and peak, its levels within 0.05 dB
of the first version (648 cycles). 908 bytes of stack; the pool holds the 2 KB line and the crackle's 260-byte block.
