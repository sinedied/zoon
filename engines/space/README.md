# space

> **Comparison only.** `spaced` took over this engine's slot (11) and plug id (62914): space was never installed
> and stays here to compare the two in the workbench. Never install both on an OP-Z (the app refuses a second engine
> in one slot).

A wide six-line reverb for FX1 and FX2 with 24 progressive blur levels, from distinct stereo reflections to a long
Rebonze-inspired multistage bloom.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 1 (insert-type upgrade behavior) |
| Slot | 11 (10 KB) |
| Plug id | 62914, version 5 |
| P1 **space** | grows the six unequal tank lines and their feedback together: short ambience at 0 to a large tail at 255 |
| P2 **tone** | five damping responses, from dark reflections at 0 to an open tail at 255 |
| Keys | 24 latched blur levels, from clear early reflections to maximum bloom. The choice is stored in FX timing, so the timing button and sequencer notes move through the same rows |
| LFO attack target | adds bounded block-rate modulation to the six tank delays; slow sine or triangle shapes add gentle movement |
| Pan | the return's left/right balance, as TE's effects. FX1/FX2 pin it to centre; the track LFO can move it |
| Level | output level times the FX track's mixer level and mute. FX1/FX2 pin it to full; the track LFO can move it |
| Filter, resonance | the OP-Z's filter after the wet return |
| Output | wet only; the OS adds the dry signal through the FX track's dry-level byte |
| Memory | about 72 KB: six 4,096-frame Q15 tank lines and two stereo diffusion banks |
| CPU | about 290 cycles/sample settled, 299.1 worst case with parameters moving |

The keys table in [plug.json](plug.json) maps notes 53–76 directly to Blur 0–23. The curve spends more rows in the
dense upper half: low rows preserve distinct early reflections, middle rows progressively trade the direct
excitation for diffusion, and the final rows approach the maximum bloom.

Preset ([presets.json](presets.json)): `space`, with medium-large space and tone. A fresh pattern's FX timing is 5,
so it starts at Blur 5.

The tank runs at 22.05 kHz and linearly interpolates its wet output to 44.1 kHz. Six line-specific decay gains feed
a multiplication-free tone damper and Householder feedback matrix. Blur first passes every new input sample through
a long stereo allpass, then through a quarter-rate delay/permutation stage with a mid/side rotation. The stages use
progressively shorter geometry derived from Space, while a constant-power direct/diffused blend keeps the level and
RT60 stable. Blur also trades distinct stereo early-reflection taps for the diffuse path and adds bounded tank
modulation.

This is a selective six-line adaptation of Rebonze rather than a literal port. Rebonze8 uses four eight-channel
delay/permutation/Hadamard stages and per-line tank allpasses; that complete topology does not fit the OP-Z budget.
Space keeps the serial spreading, orthogonal mixing, nonlinear blur macro, early-reflection tradeoff, and
power-preserving blend while remaining below the requested 300-cycle ceiling.
