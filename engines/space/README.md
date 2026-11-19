# space

A wide reverb for FX1 and FX2, from a tight blurred room to a long open tail, with octave shimmer and dark
down-shimmer modes selected from the keys.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 1 (insert-type upgrade behavior) |
| Slot | 11 (10 KB) |
| Plug id | 62914, version 2 |
| P1 **space** | grows the eight unequal delay taps and their feedback together: short, tight ambience at 0 to a large, long tail at 255 |
| P2 **tone** | dark, heavily damped reflections at 0 to a bright, open tail at 255; dark shimmer adds further damping |
| Keys | three banks of eight latched choices: the lowest eight are **normal**, the middle eight **shimmer** (a bright full-wave octave texture in the feedback), and the highest eight **dark shimmer** (a zero-crossing suboctave divider through darker feedback damping). Within each bank blur rises from clear to fully diffused. The key is stored in the FX timing, so patterns and sequencer notes preserve the complete mode and blur choice |
| LFO attack target | moves every half-rate delay by up to 63 frames (126 audio samples). Slow sine or triangle shapes add gentle pitch drift; larger/faster settings bend the tail more clearly. Attack has no knob page on an FX track, and the preset keeps it at 0 |
| Pan | the return's left/right balance, as TE's effects. FX1/FX2 pin it to centre; the track LFO can move it |
| Level | output level times the FX track's mixer level and mute. FX1/FX2 pin it to full; the track LFO can move it |
| Filter, resonance | the OP-Z's filter after the wet return |
| Output | wet only; the OS adds the dry signal through the FX track's dry-level byte (255 in the presets) |
| Memory | 64 KB: eight 4,096-frame Q15 lines; the network runs at half rate with interpolated 44.1 kHz output |
| CPU | warmed cycles/sample: normal 203 mean / 216 max; shimmer 242 / 258; dark shimmer 239 / 255; key transitions peak at 260. This deliberately uses the user-approved TE-reverb-class budget and exceeds the repository's usual 200-cycle effect ceiling |

The keys (`keys` table in [plug.json](plug.json), key = note − 53):

| Keys | Mode | Blur |
|---|---|---|
| 0–7 | normal | clear, then seven increasing diffusion levels |
| 8–15 | shimmer | the same eight levels, with an octave-up signal blended into feedback |
| 16–23 | dark shimmer | the same eight levels, octave down with extra damping |

Preset ([presets.json](presets.json)): `space`, with medium-large space and tone. A fresh pattern's FX timing is 5,
so it starts in normal mode at blur 5.

The network uses eight unequal delay lines and an orthogonal Householder feedback matrix at half rate, with
interpolated output at 44.1 kHz. Blur distributes the input across one to eight lines with energy-normalized gains;
it changes the onset and density without changing the feedback matrix or decay gain. Shimmer gets its octave-rich
sheen from DC-blocked full-wave feedback; dark shimmer uses a zero-crossing divider through darker damping, a
deliberately rougher and cheaper suboctave texture. Mode changes fade the altered feedback out before changing
algorithm.
