# supersaw

A JP-8000-style supersaw for the bass, lead, arp and chord tracks: seven band-limited saws per voice, a centre one and
three pairs around it at the JP-8000's relative offsets, spread in stereo and high-passed with the centre saw. P1
detunes, P2 mixes the side saws in over the centre one, then back out over the centre an octave down; pan sets the
stereo width.

| | |
|---|---|
| Kind | synth: bass, lead, arp, chord (`trackmask` 240 = 0xF0) |
| Slot | 26 (10 KB; 5.2 KB used) |
| Plug id | 62900 (test), version 3 |
| P1 **detune** | the side saws from unison (0) to 100 cents for the outer pair (255), on a curve that keeps the bottom of the knob fine (halfway between straight and cubic) |
| P2 **mix** | 0–128: the centre saw alone (0) to the side saws over it (128), on the JP-8000's gain curves. 129–255: the same mix back down to the centre alone (255), the centre saw an octave lower (a switch at 129) |
| Pan **width** | the side saws' stereo width: mono (0), 70 % (centre), 150 % (255), linear on each side, at the loudness of 70 % (within about 0.6 dB). The voice itself is not panned. Applying a preset keeps the track's pan, so a sound starts at the track's width |
| Envelope | the OP-Z's ADSR (attack, decay, sustain, release knobs), updated every block |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level | applied by the engine as on TE's engines: level × velocity × track gain × key gain |
| LFO | P1, P2, the envelope, level and pan (the width) are read each block: the LFO on any of them works |
| Top of the keyboard | the side saws fade out as the highest goes from 5.5 to 7.8 kHz (notes from about F8): only the centre plays above; every saw is silent past Nyquist |
| Peak | about −14 dBFS per voice at velocity 127, level 200 on the lead track |
| CPU | 121 cycles per sample per voice (`opz cycles`, chord C3–E4), worst block 178 at the top of the keyboard (budget: target 150, sustained 167, one block 188). About 85 of it is the fixed part: the high-pass, the envelope and the output gains |

Presets ([presets.json](presets.json)): `saw bass` (mono), `trance lead` (legato), `unison lead`, `sub lead` (P2 in
its upper half: a third of the side mix over the centre an octave down), `saw pluck` (arp), `super pad`, `wide wash`,
`sub pad` (chord).

## Tweaks

One ([plug.json](plug.json) `"tweaks"`): a constant on the OP-Z, a live switch in the workbench (`npm run bench`).

| Tweak | Default | Range | |
|---|---|---|---|
| `phase` | free | free, reset | free-running saws (every note different) or all reset to 0 at each note (a hard attack) |

Tests ([tests/](tests/)): `basic` (notes across the range, release, voices freed, the level of one voice), `knobs` (P1,
P2 and pan swept under a chord with pitch bends, then P1 and P2 at 0 and 255 on the lowest and highest notes),
`extremes` (every byte at 0, then at 255, at full velocity), `legato` (legato and mono note styles), `high` (the top
notes with full detune, bends and the LFO's vibrato), `sub` (P2's two halves on a chord: the mix up, the centre an
octave down from 129, the mix back down, a sweep through the middle).

## How it works

- `init` clears a voice and scatters its saws' phases (free-running saws never line up); `onNoteOn` stores the
  velocity times the track's gain and, with `phase` on reset, puts every saw back to phase 0. It never stores a
  frequency: legato notes only change `pitch`.
- `render`, once per block: the envelope knobs (`updateParametersADSR`), the detune `d = x + 0.5 (x³ − x)` of P1, each
  side saw's pitch ratio `2^(offset × d × 100 cents)` (the JP-8000's offsets −1, −0.57, −0.18, +0.18, +0.57, +0.98 of
  the outer one), P2's side mix `m` and the centre's octave, the JP-8000's mix curves (centre `1 − 0.554 m`, sides
  `−0.738 m² + 1.284 m + 0.044`), the width from pan with the gains scaled to keep the loudness of 70 % (the voice's
  power from the gains, uncorrelated saws of one energy), the output gains of level, the high-pass coefficient (at the
  centre saw's fundamental), then three passes over the block:
  1. each saw renders the block into one of three accumulators (centre, left group, right group) in two steps: a
     branch-free naive pass (two saws per loop, one add per sample each), then the PolyBLEP correction on the two
     samples around each wrap, at 16 bits. The wraps are found per block, never per sample: the first from a 16-bit
     quotient and a few compares, the next ones a whole period later. So a saw's cost grows only with its wraps, and
     the side saws fade out at the top of the keyboard, where they would wrap every few samples;
  2. centre and groups go to stereo (`left = centre + mid + width × side`), through the one-pole high-pass, with
     16-bit gains (one Blackfin instruction per multiply);
  3. the host's envelope is stepped per sample (exact 32-bit in the attack, decay and release, as `opz_env.h`; in the
     sustain the host's step toward the sustain level is taken once per block), times the output gains ramped per
     sample (level, velocity, track and key gain, the same on both sides), and the result is added into the track's
     buffer.
- The accumulators are a static scratch shared by every voice (the OS renders voices one after the other, and each
  call rewrites what it reads); everything that lasts lives in the 56-byte voice state.

The offsets and mix curves follow Adam Szabo's published measurements of the JP-8000 ("How to Emulate the Super Saw",
2010). No Roland or teenage engineering code.
