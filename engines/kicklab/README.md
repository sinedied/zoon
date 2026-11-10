# kicklab

A 24-key kick kit for the drum tracks: every key is its own kick (808s, 909s, techno, FM, hardstyle, gabber, lo-fi),
P1 pitches it in semitones like the OP-Z's drum samples, and P2 takes it along its family's path from clean to punchy,
driven and destroyed.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 8 (P1 bipolar) |
| Slot | 22 (10 KB; 8.5 KB used) |
| Plug id | 62905 (test) |
| Keys | a 24-key kit ([below](#the-kit)); each octave press moves the whole kit 12 semitones |
| P1 **pitch** | whole semitones as TE's drum sampler reads its P1: −32 (0) … −1 (123), 0 in a centre detent (124–132), +1 (133) … +31 (255), read every block |
| P2 **drive** | the key's family path in three zones: clean (0) → punchy (85: the kit as voiced) → driven (170) → destroyed (255), continuous between |
| Attack, decay, sustain, release | the OP-Z's drum envelope as op-zoo maps it: attack 0–100 ms, decay 20 ms–2 s, sustain = a hold up to 0.5 s, release = the fall's curve (0 straight, 255 held then dropping); each key adds its own exponential under the fall |
| Velocity | level as TE's engines, plus the transient's level and the drive (neutral at 100) |
| Filter, resonance, sends, LFO, portamento | the OP-Z's own (no flag `0x04`; portamento does nothing on a drum track) |
| Level, pan | applied by the engine: level × velocity × 0.5 (TE's drum-track gain) × the `level` tweak (70 %); the output is capped 2 dB over the clean body's peak, about −11 dBFS at level 200, velocity 100, −7 dBFS at most |
| CPU | 66 cycles per sample per voice clean (P2 0), 110 punchy to driven, 120 destroyed, 115 while P1/P2 move; worst block 185 (the first block of a destroyed lo-fi hit, with its transient). `opz cycles`: tight (target 150, sustained 167, one block 188) |
| State | 224 of the 280 bytes per voice |

Presets ([presets.json](presets.json)): `kicklab` (P2 85, as voiced; the drum track's default), `clean` (P2 0),
`driven` (P2 170), `destroyed` (P2 255), `deep` (two semitones down, P2 60, a long decay).

## The kit

| Key | Note | Kick | Family | | Key | Note | Kick | Family |
|---|---|---|---|---|---|---|---|---|
| 1 | F3 | 808 long | analog | | 13 | F4 | fm zap | fm |
| 2 | F♯3 | 808 short | analog | | 14 | F♯4 | fm wood | fm |
| 3 | G3 | trap 808 | analog | | 15 | G4 | electro | fm |
| 4 | G♯3 | 909 | analog | | 16 | G♯4 | fm metal | fm |
| 5 | A3 | 909 hard | analog | | 17 | A4 | hardstyle | hard |
| 6 | A♯3 | analog thud | analog | | 18 | A♯4 | gabber | hard |
| 7 | B3 | house | techno | | 19 | B4 | industrial | hard |
| 8 | C4 | techno | techno | | 20 | C5 | distorted 808 | hard |
| 9 | C♯4 | rumble | techno | | 21 | C♯5 | boom bap | lofi |
| 10 | D4 | minimal | techno | | 22 | D5 | lo-fi | lofi |
| 11 | D♯4 | psy | techno | | 23 | D♯5 | sub drop | lofi |
| 12 | E4 | dnb punch | techno | | 24 | E5 | tok | lofi |

## P2 drive

Each family has its own path; P2 = 85 plays the kit as voiced.

| Family | 0 clean | 85 punchy | 170 driven | 255 destroyed |
|---|---|---|---|---|
| analog | a softer transient, a smaller sweep | a light, warm saturation | drive with even harmonics, a darker tone, a longer sweep | the sine folder, a hard clip, fewer bits, the clean body under it |
| techno | a short, clean thump | drive and the full tick | a hard clip, more transient | clipped and folded, crushed, a long transient |
| fm | the FM body alone | more FM depth | FM grit and a little folding | heavy FM, folded, clipped, crushed |
| hard | the key's own drive (hardstyle, gabber are driven from 0) | a clip, a darker tone | hard clipping, folding | everything, the clean body under it |
| lofi | a low-passed thump | fewer bits | a lower rate, darker | 8-sample hold, 11 bits dropped, a 3 kHz tone |

## The sound as data: tables and tweaks

The kit and the paths live in [plug.json](plug.json) `"tables"` ([dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)):
constants on the OP-Z, live in the workbench (`npm run bench`, the **tables** section, where the kit follows the key
you play), saved back with **save as defaults**. Then run `opz sim`, listen, `golden`, `check`, `crashcheck` and
`cycles` again.

- **kit**, one row per key: `family` (which P2 path), `hz` (the body's pitch), the punch sweep (`sweep1`, `t1`), the
  boom sweep (`sweep2`, `t2`), `start` (the body's phase: 90° is a snap), FM (`fm_ratio`, `fm_index`, `fm_t`,
  `fm_fb`), the transient (`click`, `click_hz`, `noise`, `ncut`, `nhp`, `tlen`), `curve` (the exponential under the
  fall), `drive` (added to the path's) and `level`.
- **zones**, four rows per family at P2 = 0, 85, 170 and 255: `drive`, `asym`, `fold`, `clip`, `crush`, `fm` (added
  depth), `trans` (the transient's level, %), `tlen` (its length, octaves), `tone`, `clean`, `gain`, `sweep` (added to
  the punch sweep) and `stime` (both sweeps' times, octaves).

Tweaks ([plug.json](plug.json) `"tweaks"`): `level` (70 %), `vel_drive` (50 %: how much velocity moves the drive).

## kicklab and thump

Two layouts of one voice (kicklab's DSP is a copy of [thump](../thump/README.md)'s), to compare on the OP-Z:

| | kicklab (approach A) | thump |
|---|---|---|
| Keys | 24 kicks | the pitch, chromatic |
| Octave pages | 12 semitones | the model (5) |
| P1 | pitch, semitones | tune, ±12 semitones, continuous |
| P2 | clean → punchy → driven → destroyed | punch ↔ boom |
| Character | P2 | the release knob (CHARACTER), five points per model |
| Green page | the usual drum envelope (attack, decay, hold, curve) | attack, decay, hold, CHARACTER |
| Transient length | per key, and P2 | the portamento knob |
| Best at | one track, many different kicks per pattern | one kick played as a bass line, shaped live with three macros |

Both play the same groove in their tests (`groove`), through the OP-Z's chain.

## Drum tracks, and what that means here

- **Two voices per drum track.** A third overlapping hit takes the oldest voice (a 7 ms fade).
- **The knobs are the track's, not the key's.** P1, P2 and the envelope act on every key of the track at once;
  step locks vary them per step, which is why P2 follows each key's family.
- **Repeats are identical.** The phases, the filters and the noise restart at each note (one noise per key).
- **Not yet proven on hardware:** no custom drum engine has run on an OP-Z yet. Try it in a spare project first.

Tests ([tests/](tests/)): `keys` (every key as voiced, octave presses, notes past the pages), `zones` (one key per
family at P2 0, 85, 170, 255), `knobs` (P1 and P2 swept on ringing hits, a bend, every knob at 0 and 255),
`velocity` (1 to 127, punchy and destroyed), `poly` (sixteenths stealing voices), `groove` (thump's groove on the
kit, through the OP-Z's chain).

## How it works

`onNoteOn` maps the note to a key (its row of the kit) and an octave (±12 semitones), lays out the drum envelope
(`opz_ahd_layout`, with the key's exponential as the per-sample coefficient) and derives the block ahead of the first
render. `render` re-derives what moved (P1 and the tuning: the pitch; P2: the family's two waypoints around the knob,
then the sweeps, the transient and the chain) and runs thump's stages (body with optional FM, transient, drive and
folder, destruction, tone and clean, output), each a small loop run only when it does something.

Our own DSP: no teenage engineering code or data. P1's mapping is TE's drum sampler's as op-free read it
(`research/samples.md` §8). Shapers from [opz_shape.h](../../dev/sdk/include/opz_shape.h).
