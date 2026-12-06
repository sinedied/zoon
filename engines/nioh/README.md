# nioh

A TR-909 kit for the kick, snare, perc and sample tracks: the 909's eleven sounds in its panel's order on the white
keys, their accented hits on the black keys, and three more kicks: one pitched in semitones and two played backwards
(one of them pitched), their swell landing the click on a step. Bass drum, snare, toms, rim shot and clap are synthesized after measurements of TR-909 models; the hats and
cymbals play the 909's own samples, their tails looped to their full length. The knobs are the 909's dials (tune, the
second dial, decay, the accent on Sustain) plus two split ones: Attack (a fade-in, then reversed samples and noise
transients) and Release (a compressor, then a drive).

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 8 (P1 bipolar: its LED marks noon) |
| Slot | 7 (50 KB; 51,196 bytes used, 25.3 KB of them the samples) |
| Plug id | 62905 |
| Keys | a 24-key kit ([below](#the-kit)) from F3; each octave press moves the whole kit 12 semitones (the hats and cymbals stop at +9 and +12 semitones over their own pitch: [the knobs](#the-knobs-per-sound)) |
| P1 **tune** | the 909's Tune dial, absolute: 0 = 0, 128 = noon, 255 = 10; on the pitched kicks the pitch, ±1 octave in semitones ([per sound](#the-knobs-per-sound)) |
| P2 **shape** | the 909's second dial: BD attack, SD snappy; on the others an extra (toms' sweep, rim and cymbals' tone, clap's spread, the pitched kicks' sweep) |
| Attack | 0 → 128: a fade-in, none to 100 ms. 129 → 255: no fade; the hats and cymbals play backwards into the hit (from 30 ms before it to their whole stored part), the synthesized sounds get a noise transient (1 ms at −12 dB to 30 ms at full level, the `tr_len` tweak; its colour and level from the kit's `transient` and `tr_level` columns: the clap +6 dB, its accent and the others 0). The reversed kicks have none: they end on their own click |
| Decay | the 909's Decay dial (SD: its Tone; rim: the ring; clap: the room; crash and ride: an extra; the pitched kick: the 909's range on the first half, then on to a long boom; the reversed kicks: their length, 1 → 16 steps at the tempo) |
| Sustain | the 909's Accent dial: how much an accent adds (level, and a harder thud and snap on BD and SD). A drum track without the plug's preset (after an OP-Z restart) gets the OS's 255: full accent |
| Release | 0: the clean 909 (and the OS's default on a drum track without the plug's preset). 1 → 128: a compressor that keeps each hit's peak and raises what follows (threshold 0 → −24 dB under the peak, ratio 1 → 5; tweaks set both ends, its attack and release; the make-up is automatic, falling back under −60 dB so a tail fades into its clean self; no hit comes out more than 3 dB over its clean peak, the `cmp_punch` tweak): punch, then fatter tails. 129 → 255: a drive, warm (an asymmetric soft clip, up to +12 dB at 191, the `sat` tweak) then crunchy (the lows under 160 Hz, the `xover` tweak, kept out of the clip, the rest raised on to +72 dB at 255, the `drive` tweak, up to +84), each hit's level held per sound (its first 100 ms as loud as the clean hit; the tails come out louder). Leaving the compressor mid-hit, its gain glides out over ~11 ms: no click |
| Velocity | the accent: up to 100 (the step default) a plain hit, quieter below for ghost notes; 100 → 127 a growing accent; the black keys always fully accented. Velocity and accent also drive the drive harder |
| Play modes | the drum play mode (the note style): retrig and mono play one-shots; gate ends each hit at its note-off; loop rolls a held synthesized sound at its own length (Decay sets it; a reversed kick on the steps) and holds a held cymbal's or hat's tail on its loop ([below](#play-modes)) |
| Choke | a closed hat (F4, F♯4) cuts the open hats ringing on its track: a 2.9 ms fade |
| Repeats | every hit of a key is the same, sample for sample: phases, filters and noise restart at each note (the cymbals' loop points too) |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level, pan | applied by the engine: level × velocity × 0.5 (TE's drum-track gain) × the `level` tweak (80 %), balanced by pan; BD at level 200: about −15 dBFS at velocity 100. The hats and cymbals raised 6 dB (the `samples` tweak, up to +9) |
| CPU | per sound, mean over the cases and worst block (`opz cycles`, Release 255: the crunch drive, the costliest; target 150, hard 167 and 188): BD 80/120, SD 118/136, toms 96/151, rim 75/161, clap 107/143, hats and cymbals 75–77/96–107, the pitched kick 83/123, the reversed kicks 107/136 (144–149 with every voice at its click). Attack's upper half adds up to 20 on the hats and cymbals (played backwards: CH 93/117, their 3-bit quiet ends first: OH 97/118) and up to 12 on the others (SD 119/142, clap 109/133, the pitched kick 87/131); the loop mode up to 3 more (SD 122/143); the worst block: 157 (the rim in loop mode with Attack 255). The compressor (Release 64) costs about 5 more on average (its window and the block's own peak measured before its gain), its worst blocks within 6 of the drive's (toms 100/157, rim 79/151); the warm drive less. A glide out of the compressor adds ~6 for its ~40 blocks, never in a hit's first three. `crashcheck --soak` (1,000,000 random blocks: steals, half-written note-ons, extreme pitch and knobs): 0 errors, the costliest single render 196 (the hats and cymbals' rate capped at 1.125 for it: 227 at 2; with the open hat forced, 191: its 3-bit blocks crossfading at that rate). The hot loops are hand-written Blackfin asm, each with its C twin (the same bits, `NIOH_NO_ASM`). TE's drum sampler (`sampleplayergain`): ~131, 136 at most, by path count |
| State | 276 of the 280 bytes per voice |

Preset ([presets.json](presets.json)): `nioh`: P1 and P2 at noon, no fade, decay near its longest (240), the accent dial at noon, clean, retrig.
Drum tracks apply index 0.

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
| 8 | C4 | HT | | 20 | C5 | BD pitch |
| 9 | C♯4 | HT accent | | 21 | C♯5 | CP accent |
| 10 | D4 | RS | | 22 | D5 | BD rev pitch (reversed) |
| 11 | D♯4 | RS accent | | 23 | D♯5 | ride accent |
| 12 | E4 | CP | | 24 | E5 | BD rev (reversed) |

The three kicks on C5, D5 and E5 are the 909's kick model. The pitched kick plays it in semitones, its sweep and decay
stretched further than the 909's dials go. The reversed ones play it backwards: a swell from 36 dB under the hit rising
into the click, which lands on a step: Decay sets the length, 1 → 16 steps at the sequencer's
tempo, from the hit to the click. Engines don't see the swing: on a swung step the click lands a few ms off it.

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
| CH, OH | the playback rate\*, ±6 semitones | tone\*: 0 flat (as stored, a drum track's P2 as it starts) → 128 +4 dB up top over 2.4 kHz (bite); 129 flat again → 255 +4 dB over 5 kHz (air) | CH 15 → 150 ms, OH 60 ms → 1.2 s |
| crash, ride | the 909's Tune (its ROM clock), ±6 semitones: pitch and length together | tone\*, as the hats | an extra\*: 120 ms → 6 s |
| BD pitch | the pitch\*: 25 semitones, G♯0 → G♯1 (noon, 0.2 semitone under the 909's) → G♯2 | the sweep\*: none (a pure sub) → the 909's (noon) → deeper and longer (×10, a 50 ms time constant: a zap) | the 909's 10 → 94 ms on the first half, then a boom: on to 300 ms (2 s to −60 dB) |
| BD rev pitch | as BD pitch | as BD pitch | the length\*: 1 → 16 steps, from the hit to the click |
| BD rev | as BD | as BD | the length\*, as BD rev pitch |

The hats and cymbals play at most 1.125 times the OP-Z's rate: the hats +9.1 semitones over their own pitch, the
cymbals +11.7. P1's range is whole; an octave press up, bend or the LFO on pitch stops there (faster, their decoding
would pass the OP-Z's limit).

## Play modes

The OP-Z's drum play mode (the track's note style: retrig, mono, gate, loop; `note_style` in the scenarios, the **play
mode** knob in the lab) reaches the engine as a parameter byte, read every block:

- **retrig, mono**: one-shots. Note-offs do nothing; each sound ends itself (the drum envelope's end moves to now). In
  mono the OS cuts the track's previous hit (its own 8.7 ms fade).
- **gate**: the note-off ends the hit with the `gate` tweak's fade (1.5 ms, an S-curve): a reversed kick released before
  its click never reaches it.
- **loop**: while the key is held, a synthesized sound starts again once it has fallen 42 dB under its peak (a roll at
  its own length: Decay sets the rate); a reversed kick starts again after its click, each click on its step (the
  next swell a few ms shorter, so the roll keeps to the grid); a hat or cymbal plays its loop on at the level it has
  reached (the stored part's end: the closed hat, stored whole, holds its quiet end), then decays from the
  note-off. Released early, both play as one-shots.

**Not yet proven on hardware:** the bytes the OS gives each mode (0, 64, 128, 192 in the simulator and the
lab) and which note-offs reach a drum engine come from reading the OS's code, not from an OP-Z. If a mode does
nothing on the unit, retrig is what plays.

## Tables and tweaks

- **kit** ([plug.json](plug.json) `"tables"`, [dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)), one row
  per key: `sound` (one of the 11 or a kick variant), `accent` (velocity or full), `decay` (how far the sample voice's
  Decay dial reaches), `level` (dB, −24 → +6: the snare +4, up to the toms' loudness;
  the clap −4; the others 0), `choke` (none, closed,
  open), `transient` (the colour of Attack's transient, 0.5 → 8 kHz: BD and the pitched kick 2, toms 3 → 3.5, rim
  3.5, clap 4.5, SD 5), `tr_level` (its level, −12 → +12 dB: the clap +6, whose own bright noise
  masks it, the others 0). Live in the lab (`npm run lab`, the **tables** section, following the key you play).
- Tweaks ([plug.json](plug.json) `"tweaks"`): `level` (80 %), `samples` (+6 dB, 0 → +9: the hats' and cymbals'
  level), `choke` (2.9 ms: how fast a closed hat cuts an open one), `gate` (1.5 ms, 1 → 500: the gate play mode's
  release, an S-curve), `silence` (−90 dB: a
  sound below it ends its voice), `tr_len` (30 ms, 2 → 40: Attack's transient at 255; past 40 the snare's cost would
  pass the OP-Z's limit), and Release's:
  - `cmp_thr` (24 dB, 0 → 48) and `cmp_ratio` (5:1, 1 → 20): the compressor's threshold under each hit's peak and
    its ratio at Release 128 (the knob sweeps both from nothing); the make-up is automatic: it keeps the peak,
    threshold × (1 − 1 / ratio) under it (+19 dB at the defaults, up to +46);
  - `cmp_att` (12 ms, 0 → 100): the detector's attack. 0 follows the envelope at once; a longer one lets the hits'
    fronts through at the make-up's gain, up to `cmp_punch`;
  - `cmp_punch` (3 dB, 0 → 12): how far a compressed hit may rise over its clean peak. Each block's peak is measured
    before its gain (a block of lookahead), so it's a ceiling: the front comes out flat at it, then eases off;
  - `cmp_floor` (−60 dB, −96 → −30): under it the make-up falls back, a dB a dB, so a tail fades into its clean self
    instead of its last bits being raised to the voice's end;
  - `cmp_rel` (100 ms, 5 → 1000): its release;
  - `sat` (+12 dB, 0 → 48): the saturator's boost at Release 191, the warm half's top;
  - `drive` (+72 dB, 0 → 84): the drive's boost at Release 255; the crunch half rises to it from `sat`. 84 is the
    ceiling: the drive works on 16-bit samples, and there every non-zero one already clips;
  - `xover` (160 Hz, 80 → 2000): the crunch half's split; the lows under it go round the clip clean (half of them
    at 255).

  The make-up follows the boost (tables measured per sound up to +84 dB at a 160 Hz split): each hit's loudest 100 ms
  holds within 1.5 dB of the clean hit's at any `sat` and `drive`, a little louder at Decay 128 and quieter at 255
  (one table for both ends of Decay; the pitched and reversed kicks take BD's, within 1.5 and 0.5 dB of their own);
  moving `xover` to its
  ends moves it 1 dB at most.

## Drum tracks, and what that means here

- **Two voices per drum track.** A third overlapping hit takes the oldest voice: dense patterns cut long crashes and
  open hats short. Put the hats on a track of their own for the 909's behaviour (its hats share one voice too).
- **One-shots by default.** In retrig and mono each sound ends itself (the drum envelope's end moves to now); gate
  and loop use the note-off ([play modes](#play-modes)).
- **Spread the kit over the tracks.** One track plays every key, but two voices are few for a kick, a snare and hats
  at once: kick and toms on the kick track, snare, rim and clap on the snare track, the hats and cymbals on perc or
  sample.
- **No pitch from the host.** On drum tracks `render`'s pitch is a fixed rate (moved by the global tuning, bend and
  the LFO's pitch target): the key picks the sound, the octave presses move every sound 12 semitones.
- **Not yet proven on hardware:** the drum envelope's behaviour and the play modes come from reading the OS's code
  (`dev/docs/host.md`) and the simulator; no custom drum engine has run on an OP-Z yet. Try it in a spare project
  first.

Tests ([tests/](tests/)): `keys` (every key once, each hit ends by itself, the loudest voice), `knobs` (P1 and P2
swept on ringing hits, every knob at 0 and at 255 on every model), `accent` (velocities 4 → 127, the black keys at
low velocity, the accent dial at 0 and 255), `choke` (an open hat cut by a closed one on its track, not by one on
another), `poly` (more hits than voices), `retrig` (hats, cymbals and a tom struck again while ringing, reversed ones too, then
the mono mode), `modes` (gate and loop), `attack` (both halves on every model), `drive` (Release 0, 64, 128, 129, 192
and 255), `switch` (Release leaving the compressor mid-hit, into the drive and to clean, and back), `groove` (all four
drum tracks through the OP-Z's chain), `high` (the hats and cymbals an octave up, at their rate's cap), `kicks` (the pitched kick over P1, P2 and Decay; the reversed kicks 1, 4 and 16
steps long, rolling in the loop mode and cut in the gate mode), `rev90` (the reversed kicks at 90 bpm), `tail` (compressed tails to their end against the
clean ones), `hold` (the hats and cymbals held in the loop mode), `fallback`
(what a drum track plays without the plug's preset: the OS's default bytes).

## How it works

Each sound is its own model, fitted to measurements of TR-909 sounds (frequencies, time constants, envelope shapes,
levels), reduced to what an OP-Z voice can afford (~150 cycles a sample) in fixed point.

- **BD**: a near-sine (2nd and 3rd harmonics at −27 and −24 dB)
  swept by one pole from 268 to 52.6 Hz; the amplitude holds, then decays, with a small DC thump. The hit: a 2 ms
  lead-in, a sharp negative spike (the thud, Attack's click), an onset pulse and the body starting in its negative
  lobe 2.7 ms after the trigger, plus the 909's noise (white, low-passed at ~3 kHz, 1.5 ms). Within 1 dB of the
  model's envelope, the same pitch track.
- **The kick variants**: the BD model. The pitched kick scales both ends of its sweep by a semitone factor (from G♯1,
  51.9 Hz), P2 sets the sweep's depth and time. The reversed kicks render the forward kick backwards, a block at a
  time: each block computes the 64 samples before the last one's, every state at their start in closed form (the
  sweep, the amplitude, the thump, the onset pulse and the noise are exponentials; the oscillator's phase is the
  integral of its sweep), its increments fitted to end on the phase the later block started from (no seam, and the
  phase lands on the forward kick's start, within a few degrees of it), then reverses the block. The amplitude's
  time constant comes from the length, so the swell always rises 36 dB into the hit.
- **SD**: two swept oscillators as their seven strongest partials and
  intermodulation products, each with its own fitted envelope; the snappy noise (coloured around 7 kHz by two
  biquads, a 3.6 ms rise, a crack and a ~100 ms tail) with three short transients (750 Hz, 1.45 kHz, 5.1 kHz) as
  its attack; the body noise, low-passed by Tone. A gate ends it by 356 ms.
- **Toms**: a sine with its 2nd, 3rd and 5th harmonics (Chebyshev) and a sub at ~0.64 f, each
  driven into tanh by a relaxing drive; the pitch falls by two exponentials to the tuned anchor; an attack partial
  with a glide, a band of noise (~550 Hz) with a burst, a click (1.5 → 11 kHz), all through tanh(0.3 x). Each tom has
  its own low, centre and high calibration across the Tune dial.
- **RS**: five damped resonant modes fitted to a 909 rim shot down to −70 dB (a pair at 212.5 and 216.5 Hz whose
  cancelling makes the ring rise and fall, 481 Hz, 1 kHz and a 3 kHz crack) and a slow bump (the thump), plus a 3 ms
  click of filtered noise, and a fade-out that Decay moves. Each mode is a two-pole resonator in 16 bits with its own
  exponent, renormalised every block (rounding never holds a tail up); those under 1.1 kHz run at a quarter rate.
- **CP**: one noise through a body filter (a 1.4 kHz band with some highs: the bursts) and a room
  filter (a 914 Hz band low-passed at 2.1 kHz: the tail), at the fitted envelopes (bursts at 0.4, 12.1, 23.8 and
  32.2 ms, the last held, then the room's ~100 ms decay), gated by a fine contour, after a mild cubic expansion.
- **CH, OH, crash, ride**: the 909's samples (closed hat 0.19 s, open hat 0.58 s, crash 0.91 s, ride 0.92 s), the
  hats at 29.4 kHz and the cymbals at 25.2 kHz, coded at 4.25 bits a sample (blocks of 32: a scale on a 0.75 dB grid
  and 4-bit Gaussian levels, ~22 dB SNR, the 909's ROMs being 6-bit); the open hat's, crash's and ride's quiet blocks
  (from the first under −15 to −16 dB of their loudest: 0.17, 0.53 and 0.39 s) at 3.25 bits (3-bit levels, ~16 dB
  SNR, about what the 909's ROMs give at −20 dB; each octave band within 0.6 dB of the 4-bit coding), by
  [tools/pack-samples.ts](tools/pack-samples.ts) into [samples.h](samples.h), decoded as they play (a linear
  interpolation), then a VCA (the Decay dial) and the tone (P2: a shelf over a one-pole at 2.4 kHz, or at 5 kHz past
  byte 128, up to +4 dB). Each sample is stored pre-emphasised against the interpolation's roll-off (its exact
  inverse up to the resampler's cutoff: hats +3 dB at 9.4 kHz, +7 dB at 14 kHz; cymbals +3 dB at 8 kHz, +7 dB at
  12 kHz), so their highs stand as the 909's (5–12.6 kHz within ~1 dB; the interpolation's images above each sample's
  Nyquist stay, on the cymbals ~+9 dB over the 909's 14.7–20 kHz). The closed hat is stored whole; the open hat
  keeps its first 0.40 s, the crash 0.76 s and the ride 0.59 s, and their tails are loops: at the stored part's end the
  voice crossfades (equal power, 20 → 40 ms) back to a restart point in the body and plays on, scaled to the source's
  own decay at the time it stands for (`s_smp_env`, its envelope every 256 samples). The tails keep their length and
  their decay within 1–2 dB of the source. The crash stores most of itself so that only its quiet end loops, once.
  A loop replays its region's level bumps at the loop's rate, a tremolo the source doesn't have, so the packer
  removes the samples' DC (a crossfade summed it 3 dB up) and flattens each loop region band by band against its own
  smooth decay (the ride keeps its slow ~3.6 Hz shimmer, the 909's), then measures the envelope tables as the voice
  plays them, centred on their steps. A loop that comes back often is heard as a reverb (the open hat up to v6: 0.26 s
  stored, the same material every 50–150 ms through its whole tail): each tail loops only from where it is quiet
  (the open hat from 0.37 s, −32 dB), its repeats 140–215 ms apart. Measured (level wobble over 2 kHz, dB rms;
  source / v5 / now): open hat tail 0.47 / 0.70 / 0.34, ride tail 1.04 / 1.48 / 1.07, crash end 1.22 / 0.95 / 0.81;
  held in the loop mode 0.71–0.95 in v5, 0.19–0.31 now. Share of the open hat's tail (0.26–0.55 s) that replays
  earlier material: 100 % in v6, 54 % now (the 909: none).
- **Attack's upper half**: the hats and cymbals start up to their whole stored part from the hit and play backwards
  into it (a mirrored VCA); the synthesized sounds add a burst of band-passed noise (a 512-sample table made at
  start, soft-clipped to a 5 dB crest so it carries 4 dB more energy under the same peak, read at the key's colour),
  from 1.45 ms in, decaying from its first sample, before the dynamics. At 255 it lifts the toms' highs by about
  12 dB over their first 12 ms and the clap's attack by about 7 dB.
- **Release** (the dynamics): the compressor's detector reads the peak over a window at least a period of the
  sound's lowest partial long (two buckets of 46 ms for the kicks, down to 22 Hz; 29 ms for the toms; 12 ms for the
  others): it follows the envelope, not a slow kick's wave (a block's own peak made its gain wobble 0.8 dB inside each
  cycle of the 26 Hz kick, sidebands at −33 dB; 0.25 now). One block late, with its attack and release, at 32 bits (at
  16, a tail's last bits rounded it to 0 and back, its gain flipping between the make-up and none: a second bump at the
  end of a long tail); its threshold is relative to the hit's peak, so every sound gets the same treatment at any
  velocity. Each block's own peak is measured before its gain: the gain is capped so no block comes out more than
  `cmp_punch` over the hit's clean peak, measured on the window's peak with the block's (the hit's running peak: a
  constant cap through the front, not one following the wave, which would be a slow clipper on the hit); a hit's first
  block starts at that capped make-up. The gain's whole octaves raise the voice as a saturating shift, at most to full
  scale at the block's exact peak; the octaves past it ride on the output's gains while they fit there, so a raised
  crest is never clipped and a block's gain never clamps. A moving gain (the compressor every block, a glide, a fade)
  ramps exactly onto its next block's start (Q16 steps every two samples; a truncated step a sample fell up to 63 LSB
  short and stepped at each block: a 689 Hz buzz under compressed bodies, 17 times the signal's own second difference
  at the blocks' edges on BD, at −71 dBFS; −92 now). A light drive keeps its gain word's bits (Release 129: the
  tail's noise 43 dB under it, 24 before). The kick writes its products whole (32 bits), so the raise
  lifts its tail's resolution with it (its noise 55 dB under a compressed tail, 39 at 16 bits); the toms' tails,
  16-bit throughout their asm, keep theirs about 33 dB under. The drive is
  x (0.75 − x²/4) with a bias for even harmonics (it grows over the first 12 dB of boost): one curve for both halves;
  the crunch half differs by what goes in, a one-pole split (`xover`) sending up to half the lows round the clip clean
  while the rest is pushed much harder (a Tube Screamer's trick: hard mids, round lows). Make-up tables per sound
  (measured K-weighted, warm and crunchy, every 5.25 dB of boost up to 84) hold each hit's level: its loudest 100 ms
  against the clean hit's (the ear's span for a hit), not its first 0.4 s, which the raised tail would carry.
  Leaving the compressor mid-hit, its last gain glides to 1 (×0.875 a block): its whole octaves as a 32-bit shift into
  the drive (the drive's 16-bit rounding isn't raised), the rest in the output's ramp; in a hit's first three blocks
  the gain is still ~1 and drops at once.
- **The engine's fades** (a closed hat's choke, the gate mode's release) are S-curves in time, l (1 − t/T)²
  (1 + 2t/T), per block.

What keeps it within an OP-Z voice:

- **Lower rates where the sound allows it**: the toms' body, noise and click, the clap's room at 22 kHz; the
  snare's partials, the kick's oscillator and the rim's modes under 1 kHz at 11 kHz; each interpolated back
  (linearly, a few samples late). The sharp parts (the kick's onset, the snare's noise and transients, the rim's
  click and top mode) stay at 44.1 kHz.
- **Branch-free passes**: each layer is its own loop over its sample range (the onset's ramps, pulses and spikes
  included), with 16 × 16 multiplies (one Blackfin instruction each); a tanh as an odd polynomial (within 1.6 %).
- **Per block, not per sample**: envelopes are per-block factors ramped across the block; the coefficients a dial
  moves are made when it moves (the rim's and the clap's at most every 4th block); what no dial moves is made once
  (initModule: the toms' fixed decays, the snare's transients, the transient's noise table); the toms' Decay-dependent
  factors are cached per tom, made again only when Decay moves.
- **Blackfin asm** for the hottest loops: the output stage (gains, stereo), the compressor, the drive (two samples
  at a time as 2 × 16 vectors), the sample voice (interpolation, tone, level), the snare's partials (the sine and
  cosine through one circular pointer over the OS's table), sums, noise filters and gains, the rim's resonators (both
  states in one dual multiply-accumulate), the clap's noise, filters, levels and expansion, and every one of the toms'
  loops (oscillators, tanh stages, noise band, click, interpolation). Filter states that only reach the output
  through 16-bit multiplies run in 16 bits. Each has its C twin (the goldens and the simulator run it); with
  `--define NIOH_NO_ASM` the device build runs the C: `opz cycles --json` gives the same `outHash` on every case.
- **Code space**: rarely-run set-up code (the hit's start, the toms' factors, the rim's coefficients, the kick's
  per-block set-up, the fades) is compiled for size, the kit table is stored as bytes, the reversed kicks share BD's
  make-up table.
