# Doc examples

Read before drafting a doc. The user's own cuts, then accepted docs to copy the length of.

## The user's cuts

| Drafted | Kept |
|---|---|
| How far the filter envelope sweeps the cutoff. | Filter envelope depth. |
| How long the monk sings on after the key. | Voice release time. |
| The modulator's level over a note: static at 128, fading out below, swelling in above. | Modulator's level envelope. |
| Set the delay time, synced to the project tempo. A change glides. | Time between repetitions, synced to the project tempo. |
| Shifts every formant down or up by up to an octave: a giant to a chipmunk. Replaces the track filter. | Shifts every formant down or up. |
| Room size and decay together, from a small 0.2 s room to a vast 30 s space; the echoes come in over the first half. | Room size and decay together. |
| Filters the echoes and each repeat once more: darker to the left, thinner to the right. | Filters the repetitions in addition to the main signal. |
| Pluck: the note fades even while held. Hold: it sustains, and the knob sets its release. | First half changes decay, and no sustain. Second half changes release with sustain. |
| How hard steps above the default velocity hit. | Accent amount for steps above the default velocity. |
| Each sound's tone; the boom's sweep. | Brightness and bite of each sound. |
| Each sound's decay; the snare's snap, the reversed kicks' length. | Amplitude decay and snare's snap. |
| Each hit drifts in pitch, level, decay and tone. | Add drift in pitch, level, decay and tone to each hit. |
| Loop rolls a held key at the tempo. | Loop mode rolls held keys. |

- **type**: "booming machine kit" → "deep thumping machine"; "formant monk voice" → "astral formants"; "stereo ping pong delay" → "wobbly ping pong delay"; "lush gritty shimmer reverb" → "elastic void reverb"; "trusty analog workhorse" → "shiny analog moves" (shön: shine, and "moves" both motion and signature moves).
- **summary**: "808-style kit, with long booms and reversed kicks." → "Legendary drum machine, with some extra booming."; every leading "A …", "An …" lost its article; "The TB-303 acid line after Open303, with Devil Fish touches: diode-ladder filter, accent sweep, slide, four distortions." → "Classic acid line with a built-in distortion pedal."; Elektron, Dimension D and Juno were cut too; "SH-101-style synth, with a filter that screams." → "Polished gem for gentle basses and singing chords, with a filter that screams." (the icon's gem as the noun, no word the type line already has).
- **names**: linger → release, mods → mantra, smaller/larger → lower/higher; zones trails/runaway → feedback/infinite, vowel sweep → sweep, + random pick → + random.
- **knobs**: ph3's filter and resonance rows (303 trivia with Hz ranges) were deleted.
- **keys**: otoh's map gives each octave page its own sentence, named plainly ("twice:" → "Two octaves up:"): "Black keys play the sound on their left, accented. Octave up: congas, claves, maracas. Two octaves up: humanized kit. Octave down: a chromatic boom."

Still too long (not accepted): "Trance gate for the tape track: the tracks pass until its 16-step sequence plays holds, retrigs, silences or ratchets." (summary); "The sweep's speed, 0.05 → 10 Hz; each key scales it, from ×¼ (jet flanger) to ×4 (vibratos)." (P1).

## Accepted docs

supasaw, a synth (summary "JP-8000-style supersaw, with drive and stereo spread."):

```json
"doc": {
  "type": "overdriven seven-saw",
  "p1": { "text": "From unison to detuned, then switches the drive on.",
          "zones": [{ "to": 128, "name": "detune" }, { "to": 255, "name": "+ drive" }] },
  "p2": { "text": "The side saws' mix, then back out over a centre saw an octave down.",
          "zones": [{ "to": 128, "name": "mix" }, { "to": 255, "name": "+ sub" }] },
  "knobs": { "pan": { "name": "width", "text": "The side saws' stereo width." } }
}
```

fuse, knobs that change job (summary "Two-operator FM with feedback, overdrive and an extra dimension."):

```json
"knobs": {
  "filter": { "name": "feedback",
              "text": "On the lower half, the carrier feeds the modulator. On the higher half, the modulator feeds itself.",
              "zones": [{ "to": 127, "name": "cross" }, { "to": 128, "name": "off" }, { "to": 255, "name": "self" }] },
  "resonance": { "name": "overdrive", "text": "Off at 0. A warm drive, cutting the harsh ends at higher values." },
  "sustain": { "name": "contour", "text": "Modulator's level envelope.",
               "zones": [{ "to": 127, "name": "fade" }, { "to": 255, "name": "swell" }] }
}
```

push, a one-knob effect (summary "One-knob upward and downward 3-band compression for the master track."):

```json
"doc": { "type": "ott multiband compressor", "p1": { "text": "Squashes the mix from above and lifts it from below." },
         "p2": false, "keys": false }
```

rebound, the detail worth keeping and a key map (summary "Stereo ping pong delay with modulation."):

```json
"p1": { "text": "Feedback level, increasing repetitions. 254 runs away into a dub build-up, 255 holds the current loop (use mix 0 to hear only the loop).",
        "zones": [{ "to": 253, "name": "feedback" }, { "to": 254, "name": "infinite" }, { "to": 255, "name": "hold" }] },
"keys": { "name": "delay time", "text": "Time between repetitions, synced to the project tempo.", "names": ["1/128", "1/16", "…"] }
```
