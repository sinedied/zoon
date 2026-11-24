# grit

Distortion for the tape track: overdrive, fuzz, distortion, wavefolder, octave rectifier, tape saturation, bitcrusher
or downsampler on the tracks marked for tape, the type picked with the tape's keys and kept until the next key, so
notes on the tape's sequencer switch it on any step. P1 sets the amount, P2 each type's character, and an automatic
gain keeps the level.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags 0). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 17 (10 KB) |
| Plug id | 62909 (test), version 1 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Keys | **latch**: a key (live or a note on a tape step) picks a type and it stays until the next key; the note's length doesn't matter. The first key (F) is **off**. The key is stored as the tape's FX timing, so each pattern keeps its own and a restart keeps it; a fresh pattern holds 5 (A#), the overdrive |
| P1 **amount** | clippers (overdrive, fuzz, distortion, fold, rectifier, tape): the drive, 0 dB at 0 up to the key's drive at 255 (18–48 dB). Bitcrusher: the bits, 16 at 0 down to 2 at 255 (5.7 at 128). Downsampler: the sample rate, 44.1 kHz down to 690 Hz |
| P2 **character** | per type, up to the key's char %: **overdrive** bias (asymmetry: even harmonics); **fuzz** gate (opens above up to −18 dBFS: the tails sputter and cut, a dying battery); **distortion** tightness (a low cut before the clipper, 20 Hz to 700 Hz); **fold** symmetry; **rectifier** half wave to full wave (an octave up); **tape** wear (its tone down 3.4 octaves); **bitcrusher** sample rate (44.1 kHz to 1 kHz); **downsampler** smoothing (its tone down 5 octaves) |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half and half, 255 only the distorted signal. It is the tape **ducker**: grit takes the marked tracks' dry signal away by that much and plays the distorted signal in its place, so nothing doubles |
| Pan | the return's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the return (with the level up, the tape's sends replace the marked tracks' own) |
| Mute | muting the tape lets the marked tracks through, clean |
| Memory | none (`memRequest` 0), 92-byte state |
| CPU | `opz cycles` (target 150, 200 at the worst): **over budget**, about 210–290 cycles per sample (the fuzz and its gate the most), 32 when off |

The keys (`keys` table in plug.json, one row per key, retunable in the workbench; key = (note − 53) mod 24):

| Key | Type | Key | Type |
|---|---|---|---|
| F | **off** | F | bitcrusher |
| F# | warm drive (overdrive, 18 dB, dark) | F# | bitcrusher blend (50 %) |
| G | crunch (overdrive, 24 dB) | G | downsampler |
| G# | drive blend (overdrive, 50 %) | G# | downsampler blend (50 %) |
| A | distortion (36 dB) | A | hot crush (bitcrusher, +18 dB in) |
| A# | **overdrive** (30 dB, a fresh pattern's) | A# | lo-fi (downsampler, dark) |
| B | fuzz (42 dB) | B | rectifier (12 dB) |
| C | octave fuzz (rectifier, 36 dB) | C | heavy distortion (48 dB, dark) |
| C# | fuzz blend (50 %) | C# | distortion blend (50 %) |
| D | wavefolder (24 dB) | D | heavy fold (36 dB) |
| D# | soft fold (12 dB, 70 %) | D# | hot tape (30 dB) |
| E | tape (18 dB) | E | heavy fuzz (48 dB, dark) |

Each row: `type` (off, overdrive, fuzz, distortion, fold, rectify, tape, bitcrush, downsample), `drive` (dB at P1
255; a fixed gain before the crushers), `tone` (a one-pole low-pass after the shaper, 16000 = open), `char` (how much of
the character P2 reaches), `mix` (the distorted part of the type's own mix: 50 = parallel) and `gain` (the distorted
part against the input, 100 = the same RMS). Velocity is ignored.

Preset ([presets.json](presets.json)): `grit`, slot 0 index 0 (the only one the OP-Z applies on the tape): amount
128, character 64, level 255 (only the distorted signal), pan centre.

Tests ([tests/](tests/)): `basic` (no note: the overdrive), `keys` (all 24 keys latched in turn), `amount` (P1 across
its range on the overdrive, fuzz, bitcrusher and downsampler), `character` (P2 across its range on six types),
`gate` (a supasaw lead through the fuzz: the tails sustain at P2 0 and cut at 255), `drywet` (in the OS chain: level
255, 128, 0, then the off key), `mute`, `stopped` (live keys with the sequencer stopped: the type stays after the
note), `timing` (an FX timing outside the keys plays the default) and `extremes` (every byte 0 and 255, every key,
notes 0 and 127, 200 BPM, half gain).

In the workbench (`npm run bench`), the tape block has the tape's 24 keys named by the table, a 16-step grid (each
step plays the last key tapped: put a key on step 1 and another later to switch types within the pattern) and the
ducker.

## How it works

- **Replacing, not adding**, **the latch** and **switching** work as in [orbit](../../../../engines/orbit/README.md#how-it-works): the
  ducker is the level (0 when off or muted), the key is the tape's FX timing, and a new key fades the type into its
  dry signal over 11.6 ms, switches (clearing the type's filters and gate) and fades the new one in once the ducker
  has settled. The input goes through the drum/synth bus's soft clip first, as the dry signal does.
- **Per channel**: the pre-gain (Q8, up to 48 dB) and the shaper, one small loop per type, into a block buffer; then
  one shared loop: a 10 Hz DC blocker, the fuzz's gate, the tone, and `dry × x + wet × shaped` with the fade, the mix,
  the auto gain, the ducker and TE's balance × `gain` folded into the two coefficients, stepped per sample, and a soft
  limit (unity to −6 dBFS, full scale at 1.5).
- **Shapers** (Q15): overdrive `soft(v + bias) − soft(bias)` with the cubic soft clip; fuzz a hard clip with
  asymmetric rails (+1, −0.6) and a gate on the input's envelope (0.2 ms attack, 12 ms release); distortion a hard
  clip after a one-pole low cut; fold `sin(π/2 · v + bias)` from the OS's sine table, so past full scale the wave
  folds back; rectifier half/full wave on the input, its DC removed, then driven into the soft clip (fuzz an octave
  up); tape the soft clip with a small fixed bias; bitcrusher a sample-and-hold (P2's rate) then a rounding quantizer
  with a continuous step (`2^e`, `e` = 16 − bits); downsampler the sample-and-hold alone, then its smoothing.
- **Auto gain**: per block the input's and the shaper's energy (after the DC blocker, before the gate and the tone)
  are smoothed over ~90 ms (over ~6 ms for 16 blocks after a key change) and the wet coefficient takes
  `sqrt(input / shaper)` (1/64 to 4), held below about −50 dBFS. The amount then changes the sound but not the level
  (within ±0.5 dB on a saw at every amount); the gate and the tone still shape it, as they should.
