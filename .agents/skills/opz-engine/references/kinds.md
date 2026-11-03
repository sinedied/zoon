# Rules per engine kind

Open the section for the engine you're writing. Details and evidence: `dev/docs/engines.md`.

## All kinds

- Entry points: `initModule` (return non-zero; set `*memRequest`), `init`, `onNoteOn`, `onNoteOff`, and `render`
  (instruments) or `renderFX` (effects). The loader refuses an engine missing any of them.
- `params[0..17]` are Q31 words that may hold any value 0…`0x7FFFFFFF` and jump the whole range in one block: derive
  indices with shifts/clamps, never trust a range. The engine owns only P1 and P2 (`params[0]`, `params[1]`); the
  rest belong to the host (envelope, filter, LFO, sends, pan, level).
- Clear your state in `init`. Keep `init` short (interrupts are masked). `onNoteOff` is short and idempotent (it can
  be called repeatedly from the overload killer).
- `render`/`renderFX` may run while `onNoteOn` is half done: compute into locals, store indices last, clamp table
  indices in the render loop.
- Reach host tables (sine, filter coefficients, release) only through the callback table `cb` saved in
  `initModule`, never by address.

## Synth (bass, lead, arp, chord · trackmask `0xF0`)

- **Add** into `out` (64 interleaved stereo frames, 128 values) with saturation; never overwrite: all voices share
  the buffer.
- Read `pitch` (Q32 phase increment per sample) and `pitchSlope` **every block**: legato notes glide without a new
  `onNoteOn`. Keep phase maths in `uint32_t` (pitch can exceed `0x7FFFFFFF`).
- Use the host envelope: return at once when `env->stage == 0`; call `cb->updateParametersADSR` once per block;
  multiply by `env->level` per sample. A voice is freed only when the envelope reaches stage 0, so own envelopes must
  still get there (and fade within ms in stage 5).
- Peak per voice at full velocity: −12 dBFS (`OPZ_VOICE_PEAK`).
- Presets: one per synth track slot (0 bass, 1 lead, 2 arp, 3 chord), index 0 is applied when the track switches to
  the plug. Byte 17 = note style (0–85 poly, 86–170 mono, 171–255 legato).

## Drum (kick, snare, perc, sample · trackmask `0x0F`)

- Same output rule as synths: **add** into `out`.
- `pitch` is a fixed rate on drum tracks (1024 at standard tuning): the hit comes from the note in `onNoteOn`:
  `key = (note − 53) mod 24` selects one of 24 hits, `octave = floor((note − 53) / 24)`.
- Use the AHD envelope (`cb->updateParametersAHD`, positions in frames); note-off is ignored, the voice ends when the
  envelope does.
- Presets: slot 0 only.

## Effect (fx 1, fx 2 · trackmask `0x300`; tape `0x400` with `"tape": true`)

- **Write all 128 values of `out`** every block (whatever isn't written is silence). Read `in`, don't modify it.
- TE's conventions, which users expect: `params[10]` (pan) is dry/wet (`wet = min(2p, 1)`, `dry = min(2(1−p), 1)`),
  `params[11]` × `gain` is the output level. The OS applies the track filter after you, no pan/level.
- Big buffers: request bytes via `*memRequest` in `initModule` (FX1 and tape up to 2 MB, FX2 256 KB); the pool
  arrives as `mem` in `init`. Don't clear it in `init` (interrupts masked): clear progressively or track how much has
  been written, as the template does.
- Flags in `plug.flags`: `0x01` insert-type (dry level 0 after an old-project upgrade), `0x20` ducks the sending
  tracks' dry by send². Presets: only slot 0 index 0 is used; byte 12 = the effect's dry level (255 send/return, 0
  insert-like).
- Notes on an FX track are control input (`onNoteOn` may get `params == NULL`).
- **Tape track:** the same `renderFX` path with a separate `out` and plain params (no LFO). Input = the tracks
  marked for tape at full level. `cb->sequencerSetValue(1, v)` is the tape ducker (scales the marked tracks' dry by
  1 − v) for "replace" rather than "add" effects. Unproven on hardware: say so to the user.
- **Never master:** `out` is NULL on master; it needs a dedicated in-place mode that op-zoo doesn't support yet.
