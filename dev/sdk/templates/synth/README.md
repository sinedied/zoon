# my_engine

<!-- Made from op-zoo's synth template by `opz new`. This page is the engine's one-page manual: the app shows its first
paragraph in the catalog. Rewrite it as the engine becomes yours; keep the table's rows up to date. -->

A synth for the bass, lead, arp and chord tracks: two saws, the second detuned, through a low-pass that follows the
note.

| | |
|---|---|
| Kind | synth: bass, lead, arp, chord (`trackmask` 240 = 0xF0) |
| Slot | @SLOT@ (@SLOT_CLASS@) |
| Plug id | @PLUG_ID@ |
| P1 **tone** | low-pass cutoff from the note's pitch (0) to 6 octaves above it (255) |
| P2 **detune** | the second saw in unison (0) to 30 cents sharp (255) |
| Envelope | the OP-Z's ADSR (attack, decay, sustain, release knobs) |
| Filter, resonance | the OP-Z's own track filter |
| Level, pan | applied by the engine as TE's synths do: level × velocity × track × key, balanced by pan (lead, level 200, velocity 127, C4: about −13 dBFS per voice) |
| CPU | ~112 cycles per sample per voice (`opz cycles`; budget ~150), up to ~181 in the worst block at the top of the keyboard. From 11 kHz the saws play their fundamentals: their PolyBLEP would run on most samples there |

Presets ([presets.json](presets.json)), one per synth track: `round bass`, `bright lead`, `pluck` (arp), `wide pad`
(chord).

Tests ([tests/](tests/)): `basic` (notes across the range, release, voices freed, level), `knobs` (P1 and P2 swept
under a chord with pitch bends, then every knob at 0 and 255), `legato` (legato and mono note styles).

## How it works

- `initModule` keeps the host's callback table; `init` clears a voice's state (at most 280 bytes).
- `init` also keeps TE's gain for the track (`opz_track_gain`).
- `onNoteOn` stores velocity × track gain and resets the phases. It never stores a frequency: with the legato note
  style new notes only change `pitch`.
- `render` runs once per voice per 64-frame block: the host moves the envelope (`updateParametersADSR`), P1, P2,
  level and pan are read (`opz_voice_gains`: the OS applies neither level nor pan) and the coefficients computed
  once, then 64 stereo frames are added into the track buffer, stepping the envelope (`opz_env_tick`), the gains and
  the pitch glide (`pitchSlope`). The host frees the voice when the envelope reaches stage 0.
