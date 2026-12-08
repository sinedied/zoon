# Extra parameters

Open this when an engine needs more control than P1 and P2. The OS hands an engine more than two knobs: some words the host ignores on that kind of track, the note, the velocity, the track, the sequencer's clock and a few callbacks. Routes below work on stock firmware 1.2.45. Evidence labels: [dev/docs/README.md](../../../../dev/docs/README.md#evidence-labels). The hardware steps for unproven routes: [open-questions.md § 8](../../../../dev/docs/open-questions.md#8-extra-parameter-routes-param_probe) (`dev/engines/test/param_probe`).

## Every kind

| Route | How the user reaches it | What the engine reads | Evidence | Cost, risk |
|---|---|---|---|---|
| **Note** | keys send MIDI 53–76 (`key = (note − 53) mod 24`), MIDI, sequencer steps | `onNoteOn`'s `note`: key zones, a sound per key, a mode per key | [code] | none, FX notes are control input, not pitch |
| **Velocity** | MIDI, the velocity step component (−4…+3, mute, random) | `onNoteOn`'s `velocity`: map it to timbre (transient, drive, brightness), not only level | [manual], levels 4…127, default 100 [inferred] | none if neutral at 100, FX may get 0 (`params == NULL`) |
| **Track** | the track the plug sits on | `init`'s `track` (0–3 drums, 4–7 synths, 8 FX1, 9 FX2, 10 tape) | [code] | a different character per track, document it |
| **Sequencer clock** | tempo, play | `cb->sequencerGetValue`: tempo (key 4, whole BPM), playing (5), step (6), tick (7) | [code], instruments: from `render` only, never `onNoteOn` ([engines.md § Rules](../../../../dev/docs/engines.md#rules) rule 6) | tempo-synced times, per-step variation, nothing to turn |

## Synth

| Route | How the user reaches it | What the engine reads | Evidence | Cost, risk |
|---|---|---|---|---|
| **Filter page** (plug flag `0x04`) | filter, resonance knobs, step locks, LFO targets 64–127 | `params[8]`, `[9]`, the OS skips its track filter | [code], Q-08 | the engine must filter itself or the page is dead, a flag change needs a reinstall |
| **Envelope as a source** | the green page as usual | `env->level` (Q31, stepped by the engine) or the gate byte (`+0x14`) to drive filter, drive, brightness | [code] | free, the envelope must still drive the level and reach stage 0 |
| **Note-triggered LFO** | LFO shapes bell, saw (single) etc. (byte ≥ 128) on P1/P2 | the modulated P1/P2: a per-note envelope on a knob | [code] | uses the track's one LFO, no restart on legato or on the arp track (no LFO there) |
| **Sample pack** | a plug with `samples` (one engine may back several plugs) | `init`'s `arg2` = pack id, `cb->getSample(packId, note)` in `onNoteOn` | [code], Q-25/Q-27 | the pack must exist and be loaded (else the note drops) |

Taken by the OS on synths: the envelope words (pass them raw), portamento (12), the LFO or arpeggiator (13–16, on the arp track 14–17 are the lead's words), note style (17).

## Drum

| Route | How the user reaches it | What the engine reads | Evidence | Cost, risk |
|---|---|---|---|---|
| **Green page** | attack, decay, sustain, release knobs, step locks, LFO attack target | `params[2..5]`, any meaning: the AHD envelope only takes the landmarks the engine computes (`opz_ahd_layout` is one choice) | [code] | none, the voice must still reach stage 0. The OP-Z still labels them A/D/S/R, only the attack knob can be LFO'd |
| **Portamento** | hold track + red dial (the track's LED changes colour) | **nothing**: `params[12]` stays 0 on a drum track, whatever the dial | [proven] (param_probe v8, 2026-12-05: key 1 held at byte 0) | dead on drums: a per-hit control fits an octave page (otoh's humanize, page +2) |
| **Note style** | hold track + blue dial: retrig, mono, gate, loop | `params[17]`: the OS acts only on mono (64–127, voicing), gate and loop are the engine's. The dial turns through the bytes and its LED shows quarters (`(4 × byte) >> 8`) | [code `0x801252c8`], [manual]. Gate and loop work on a unit (`otoh`, `nioh`) [proven 2026-12-07], the bytes per mode not recorded | a 3-way switch (mono also changes voicing), `allow host` |
| **Note-off** | note length (a step's length) with note style gate | `onNoteOff`, or the gate byte (`+0x14`). The AHD envelope ignores note-off | [code] gate byte. Gated hits work on a unit (`otoh`, `nioh` read both) [proven 2026-12-07] | gated hits. Unknown on the OP-Z: which of the two arrives |
| **Octave pages** | octave keys: notes move 24 per press | `octave = floor((note − 53) / 24)`: a bank or model selector | [code]. Pages −1…+2 work on a unit (`otoh`, `nioh`) [proven 2026-12-07] | ±2 keeps notes in MIDI 5–124: **5 pages**. ±3/±4 give notes outside 0–127 (Q-35): fold them |
| **Filter page** (flag `0x04`) | as synths | `params[8]`, `[9]` | [code], Q-08 | as synths |
| **LFO on pitch** | LFO pitch target, saw (single) restarts per hit | `render`'s `pitch` around 1024: ±191 cents, up to +381 with saw (single) | [code] | a per-hit pitch sweep for free, read `pitch` relative to 1024 × tuning |
| **Note-triggered LFO**, **sample pack** | as synths | as synths | as synths | as synths |

Taken on drums: sends (6, 7), LFO bytes (13–16), level (11), pan (10).

## Effect (FX1, FX2)

FX1/FX2 have two pages (P1, P2, filter, resonance, then the LFO). The OS filter always runs after `renderFX` (flag `0x04` acts only at instrument note-on), so filter and resonance can't be repurposed: an effect can only add to what the knob does, reading the filter word in its own filters on top of the OS's (rebound v7 maps the filter's column onto its loop's filters, so each repeat darkens or thins).

| Route | How the user reaches it | What the engine reads | Evidence | Cost, risk |
|---|---|---|---|---|
| **Notes as control** | keys on the FX track, its sequencer steps (saved with the pattern) | `onNoteOn` (key, maybe velocity), `onNoteOff` (hold): modes, triggers, freezes | [code] | `params` may be NULL, chords = several calls |
| **FX timing** | the engine stores a key's note in `onNoteOn`, as TE's delay does | `cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, track), note − 53)` and `OPZ_SEQ_HAS_FX_TIMING` = 1, the flag on **every** note before checking it (255 and velocity 0 included, as TE's delay and fdnreverb: the sequencer's resets clear it, and its key's LED with it), read it back each block: 0…23, saved per pattern (default 5) | [code] | a 24-step setting that follows pattern changes, TE's delay table maps it to a note value |
| **Pitch bend** | MIDI pitch bend on the FX track's channel, no UI | `renderFX`'s `pitchBend` (±1.0 at full, can be `INT32_MIN`) | [code] | MIDI-only: a performance control, never a needed one |
| **Preset-only bytes** | the plug's preset (slot 0 index 0) | `params[2..5]` | [code] | no page edits them, a pattern may keep an older plug's bytes: accept any value, prefer a constant or a tweak |
| **LFO on attack** | the FX track's LFO, target attack (128–159) | `params[2]`: the pattern's byte moved by the LFO, every block | [code], unheard (`engines/rebound` v5–v10) | the LFO moves a word from its value in proportion, and no page edits attack on FX tracks: in a pattern that holds 0 (most) the depth down does nothing. Prefer pan |
| **LFO on pan** (FX1/FX2) | the FX track's LFO, target pan (192–223) | `params[10]`: the OS pins it to `0x3FFFFFFF`, the LFO swings it both ways (a bipolar target) | [code], unheard (`engines/rebound` v11) | a two-way modulation source in every pattern, at the cost of the return's LFO balance (rebound moves its time with it) |
| **P2 bipolar** (plug flag `0x10`) | the centre LED cue on P2 (P1: flag `0x08`) | split P2 yourself (`opz_param_bipolar`) | [code] | two controls on one knob (rebound: stereo width left, modulation right). The flags act on FX1/FX2 and synths only: drums always cue P1, the tape always P2, neither ever the other |

The LFO's **pitch** target reaches no effect: its pitch word only goes to instrument voices, and `renderFX` gets only MIDI bend ([host.md § FX tracks](../../../../dev/docs/host.md#fx-tracks)) [inferred from code].

Taken on FX1/FX2: pan and level (pinned, LFO-only: keep them balance and level, or take pan as a modulation source), dry level (12), LFO (13–16).

No key lights: the callbacks have no UI or LED call. The only lit key on an FX track is the OS showing its FX timing (one value, 0–23, while key 3's flag is set: `0x8011db0a`), so a second key control (a toggle, a mode) would be unlit and, unless written into the FX timing, not saved. Momentary holds (note-on/off) work from sequencer steps [code].

## Tape

Same `renderFX` path as FX, with the tape's smoothed words (no LFO). Pages: P1, P2 (always cued), filter, resonance, then FX1, FX2, pan, level. Keep pan and level as balance and level. The OS filter runs after the engine.

| Route | How the user reaches it | What the engine reads | Evidence | Cost, risk |
|---|---|---|---|---|
| **Notes as control** | keys and the tape's own sequencer steps (saved with the pattern) | `onNoteOn`/`onNoteOff`, ignore notes above 127 (255 = plug selected) | [code] | the natural route for modes and triggers, no state needed across restarts |
| **FX timing** | as FX, index 10 | `OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, 10)`, saved per pattern | [code] | TE's tape uses it as loop length |
| **Pitch bend** | as FX | as FX | [code] | as FX |
| **Play mode** (note style) | hold track + blue dial: retrig, mono, gate (no loop on the tape) | `params[17]`, in thirds as the OS lights the dial's LED: `((params[17] >> 23) * 3) >> 8` = 0 retrig (0–85), 1 mono (86–170), 2 gate (171–255), not the drums' `>> 29` quarters, neither the OS nor TE's tape reads it on the tape | three modes [proven, 2026-12-05], the LED's thirds [code `0x801252c8`], that the dial writes byte 17: [inferred] | a 3-way switch saved with the pattern, set by the preset, `allow host` (`engines/gater`, `engines/buffer`) |
| **Dry level** | hold track + red dial | `params[12]`: TE's tape reads it as its dry level | [manual], [code] | the OS's elsewhere: keep its meaning |
| **Preset-only bytes** | the plug's preset | `params[2..5]`, `[13..16]` | [code] | as FX |

Tape effects run on hardware (H-R2, proven with `gater`). A route above not marked [proven] is still unheard: say so.

## Never

- Pan or level for anything but pan and level: breaks every user's expectation.
- Sends (6, 7) or, on FX/tape, the dry level: the OS's.
- `cb->getPresetData`: arguments and calling context unknown, file I/O from the audio interrupt may hang.

## Rules

- Name what each repurposed knob does in the engine's `.c` header and `plug.json` `doc` (the OP-Z still shows its own labels: A/D/S/R, portamento, note style). P1/P2 names stay in `parameter_names`.
- Read the words every block like P1/P2 (0–11 smoothed, 12–17 jump), clamp, accept any value.
- Declare the contract exceptions in the scenarios (`allow host` for `params[12]` or `[17]`), never more.
- Unproven routes (which drum note-off arrives, drum octave pages beyond −1…+2, the filter page, sample pack, FX/tape preset-only bytes) stay out of released engines until their hardware step passes: tell the user. Drum play modes (gate, loop) and octave pages −1…+2 passed [proven 2026-12-07].
