# tonic

A synthesized drum kit for the kick, snare, perc and sample tracks, after the PO-32 tonic and Microtonic: each of the
24 keys plays its own sound (kicks, snares, claps, toms, perc and TR-808-style hats) made of a swept tone and filtered
noise. P1 tunes the hit, P2 moves each model through three zones of variations, and a closed hat chokes an open one.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 8 (P1 bipolar) |
| Slot | 24 (10 KB; 7.5 KB used) |
| Plug id | 62903 (test) |
| Keys | a 24-key kit ([below](#the-kit)); each octave press moves the whole kit 12 semitones |
| P1 **pitch** | −12 (0) to +12 (255) semitones on every sound: tone, metal oscillators and filter together, like a sample's speed |
| P2 **shape** | a macro per model in three zones, 0–85, 85–170, 170–255, each moving other parameters on one continuous path ([below](#p2-shape)); 128 plays the sounds as voiced |
| Attack, decay, sustain, release | the OP-Z's drum envelope as a sampler's gate over each sound: attack 0–100 ms, decay 20 ms–2 s, sustain = a hold up to 0.5 s, release = the decay's curve (0 straight, 255 held then dropping). The sounds' own decays run inside it |
| Choke | a closed hat (keys 20–22) cuts an open hat (keys 23–24) ringing on the same track: a 3 ms fade |
| Filter, resonance | the OP-Z's own track filter (no flag `0x04`) |
| Level, pan | applied by the engine: level × velocity × 0.5 (TE's drum-track gain) × 0.7, balanced by pan; about −11 dBFS per hit at level 200, velocity 127 (the drive's ceiling) |
| CPU | 101 cycles per sample per voice, 121 while P1/P2 move, worst block 146 (`opz cycles`; target 150, hard 167). The hats cost most: 127, 144, 146 |
| State | 252 of the 280 bytes per voice |

Presets ([presets.json](presets.json)): `tonic` (P2 128, a long transparent gate), `tight` (P2 70: short sweeps, dry
snares; a shorter gate), `boom` (P2 225, a little lower: driven, long, the full gate). Drum tracks apply index 0.

## The kit

| Key | Note | Sound | Model | | Key | Note | Sound | Model |
|---|---|---|---|---|---|---|---|---|
| 1 | F3 | deep kick | kick | | 13 | F4 | mid tom | tom |
| 2 | F♯3 | punch kick | kick | | 14 | F♯4 | high tom | tom |
| 3 | G3 | hard kick | kick | | 15 | G4 | rim | perc |
| 4 | G♯3 | zap kick | kick | | 16 | G♯4 | clave | perc |
| 5 | A3 | classic snare | snare | | 17 | A4 | cowbell | perc (metal) |
| 6 | A♯3 | tight snare | snare | | 18 | A♯4 | wood block | perc |
| 7 | B3 | noisy snare | snare | | 19 | B4 | blip | perc |
| 8 | C4 | fat snare | snare | | 20 | C5 | closed hat | hat (metal) |
| 9 | C♯4 | tight clap | clap | | 21 | C♯5 | bright closed hat | hat (metal) |
| 10 | D4 | roomy clap | clap | | 22 | D5 | dark closed hat | hat (metal) |
| 11 | D♯4 | floor tom | tom | | 23 | D♯5 | open hat | hat (metal) |
| 12 | E4 | low tom | tom | | 24 | E5 | long open hat | hat (metal) |

## P2 shape

Each model has its own path; every zone moves different parameters, so a sweep (a knob, a step lock or the LFO)
goes through distinct variations without a jump at a zone's edge.

| Model | 0 → 85 | 85 → 170 | 170 → 255 |
|---|---|---|---|
| kick | the sweep's range (a small drop → as voiced) | the sweep's time (a click → a long 808 drop) | drive, a longer body, a bit more sweep |
| snare | body: low and long → tight | snap: the noise up and longer, the tone down | brighter noise, drive |
| clap | burst spacing: tight → spread | tail: short → long | brighter, more resonant |
| tom | the sweep's depth | decay: short → long | skin noise and drive |
| hat | filter: dark → bright | noise → metal | resonance, wider metal ratios |
| perc | ring: decay short → as voiced | resonance and click | detune: the second oscillator wider and louder |

## Drum tracks, and what that means here

- **Two voices per drum track.** A third overlapping hit takes the oldest voice (a 7 ms fade): dense patterns cut
  long kicks and open hats short. A voice also frees itself as soon as its sound is below −90 dB, so short hits never
  hold one for the whole gate.
- **The knobs are the track's, not the key's.** P1, P2, the envelope and the filter act on every key of the track at
  once; step locks vary them per step. That is why P2 is a macro whose meaning follows the model.
- **No pitch from the host.** On drum tracks `render`'s pitch is a fixed rate (moved only by the global tuning and
  bend), so the key comes from the note number; octave presses add ±24 notes, which tonic plays as ±12 semitones.
- **One-shots.** Note-offs do nothing; the drum envelope ends each hit.
- **Not yet proven on hardware:** the drum envelope's behaviour comes from reading the OS's code (`dev/docs/host.md`)
  and the simulator; no custom drum engine has run on an OP-Z yet. Try it in a spare project first.

Tests ([tests/](tests/)): `keys` (every key once, each hit ends by itself, the loudest voice), `knobs` (P1 and P2 swept
on ringing hits of every model, octave presses, bends, every knob at 0 and 255), `zones` (one key per model at P2 0,
85, 128, 170, 255), `choke` (an open hat cut by a closed one on its track, not by one on another track), `poly` (more
hits than voices), `groove` (all four drum tracks through the OP-Z's chain, with sends).

## How it works

- `onNoteOn` maps the note to a key and an octave (`key = (note − 53) mod 24`), copies the key's patch
  ([tonic.c](tonic.c) `s_kit`: Hz, semitones, decay times, levels, filter) into the voice in P2's units (Q8
  semitones, Q8 log2 of samples, Q8 levels), starts the envelopes and lays out the drum envelope's landmarks
  (`opz_ahd_layout`). A closed hat bumps its track's choke counter, the one global besides the scratch buffers.
- `render`, once per block: when P1, P2 or the tuning moved, the patch is moved along its model's P2 path
  (`s_zones`: modifiers at P2 = 0, 85, 170 and 255, linear between, zero at 128) and everything the loops need is
  derived and cached in the voice: decays as per-block factors (`e^(−64/τ)`, from two exponentials), pitches, filter
  coefficients and weights, drive. Then the clap's bursts, the choke and the silence check (both move the drum
  envelope's end to now), `updateParametersAHD`, and three passes over the block, all with 16 × 16 multiplies (one
  Blackfin instruction):
  1. the tone: one or two sines from the host's table (the second at an interval), the pitch swept down from up to
     60 semitones (exponential per block, a linear ramp inside it), times its envelope;
  2. the filtered source: white noise, or for hats and cowbell six (two) square oscillators at the TR-808's ratios
     with noise, through a 2× oversampled state-variable filter (low- or high-pass blended with band-pass), times its
     envelope, added to the tone;
  3. the drive (gain, then the soft clip `1.5x − 0.5x³`), the drum envelope and the output gains (level, pan,
     velocity), ramped linearly across the block and added into the track's buffer.
- The scratch buffers are shared by every voice (the OS renders voices one after the other, and each call writes
  what it reads); everything that lasts lives in the voice state.

Inspired by teenage engineering's PO-32 tonic and Sonic Charge's Microtonic (a tone with a pitch modulation and a
filtered noise per drum); the six hi-hat oscillator ratios are the TR-808's published circuit values. Our own DSP: no
teenage engineering or Sonic Charge code or data.
