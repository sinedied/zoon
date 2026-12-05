# otoh

A TR-808 kit for the kick, snare, perc and sample tracks: the 808's sounds in its panel's order on the white keys,
their accented hits on the black keys, the 808's switched sounds (congas, claves, maracas) an octave page up, the
kit humanized two pages up, a chromatic 808 boom an octave page down, and three more kicks: the boom pitched in semitones and two played backwards,
their swell landing the click on a step. Every sound is synthesized after measurements of TR-808 models: a ringing
kick that glides to the next kick's pitch, its noise and the six square oscillators of the cymbal, hats and cowbell
running free between hits. The knobs are the 808's (TONE, DECAY, SNAPPY, TUNING, ACCENT) plus extras, Attack (a
fade-in, then reversed metal and noise transients), Sustain (the 808's ACCENT) and Release (a compressor, then a drive).

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 8 (P1 bipolar: its LED marks noon, the 808) |
| Slot | 6 (50 KB; 46,076 bytes used: 31.9 KB of code, 12.6 KB of tables) |
| Plug id | 62909 |
| Keys | four octave pages of 24 keys from F3 ([below](#the-kit)): the kit, its switched sounds, the kit humanized, the boom chromatic |
| P1 **tune** | absolute, noon the 808: BD's pitch, SD's resonators, the toms' and congas' TUNING, the others' pitch (extras); the boom in semitones ([per sound](#the-knobs-per-sound)) |
| P2 **tone** | the 808's TONE on BD, SD and CY; an extra tone on the others (the toms' noise, the congas' slap, the rim's balance, the clap's spread...); the boom's sweep |
| Attack | 0 → 128: a fade-in, none to 100 ms. 129 → 255: no fade; the cowbell, cymbal and hats swell in reversed into their hit (30 ms just above 128 to 1 s at 255), the others get a noise transient (1 ms at −12 dB to 30 ms at full level, the `tr_len` tweak; its colour and level from the kit's `transient` and `tr_level` columns: −6 dB, the clap −9; a new stretch of its noise every hit). The reversed kicks have none: they end on their own click |
| Decay | the 808's DECAY on BD, CY and OH (over 0 → 204, then on past the 808 to a modded long ring), its SNAPPY on SD; an extra decay on the others; the boom: the 808's range on the first half, then on to seconds; the reversed kicks: their length, 1 → 16 steps at the tempo |
| Sustain | the 808's ACCENT (AC LEVEL): how hard an accented hit triggers its voice, plain at 0, the 808's full accent at 255 (a drum track's default: below). Its sound is the 808's; its loudness rise is capped by the `accent` tweak (4 dB at 255, +2.3 → 3.3 at noon, as nioh's): the 808's own rises at 255 (BD and the boom +8 dB, SD +13, the toms +13 → 14, the congas +12 → 13, RS +12, CL +10, the metal +4 → 6, CP and MA +4) are scaled down to it at every Sustain, the smaller ones kept |
| Release | 0: the clean 808 (a drum track's default). 1 → 128: a compressor that raises what follows each hit; its detector follows the envelope over at least a period of the sound (46 ms for the kicks, 29 for toms and congas, 12 for the rest), so a slow kick's gain doesn't wobble inside its cycles (no added harmonics); a hit's front passes at most 3 dB (the `cmp_punch` tweak) over its clean peak: the whole front at that gain from the hit's first sample (the clean wave, louder, never reshaped), each block capped by the hit's running peak with its own, measured before its gain (a peak limiter with a block of lookahead), then easing as the compressor catches up; under −60 dB (the `cmp_floor` tweak) its make-up falls back, a dB a dB, so a long tail fades into its clean self instead of raising its last bits. 129 → 255: a drive, warm then crunchy (the lows under 160 Hz kept out of the clip), each hit's level held per sound (its loudest 100 ms within 0.5 dB of the clean hit for every forward sound, 1.3 dB at most on the closed hat and the reversed kicks). Leaving the compressor mid-hit, its gain glides out: no click. As nioh's |
| Velocity | the accent: up to 100 (the step default) a plain hit, quieter below for ghost notes; 100 → 127 a growing accent; the black keys always fully accented. The accent is the 808's: harder (the kick's sigh longer, the snare's snappy more, the toms gliding) and louder, up to the `accent` tweak |
| Play modes | retrig and mono play one-shots; gate ends each hit at its note-off; loop rolls a held key at the tempo, 1/32 by default (the `roll` tweak: 1/16 → 1/64), hats included: trap rolls and ratchets ([below](#play-modes)) |
| Humanize | page +2 (two octave presses up): page 0's kit, each hit a little off, drawn anew: level ±3 dB (an accented hit only quieter: the kit's peaks don't rise), Decay and P2 ±16 of 255 (not the reversed kicks' length), at the `humanize` tweak's 255 (0: none); never the pitch (a drum off its tuning sounds wrong, not played). Small offsets are the likeliest; a roll's repeats each get their own. A page, not a dial: the OP-Z doesn't give a drum engine the portamento dial (hold track + red dial), proven with `param_probe` v8 (2026-12-05) |
| Choke | a closed hat (B4, D♯5) cuts the open hats ringing on its track over the 808's 47 ms (the `choke` tweak) |
| Glide | a BD or boom key hit while another key's BD or boom still rings on the track glides the ringing one to its pitch: the boom page plays as a gliding bass |
| Repeats | as on an 808, the noise runs free: every hit of the snare, toms, clap and maracas draws a new stretch of it, and Attack's transient too; the cowbell's, cymbal's and hats' six square oscillators run free, meeting each hit at a new phase. The tuned bodies (kicks, toms, congas, rim, claves) repeat exactly: a kick hit again while it rings starts from rest (the 808's ring-on, the hit swinging its ring again, is left out: at the wrong phase it cancelled the body) |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level, pan | applied by the engine: level × velocity × 0.5 (TE's drum-track gain) × the `level` tweak (134 %), balanced by pan; the kit at the 808's own balance (the clap 3 dB down, the boom and the reversed kicks 2: headroom). A plain BD is as loud as nioh's: at level 200, −15.7 dBFS (nioh −15.3), −11.7 accented at Sustain noon, −9.4 at 255. The loudest hits, at velocity 127, Sustain 255 and every other knob at 255: the clap about −7 dBFS (its free noise peaks vary: one hit in 300 reaches −5.9), the boom page's top note −6.1, BD −7.2 |
| CPU | per sound, mean over the cases and worst block (`opz cycles`, its cases at Release 64: the compressor; target 150, hard 167 and 188): BD 68/122, the boom 69/125, the reversed kicks 94/127, SD 73/122, toms 70/98, congas 61/118, RS 106/146, CL 65/113, CP 85/120, MA 75/110, CB 69/108, CY 91/137, OH 79/117, CH 78/114. Attack's upper half: CY 103/127 (swelling in reversed); the loop mode's rolls up to 142 (CY), the drive and the clean 808 under these; page +2 (humanize) about 6.5 more in a hit's first block (RS 108/153; its roll, compressed, 158). The random soak's costliest render: 180 (a compressed transient). Long tails keep their low bits: the kick, boom, toms and congas ring at 32 bits (the kicks' harmonics too), and from a hit's fourth block a quiet block is raised at 32 bits before the output's 16-bit products, its gains lowered as much (clean: to 7 bits, a still gain's error only a level; compressed: the octaves shared, 2 more to the sound, from the detector's window, the gains rounded), and a moving gain ramps exactly from one block's end to the next's start: no grit or block-rate buzz when the compressor, push on master or the OP-Z's own compressor raise a tail. The hot loops are hand-written Blackfin asm, each with its C twin (`OTOH_NO_ASM`): the same bits on the device, and the device's bits the host's (the goldens') for every key, page and knob extreme. Two loops round by the OS's rounding mode (ASTAT's RND_MOD, which the simulator always takes as half to even): the snare's noise filter and the rim's pre-filter decay; every other rounding starts its accumulator at half an LSB and truncates. Should the OP-Z round otherwise, those two leave the goldens' bits by one LSB at exact halves (−90 dB) |
| State | 280 of the 280 bytes per voice (full: the compressor's window took the last ones) |

Preset ([presets.json](presets.json)): `otoh`: P1 and P2 at noon, no fade, decay near its longest (240), the accent dial (Sustain)
at noon, clean (Release 0), retrig. Drum tracks apply index 0. Imported presets live in the OP-Z's RAM: after a restart,
unless they were baked into its user presets, a drum track picking otoh gets the OS's fallback bytes instead: P1 127,
P2 0, Attack 0, Decay 0, Sustain 255, Release 0. Sustain and Release are laid out for them: the 808's full accent on
the accented hits, clean. P2 and Decay at 0 are their sounds' darkest and shortest (BD: TONE 0, DECAY 0).

## The kit

Page 0 (the default octave): the 808's panel order on the white keys; each black key plays the white key on its left
fully accented. MT and the clap have no black key on their right: C♯5 accents the clap and D♯5 the closed hat instead
(MT keeps velocity accents).

| Key | Note | Sound | | Key | Note | Sound |
|---|---|---|---|---|---|---|
| 1 | F3 | BD | | 13 | F4 | CB |
| 2 | F♯3 | BD accent | | 14 | F♯4 | CB accent |
| 3 | G3 | SD | | 15 | G4 | CY |
| 4 | G♯3 | SD accent | | 16 | G♯4 | CY accent |
| 5 | A3 | LT | | 17 | A4 | OH |
| 6 | A♯3 | LT accent | | 18 | A♯4 | OH accent |
| 7 | B3 | MT | | 19 | B4 | CH (chokes the open hats) |
| 8 | C4 | HT | | 20 | C5 | boom (pitched in semitones) |
| 9 | C♯4 | HT accent | | 21 | C♯5 | CP accent |
| 10 | D4 | RS | | 22 | D5 | boom reversed |
| 11 | D♯4 | RS accent | | 23 | D♯5 | CH accent |
| 12 | E4 | CP | | 24 | E5 | BD reversed |

**Page +1** (one octave press up) flips the 808's switches: LT, MT and HT play the low, mid and high congas (LC, MC,
HC), RS the claves (CL) and CP the maracas (MA), their black keys their accents; every other key plays as on page 0.
**Page −1** (one press down) plays the boom chromatically: the 24 keys at their own pitch, F1 (43.7 Hz) to E3
(165 Hz), velocity as the accent. **Page +2** (two presses up) plays page 0's kit humanized ([above](#otoh)): every hit
a little off. Page −2 plays as −1, the notes above page +2 as +2.

The boom is the 808's kick with its decay modded long: a pitched sub-bass. The reversed kicks play the kick backwards:
a swell from 36 dB under the hit rising into the click, which lands on a step: Decay sets the length, 1 → 16 steps at
the sequencer's tempo, from the hit to the click. Engines don't see the swing: on a swung step the click lands a few
ms off it.

**Glide.** A BD or boom on another key of the same track takes the one still ringing along to its own pitch: the
boom page glides from note to note. The same key hit again starts afresh after the OS's retrigger (which cuts the old
hit over ~7 ms first, as on every engine). An 808's kick is one resonator, and a hit while it rings swings it again;
otoh left that out: a hit landing against the ring's phase cancelled its body (a click and a thin, gritty tail on one
quick hit in ten).

## The knobs per sound

The dials are the track's: P1, P2 and the green page act on every key of the track at once (step locks vary them per
step), as the 808's knobs act on every step of its pattern. Noon is the 808 on every dial but Decay on BD, CY and OH
(their 808 range takes 80 % of the dial: the 808's noon is at 102). \* = not on an 808 (an extra).

| | P1 tune | P2 tone | Decay |
|---|---|---|---|
| BD | the pitch\*, ±1 octave (noon 49.4 Hz, gliding up to 59 Hz on a hard hit) | TONE: the click's brightness | DECAY: 14 → 394 ms (its time constant) over 0 → 204, then on to 1.5 s\* |
| SD | both resonators\*: −1 octave at 0, the late 808 at noon (173 / 335 Hz), the early 808 at 192 (249 / 498 Hz, its own levels and decays), on to 346 / 690 Hz | TONE | SNAPPY, through the 808's pot law |
| LT, MT, HT | TUNING, with the 808's range and knob law | the pink-noise tail's level\*: none → the 808's → +9 dB | the decay\*, ×0.4 → ×2.5 |
| LC, MC, HC | TUNING | the slap\*: rounder below noon (the attack fades, the onset to 4 ms), a bright burst above (+9 → +20 dB above 2 kHz at 255) | the decay\*, ×0.4 → ×2.5 |
| RS | the pitch\*, ±1 octave | the balance\* of its 452 Hz and 1.72 kHz resonators | the ring\*: damped below noon, ringing on above |
| CL | the pitch\*, ±1 octave (noon 2.42 kHz) | brightness\*: a softer attack below noon, wooden partials above | the mute\*: 3 → 260 ms (noon the 808's 32) |
| CP | both filters\*, ±1 octave (loudness held) | the spread\* of the claps: ×0.25 (tight) → ×2.5 (loose) | the room\*: none at 0, the 808's at noon, 3× longer and +4 dB at 255 |
| MA | its high-pass\*, −1.5 → +0.4 octave | the swell\*: 8× faster → 3× slower (the gate held open for it) | its length\*: ×0.35 → ×4 |
| CB | its two squares\*, ±1 octave (the band-pass follows) | its band-pass\*, ±0.7 octave | the decay\*, ×0.35 → ×2.8 |
| CY | the six squares\*, ±6 semitones | TONE | DECAY over 0 → 204, then on to 2.5× its longest\* |
| OH | the six squares\*, ±6 semitones | brightness\*, ±0.6 octave | DECAY over 0 → 204, then on to 2.5× its longest\* |
| CH | the six squares\*, ±6 semitones | brightness\*, ±0.6 octave | the decay\*, ×0.25 → ×4 |
| boom | the pitch\*, ±12 semitones (noon as keyed: 49.4 Hz on C5, the key's pitch on page −1) | the sweep\*: none (a pure sub) → the 808's (noon) → ×2.5 | the 808's DECAY on the first half, then a long boom: its time constant on to 1.8 s (−48 dB when a voice ends, at 10 s) |
| boom rev, BD rev | as the boom, as BD | as the boom, as BD | the length\*: 1 → 16 steps, from the hit to the click |

## Play modes

The OP-Z's drum play mode (the track's note style: retrig, mono, gate, loop) reaches the engine as a parameter byte,
read every block:

- **retrig, mono**: one-shots. Note-offs do nothing; each sound ends itself (the drum envelope's end moves to now). In
  mono the OS cuts the track's previous hit (its own fade).
- **gate**: the note-off ends the hit with the `gate` tweak's fade (1.5 ms, an S-curve): a reversed kick released before
  its click never reaches it.
- **loop**: while the key is held, the sound starts again at the tempo, every step of the `roll` tweak (1/32 by
  default; 1/16, 1/24, 1/32, 1/48 or 1/64), from the hit: a held hat rolls, a held snare ratchets. Each repeat is a new
  hit (its own noise and humanize), the one before cut, faded over the block before it; a
  repeat lands on the block (1.45 ms) after its time and the next makes up for it, so a roll keeps the tempo. A reversed
  kick starts again after its click instead, each click on its step (Decay sets its length). Released, the last hit
  plays out; released early, all play as one-shots.

**Not yet proven on hardware:** the bytes the OS gives each mode and which note-offs reach a drum engine (the
open-questions checklist's `param_probe` item settles them) come from reading the OS's code, not from an OP-Z. If a
mode does nothing on the unit, retrig is what plays.

## Tables and tweaks

- **kit** ([plug.json](plug.json) `"tables"`, [dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)), one row
  per key: `sound` (page 0's), `alt` (page +1's: the 808's switches flipped), `accent` (velocity or full), `decay`
  (unused: 100), `level` (dB, −24 → +6; 0, the 808's own balance, but the clap −3 and the boom and reversed kicks −2:
  headroom), `choke` (none, closed, open), `transient` (the colour of Attack's transient: the kicks 2 kHz, toms 3 → 3.5,
  rim 3.5, clap 4.5, SD 5, metal 4), `tr_level` (its level: −6 dB, the clap −9, whose own noise masks it and adds to
  its peaks). The boom page reads the level and transient of the boom's row (its first key). Live in the lab
  (`npm run lab`, the **tables** section, following the key you play).
- Tweaks ([plug.json](plug.json) `"tweaks"`): `level` (134 %, to 200: a plain BD as loud as nioh's), `accent` (4 dB, 0 →
  14: the most a full accent adds to a hit's loudness; 14 keeps every 808 rise, 0 leaves only the accent's sound),
  `choke` (47 ms: how fast a closed hat cuts an open one,
  the 808's), `gate` (1.5 ms: the gate play mode's release, an S-curve), `roll` (1/32: the loop play mode's rolls,
  1/16 → 1/64), `humanize` (255, 0 → 255: how far page +2's hits stray), `silence` (−90 dB: a sound below it ends its
  voice), `tr_len` (30 ms, 2 → 40: Attack's transient at 255), and Release's `cmp_thr`, `cmp_ratio`, `cmp_att`,
  `cmp_rel`, `cmp_floor` (−60 dB: where its make-up falls back), `cmp_punch` (3 dB: how far a front may pass the clean peak; 0: never), `sat`, `drive` and `xover`, as nioh's (its [README](../nioh/README.md#tables-and-tweaks) has the
  details). The drive's make-up tables are measured per otoh sound (and per reversed kick).

## Drum tracks, and what that means here

- **Two voices per drum track.** A third overlapping hit takes the oldest voice: dense patterns cut long cymbals and
  booms short. Spread the kit over the tracks: kick and toms on the kick track, snare, rim and clap on the snare
  track, the hats and cymbal on perc or sample (as on an 808, the hats share a voice there).
- **A retriggered key waits for its old hit to fade** (the OS's ~7 ms steal, on every engine). Two different keys
  don't wait.
- **No pitch from the host.** On drum tracks `render`'s pitch is a fixed rate (moved by the global tuning, bend and
  the LFO's pitch target): the key picks the sound, the octave presses pick the page.
- **Not yet proven on hardware:** the drum envelope's behaviour, the play modes and the octave pages come from reading
  the OS's code (`dev/docs/host.md`) and the simulator. Try it in a spare project first.

Tests ([tests/](tests/)): `keys` (every key of page 0 once, the switched sounds and the boom page's ends), `pages`
(page +1's sounds, page −1's 24 keys, page +2's humanized kit, page −2 and notes outside MIDI folded), `knobs` (P1 and P2 swept on ringing
hits, every knob at 0 and at 255 on every model), `accent` (velocities 4 → 127, the black keys at low velocity, the
accent dial at 0, noon and 255), `choke`, `poly`, `retrig`, `modes` (gate, and loop's rolls), `humanize` (every sound
of page 0, then on page +2, plain and accented, rolls drawn anew), `fallback` (the OS's default bytes), `attack` (both halves on every
model), `drive` (Release 0, 64, 128, 129, 192 and 255), `switch` (leaving the compressor mid-hit), `tails` (a long low kick compressed then clean, a conga's ring compressed: no step, no second bump), `groove` (all four
drum tracks through the OP-Z's chain), `kicks` (BD and the boom over P1, P2 and Decay; the reversed kicks 1, 4 and 16
steps, rolling in the loop mode and cut in the gate mode), `rev90` (the reversed kicks at 90 bpm), `rehit` (a kick hit
again while it rings, a BD gliding a ringing boom, the boom page gliding), and one per voice family: `sd`, `tom`, `rs`, `cp`, `metal`.

## How it works

Each sound is its own behavioural model in fixed point, fitted to measurements of TR-808 sounds at every knob mark
and three accent levels (plain, ACCENT 0.5 and 1: the trig's 4.3 → 14.2 V), reduced to what an OP-Z voice can afford
(~150 cycles a sample). The kit keeps the 808's mix: every sound renders at its own level, the accent's rise capped
(the `accent` tweak) by a gain on the voice before the dynamics (the compressor and the drive see it).

- **BD and the boom**: a resonator (a magic circle at a quarter rate, interpolated) set swinging by the hit. Its pitch
  follows its swing: 49.4 Hz under a threshold, rising steeply above it (the 808's sigh: 56 Hz on a plain hit, 59 at
  a full accent), plus a time part (+7 → 12 Hz over 26 ms); its damping scales with its pitch (a constant Q), its 2nd
  and 3rd harmonics with its swing, at 32 bits (computed from the resonator's state raised to its headroom: a tail's
  harmonics keep fading with it instead of stopping on a 16-bit staircase the compressor would raise). The attack (the trig's 1 ms plateau and the attack step's fast half cycle, 17 ms)
  is a table measured at TONE 0 and 10, plain and accented, read at the tone and the accent (bilinearly) and at the
  pitch. Pitch within 0.5 Hz of the 808's sigh, decay times within 2–6 %. Each hit swings the resonator from rest;
  another key's older voice takes the newest's pitch every block (the glide). The reversed kicks are the kick with an
  exponential glide, every state in closed form a block at a time, played backwards.
- **SD**: two resonators (quarter rate) rung by the hit and again 1 ms later, mixed by TONE, and white noise through a
  filter fitted to the 808's snappy, its envelope a table over the trig's voltage at the SNAPPY pot (on an 808 SNAPPY
  and accent move the same thing). Within the 808's own spread (12 noise takes) on 89 of 90 settings.
- **Toms and congas**: one resonator each (quarter rate, the samples between computed exactly) whose pitch follows its
  swing through the 808's diodes (plain hits barely glide; accented LT at full TUNING falls 123 → 100 Hz), its damping
  with it; an attack table; the toms' pink noise at 1/8 rate through two band-passes, under a fitted envelope. Levels
  within 0.6 dB, pitch within ~10 cents, decay times within 3–8 %.
- **RS and CL**: RS's two resonators (452 Hz, 1.72 kHz) feed a model of the 808's swing VCA (a knee at twice the rate,
  its capacitors' charge), filtered down and high-passed; CL a damped 2.42 kHz tone with the 808's 32 ms mute.
- **CP and MA**: one noise through the clap's 1.05 kHz band-pass, then the bursts (three teeth and a long one, their
  levels tabled per accent, the VCA before the filters as on the 808) and the room (its own filters and a level table
  to 1.4 s); the maracas a peaky noise through a resonant high-pass near 10 kHz, gated. Within the spread of 120 808
  hits in level, timing and spectrum.
- **CB, CY, OH, CH**: the six square oscillators at the 808's frequencies (duty 0.545), band-limited at the edges found
  per block (the cost doesn't grow with P1), summed once a sample; the hats a 6.8 kHz band-pass and a fitted clipping
  curve for the swing VCA, then their high-passes; the cymbal a high path and a low path (3.5 kHz) with envelopes
  fitted per TONE and accent; the cowbell its two squares through a model of their asymmetric edges and an 896 Hz
  band-pass, its two-stage envelope. Levels within ~1 dB (median of hits: the phases differ every hit), decay times
  within 2–8 %.
- **Attack's upper half, Release (nioh's Sustain), the play modes**: as nioh's (the metal swells in reversed where nioh plays its
  samples backwards).

### Compromises against the 808

- Behavioural models, not the circuit: each sound's nonlinear detail is fitted curves and tables, and accents between
  the three measured levels are interpolated.
- The accent's loudness: capped at 4 dB by default (the 808's swings 4 to 14 dB; `accent` 14 restores it).
- The metal isn't oversampled: its swing VCAs' chopping aliases at about −40 dB in band. The cymbal's two high-band
  paths are one.
- The rim shot's accented peaks are 5–7 dB under the 808's (its VCA snaps open on a resonator's swing a sample or two
  differently); its loudness is within 0.9 dB.
- The toms' noise is shaped, not the 808's transistor VCA (it runs on smoothly past the 808's 1 s cut-off); the diodes'
  odd harmonics (−47 to −56 dB) are left out of the toms.
- The cymbal at TONE 0 is up to 1.9 dB quiet over its first 100 ms; at high TONE and long decays its −20 dB time runs
  up to 23 % long.
- The BD's attack table comes from DECAY 5: at DECAY 0 the first cycles are within −14 dB of the 808's, −20 dB
  elsewhere.
- Dropped: the 808's ring-on (a hit swinging the kick's ring again: against its phase it cancels the body), step
  ticks, hum, power-on, the unit and trim choices (one calibration: a late unit, the printed BD DECAY pot).

