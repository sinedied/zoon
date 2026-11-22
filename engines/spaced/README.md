# spaced

A four-line stereo reverb for FX1 and FX2 after rebonze's: **space** grows the room and its decay together, **tone**
opens the tail from dark to bright, then grinds it with a drifting sample-rate **grit**, and 24 keys latch the
**blur** in three banks, plain, **shimmer** (the tail climbs an octave a pass) and **dark** (it sinks one), each from
distinct echoes leading into the tail to a slow swell into a dense wash.

> **Slot sharing.** spaced took [`space`](../space/README.md)'s slot (11) and plug id (62914): space was never
> installed and stays only to compare the two in the workbench. Never install both on an OP-Z.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 1 |
| Slot | 11 (10 KB) |
| Plug id | 62914, version 1 |
| P1 **space** | the decay, 0.2 s to 30 s (RT60 at the loop filters' peak), and the size, 5 to 125 ms, together, the size growing faster (below); the echoes' level rises over its first half |
| P2 **tone** | 0 to 128: the loop's low-pass, 2 to 16 kHz (9.9 kHz at most: the tank runs at 22.05 kHz), the lines' modulation (0.25 to 1.6 ms deep, 0.25 to 1 Hz) and a tilt of the wet level; 129 to 255: the tone held at its brightest, the **grit** rising (see [Grit](#grit)) |
| Keys | notes 53–76 on the FX track latch, in the FX timing, a bank and a blur: keys 0–7 plain, 8–15 shimmer, 16–23 dark (see [Shimmer](#shimmer)); blur = (key mod 8) / 7, 0 to 100 % in eight even steps (a fresh pattern's 5 is plain, 71 %): the diffuser's share of the tank input, the tank allpasses' gain (0.7 × blur), the diffuser's spread, a shorter wait before the tail and the echoes fading out. The `keys` table in [plug.json](plug.json) lists them |
| LFO | on P1 it moves the space: the tank glides, so the tail's pitch wobbles with the size (see [Moving space and blur](#moving-space-and-blur)); on P2 the tone and the grit |
| Pan | the return's left/right balance, as TE's effects. FX1/FX2 pin it to centre: only the track's LFO moves it |
| Level | output level × the FX track's mixer level and mute. FX1/FX2 pin it to full: only the track's LFO moves it |
| Filter, resonance | the OP-Z's track filter after the return |
| Output | wet only: the OS adds the dry signal by the FX track's dry level (byte 12, 255 in the preset) |
| Memory | asks for 256 KB on either track (`memRequest`), uses 238 KB: the stereo input line (80 KB), the diffuser's banks (72 KB), the tank's four lines (63 KB, 32-bit) and allpasses (8 KB), the shimmer's source (8 KB), the echoes' dip tables (4 KB) |
| CPU | settled, plain: 232 cycles per sample at P1 0, 285 at P1 255 (the echoes); the grit +8, the shimmer or dark +10, both 250 / 303. While space or blur move ~331 (341 with the shimmer), 355 at the worst block (367); 365 while the pool is cleared, once, output muted (`opz cycles`, each bank forced). Under TE's `reverb` (374) and `fdnreverb` (~398, [cpu.md](../../dev/docs/cpu.md)); over zoon's effect budget (150, 200 at the worst): not tried on an OP-Z yet |
| Tweaks | `bend` (100 %): how much faster the size grows than the decay; `glide` (200 ms) and `rate` (24 semitones per second): how the tank follows the space; `grit_low` (42 semitones), `grit_drift` (12) and `grit_rate` (150 mHz): the grit's rates; `shimmer` and `dark` (50 %): how much of a pass shifts. Live in the workbench |

Space sets the decay as rebonze does, exponentially, but the size grows faster: rebonze's size (5 × 25^space ms) at
mid space is 25 ms, metallic with four lines ringing several seconds. Its exponent is bent to 1 − (1 − space)² (tweak
`bend` 100 %; 0 is rebonze's, 200 bends it twice); the ends stay 5 and 125 ms. The tank's four lines are 1.02 to
1.81 × the size, the echoes and the wait before the tail follow it; the tail is ~1 dB quieter mid-way than with
rebonze's sizes.

| P1 | 0 | 36 | 73 | 109 | 146 | 182 | 219 | 255 |
|---|---|---|---|---|---|---|---|---|
| decay | 0.2 s | 0.41 s | 0.84 s | 1.7 s | 3.5 s | 7.2 s | 14.8 s | 30 s |
| size | 5 ms | 11.6 ms | 24 ms | 44 ms | 69 ms | 96 ms | 117 ms | 125 ms |
| rebonze's size | 5 ms | 7.9 ms | 12.6 ms | 20 ms | 32 ms | 50 ms | 79 ms | 125 ms |

Preset ([presets.json](presets.json)): `spaced`, space 150 (about 72 ms, 3.8 s) and tone 64 (the middle of the tone). FX tracks apply only
slot 0, index 0, when the plug is chosen.

Tests ([tests/](tests/)): `basic` (clicks into the preset), `space` (swept 0 to 255), `tone` (0 to 128), `grit` (128
to 255 on a held saw), `blur` (keys 0, 2, 4, 5, 7), `echoes` (key 0), `decay` (the longest space), `sleep` (the tail
dies, the reverb sleeps, a click wakes it), `lfo` (the track LFO on P1), `fx2`, `loud` (full-scale noise into the
largest, brightest space), `extremes` (every knob at 0 then 255 on a full-scale sweep, notes latching the blur),
`motion` (a held sine while space jumps and sweeps and keys change the blur: no clicks), `shimmer` and `dark` (a held
sine at keys 13 and 21) and `banks` (a held sine while the keys switch banks, then with the grit).

## How it works

The flow is rebonze's Reverb8 at Mix 1 (wet only) with 4 channels instead of 8:

- **Input**: a stereo line (the pre-delay). Three echoes per side, through the loop's low-pass and a 160 Hz
  high-pass, × their level; the tail start, (0.25 + 1.5 (1 − blur)) × size later, softened (a 2-tap low-pass, as
  rebonze softens each interpolated read).
- **Diffuser**: the tail start as [L, R, L, R] / √2, four more softenings, then four steps of a delay per channel,
  a shuffle, polarity flips and a 4 × 4 Hadamard, the spread halving per step. The tank's input is √(1 − blur) × the
  plain vector + √blur × the diffused one.
- **Tank**: four lines (an octave of lengths over the size), each read with 4-point Hermite interpolation and
  modulated by its own sine LFO, then a Schroeder allpass, a one-pole low-pass (tone) and a one-pole 160 Hz
  high-pass; × the line's RT60 gain (divided by the loop filters' peak, at most 0.999), a 4 × 4 Householder matrix,
  back into the lines with the tank's input.
- **Output**: two Hadamard rows of the lines (L and R) / 4, plus the echoes, × the wet level (rebonze's, from the
  decay, the tone and the echoes' level) and the return's level and balance.

Decay, tone and blur follow 50 ms smoothing. The reverb sleeps (silent output, no processing) once its input and
tail have been silent longer than its longest path, and wakes on the next sound.

Two changes to rebonze's flow, both approved to fit the CPU: how space and blur move the delays, and a half-rate tank.
Two twists of spaced's own run inside the loop, on the lines' writes after the Householder: the grit and the shimmer.

### Moving space and blur

rebonze crossfades every read for 50 ms when a delay changes, which reads each delay twice: about 1,080 cycles per
sample here, over 4 × the steady cost. spaced moves them without reading twice, and without clicks:

- **The tank glides.** Its four lines and allpasses follow the size with a one-pole of 200 ms (tweak `glide`), at most
  24 semitones per second (tweak `rate`); the lines move by fractions of a sample under their Hermite reads, the
  allpasses by a sample at a time, one line per block. A line that changes length while it recirculates carries its
  tail along: **the tail's pitch follows the size**, an octave down when the size doubles, up when it halves (a full
  sweep of space moves a held tail by about 4.6 octaves). New sound enters at its own pitch. The LFO on P1 gives the
  tail a vibrato as wide as the size swing.
- **The input side jumps under a dip.** The tail start, the echoes and the diffuser's delays take their new lengths at
  the bottom of a ~6 ms dip (3 ms down, 3 ms up) of the tank's input and the echoes; the tail is never dipped. A dip
  starts when blur changes, when space moves by an eighth of the size, or when space rests 25 ms away from where the
  input side stands; at most one per ~50 ms.
- The level holds while space moves (the crossfading build lost 3 to 8 dB meanwhile).

### Grit

Above 128, P2 holds the four lines' writes between the wraps of one phase: a sample-and-hold at a rate falling from
22.05 kHz (P2 128) to 42 semitones below, 1.95 kHz (P2 255, tweak `grit_low`), and drifting up from there by up to
12 semitones (`grit_drift`, ~3.9 kHz) on a 0.15 Hz sine (`grit_rate`), both scaled by the grit. In the loop, every
pass folds the tail again: it grows grittier as it decays, and a little shorter (its folded highs meet the loop's
low-pass; −4 dB/s against −2.8 at P1 255). Its images stay under the tank's 11 kHz, but for the output's
interpolation.

### Shimmer

Keys 8–15 (shimmer) and 16–23 (dark) crossfade line 0's write with itself an octave up or down, half of it a pass
(tweaks `shimmer`, `dark`, 50 %); the Householder spreads it to the other lines. Being a crossfade in the loop, it
can't run away: the shifted part decays with the tail, which climbs (880, 1,760, 3,520 Hz from a 440 Hz sine, each
octave ~12 dB down) or sinks (220, 110 Hz, then the loop's 160 Hz high-pass) a little more each pass, and ends
sooner (−7 dB/s against −2.8 at P1 255). The shifter's source is line 0's write through two one-pole low-passes at
5.5 kHz (nothing past 11 kHz an octave up, no aliasing; a dark one down), in a line of its own; two heads half a
grain (93 ms) apart read it at twice the speed (every other frame) or half (each frame, then the midpoint to the
next: its images come out ~20 dB down) under complementary triangular windows. The grain is 64 blocks, so the heads
jump, and the windows turn, only between blocks. A bank change ramps the shift out (46 ms), switches, refills a grain
(93 ms) and ramps it in; plain costs nothing.

### A half-rate tank

The diffuser, the blend and the tank run at 22.05 kHz (approved to fit the CPU budget). The tail start is averaged
in pairs, its FIR (3 taps) keeps the four softenings' response to 10 kHz over that average; the tank's filters,
softening, gains and modulation are set for the half rate, and its low-pass's input carries the ratio of the
44.1 kHz high-pass's passband to the half-rate one's, so the loop's gain at its peak (and rebonze's 0.999 clamp) stay
as at 44.1 kHz. The rows go back to 44.1 kHz by linear interpolation before the echoes, which stay at 44.1 kHz.
Against a float build of rebonze's own code (45 settings of space, tone and blur): decay (T20) within ±2.3 %, level
0 to −1.8 dB (the bright tones), and less brightness at bright tones on small and mid spaces: nothing in the tail
passes above ~10 kHz.

### On the OP-Z

- Integers: the input line and the diffuser in Q15, the tank and its allpasses in Q23 (32-bit: a 16-bit tank left
  limit cycles), 16 × 16 and 32 × 16 multiplies; coefficients per 64-frame block; the LFOs per block, ramped across it.
- The steady loops are Blackfin assembly, software pipelined around the processor's parallel issue (a multiply or
  ALU operation beside two loads or stores per cycle), each with a C reference giving the same bits (the simulator
  and the workbench run the C). The allpasses' one-sample glides run in C, one line per block. The grit and the
  shimmer are three more kernels, run only when on.
- The pool holds the previous plug's bytes: it is cleared once, 64 KB per block, the output muted meanwhile (the
  first ~6 ms after the plug is chosen).
- Full-scale dense input into the largest, brightest space saturates the return (rebonze would go past full scale).
