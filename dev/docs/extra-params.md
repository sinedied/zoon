# Extra parameters without firmware changes

An engine gets two knobs (P1, P2), but the OS hands it more than that: 18 parameter words every block, the note, the
velocity, the track, the sequencer's clock and a few callbacks. This page lists the routes that can carry an extra
parameter on stock firmware 1.2.45, what each costs and how sure we are. Labels: [README](README.md#evidence-labels).
`dev/test-engines/param_probe` sonifies every route that isn't settled; the hardware steps are in
[open-questions.md](open-questions.md#8-extra-parameter-routes-param_probe).

## Routes

| # | Route | How the user reaches it | What the engine reads | Evidence | Cost, risk | Probe key |
|---|---|---|---|---|---|---|
| 1 | **Drum green page** | attack, decay, sustain, release knobs on a drum track; step locks; the LFO's attack target | `params[2..5]`, any meaning: the drum envelope only takes the landmarks the engine computes (`updateParametersAHD`), so `opz_ahd_layout` (attack, decay, hold, curve) is op-zoo's choice, not a host rule | [code] | none; the voice must still reach stage 0. Document the knobs (the OP-Z labels them A/D/S/R). Only the knob on attack can be LFO'd | — |
| 2 | **Portamento on a drum track** | hold track + red dial (0–100 on screen); track-wide, not smoothed | `params[12]`: glide does nothing on drums (the pitch target is a fixed 1024 × tuning), so the word is free | [code], [manual] | a hidden, set-and-forget knob; contract warning (`allow host`). Unknown: whether the portamento step component changes it per step | 1 |
| 3 | **Note style on a drum track** | hold track + blue dial: retrig, mono, gate, loop | `params[17]`: the OS acts only on mono (64–127, voice allocation); gate and loop are left to the engine (TE's sampler reads them as its play mode) | [code], [manual] | a 3-way switch (retrig, gate, loop), mono also changes voicing; `allow host`. Unknown: the exact bytes per setting | 2 |
| 4 | **Note-off on drums** | note length (track + green dial, a step's length): with route 3's gate | `onNoteOff`, or the envelope's gate byte (`OPZ_ADSR_GATE`, `+0x14`); the drum envelope ignores note-off | [code] for the gate byte; the simulator calls `onNoteOff` | gated kicks (808-style length). Unknown on the OP-Z: which of the two arrives on a drum voice | 5 |
| 5 | **Velocity as timbre** | MIDI, and the velocity step component (−4…+3, mute, random) | `onNoteOn`'s velocity: map it to transient, drive, brightness, not only level | [manual]; levels 4…127 [inferred from the arpeggiator's table] | none; neutral at 100 (the sequencer's default) | 3 |
| 6 | **Octave pages** | the octave keys on a drum track: notes move 24 a press | `octave = floor((note − 53) / 24)`: one more selector (models, banks) | [code] | octaves −2…+2 keep all 24 keys in MIDI 5–124: **5 pages**. ±3/±4 give notes outside 0–127 (Q-35): fold them | 4 |
| 7 | **Track** | the track the plug sits on | `init`'s `track` (kick 0 … sample 3) | [code] | a different character per drum track; surprising if undocumented | 8 |
| 8 | **Filter page** (plug flag `0x04`) | filter and resonance knobs, step locks, the LFO's filter and resonance targets | `params[8]`, `params[9]`; the OS skips its track filter | [code], Q-08 | two LFO-able knobs, but the engine must filter itself (or the filter page is dead); a flag change needs a reinstall | 6, 7 |
| 9 | **LFO as a hidden modulator** | LFO page: target P1, P2, filter, resonance, attack, pitch; shape saw (single) restarts at every hit | the modulated words; on drum tracks the pitch target moves `render`'s `pitch` (±191 cents, +381 with saw (single)) | [code] | a per-hit envelope on a knob for free; uses the track's one LFO | 9, 12 |
| 10 | **Sequencer clock** | tempo, play | `sequencerGetValue`: tempo (key 4), playing (5), global step (6), tick (7) | [code] | tempo-synced decays, per-step variation; nothing to turn | 10 |
| 11 | **Pan** | the pan knob | `params[10]`: the engine applies pan itself, so it could mean something else | [code] | breaks every user's expectation of pan: **don't** | — |
| 12 | **Sample-pack channel** | a plug with `samples` (one engine can back several plugs, one per pack) | `init`'s `arg2` = the pack id; `getSample(packId, note)` in `onNoteOn`: per key the audio, length, volume, play mode, reverse, pitch | [code], Q-25/Q-27 | banks of one engine as separate sounds; real sampled transients. The pack must exist (golden rule "Never" 4) and be loaded (14 packs at once, else the note drops) | 11 (`arg2` only) |
| 13 | **`getPresetData`** | a file `engines/fmedit.preset` (≤ 4 KB) | callback `+0x28` reads it | [code]; arguments and calling context unknown | an app-written config file for hidden parameters. Needs RE on your own dump first (file I/O from the audio interrupt could hang); TE's path. **Never call it** until then | — |
| 14 | **Patched constants** | the app, before install | tweaks and tables baked into the `.engine` | [idea] | per-user voicings without a toolchain: a marked constant block the app rewrites, then the LDR checksums. One variant per slot; version bump and restart per change | — |

Not available: the sends (`params[6]`, `[7]`) and the LFO bytes (`[13..16]`) are the OS's on drum tracks; level
(`[11]`) is needed for level.

## Rules for an engine that uses them

- Name what each knob does in the engine's README (the OP-Z still shows A/D/S/R, portamento, note style) and in
  `plug.json` `parameter_names` for P1/P2.
- Read words every block like P1/P2 (smoothed words 0–11 glide; 12–17 jump), clamp, accept any value.
- Declare the contract exceptions in the scenarios (`allow host` for reading `params[12]` or `[17]`), never more.
- Unproven routes (3, 4, 6 beyond ±2, 8, 12) stay out of released engines until the probe's hardware steps pass.

op-zoo engines using them: [thump](../../engines/thump/README.md) (routes 1, 2, 5, 6), [kicklab](../../engines/kicklab/README.md) (route 5).
