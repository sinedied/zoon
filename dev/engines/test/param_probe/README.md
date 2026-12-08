# param_probe

A test drum engine for the extra-parameter routes of [the opz-engine skill](../../../../.agents/skills/opz-engine/references/extra-params.md): each hit plays a short click, then a tone whose pitch reads the value of one source, so you can hear (or measure with a tuner) what an engine receives on a drum track. Not a musical engine: a test engine in `dev/engines/test`, using the shared probe identity (name `host_probe`, plug id 62901, slot 58, [README](../README.md)), so installing it replaces `host_probe` and installing `host_probe` later replaces it. Plug flag `0x04` (the engine owns filter and resonance), to test that flag too.

**Reading the tone:** `f = 110 Hz × 2^(byte / 48)`, 4 bytes a semitone: byte 0 = 110 Hz (A2), 48 = 220 Hz (A3), 96 = 440 Hz (A4), 144 = 880 Hz, 192 = 1.76 kHz, 255 = 4.4 kHz. A tuner's note gives the byte: `byte = 4 × (semitones above A2)`.

| Key (and key + 12) | Source | Byte |
|---|---|---|
| 1 (F) | portamento word, `params[12]` (hold track + red dial; the portamento step component) | the byte; on the OP-Z it stays 0 whatever the dial [proven 2026-12-05, v8] |
| 2 (F♯) | note style word, `params[17]` (hold track + blue dial: retrig, mono, gate, loop) | the byte |
| 3 (G) | velocity (the velocity step component, MIDI) | 2 × velocity |
| 4 (G♯) | the raw note number (octave presses) | note + 64 (below 64 or above 191: outside MIDI 0–127) |
| 5 (A) | note-off and gate | 96 (440 Hz) while held, 48 (220 Hz) after `onNoteOff`, 76 (330 Hz) if the gate byte cleared without one |
| 6 (A♯) | filter word, `params[8]` | the byte |
| 7 (B) | resonance word, `params[9]` | the byte |
| 8 (C) | `init`'s track | 32 × track (kick 0, snare 32, perc 64, sample 96) |
| 9 (C♯) | `render`'s pitch word | 440 Hz × pitch / 1024 (tuning, bend, the LFO's pitch target) |
| 10 (D) | tempo (sequencer key 4) | whole BPM; a 2 ms click at every new global step while playing |
| 11 (D♯) | `init`'s `arg2` (sample-pack id) | 0 without a pack, else 192 |
| 12 (E) | attack word, `params[2]` (the LFO's attack target) | the byte |

Fixed envelope: 1.5 ms attack, 2 s hold, 0.2 s fall. Level, pan and velocity apply as usual; P1, P2 and the other knobs do nothing. Never calls `getPresetData` or `getSample`. The hardware steps are in [dev/docs/open-questions.md](../../../docs/open-questions.md#8-extra-parameter-routes-param_probe). Results so far: key 1 [proven 2026-12-05, v8]. The routes of keys 2, 4 and 5 (play modes, octave pages −1…+2) work in `otoh` and `nioh` [proven 2026-12-07], their bytes not recorded.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15), flags 4 |
| Slot | 58 (5 KB; 1.5 KB used), the shared test slot |
| Plug id, versions | 62901, `plug.version` and `engine_version` 8 |
| CPU | 82 cycles per sample per voice, worst block 104 (`opz cycles`) |

Tests ([tests/](tests/)): `sources` (keys 1–12 with known values, one voice at a time: every tone decodes to its byte), `gate` (440 Hz → 220 Hz at the note-off; portamento moving under a held key), `tracks` (the four drum tracks, notes two octave presses down and up), `tempo` (90 BPM playing, no pack, the LFO on attack).
