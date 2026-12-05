# stryk

Modal percussion for the kick, snare, perc and sample tracks: every key strikes a body (skins, woods, metal bars and
bells, plates, a glass bowl), heard as the modes it rings with. Fourteen bodies on the white keys and a second stroke
of each on the black ones, a hand-drum page (djembe and darbuka, a stroke per key) and three chromatic instruments on
the octave pages. P1 tunes it, P2 turns its material towards metal and glass, the filter knob moves where it is struck
(from a hand resting on it to the rim), resonance bends it, attack swaps the stick for a felt mallet or a brush, decay
rings it or reverses it into a swell that lands on the step, and release is otoh's and nioh's compressor and drive.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 12: `0x04` (the filter page is the engine's, the OS filter is off) and `0x08` (P1 cued at noon) |
| Slot | 57 as a build hint only, released (10 KB: 10,224 of its 10,240 bytes) |
| Plug id | 62920, released |
| Status | parked ([below](#parked)): never tried on an OP-Z |
| Keys | page 0: 14 bodies, their second strokes on the black keys ([below](#the-kit)); octave page −1: djembe and darbuka ([below](#the-hand-drums)); pages −2, +1, +2: tom/timpani, marimba, kalimba, chromatic from key 1 (F) ([below](#the-pages)) |
| P1 **pitch** | whole semitones as TE's drum sampler reads its P1: −32 (0) … −1 (123), 0 in a centre detent (124–132), +1 (133) … +31 (255); every mode and the noise together, read every block |
| P2 **material** | 0 the body's own; up, its higher modes ring longer (their damping towards glass's), its intervals stretch (up to +25 %: clearly inharmonic) and its whole ring grows (8 × longer at 255): wood → metal → glass |
| Filter **strike** | where the body is struck, its modes weighted by \|sin(π n p)\|: the centre (127–128) as voiced; left to its middle at 64 (hollow, round), then a hand resting on it at 0 (every mode up to 8 × shorter); right to its edge at 192 (thin, bright), then the rim at 255 (the highest modes up and a click). The loudness kept. Read every block: an LFO strikes each hit elsewhere |
| Resonance **tension** | a hit starts higher and falls back (a talking drum, a boing): up to +24 semitones at 255, its fall slowing from the stroke's own time to 300 ms, on top of the stroke's own bend; harder hits bend more |
| Attack **exciter** | 0 → 128: from the stroke's own strike (a stick, a hand, a beater) to a soft felt mallet (an 8 ms contact: darker, rounder). 129 → 255: a brush to a scrape, a noise swelling over 1 → 80 ms with the modes |
| Decay **ring** | 0 → 128: every mode's ring, 0 hand-muted (an eighth), 64 the body's natural ring, 128 eight times longer. 129 → 255: **reversed**: the hit swells into its strike (every mode at its own rate, the bend and the noise backwards) and ends on it, 1 → 16 steps after the note at the tempo, so the strike lands on a step |
| Sustain **dynamics** | how much velocity hardens the strike above 100 and softens it below (a shorter or longer contact: brighter or darker); 0: velocity sets the level only |
| Release **dynamics** | otoh's and nioh's: 0 clean. 1 → 128: a compressor holding each hit's peak, its threshold 0 → −24 dB under it and its ratio 1 → 5:1 (12 ms attack, 100 ms release): the strike up to 6 dB punchier, fuller, longer tails. 129 → 191: a warm, asymmetric clip raised up to +12 dB; 192 → 255: a crunch raised on to +72 dB with the lows under 160 Hz kept clean. Velocity drives it harder; each hit keeps its clean loudness within 1.3 dB (measured make-up, four rows) |
| Portamento **humanize** | hold track + red dial: 0 every hit the same; up, each hit a little off in pitch (±30 cents), level (±2 dB), strike position, hardness and ring |
| Play modes | the note style: retrig and mono play one-shots; gate: the note-off mutes the body (a hand on it, a 60 ms ring-down; a reversed hit stops); loop: a held key rolls at the tempo's 1/32, every stroke added to the ring, the hands alternating |
| Choke | the muted triangle (A♯4) cuts an open triangle (A4) ringing on the same track, the muted cowbell (G♯4) the open one (G4), a muted hand stroke the open ones: a 3 ms fade |
| Level, pan | applied by the engine: level × velocity × the drum track's gain × the stroke's level; the main strokes about −22 (K-weighted, their loudest 100 ms at velocity 127 and level 255), every peak under −7 dBFS |
| State | 272 of the 280 bytes per voice |

Preset ([presets.json](presets.json)): `stryk`: P1 and P2 at noon and 0, the felt and brush off, the natural ring
(Decay 64), most of the dynamics (Sustain 200), clean, the filter at the voiced position, retrig. Drum tracks apply
index 0. Imported presets live in the OP-Z's RAM: after a restart, unless baked into its user presets, a drum track
picking stryk gets the OS's fallback bytes: P1 127, P2 0, Attack 0, Decay 0, Sustain 255, Release 0, filter 127,
resonance 0, retrig. Every knob is laid out for them: the kit as voiced, hand-muted (short, still musical), full
dynamics, clean ([tests/fallback.scn](tests/fallback.scn)).

## Parked

Parked in `dev/engines/inactive/` until it can be tuned properly: the engine works and passes its checks (11
scenarios and goldens, crashcheck, a soak of a million blocks, the CPU budget in every case), but its sound needs a
real voicing pass: the bodies and strokes against each other (the slaps and teks sit quiet next to the main strokes),
the hand page against real djembe and darbuka strokes, and nioh's compressor and drive against the modal bodies (the
compressor lifts a kick's low body more than nioh's; the warm half barely colours them). Its 10 KB slot is full (16
bytes left): more voicing may need a 50 KB slot. It was never installed on an OP-Z, so its slot (57) and plug id
(62920) were released; choose free ones before bringing it back to `engines/` ([../README.md](../README.md)).

## The kit

Page 0, from F3. Each key is a row of the `kit` table, a stroke on a body of the `obj` table:

| Key | Body (white) | Key | Second stroke (black) |
|---|---|---|---|
| 1 F | kick (membrane, 52 Hz) | 2 F♯ | dead kick (a hard beater, muted) |
| 3 G | snare (membrane, 185 Hz, wires) | 4 G♯ | rimshot |
| 5 A | tom (drum, 131 Hz) | 6 A♯ | muted tom |
| 7 B | claves (bar, 2.5 kHz) | | |
| 8 C | conga (drum, 208 Hz) | 9 C♯ | conga slap |
| 10 D | tabla (harmonic, 294 Hz) | 11 D♯ | tin (a ringing edge stroke) |
| 12 E | wood block (block, 932 Hz) | | |
| 13 F | log drum (block, 311 Hz) | 14 F♯ | its second tongue (a fourth up) |
| 15 G | cowbell (box, 554 Hz), open | 16 G♯ | muted cowbell (closed) |
| 17 A | triangle (bar, 1.3 kHz), open | 18 A♯ | muted triangle (closed) |
| 19 B | bowl (glass, 523 Hz) | | |
| 20 C | gong (gong, 87 Hz) | 21 C♯ | gong edge (a stick at its rim) |
| 22 D | plate (sheet, 220 Hz) | 23 D♯ | plate edge |
| 24 E | steel drum (harmonic, 349 Hz) | | |

## The hand drums

Octave page −1: a djembe on keys 1–12 and a darbuka on 13–24, the strokes on the white keys, their muted or variant
strokes on the black ones (the `hands` table). Muted strokes cut the open ones ringing on their track.

| Key | Djembe | Key | Darbuka |
|---|---|---|---|
| 1 F | bass (the palm in the middle) | 13 F | doum |
| 2 F♯ | bass, muted | 14 F♯ | doum, muted |
| 3 G | tone (the fingers at the edge) | 15 G | tek (the rim's crack) |
| 4 G♯ | tone, muted | 16 G♯ | tek, muted |
| 5 A | slap | 17 A | ka (the other hand's tek) |
| 6 A♯ | slap, muted | 18 A♯ | ka, muted |
| 7 B | high slap | 19 B | slap (pa) |
| 8 C | ghost tone | 20 C | snap (a finger's pop) |
| 9 C♯ | ghost slap | 21 C♯ | rim click |
| 10 D | flam tone (a grace stroke 30 ms before) | 22 D | doum bend (the pitch rising) |
| 11 D♯ | rim | 23 D♯ | ringing tek (the metal shell) |
| 12 E | roll (eight strokes at the tempo) | 24 E | roll |

## The pages

Each other octave press plays one instrument chromatically, key 1 (F) at its body's note, the others a semitone
apart (P1 moves them all):

| Page | Instrument | Shape | Key 1 (F) |
|---|---|---|---|
| −2 | tom/timpani | drum | 87.3 Hz (F2) |
| +1 | marimba | marimba (1 : 4 : 10) | 174.6 Hz (F3) |
| +2 | kalimba | tine (clamped bar) | 349.2 Hz (F4) |

Notes beyond ±2 pages fold onto the last one.

## Tables and tweaks

The sounds are data in [plug.json](plug.json) `"tables"` ([dev/sdk/README.md § Tables](../../../sdk/README.md#tables)):
constants on the OP-Z (bytes), live in the lab (its tables section; `kit` and `hands` follow the key played):
`geo` (12 shapes: membrane, drum, harmonic, bar, marimba, tine, glass, gong, sheet, box, block, goblet; modes 2–8's
intervals in quarter tones and every mode's weight), `obj` (20 bodies: a shape, mode 1's note, how many modes ring,
its T60, its material's damping and stretch, wires, the noise filter's resonance and type, the drive's make-up row),
`kit` (24 strokes) and `hands` (24 strokes, then the pages' three): the body struck, the strike position, the
mallet's contact time, the ring against the body's, the bend and its time, the noise (a click, a slap, a snare's
snap: level, filter note, decay), the level, the choke and the flam (extra strokes: 1 a flam, 2 a drag, 3 and up a
roll at the tempo). The numbers around them are tweaks, the lab's sliders: the output and noise levels, the silence a
voice ends at, the choke's, flam's and mute's times, the grace strokes' level, the roll's note value, P2's material at
255 (`glass_damp`, `mat_t60`, `mat_stretch`), the filter's edge, rim click and hand (`edge`, `rim_noise`, `hand`),
resonance's bend (`tension`, `tension_t`), attack's felt and brush (`felt`, `brush`, `brush_lvl`), sustain's range
(`dyn`), decay's (`decay_oct`) and humanize's amounts. The dynamics' settings are nioh's tweaks' defaults, baked.

## Drum tracks, and what that means here

- **Flag `0x04` wants a track of its own.** The OS skips its filter by the last plug switch on a track, not by the plug
  playing: on a track another engine uses in some pattern, the OS filter can stay on over stryk after a pattern change
  (or off over the other engine). At filter 127–128 the OS filter is flat, so stryk's default sounds the same; moved,
  the knob would act twice ([dev/docs/host.md](../../../docs/host.md#the-instrument-track-after-the-engine)).
- **Not yet proven on hardware**: flag `0x04` on a drum track (the filter page reaching the engine and the OS filter
  off), the portamento byte, the play modes' bytes and note-offs, octave pages ±2. Each degrades safely: without them
  retrig plays, the hits are the same, the pages fold. Try them first on an OP-Z: the filter and resonance knobs never
  muffle or resonate the sound (they move the strike and the bend), humanize varies the hits, gate mutes and loop rolls
  a held key, all five pages play.
- **One-shots**: each hit ends itself when its modes and noise fall under −90 dBFS (the `silence` tweak, lowered by the
  compressor's raise and by up to 24 dB of the drive's: a driven tail doesn't ring on raised to full) or after 30 s; a reversed one on its strike.
- **A hit is set up in `onNoteOn`** (its body, pitches, decays and the mallet's response; the voice marked busy, as
  `ph3` v14), and its per-note states start on its first block in `render`. The reversed length comes from the tempo
  render last read (onNoteOn may not call the OS).

## How it works

Each mode is a sine (the host's table) with its own exponential decay: the impulse response of a struck body's mode,
exact in fixed point at any pitch and length. Up to 8 per voice; a mode past 19.3 kHz is left out (the cost doesn't
grow with the pitch). Mode n's T60 is the stroke's × (f1 / fn)^damp, its weight the shape's × the mallet's response
1 / (1 + (2 f T)²) for a contact time T, its amplitude × |sin(π n p)| for a strike position p, the sum normalized so
each hit is as loud at the voiced position (and the filter knob keeps it so). The contact time also ramps the onset. A
reversed hit runs each mode's envelope backwards from its strike, its rate scaled so that mode 1 rings the whole
length. The bend moves every mode by one factor, an exponential falling with its time constant, stepping once a block
(its phase continuous). One state-variable filter (Chamberlin, once per sample, up to 5.9 kHz) shapes xorshift noise
for the stroke's burst, the wires (following mode 1's ring) and the brush. Flams, rolls and the loop mode's strokes add
the stroke's amplitudes to the ring, capped at 1.5 ×. The dynamics are nioh's code (its compressor's detector and gain
curve, its drive's asymmetric clip and split), on the voice at half scale; the compressor's cap on the strike (6 dB
over the hit's peak) also reads the block's own level, known before the output: stryk's strikes swell in and their
modes beat, and nioh's block-late peak let their crests through. The modes', noise's and dynamics' loops are
Blackfin asm, each with its C twin (`STRYK_NO_ASM`): the same bits on the device, checked with `opz cycles --json`'s
`outHash` on every case.

Knobs moving: P1 or the tuning rescales every mode (and the noise filter) at once, then each gets its exact pitch in
turn; P2, decay and the hand refresh one mode a block (each within eight blocks, 12 ms).

### CPU

Per sample per voice (`opz cycles`, release 255: the drive at its most; target 150, sustained 167, one block 188),
within budget in every case: the kick 110 on average over the cases (126 at most on average, 172 in the worst
block); the snare (8 modes, noise and wires) 145 (161, 173); the gong 137 (153, 178); a djembe roll 131 (150, 178);
the tom/timpani page 121 (145, 177); a reversed gong 147 (164, 175); the loop mode's roll on the snare 146 (161, 177);
the compressor 141 (157, 166). The heaviest are P1 and P2 sweeping their whole range every block (the bench's knobs
case). A soak of a million blocks (every knob, mode and steal at random) ran with no error; its costliest render, a
note set up inside a stolen voice's with the brush, the reversal and the crunch on, 293.

## Tests

[tests/](tests/): `keys` (page 0), `hands` (the hand page), `pages` (each page's first, last and middle keys), `knobs`
(each knob on a ringing body: the filter's zones, the brush, the compressor, warm and crunch), `reverse` (1, 6 and 16
steps), `modes` (gate and loop), `choke`, `fallback` (the OS's bytes), `extremes` (every knob at 0 and 255, the pages'
ends, velocities 1 and 127), `human` (humanize on and off), `groove` (a pattern through the OS's chain).
`opz cycles --define STRYK_FORCE_KEY=n | STRYK_FORCE_PAGE=n | STRYK_FORCE_MODE=0..3 | STRYK_FORCE_DYN=byte |
STRYK_FORCE_DECAY=byte` times one key, page, play mode, release or decay value.
