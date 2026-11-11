# thump

A tuned kick synth for the drum tracks: the keys play it chromatically, each octave page is a different model (808,
909, punch, FM, hard), P1 tunes it, P2 moves it from a tight punch to a long boom, and the release knob becomes
CHARACTER, a macro from clean to warm, transient noise, FM grit and destroyed. The transient's length sits on the
portamento knob and velocity drives the transient and the drive.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 8 (P1 bipolar) |
| Slot | 23 (10 KB; 8.5 KB used) |
| Plug id | 62904 (test) |
| Keys | chromatic: key 1 (F) plays F1 (43.7 Hz, the `key_base` tweak) … key 24 (E) E3 |
| Octave pages | the model: −2 **808** (a pure sine, a long drop) · −1 **909** (a high-passed noise click, a snappy sweep) · 0 **punch** (techno: a deep fast sweep, a hard tick; the default) · +1 **fm** (a two-operator body, a zap) · +2 **hard** (hardstyle, gabber: driven from the start). Pages beyond ±2 play the edge models |
| P1 **tune** | −12 (0) … +12 (255) semitones, continuous, 0 in a centre detent (124–132), read every block: an LFO or a step lock bends a ringing kick |
| P2 **punch/boom** | punch (0): a deeper, faster sweep, a tighter body, more transient, a touch of FM · 128: the model as voiced · boom (255): a longer, slower drop, a longer decay, less transient |
| Attack | 0–50 ms (squared: fine near 0) |
| Decay | 20 ms – 2 s (squared), shortened by punch, lengthened by boom; each model has its own curve (exponential to held) |
| Sustain | the hold: 0–500 ms at full level before the decay (squared) |
| Release → **CHARACTER** | 0 clean · 64 **warm** (drive, even harmonics) · 128 **transient noise** (a louder, longer click and noise burst) · 192 **FM grit** · 255 **destroyed** (sine folder, hard clip, bit crusher, a darker tone, the clean body under it). One continuous path per model, linear between those five points |
| Portamento → **transient length** | hold track + red dial: from a tick (0) to a ~60 ms burst (255). Glide does nothing on a drum track, so op-zoo uses the word ([extra parameters](../../.agents/skills/opz-engine/references/extra-params.md), Drum) |
| Velocity | level as TE's engines, plus the transient's level and the drive (neutral at 100, the sequencer's default); the velocity step component moves them per step |
| Filter, resonance, sends, LFO | the OP-Z's own (no flag `0x04`) |
| Level, pan | applied by the engine: level × velocity × 0.5 (TE's drum-track gain) × the `level` tweak (70 %); the output is capped 2 dB over the clean body's peak, about −11 dBFS at level 200, velocity 100, −7 dBFS at most |
| CPU | 112–116 cycles per sample per voice, 128 while P1/P2 move; worst block 170, 183 while they move (the first block of a fully destroyed hit, with the transient and FM). `opz cycles`: tight (target 150, sustained 167, one block 188) |
| State | 240 of the 280 bytes per voice |

Presets ([presets.json](presets.json)); each sets its octave page, so it picks its model: `thump` (punch, a little
warm; the drum track's default), `808`, `909`, `techno`, `fm zap`, `hardstyle`, `gabber`, `boom`, `noise kick`,
`destroy`.

## The knobs on the OP-Z

The OP-Z still labels the green page attack, decay, sustain and release and the hidden red dial portamento. On thump
they mean:

| Page, dial | OP-Z label | thump |
|---|---|---|
| P1 / P2 | pitch / reverse | tune / punch–boom |
| green page | attack, decay, sustain, release | attack, decay, **hold**, **CHARACTER** |
| track + red dial | portamento | **transient length** |

Every knob of the green page is step-lockable, so CHARACTER changes per step (as in the `groove` test). The LFO
can't target CHARACTER (only attack on that page); it can target P1 and P2.

## The sound as data: tables and tweaks

The voicing lives in [plug.json](plug.json) `"tables"` ([dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)):
constants on the OP-Z, live in the workbench (`npm run bench`, the **tables** section), saved back with **save as
defaults**. Then run `opz sim`, listen, `golden`, `check`, `crashcheck` and `cycles` again.

- **models**, one row per octave page: the punch sweep (`sweep1` semitones, `t1` time constant), the boom sweep
  (`sweep2`, `t2`), the body's starting phase (`start`: 90° is a snap), FM (`fm_ratio`, `fm_index`, `fm_t`, `fm_fb`),
  the transient (`click` level and `click_hz`, `noise` level, `ncut` and `nhp` its one-pole filter, `tlen` its time
  constant at portamento 0), the decay's `curve` and the model's `level`.
- **p2**, two rows per model, P2's punch (0) and boom (255) ends added to the model: sweeps and their times (octaves),
  the decay's time, the transient's level (%) and the FM depth. P2 = 128 adds nothing.
- **character**, five rows per model, CHARACTER's waypoints at 0, 64, 128, 192 and 255: `drive` (into the soft clip,
  up to ×32), `asym` (an offset: even harmonics), `fold` (the sine folder's share and gain), `clip` (the hard clip,
  up to ×17 into it), `crush` (bits dropped, and past 128 a lower rate), `fm` (added depth), `click` and `noise`
  (added to the model's), `tlen` (the transient's length, octaves), `tone` (a one-pole low-pass, open from 16 kHz),
  `clean` (the clean body mixed back in parallel) and `gain` (make-up).

Tweaks ([plug.json](plug.json) `"tweaks"`): `level` (70 %), `key_base` (29: the MIDI note key 1 plays),
`tlen_range` (60: how far the portamento lengthens the transient), `vel_drive` (50 %: how much velocity moves the
drive).

## Drum tracks, and what that means here

- **Two voices per drum track.** A third overlapping hit takes the oldest voice (a 7 ms fade); the mono note style
  (hold track + blue dial) makes every hit fade the last one.
- **The knobs are the track's.** Step locks vary them per step; the note picks pitch and model, so a pattern can play
  an 808 line and a hard kick on one track by recording notes in different octave pages.
- **Repeats are identical.** The phases, the filters and the noise restart at each note (one noise per key).
- **Not yet proven on hardware:** no custom drum engine has run on an OP-Z yet, nor has the portamento word's
  delivery on a drum track (both are read from the OS's code). Try it in a spare project first;
  [param_probe](../../dev/test-engines/param_probe/README.md) checks the portamento word on its key 1.

Tests ([tests/](tests/)): `keys` (every key on the punch model, the edges of every octave page and beyond, each hit
ends by itself), `character` (every model at CHARACTER 0, 64, 128, 192, 255), `p2` (every model at P2 0, 64, 128,
192, 255), `knobs` (P1, P2 and CHARACTER swept on ringing hits, the transient's length, a bend, every knob at 0 and
255 on the lowest and highest notes), `velocity` (1 to 127, clean and driven), `poly` (sixteenths stealing voices,
then mono), `groove` (a pattern through the OP-Z's chain moving across models and CHARACTER).

## How it works

- `onNoteOn` maps the note to a key (the pitch) and an octave page (the model), reads the model's row, lays out the
  drum envelope from the green page (attack, hold, decay moved by P2, the model's curve as a per-sample coefficient
  under the host's straight fall) and derives the whole block (below) ahead of the first render.
- `render`, once per block: re-derives only what moved (P1 and the tuning: the pitch; P2: the sweeps and the
  transient's share; CHARACTER: the chain; the portamento word: the transient's length), calls
  `updateParametersAHD`, then runs only the stages that do something, each its own small loop over the block
  through two scratch buffers (16 × 16 multiplies, selects rather than branches):
  1. the body: a sine from the host's table, its pitch swept down from up to 72 + 48 semitones by two exponentials
     (per block, a linear ramp inside it); with FM, phase-modulated by a second sine with a decaying depth and
     feedback, until the depth is inaudible;
  2. the transient while it is above −60 dB: a high tick and a xorshift noise burst through a one-pole low- or
     high-pass;
  3. CHARACTER: gain into the soft clip `1.5x − 0.5x³` with an offset, blended with a sine folder (`sin(π/2 · kx)`
     on a wrapping phase) and mixed against the dry signal; a hard clip and a bit mask (in the folder's pass at the
     destroyed end), a sample-and-hold; the tone one-pole and the clean body in parallel;
  4. the make-up gain under a ceiling, the drum envelope × level, pan and velocity, ramped over the block and added
     into the track's buffer.
- The scratch buffers are shared by every voice (the OS renders voices one after the other, and each call writes
  what it reads); everything that lasts lives in the voice state.

Our own DSP: no teenage engineering code or data. Shapers from [opz_shape.h](../../dev/sdk/include/opz_shape.h).
