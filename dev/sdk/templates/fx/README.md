# my_engine

<!-- Made from op-zoo's effect template by `opz new`. This page is the engine's one-page manual: the app shows its first
paragraph in the catalog. Rewrite it as the engine becomes yours; keep the table's rows up to date. -->

An echo for FX1 and FX2, synced to the tempo, whose repeats darken as they fade.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 1 (insert-type) |
| Slot | @SLOT@ (@SLOT_CLASS@) |
| Plug id | @PLUG_ID@ |
| P1 **time** | 1/16, 1/8 triplet, 1/8, dotted 1/8, 1/4, dotted 1/4 at the project tempo (halved until it fits 0.74 s) |
| P2 **feedback** | one echo (0) to 90 % (255) |
| Pan | the echoes' left/right balance, as TE's effects: left = min(2(1 − p), 1), right = min(2p, 1). On FX1/FX2 the OS pins it to centre: only the track's LFO moves it (on tape it is the track's byte). The output is wet only: the OS adds the dry signal by the FX track's dry level (byte 12, 255 in the preset) |
| Level | output level, times the FX track's mixer level and mute. On FX1/FX2 the OS pins it to full: only the LFO moves it |
| Filter, resonance | the OP-Z's own track filter |
| Notes on the FX track | ignored |
| Memory | asks for 128 KB (`memRequest`): the delay line |
| CPU | ~125 cycles per sample (`opz cycles`; target 150, 200 at the worst) |

Preset ([presets.json](presets.json)): `eighths`. FX tracks apply only slot 0, index 0, when the plug is chosen.

Tests ([tests/](tests/)): `basic` (echoes of clicks, time and feedback swept, panned by the track's LFO), `extremes` (every knob at
0 and 255 on a full-scale sweep, notes on the FX track).

## How it works

- `initModule` asks for the delay line; `init` (interrupts masked: keep it short) only clears the 200-byte state and
  keeps the buffer pointer. The buffer holds the previous plug's bytes, so the echo stays silent until the line holds
  enough of this plug's audio, instead of clearing it.
- `renderFX` reads the tempo (`sequencerGetValue`), recomputes the delay only when the tempo or P1 changes, and
  writes all 128 values of `out`. On master (`out` NULL, a 16 KB pool) it passes the input through.
