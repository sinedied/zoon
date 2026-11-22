# spaced

A four-line stereo reverb for FX1 and FX2 after rebonze's: **space** grows the room and its decay together, **tone**
opens the tail from dark to bright, and 24 keys latch the **blur**, from distinct echoes leading into the tail to a
slow swell into a dense wash.

> **Slot sharing.** spaced took [`space`](../space/README.md)'s slot (11) and plug id (62914): space was never
> installed and stays only to compare the two in the workbench. Never install both on an OP-Z.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 1 |
| Slot | 11 (10 KB) |
| Plug id | 62914, version 1 |
| P1 **space** | the decay, 0.2 s to 30 s (RT60 at the loop filters' peak), and the size, 5 to 125 ms, together; the echoes' level rises over its first half |
| P2 **tone** | the loop's low-pass, 2 to 16 kHz (9.9 kHz at most: the tank runs at 22.05 kHz), the lines' modulation (0.25 to 1.6 ms deep, 0.25 to 1 Hz) and a tilt of the wet level |
| Keys | notes 53–76 on the FX track latch the blur, key / 23, in the FX timing (a fresh pattern's 5 is 22 %): the diffuser's share of the tank input, the tank allpasses' gain (0.7 × blur), the diffuser's spread, a shorter wait before the tail and the echoes fading out. The `keys` table in [plug.json](plug.json) lists them |
| LFO | on P1 it moves the space (every change of size goes through a 50 ms crossfade, no pitch bend); on P2 the tone |
| Pan | the return's left/right balance, as TE's effects. FX1/FX2 pin it to centre: only the track's LFO moves it |
| Level | output level × the FX track's mixer level and mute. FX1/FX2 pin it to full: only the track's LFO moves it |
| Filter, resonance | the OP-Z's track filter after the return |
| Output | wet only: the OS adds the dry signal by the FX track's dry level (byte 12, 255 in the preset) |
| Memory | asks for 256 KB on either track (`memRequest`), uses 226 KB: the stereo input line (80 KB), the diffuser's banks (72 KB), the tank's four lines (63 KB, 32-bit) and allpasses (8 KB) |
| CPU | 226 cycles per sample settled at P1 0, 278 at P1 255 (the echoes); ~1,080 while a space or blur change crossfades (50 ms), 1,131 at the worst block (`opz cycles`). Over zoon's effect budget (150, 200 at the worst): not tried on an OP-Z yet |

Preset ([presets.json](presets.json)): `spaced`, space 150 (about 33 ms, 3.8 s) and tone 128. FX tracks apply only
slot 0, index 0, when the plug is chosen.

Tests ([tests/](tests/)): `basic` (clicks into the preset), `space` and `tone` (each swept 0 to 255), `blur` (keys 0,
5, 11, 17, 23), `echoes` (key 0), `decay` (the longest space), `sleep` (the tail dies, the reverb sleeps, a click
wakes it), `lfo` (the track LFO on P1), `fx2`, `loud` (full-scale noise into the largest, brightest space) and
`extremes` (every knob at 0 then 255 on a full-scale sweep, notes latching the blur).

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

Space and blur change the delay lengths through 50 ms crossfades of the old and new reads; decay, tone and blur
follow 50 ms smoothing. The reverb sleeps (silent output, no processing) once its input and tail have been silent
longer than its longest path, and wakes on the next sound.

### The one simplification: a half-rate tank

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
  and the workbench run the C). The crossfades run in C: that is their cost.
- The pool holds the previous plug's bytes: it is cleared once, 64 KB per block, the output muted meanwhile (the
  first ~6 ms after the plug is chosen).
- Full-scale dense input into the largest, brightest space saturates the return (rebonze would go past full scale).
