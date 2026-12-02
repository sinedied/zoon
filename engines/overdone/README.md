# overdone

Hard master overdrive for kick-heavy mixes. **P1 Bite** goes from clean at zero through a little grit to hard,
slightly asymmetric clipping. The top end pushes the kick into a sustained rasp rather than just turning it up.

A one-pole high shelf pushes mids and highs into a quadratic gain ramp. The waveshaper hard-clips
asymmetrically, then blends in a little cubic soft clipping. The dry/wet blend reaches fully wet at a
quarter turn; output trim increases as Bite goes up. It's an original fixed-point waveshaper, not a
model of Elektron's drive circuit.

Lab tweaks:
- **Boost Range** sets the pre-clip boost at full Bite (6–72 dB, default 32 dB). At the top of the range even very
  quiet signals can clip; this is not 72 dB of output gain.
- **Loudness** (0–12 dB, default 2): the drive is levelled to the dry mix's perceived loudness (a rough K-weighting,
  over about 0.2 s), at most Loudness louder and down to −30 dB. The level only turns the drive down, never up, and
  fades out with it, so P1's return to zero meets the dry mix. While P1 or Boost Range moves, a 12 ms detector also
  cuts in whenever it asks for less gain, so a quick turn doesn't blast. Without it, the built-in trim alone would
  be up to +13 LU on the lab loop at the default 32 dB boost and +19 LU at 72 dB.

Clipping lifts the quiet parts between hits, so short passages can still sound louder than the average Loudness.
Try the lab loop with P2 at zero first, then stack the OP-Z's own drive (P2) after it.

Released at version 3, which plays on an OP-Z's master; versions 2 and 3 rebuilt version 1 (a diagnostic round on
plug switches, then the normal build). P1 zero is a bit-exact bypass after settling.

CPU (`opz cycles`): 101 cycles per sample steady and 102 at the worst block, every tweak value and a full-scale
input included; 1.0 at P1 0. That is under TE's chorus's 116. Each block
runs three Blackfin assembly passes, each with a C reference that renders the same bits: the tilt, drive and
clipper; the loudness detector (a 32-bit high-pass, then a 16-bit shelf on both signals at once); and the mix. P1's
gains are exact every 8 frames and follow a straight line in between. The knob is smoothed, so that is exact to a
unit or two; only the first block after the engine loads, when P1 jumps from zero, follows the line instead of the
curve. It uses no pool and 904 bytes of stack.
