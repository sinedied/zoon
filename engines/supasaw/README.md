# supasaw

A JP-8000-style supersaw with a drive for the bass, lead, arp and chord tracks: seven band-limited saws per voice, a
centre one and three pairs around it at the JP-8000's relative offsets, spread in stereo and high-passed with the
centre saw. P1 detunes, then drives the saws as the detune falls back; P2 mixes the side saws in over the centre one,
then back out over the centre an octave down; pan sets the stereo width. Every setting plays at one loudness.

| | |
|---|---|
| Kind | synth: bass, lead, arp, chord (`trackmask` 240 = 0xF0) |
| Slot | 20 (10 KB; 5.6 KB used) |
| Plug id | 62907, version 7; flags 0x18: P1 and P2 bipolar, a centre cue on the LED at 128, the last value before each knob's switch |
| P1 **detune** | 0–128: the side saws from unison (0) to 100 cents for the outer pair (128), on a curve that keeps the bottom of the knob fine (halfway between straight and cubic). 129–255: the drive on (a switch at 129: a soft clip at +24 dB), the detune back down from 100 cents (129) to unison (255), at the loudness of 128 (within about 0.8 dB; at 255 the unison saws partly cancel, as at P1 0) |
| P2 **mix** | 0–128: the centre saw alone (0) to the side saws over it (128), on the JP-8000's gain curves. 129–255: the same mix back down to the centre alone (255), the centre saw an octave lower (a switch at 129). Every mix at the loudness of the centre saw alone (within about 0.6 dB from P1 80 up, 1 dB from 32; below, the saws barely move apart and the mix reshapes one waveform) |
| Pan **width** | the side saws' stereo width: mono (0), 70 % (centre), 150 % (255), linear on each side, at one loudness (as the mix). The voice itself is not panned. Applying a preset keeps the track's pan, so a sound starts at the track's width |
| Envelope | the OP-Z's ADSR (attack, decay, sustain, release knobs), updated every block |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level | applied by the engine as on TE's engines: level × velocity × track gain × key gain, +3 dB: TE's synths' loudness at level 128 (version 7; the presets' levels came down 3 dB, so they sound as before) |
| LFO | P1, P2, the envelope, level and pan (the width) are read each block: the LFO on any of them works |
| Top of the keyboard | the side saws fade out as the highest goes from 5.5 to 7.8 kHz (notes from about F8), an octave lower under the drive (2.75 to 3.9 kHz, from about F7): only the centre plays above; every saw is silent past Nyquist |
| Peak | about −14 dBFS per voice at velocity 127, level 142 on the lead track (−11 at level 200); four voices on the chord track at level 255, velocity 127, up to about −1 dBFS |
| CPU | 124 cycles per sample per voice (`opz cycles`, chord C3–E4), 140 under the drive; worst block 182 at the top of the keyboard (budget: target 150, sustained 167, one block 188). About 87 of it is the fixed part: the high-pass, the envelope and the output gains |

Presets ([presets.json](presets.json)), four per track; bass dry, the others sent to FX1 and FX2:

| Track | Presets |
|---|---|
| bass | `saw bass` (mono), `sub bass` (the centre an octave down, a touch of side saws), `drive bass`, `reese` (legato, slow beating over the sub, a little reverb) |
| lead | `trance lead` (the JP-8000's: wide detune, the side saws well in, delay and reverb), `unison lead`, `hard lead` (driven, legato), `sub lead` |
| arp | `saw pluck`, `drive pluck`, `sub pluck`, `glass arp` (high-passed, an octave up) |
| chord | `super pad`, `wide wash`, `drive stab`, `sub pad` |

Tests ([tests/](tests/)): `basic` (notes across the range, release, voices freed, the level of one voice), `knobs` (P1,
P2 and pan swept under a chord with pitch bends, then P1 and P2 at 0 and 255 on the lowest and highest notes),
`extremes` (every byte at 0, then at 255, at full velocity), `legato` (legato and mono note styles), `high` (the top
notes with full detune, bends and the LFO's vibrato), `sub` (P2's two halves on a chord: the mix up, the centre an
octave down from 129, the mix back down, a sweep through the middle), `zone` (P1's two halves on a chord: full detune,
the drive from 129 as the detune falls back, then with the centre an octave down, then swept back).

Formerly `supersaw` (slot 26, plug 62900, retired: an OP-Z that installed it keeps it, and the installer won't put
another engine in its slot or under its id).

## How it works

- `init` clears a voice and scatters its saws' phases; the saws run free, so no two notes start alike. `onNoteOn`
  stores the velocity times the track's gain. It never stores a frequency: legato notes only change `pitch`.
- `render`, once per block: the envelope knobs (`updateParametersADSR`), P1's zone and the detune
  `d = x + 0.5 (x³ − x)`, each side saw's pitch ratio `2^(offset × d × 100 cents)` (the JP-8000's offsets −1, −0.57,
  −0.18, +0.18, +0.57, +0.98 of the outer one), P2's side mix `m` and the centre's octave, the JP-8000's mix curves
  (centre `1 − 0.554 m`, sides `−0.738 m² + 1.284 m + 0.044`), the width from pan, the gains scaled to the loudness of
  the centre saw alone at 70 % width (the voice's power from the gains, uncorrelated saws of one energy, the side
  saws weighing 1.4 times as much over the octave-down centre, whose high-pass leaves more of their fundamentals; from
  the knobs only, before the fade at the top), the output gains of level (with the drive's make-up), the high-pass
  coefficient (at the centre saw's fundamental), then three passes over the block:
  1. each saw renders the block into one of three accumulators (centre, left group, right group) in two steps: a
     branch-free naive pass (two saws per loop, one add per sample each), then the PolyBLEP correction on the two
     samples around each wrap, at 16 bits. The wraps are found per block, never per sample: the first from a 16-bit
     quotient and a few compares, the next ones a whole period later. So a saw's cost grows only with its wraps, and
     the side saws fade out at the top of the keyboard, where they would wrap every few samples;
  2. centre and groups go to stereo (`left = centre + mid + width × side`), through the one-pole high-pass, with
     16-bit gains (one Blackfin instruction per multiply); in P1's upper half each side then goes through the drive:
     a quadratic soft clip `x − x|x| / 2` of the signal times 16 (+24 dB), saturated at full scale (odd harmonics
     only), per voice, so a chord's notes never distort into each other. Its make-up gain (the 24 dB taken back out,
     the 12.1 dB the clipping takes off the loudness given back, measured on held chords) rides in the output gains,
     which jump rather than ramp when the drive switches;
  3. the host's envelope is stepped per sample (exact 32-bit in the attack, decay and release, as `opz_env.h`; in the
     sustain the host's step toward the sustain level is taken once per block), times the output gains ramped per
     sample (level, velocity, track and key gain, the same on both sides), and the result is added into the track's
     buffer.
- The drive comes before the envelope: velocity, the envelope and level change its loudness, not its grit. There is
  no oversampling: high driven notes alias.
- The accumulators are a static scratch shared by every voice (the OS renders voices one after the other, and each
  call rewrites what it reads); everything that lasts lives in the 60-byte voice state.

The offsets and mix curves follow Adam Szabo's published measurements of the JP-8000 ("How to Emulate the Super Saw",
2010). No Roland or teenage engineering code.
