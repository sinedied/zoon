# supersaw

A JP-8000-style supersaw for the bass, lead, arp and chord tracks: up to nine band-limited saws per voice, a centre one
and pairs around it at the JP-8000's relative offsets, drifting slowly, spread in stereo and high-passed with the note.
P1 detunes, P2 mixes the side saws in over the centre one, then stacks a pair a fifth or an octave up.

| | |
|---|---|
| Kind | synth: bass, lead, arp, chord (`trackmask` 240 = 0xF0) |
| Slot | 26 (10 KB; 5.6 KB used) |
| Plug id | 62900 (test), version 2 |
| P1 **detune** | the side saws from unison (0) to 100 cents for the outer pair (255), on a curve that keeps the bottom of the knob fine, with up to 6 cents of drift rising along it |
| P2 **mix** | the centre saw alone (0) to the side saws over it (192) on the JP-8000's gain curves, then the stack pair a fifth (from about 210) and an octave (from about 242) up |
| Macros | what P1 and P2 do is a table ([below](#macros)), tuned live in the workbench |
| Envelope | the OP-Z's ADSR (attack, decay, sustain, release knobs), updated every block |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level, pan | applied by the engine as on TE's engines: level × velocity × track gain × key gain, balanced by pan (`opz_voice_gains`) |
| LFO | P1, P2, the envelope, level and pan are read each block: the LFO on any of them works |
| Top of the keyboard | the side saws fade out as the highest goes from 5.5 to 7.8 kHz (notes from about F8, sooner with a stack): only the centre plays above; every saw is silent past Nyquist |
| Peak | about −14 dBFS per voice at velocity 127, level 200 on the lead track |
| CPU | 126 cycles per sample per voice with 7 saws (`opz cycles`, chord C3–E4), worst block 179 at the top of the keyboard (budget: target 150, sustained 167, one block 188) |

Presets ([presets.json](presets.json)): `saw bass` (mono), `trance lead` (legato), `unison lead`, `octave lead` (the
octave stack), `saw pluck` (arp), `super pad`, `wide wash`, `fifth pad` (the fifth stack, chord).

## Macros

P1 and P2 are macros over five sound parameters, read from [plug.json](plug.json)'s table `"macros"` ([dev/sdk/README.md
§ Tables](../../dev/sdk/README.md#tables)): constants on the OP-Z, live in the workbench (`npm run bench`, pick
supersaw, the **tables** section), saved back with **save as defaults**. Each column's value is the `base` row, plus
P1's path, plus P2's path, each linear between its waypoints at 0, 64, 128, 192 and 255, then clamped:

| Column | Range | Default |
|---|---|---|
| `detune` | 0–600 cents | the outer pair's detune; the other pairs follow at the JP-8000's ratios. P1: 0, 13.3, 31.4, 59.0, 100 (the old cubic curve) |
| `side` | 0–100 % | the side saws' mix along the JP-8000's curves (the centre falls as they rise). P2: 0, 33.3, 66.7, 100, 100 |
| `width` | 0–100 % | stereo width of the side saws. Base 70 |
| `drift` | 0–50 cents | each saw's random pitch wander, at most. P1: 0, 1, 2, 4, 6 |
| `stack` | 0–2400 cents | the stack pair moved up, rounded by `stack_snap`. P2: 0 up to 192, 1200 at 255 |

Any knob can move any column (a negative waypoint takes off what the other adds). Changed values change the device's
sound: run `opz sim`, listen, `golden`, `check`, `crashcheck` and `cycles` again.

## Tweaks

The other numbers ([plug.json](plug.json) `"tweaks"`): constants on the OP-Z, live sliders in the workbench.

| Tweak | Default | Range | |
|---|---|---|---|
| `voices` | 7 | 1–9 saws | the centre saw and pairs around it |
| `hpf` | 100 % | 0–200 % of the note | the high-pass corner: 0 off, 100 at the fundamental like the JP-8000 |
| `phase` | free | free, reset | free-running saws (every note different) or all reset to 0 at each note (a hard attack) |
| `drift_time` | 700 ms | 100–5000 ms | how often each saw's drift picks a new random target (it glides there in half that time) |
| `stack_snap` | fifths | free, semitones, fifths | the stack column as it is, rounded to semitones, or to unison, fifth, octave, octave and fifth, two octaves |
| `stack_pair` | middle | outer, middle, inner, inner-middle | the side pair the stack moves up (one saw each side; none if `voices` leaves it out) |

CPU by voice count (`opz cycles`, cycles per sample per voice: mean on the chord C3–E4 / worst block of every case,
up to the top notes and past Nyquist): 1 saw 90 / 125, 3 saws 89 / 125, 5 saws 106 / 151, **7 saws 126 / 179**,
9 saws 142 / 202 (over the one-block line at the top of the keyboard: workbench only). About 85 of each is the fixed
part: the high-pass, the envelope and the output gains.

Tests ([tests/](tests/)): `basic` (notes across the range, release, voices freed, the level of one voice), `knobs` (P1
and P2 swept under a chord with pitch bends, then 0 and 255 on the lowest and highest notes), `extremes` (every byte at
0, then at 255, at full velocity), `legato` (legato and mono note styles), `high` (the top notes with full detune,
bends and the LFO's vibrato), `stack` (P2's top: the full mix, the fifth and the octave, at the widest drift).

## How it works

- `init` clears a voice and scatters its saws' phases (free-running saws never line up); `onNoteOn` stores the
  velocity times the track's gain, stirs the note into the drift's random generator and, with `phase` on reset, puts
  every saw back to phase 0. It never stores a frequency: legato notes only change `pitch`.
- `render`, once per block: the envelope knobs (`updateParametersADSR`), P1 and P2 through the macro table, the drift
  (every `drift_time` each saw draws a new target and glides to it), each saw's pitch ratio `2^(offset × detune +
  drift + stack)` (the JP-8000's offsets −1, −0.57, −0.18, +0.18, +0.57, +0.98 of the outer one, and ±0.37 for the
  9-saw setting), the JP-8000's mix curves of the side level (centre `1 − 0.554 m`, sides `−0.738 m² + 1.284 m +
  0.044`), the output gains of level and pan, the high-pass coefficient, then three passes over the block:
  1. each saw renders the block into one of three accumulators (centre, left group, right group) in two steps: a
     branch-free naive pass (two saws per loop, one add per sample each), then the PolyBLEP correction on the two
     samples around each wrap, at 16 bits. The wraps are found per block, never per sample: the first from a 16-bit
     quotient and a few compares, the next ones a whole period later. So a saw's cost grows only with its wraps, and
     the side saws fade out at the top of the keyboard, where they would wrap every few samples;
  2. centre and groups go to stereo (`left = centre + mid + width × side`), through the one-pole high-pass, with
     16-bit gains (one Blackfin instruction per multiply);
  3. the host's envelope is stepped per sample (exact 32-bit in the attack, decay and release, as `opz_env.h`; in the
     sustain the host's step toward the sustain level is taken once per block), times the output gains ramped per
     sample (`opz_voice_gains`: level, velocity, track and key gain, pan), and the result is added into the track's
     buffer.
- The accumulators are a static scratch shared by every voice (the OS renders voices one after the other, and each
  call rewrites what it reads); everything that lasts lives in the 108-byte voice state.

The offsets and mix curves follow Adam Szabo's published measurements of the JP-8000 ("How to Emulate the Super Saw",
2010). No Roland or teenage engineering code.
