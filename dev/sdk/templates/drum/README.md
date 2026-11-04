# my_engine

<!-- Made from op-zoo's drum template by `opz new`. This page is the engine's one-page manual: the app shows its first
paragraph in the catalog. Rewrite it as the engine becomes yours; keep the table's rows up to date. -->

A drum voice for the kick, snare, perc and sample tracks: a tuned sine that falls in pitch at the hit, blended with
noise.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 8 (P1 bipolar) |
| Slot | @SLOT@ (@SLOT_CLASS@) |
| Plug id | @PLUG_ID@ |
| Keys | 24 semitones from C2 on the first key; each octave press moves them two octaves |
| P1 **pitch** | −12 (0) to +12 (255) semitones |
| P2 **noise** | pure tone (0) to noise (255) |
| Attack, decay, sustain, release | the hit's attack (0–100 ms), decay (20 ms–2 s), hold (up to 0.5 s) and decay curve |
| Filter, resonance | the OP-Z's own track filter |
| Level, pan | applied by the engine: level × velocity × 0.5 (TE's drum-track gain), balanced by pan (level 200, velocity 127: about −14 dBFS per hit) |
| CPU | ~95 cycles per sample per voice (`opz cycles`; budget ~150) |

Preset ([presets.json](presets.json)): `tone drums`. Drum tracks use slot 0 only.

Tests ([tests/](tests/)): `keys` (every key, each hit ends by itself, level), `knobs` (P1 and P2 swept on ringing hits,
octave presses, bends, every knob at 0 and 255).

## How it works

- On drum tracks render's `pitch` is a fixed unity rate (1024, moved by the global tuning and bend), so `onNoteOn`
  takes the pitch from the note number and `render` scales it by `pitch / 1024`.
- The envelope is the host's drum envelope: `onNoteOn` turns the four knobs into positions (`opz_ahd_layout`),
  `render` reports how far the hit has played (`updateParametersAHD`) and steps the level (`opz_ahd_tick`). Past the
  decay's end the host frees the voice. Note-offs do nothing: drums are one-shots.
