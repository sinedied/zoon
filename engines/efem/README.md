# efem

FM drums for the kick, snare, perc and sample tracks: every key is an FM patch, a carrier phase-modulated by a
modulator with feedback (and on some keys a second modulator), plus filtered noise, each with its own pitch sweep and
envelopes. A 24-key digital kit, a glitch kit an octave page up and three chromatic instruments; P1 tunes it, P2
raises the FM, the filter knob moves the ratio, resonance adds feedback, attack the sweep and release the grit.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 12: `0x04` (the filter page is the engine's, the OS filter is off) and `0x08` (P1 cued at noon) |
| Slot | 56 (10 KB; 9.7 KB used) |
| Plug id | 62921 |
| Status | in development: not tried on an OP-Z yet |
| Keys | page 0: a 24-key digital kit; page +2: a glitch kit ([below](#the-kits)); pages −2, −1, +1: an FM tom, an FM boom and an FM bell, chromatic from key 1 (F) ([below](#the-pages)) |
| P1 **pitch** | whole semitones as TE's drum sampler reads its P1: −32 (0) … −1 (123), 0 in a centre detent (124–132), +1 (133) … +31 (255); every operator and the noise filter together, read every block |
| P2 **fm** | 0 each key's own index; up, every index higher, up to 4 × at 255 (the `p2_oct` tweak): brighter, harsher, noisier |
| Filter **ratio** | the modulators' frequencies: the centre (127–128) the keys' own, left lower (rounder, sub-harmonic), right higher (brighter, inharmonic), up to 2 octaves each way (`ratio_oct`), continuously. Read every block: an LFO sweeps the ratio, the classic FM wobble |
| Resonance **feedback** | the modulator's self-feedback on top of the key's, up to 4 rad at 255 (`fb_max`): sine → saw → noise |
| Attack **sweep** | a deeper, longer pitch sweep on top of the key's: up to +36 semitones (`sweep_add`) and 3 × longer (`sweep_mul`) at 255: a punchier kick, then a zap, then a laser |
| Decay **length** | every length (the level, the index, the noise): 0 an eighth, 170 as voiced, 255 eight times longer |
| Sustain **dynamics** | how much velocity raises (above 100) or lowers (below) the index, up to an octave at 255 (`dyn`); 0: velocity sets the level only |
| Release **grit** | 0 clean. 1 → 128: a wavefolder, sin(π/2 · g x), from no fold to g 12 (`fold`). 129 → 192: a bitcrusher, 16 → 4 bits (`bits`); 192 → 255: 4 bits and a sample hold of 1 → 16 samples (`hold`) |
| Portamento **random** | hold track + red dial: 0 every hit the same; up, each hit's pitch (±100 cents), index (±1 octave), ratios (±½ octave) and sweep (±50 %) drawn anew |
| Play modes | the note style: retrig and mono play one-shots; gate: the note-off ends the hit (a 3 ms fade); loop: a held key repeats at the tempo's 1/32 (`roll`), each repeat drawn anew: a ratchet, with portamento up a stutter |
| Choke | the closed hat (D4) cuts an open hat (D♯4) ringing on the same track: a 3 ms fade |
| Level, pan | applied by the engine: level × velocity × the drum track's gain × the key's level; the FM kick at level 200, velocity 100: about −15 dBFS, as `shell`, `otoh` and `nioh` |
| CPU | per sample per voice (`opz cycles`; target 150, sustained 167, one block 188): mean 74–148 by key (the ride, with two modulators ringing 2.5 s, the costliest), worst block 176 (180 at a loop mode's repeat) |
| State | 188 of the 280 bytes per voice |

Preset ([presets.json](presets.json)): `efem`: P1 at noon, P2 0 (the keys' FM), no added sweep, the voiced lengths
(Decay 170), most of the dynamics (Sustain 200), clean, the filter at the keys' ratios, retrig. Drum tracks apply
index 0. Imported presets live in the OP-Z's RAM: after a restart, unless baked into its user presets, a drum track
picking efem gets the OS's fallback bytes: P1 127, P2 0, Attack 0, Decay 0, Sustain 255, Release 0, filter 127,
resonance 0, retrig. Every knob is laid out for them: the kit as voiced, an eighth of its lengths (short, still
musical), full dynamics, clean ([tests/fallback.scn](tests/fallback.scn)).

## The kits

Page 0 from F3, page +2 (the glitch kit) two octave presses up. Each key is a row of the `kit` or `glitch` table: its
algorithm (2-op: a modulator into the carrier; stack: a second modulator into the first; parallel: both into the
carrier), the carrier's pitch (a MIDI note), the ratios and indexes, the index's decay, the feedback, the carrier's
level and decay, the sweep, the noise (its filter, level, decay, bursts) and the noise FM.

| Key | Kit (page 0) | Glitch (page +2) | Key | Kit (page 0) | Glitch (page +2) |
|---|---|---|---|---|---|
| 1 F | FM kick | micro kick | 13 F | cowbell | pop |
| 2 F♯ | punch kick | bit kick | 14 F♯ | FM bell | dial |
| 3 G | FM snare (noise FM) | tick | 15 G | blip (rising) | data |
| 4 G♯ | tight snare | tock | 16 G♯ | zap | zip |
| 5 A | clap (3 bursts) | snap | 17 A | laser (stack) | crunch |
| 6 A♯ | rim | burst (4 bursts) | 18 A♯ | FM wood | sub drop |
| 7 B | low tom | chirp up | 19 B | metal (stack) | ring |
| 8 C | mid tom | chirp down | 20 C | shaker | spark |
| 9 C♯ | high tom | noise FM | 21 C♯ | glitch click | wobble |
| 10 D | closed hat (parallel) | feedback scream | 22 D | bass blip | static |
| 11 D♯ | open hat (parallel) | metal tick | 23 D♯ | feedback hit | laser 2 |
| 12 E | ride (parallel) | glass | 24 E | growl (stack) | clank |

## The pages

| Page | Instrument | Key 1 (F) |
|---|---|---|
| −2 | FM tom (a sweep, a little noise) | 87.3 Hz (F2) |
| −1 | FM boom (a long sine kick, a 24-semitone sweep) | 43.7 Hz (F1) |
| +1 | FM bell (ratio 3.5) | 349.2 Hz (F4) |

Each key a semitone up from key 1; P1 moves them all. Notes beyond ±2 pages fold onto the last one.

## Tables and tweaks

The sounds are data in [plug.json](plug.json) `"tables"` ([dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)):
constants on the OP-Z, live in the lab (its tables section; `kit` and `glitch` follow the key played): `kit`, `glitch`
(24 rows each) and `pages` (3 rows), the same 21 columns. The numbers around them are tweaks, the lab's sliders: the
output and noise levels, the silence a voice ends at, the choke's and the gate's fades, the loop's note value, a
clap's bursts (`burst_sp`, `burst_t`), the knobs' ranges (`p2_oct`, `ratio_oct`, `fb_max`, `sweep_add`, `sweep_mul`,
`dyn`, `decay_lo`, `decay_hi`), the randomness' amounts (`rnd_c`, `rnd_idx`, `rnd_ratio`, `rnd_sweep`), the grit's
(`fold`, `bits`, `hold`) and `tame`, the modulator frequency above which an index falls as 1/f (less aliasing).

## Drum tracks, and what that means here

- **Flag `0x04` wants a track of its own.** The OS skips its filter by the last plug switch on a track, not by the plug
  playing: on a track another engine uses in some pattern, the OS filter can stay on over efem after a pattern change
  (or off over the other engine). At filter 127–128 the OS filter is flat, so efem's default sounds the same; moved, the
  knob would act twice ([dev/docs/host.md](../../dev/docs/host.md#the-instrument-track-after-the-engine)).
- **Not yet proven on hardware**: flag `0x04` on a drum track, the portamento byte, the play modes' bytes and
  note-offs, octave pages ±2 (`shell`'s first OP-Z test settles the same routes). Each degrades safely: without them
  retrig plays, the hits are the same, the pages fold.
- **One-shots**: each hit ends itself when its carrier and noise fall under −90 dBFS (the `silence` tweak) or after 30 s.
- **A hit is set up in `onNoteOn`** (its sound, times, levels and randomness; the voice marked busy, as `ph3` v14),
  and its per-note states start on its first block in `render`.

## How it works

Three sine operators from the host's table, phase modulation as the DX7: the modulator's output (its last one fed
back into its own phase) moves the carrier's phase; a second modulator moves the first's (stack) or the carrier's
(parallel). The carrier's level, the indexes (with the noise FM) and the pitch sweep each fall exponentially per
block and ramp across it; the operators' pitches step every 8 samples. A three-operator sound runs in two passes: the
second modulator's and the noise FM's phase offsets into a buffer, then the two-operator loop adding them. One
state-variable filter (Chamberlin, once per sample, up to 5.9 kHz) shapes xorshift noise for the keys' noise and
bursts; a band-pass's level is made up for its bandwidth, as loud as the high-pass. The mix keeps 6 dB of headroom
over the carrier for the noise, then the grit and the output gains. All C (no asm): the loops keep their values in
16-bit pairs and single-cycle multiplies.

## Tests

[tests/](tests/): `keys` (the kit), `glitch` (the glitch kit), `pages` (each page's first, last and middle keys),
`knobs` (each knob on a sounding key), `modes` (gate and loop, a stutter), `choke`, `fallback` (the OS's bytes),
`extremes` (every knob at 0 and 255, the pages' ends, velocities 1 and 127), `human` (randomness on and off), `groove`
(a pattern through the OS's chain). `opz cycles --define EFEM_FORCE_KEY=n | EFEM_FORCE_PAGE=n | EFEM_FORCE_MODE=0..3 |
EFEM_FORCE_GRIT=byte` times one key, page, play mode or release value.
