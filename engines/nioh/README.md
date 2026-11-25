# nioh

A TR-909 kit for the kick, snare, perc and sample tracks: the 909's eleven sounds in its panel's order on the white
keys, their accented hits on the black keys, a half-open hat, a choked crash and a rim + clap layer. Bass drum,
snare, toms, rim shot and clap are synthesized after measurements of TR-909 models; the hats and cymbals play the
909's own samples. The knobs are the 909's dials: tune, the second dial (attack, snappy …), decay and the accent.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 0 |
| Slot | 7 (50 KB; 50,532 bytes used, 32.6 KB of them the samples) |
| Plug id | 62905 |
| Keys | a 24-key kit ([below](#the-kit)) from F3; each octave press moves the whole kit 12 semitones |
| P1 **tune** | the 909's Tune dial, absolute: 0 = 0, 128 = noon, 255 = 10 ([per sound](#the-knobs-per-sound)) |
| P2 **shape** | the 909's second dial: BD attack, SD snappy; on the others an extra (toms' sweep, rim and cymbals' tone, clap's spread) |
| Attack | a fade-in, none (0) to 100 ms (255) |
| Decay | the 909's Decay dial (SD: its Tone; rim: the ring; clap: the room; crash and ride: an extra) |
| Sustain | a warm overdrive: 0 the clean 909, up to a hard drive (gain × 16, made up so it thickens more than it louds) |
| Release | the 909's Accent dial: how much an accent adds (level, and a harder thud and snap on BD and SD) |
| Velocity | the accent: up to 100 (the step default) a plain hit, quieter below for ghost notes; 100 → 127 a growing accent; the black keys always fully accented |
| Choke | a closed hat (F4, F♯4) cuts the open and half-open hats ringing on its track: a 2.9 ms fade |
| Repeats | every hit of a key is the same, sample for sample: phases, filters and noise restart at each note |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level, pan | applied by the engine: level × velocity × 0.5 (TE's drum-track gain) × the `level` tweak (80 %), balanced by pan; BD at level 200: about −15 dBFS at velocity 100, −10 fully accented with the accent dial at 10 |
| CPU | per sound, mean and worst block (`opz cycles`; target 150, hard 167 and 188): BD 77/107, SD 149/161, toms 124/175, rim 105/169, clap 131/148, hats and cymbals 86–89/92–110, rim + clap 162/182 |
| State | 268 of the 280 bytes per voice |

Preset ([presets.json](presets.json)): `nioh`: every dial at noon, no fade, no drive, the accent dial at noon. Drum
tracks apply index 0.

## The kit

The 909's panel order on the white keys; each black key plays the white key on its left fully accented. MT, the
clap and the ride have no black key on their right: C♯5 and D♯5 accent the clap and the ride instead (MT keeps
velocity accents).

| Key | Note | Sound | | Key | Note | Sound |
|---|---|---|---|---|---|---|
| 1 | F3 | BD | | 13 | F4 | CH (chokes the open hats) |
| 2 | F♯3 | BD accent | | 14 | F♯4 | CH accent |
| 3 | G3 | SD | | 15 | G4 | OH |
| 4 | G♯3 | SD accent | | 16 | G♯4 | OH accent |
| 5 | A3 | LT | | 17 | A4 | crash |
| 6 | A♯3 | LT accent | | 18 | A♯4 | crash accent |
| 7 | B3 | MT | | 19 | B4 | ride |
| 8 | C4 | HT | | 20 | C5 | half-open hat (OH, its decay at 35 %; choked by CH) |
| 9 | C♯4 | HT accent | | 21 | C♯5 | CP accent |
| 10 | D4 | RS | | 22 | D5 | choked crash (its decay at 8 %: a hand-damped crash) |
| 11 | D♯4 | RS accent | | 23 | D♯5 | ride accent |
| 12 | E4 | CP | | 24 | E5 | RS + CP (the rim's four strongest modes under the clap) |

## The knobs per sound

The dials are the track's: P1, P2 and the green page act on every key of the track at once (step locks vary them
per step), as the 909's dials act on every step of its pattern. \* = not on a 909 (an extra).

| | P1 tune | P2 shape | Decay |
|---|---|---|---|
| BD | the pitch drop's time, 6.8 → 29 ms (noon 13.6 ms) | Attack: the thud (noon as voiced, up to ×2) and the 909's noise | the body, 10 → 94 ms (it holds 0.67 of it first) |
| SD | the two oscillators, 125 → 255 Hz (the second ×1.29) | Snappy: the snappy noise's level (an accent adds) | Tone: a low-pass on the noise, 800 Hz → open |
| LT, MT, HT | each tom its own range: LT 57 → 114 Hz, MT 72 → 143, HT 98 → 189 (noon 87, 110, 139) | the pitch sweep's depth\*: none → as voiced (noon) → ×2 | the decay, 5 → 100 % of the fitted one |
| RS | every mode\*, ±1 octave | the click\* (its bright attack): none → as fitted (noon) → ×2 | the ring\*: as fitted at noon, damped below, longer above |
| CP | both filters\*, ±1 octave | the spread\* of its bursts: one clap → as fitted (noon) → twice as wide | the room's tail\*: ×0 → ×1 (noon) → ×3 |
| CH, OH | the playback rate\*, ±6 semitones | tone\*: dark ↔ bright, flat at noon | CH 15 → 150 ms, OH 60 ms → 1.2 s |
| crash, ride | the 909's Tune (its ROM clock), ±6 semitones: pitch and length together | tone\*, as the hats | an extra\*: 120 ms → 6 s |

## Tables and tweaks

- **kit** ([plug.json](plug.json) `"tables"`, [dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)), one row
  per key: `sound` (one of the 11 + the layer), `accent` (velocity or full), `decay` (how far the Decay dial reaches:
  the half-open hat 35 %, the choked crash 8 %), `level` (%: the clap 63, the layer 70), `choke` (none, closed,
  open). Live in the workbench (`npm run bench`, the **tables** section, following the key you play).
- Tweaks ([plug.json](plug.json) `"tweaks"`): `level` (80 %), `choke` (2.9 ms: how fast a closed hat cuts an open
  one), `silence` (−90 dB: a hat or cymbal below it ends its voice).

## Drum tracks, and what that means here

- **Two voices per drum track.** A third overlapping hit takes the oldest voice: dense patterns cut long crashes and
  open hats short. Put the hats on a track of their own for the 909's behaviour (its hats share one voice too).
- **One-shots.** Note-offs do nothing; each sound ends itself (the drum envelope's end moves to now).
- **No pitch from the host.** On drum tracks `render`'s pitch is a fixed rate (moved by the global tuning, bend and
  the LFO's pitch target): the key picks the sound, the octave presses move every sound 12 semitones.
- **Not yet proven on hardware:** the drum envelope's behaviour comes from reading the OS's code
  (`dev/docs/host.md`) and the simulator; no custom drum engine has run on an OP-Z yet. Try it in a spare project
  first.

Tests ([tests/](tests/)): `keys` (every key once, each hit ends by itself, the loudest voice), `knobs` (P1 and P2
swept on ringing hits, every knob at 0 and at 255 on every model), `accent` (velocities 4 → 127, the black keys at
low velocity, the accent dial at 0 and 255), `choke` (an open hat cut by a closed one on its track, not by one on
another), `poly` (more hits than voices), `groove` (all four drum tracks through the OP-Z's chain).

## How it works

Each sound is its own model, fitted to measurements of TR-909 sounds (frequencies, time constants, envelope shapes,
levels), reduced to what an OP-Z voice can afford (~150 cycles a sample) in fixed point.

- **BD**: a near-sine (2nd and 3rd harmonics at −27 and −24 dB)
  swept by one pole from 268 to 52.6 Hz; the amplitude holds, then decays, with a small DC thump. The hit: a 2 ms
  lead-in, a sharp negative spike (the thud, Attack's click), an onset pulse and the body starting in its negative
  lobe 2.7 ms after the trigger, plus the 909's noise (white, low-passed at ~3 kHz, 1.5 ms). Within 1 dB of the
  model's envelope, the same pitch track.
- **SD**: two swept oscillators as their seven strongest partials and
  intermodulation products, each with its own fitted envelope; the snappy noise (coloured around 7 kHz by two
  biquads, a 3.6 ms rise, a crack and a ~100 ms tail) with three short transients (750 Hz, 1.45 kHz, 5.1 kHz) as
  its attack; the body noise, low-passed by Tone. A gate ends it by 356 ms.
- **Toms**: a sine with its 2nd, 3rd and 5th harmonics (Chebyshev) and a sub at ~0.64 f, each
  driven into tanh by a relaxing drive; the pitch falls by two exponentials to the tuned anchor; an attack partial
  with a glide, a band of noise (~550 Hz) with a burst, a click (1.5 → 11 kHz), all through tanh(0.3 x). Each tom has
  its own low, centre and high calibration across the Tune dial.
- **RS**: eight fitted modes (215 Hz to 3.1 kHz and a 25 Hz thump) as damped rotating phasors, plus a 3 ms click
  of filtered noise, and a linear fade-out.
- **CP**: one noise through a body filter (a 1.4 kHz band with some highs: the bursts) and a room
  filter (a 914 Hz band low-passed at 2.1 kHz: the tail), at the fitted envelopes (bursts at 0.4, 12.1, 23.8 and
  32.2 ms, the last held, then the room's ~100 ms decay), gated by a fine contour, after a mild cubic expansion.
- **CH, OH, crash, ride**: the 909's samples (closed hat 0.19 s, open hat 0.5 s, crash 0.8 s, ride 0.82 s), the
  hats at 29.4 kHz and the cymbals at 25.2 kHz, coded at 4.25 bits a sample (blocks of 32: a scale on a 0.75 dB grid
  and 4-bit Gaussian levels, ~22 dB SNR, the 909's ROMs being 6-bit) by
  [tools/pack-samples.ts](tools/pack-samples.ts) into [samples.h](samples.h), decoded as they play, then a VCA (the
  Decay dial) and the tone tilt (a one-pole at ~2.4 kHz, crossfaded).

What keeps it within an OP-Z voice:

- **Lower rates where the sound allows it**: the toms' body, noise and click, the clap's room at 22 kHz; the
  snare's partials, the kick's oscillator and the rim's modes under 1 kHz at 11 kHz; each interpolated back
  (linearly, a few samples late). The sharp parts (the kick's onset, the snare's noise and transients, the rim's
  click and top mode) stay at 44.1 kHz.
- **Branch-free passes**: each layer is its own loop over its sample range (the onset's ramps, pulses and spikes
  included), with 16 × 16 multiplies (one Blackfin instruction each); a tanh as an odd polynomial (within 1.6 %).
- **Per block, not per sample**: envelopes are per-block factors ramped across the block; the coefficients a dial
  moves are made when it moves (the rim's and the clap's at most every 4th block); what no dial moves is made once
  (initModule: the toms' fixed decays, the snare's transients).
- **Blackfin asm** for the hottest loops: the output stage (overdrive, gains, stereo), the snare's noise filters and
  partials, the clap's levels and expansion. Each has its C twin (the goldens and the simulator run it); with
  `--define NIOH_NO_ASM` the device build runs the C: `opz cycles --json` gives the same `outHash` on every case.
