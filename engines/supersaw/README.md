# supersaw

A JP-8000-style supersaw for the bass, lead, arp and chord tracks: up to nine band-limited saws per voice, a centre one
and pairs around it at the JP-8000's relative offsets, spread in stereo and high-passed with the note. P1 detunes, P2
mixes the side saws in over the centre one.

| | |
|---|---|
| Kind | synth: bass, lead, arp, chord (`trackmask` 240 = 0xF0) |
| Slot | 26 (10 KB; 4.0 KB used, room for the twist to come) |
| Plug id | 62900 (test) |
| P1 **detune** | the side saws from unison (0) to `spread` cents for the outer pair (255), on a curve that keeps the bottom of the knob fine |
| P2 **mix** | the centre saw alone (0) to the side saws over it (255), on the JP-8000's gain curves |
| Envelope | the OP-Z's ADSR (attack, decay, sustain, release knobs), updated every block |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level, pan | applied by the engine as on TE's engines: level × velocity × track gain × key gain, balanced by pan (`opz_voice_gains`) |
| LFO | P1, P2, the envelope, level and pan are read each block: the LFO on any of them works |
| Peak | about −13 dBFS per voice at velocity 127, level 200 on the lead track |
| CPU | 145 cycles per sample per voice with 7 saws (`opz cycles`, worst block 161; budget 150, hard 167) |

Presets ([presets.json](presets.json)): `saw bass` (mono), `trance lead` (legato), `unison lead`, `saw pluck` (arp),
`super pad`, `wide wash` (chord).

## Tweaks

The numbers behind the two knobs ([plug.json](plug.json) `"tweaks"`): constants on the OP-Z, live sliders in the
workbench (`npm run bench`, then pick supersaw).

| Tweak | Default | Range | |
|---|---|---|---|
| `voices` | 7 | 1–9 saws | the centre saw and pairs around it; each saw costs about 9 cycles |
| `detune_curve` | 70 % | 0–100 | P1's curve: straight (0) to cubic (100) |
| `spread` | 200 cents | 10–600 | the outer pair's detune at P1 = 255 (the JP-8000 reaches about 200) |
| `side_level` | 100 % | 0–150 | the side saws against the centre one, on top of P2's curve |
| `hpf` | 100 % | 0–200 % of the note | the high-pass corner: 0 off, 100 at the fundamental like the JP-8000 |
| `phase` | free | free, reset | free-running saws (every note different) or all reset to 0 at each note (a hard attack) |
| `width` | 70 % | 0–100 | stereo width of the side saws |

CPU by voice count (`opz cycles`, cycles per sample per voice, mean / worst block): 1 saw 98 / 106, 3 saws 116 / 126,
5 saws 137 / 150, **7 saws 145 / 161**, 9 saws 167 / 185 (at the hard limit: workbench only). About 90 of each is the
fixed part: the high-pass, the envelope and the output gains.

Tests ([tests/](tests/)): `basic` (notes across the range, release, voices freed, the level of one voice), `knobs` (P1
and P2 swept under a chord with pitch bends, then 0 and 255 on the lowest and highest notes), `extremes` (every byte at
0, then at 255, at full velocity), `legato` (legato and mono note styles).

## How it works

- `init` clears a voice and scatters its saws' phases (free-running saws never line up); `onNoteOn` stores the
  velocity times the track's gain and, with `phase` on reset, puts every saw back to phase 0. It never stores a
  frequency: legato notes only change `pitch`.
- `render`, once per block: the envelope knobs (`updateParametersADSR`), the detune `d = x + curve (x³ − x)` of P1,
  each side saw's pitch ratio `2^(offset × d × spread)` (the JP-8000's offsets −1, −0.57, −0.18, +0.18, +0.57, +0.98
  of the outer one, and ±0.37 for the 9-saw setting), the JP-8000's mix curves of P2 (centre `1 − 0.554 m`, sides
  `−0.738 m² + 1.284 m + 0.044`), the output gains of level and pan, the high-pass coefficient, then three passes over
  the block:
  1. each saw renders the block into one of three accumulators (centre, left group, right group): one add per sample,
     a PolyBLEP correction on the two samples around each wrap;
  2. centre and groups go to stereo (`left = centre + mid + width × side`), through the one-pole high-pass, with
     16-bit gains (one Blackfin instruction per multiply);
  3. the host's envelope is stepped per sample (exact 32-bit, as `opz_env.h`), times the output gains ramped per
     sample (`opz_voice_gains`: level, velocity, track and key gain, pan), and the result is added into the track's
     buffer.
- The accumulators are a static scratch shared by every voice (the OS renders voices one after the other, and each
  call rewrites what it reads); everything that lasts lives in the 64-byte voice state.

The offsets and mix curves follow Adam Szabo's published measurements of the JP-8000 ("How to Emulate the Super Saw",
2010). No Roland or teenage engineering code.
