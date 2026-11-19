# space

A wide six-line reverb for FX1 and FX2, from a tight blurred room to a long open tail, with inexpensive octave-up
shimmer and dark down-shimmer textures selected from the keys.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 1 (insert-type upgrade behavior) |
| Slot | 11 (10 KB) |
| Plug id | 62914, version 4 |
| P1 **space** | grows the six unequal tank lines and their feedback together: short ambience at 0 to a large tail at 255 |
| P2 **tone** | five damping responses, from dark reflections at 0 to an open tail at 255 |
| Keys | three banks of eight latched choices: **normal**, **shimmer**, and **dark shimmer**. Blur rises from clear to fully diffused within each bank. The choice is stored in FX timing, so the timing button and sequencer notes move through the same 24 rows |
| LFO attack target | adds bounded block-rate modulation to the six tank delays; slow sine or triangle shapes add gentle movement |
| Pan | the return's left/right balance, as TE's effects. FX1/FX2 pin it to centre; the track LFO can move it |
| Level | output level times the FX track's mixer level and mute. FX1/FX2 pin it to full; the track LFO can move it |
| Filter, resonance | the OP-Z's filter after the wet return |
| Output | wet only; the OS adds the dry signal through the FX track's dry-level byte |
| Memory | 54 KB: six 4,096-frame Q15 tank lines plus the stereo diffuser and cached control plan |
| CPU | settled normal 172.0, shimmer 193.0, dark shimmer 188.0 cycles/sample; 198.4 worst case while moving knobs in shimmer |

The keys (`keys` table in [plug.json](plug.json), key = note - 53):

| Keys | Mode | Blur |
|---|---|---|
| 0-7 | normal | clear, then seven increasing diffusion levels |
| 8-15 | shimmer | the same eight levels, with a DC-blocked full-wave octave texture added to the tail |
| 16-23 | dark shimmer | the same eight levels, with a zero-crossing octave-divider texture added to the tail |

Preset ([presets.json](presets.json)): `space`, with medium-large space and tone. A fresh pattern's FX timing is 5,
so it starts in normal mode at blur 5.

The tank runs at 22.05 kHz and linearly interpolates its wet output to 44.1 kHz. Six line-specific decay gains feed
a multiplication-free tone damper and Householder feedback matrix. Blur crossfades the direct excitation into a
short stereo multi-tap diffuser without changing the tank decay. The shimmer modes deliberately use compact
tail waveshaping rather than Rebonze's granular pitch shifter so the complete engine remains below the OP-Z's
200-cycle hard limit.

Blur 7 is the numeric 100% endpoint, but it is only the maximum of Space's reduced diffuser. Rebonze's 100% blur
also drives four multichannel diffuser stages, tank allpasses, bloom length, and modulation, so the two endpoints
are not sonically equivalent.
