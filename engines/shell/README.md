# shell

Modal percussion for the kick, snare, perc and sample tracks: every key strikes an object (skins, woods, metal bars,
bells, plates, a glass bowl), heard as the modes it rings with. A full acoustic kit on the keys and four chromatic
instruments on the octave pages; P1 tunes it, P2 turns its material towards metal and glass, the filter knob moves
where it is struck, resonance bends it, attack swaps the stick for a felt mallet or a brush.

| | |
|---|---|
| Kind | drum: kick, snare, perc, sample (`trackmask` 15 = 0x0F), flags 12: `0x04` (the filter page is the engine's, the OS filter is off) and `0x08` (P1 cued at noon) |
| Slot | 57 (10 KB; 9.6 KB used) |
| Plug id | 62920 |
| Status | in development: not tried on an OP-Z yet, CPU not yet within budget ([CPU](#cpu)) |
| Keys | page 0: a 24-object kit ([below](#the-kit)); octave pages −2, −1, +1, +2: timpani, marimba, steel pan, kalimba, chromatic from key 1 (F) ([below](#the-pages)) |
| P1 **pitch** | whole semitones as TE's drum sampler reads its P1: −32 (0) … −1 (123), 0 in a centre detent (124–132), +1 (133) … +31 (255); every mode and the noise together, read every block |
| P2 **material** | 0 the object's own; up, its higher modes ring longer (their damping towards glass's) and its intervals stretch (inharmonic): wood → metal → glass; the whole ring up to 4 × longer at 255 |
| Filter **strike** | where the object is struck, its modes weighted by \|sin(π n p)\|: the centre (127–128) as voiced, left towards its middle (hollow, round), right towards its edge (thin, bright); the loudness kept. Read every block: an LFO strikes each hit elsewhere |
| Resonance **tension** | a hit starts higher and falls back (a bayan, a talking drum, a boing): up to +12 semitones at 255, falling in 80 ms, on top of the key's own bend; harder hits bend more |
| Attack **exciter** | 0 → 128: from the key's own strike (a stick, a hand, a beater) to a soft felt mallet (an 8 ms contact: darker, rounder). 129 → 255: a brush to a scrape, a noise burst 1 → 80 ms that the modes swell with |
| Decay **ring** | every mode's ring: 0 hand-muted (an eighth), 170 the object's natural ring, 255 eight times longer |
| Sustain **dynamics** | how much velocity hardens the strike above 100 and softens it below (a shorter or longer contact: brighter or darker); 0: velocity sets the level only |
| Release **dynamics** | 0 clean. 1 → 128: a compressor that raises the ring under each hit's peak (by 3/4 of its fall in dB, up to 24 dB): longer, fuller tails. 129 → 255: a drive into a soft clip (up to +30 dB), each hit as loud at its peak as clean |
| Portamento **humanize** | hold track + red dial: 0 every hit the same; up, each hit a little off in pitch (±30 cents), level (±2 dB), strike position, hardness and ring |
| Play modes | the note style: retrig and mono play one-shots; gate: the note-off mutes the object (a hand on it, a 60 ms ring-down); loop: a held key rolls at the tempo's 1/32, every stroke added to the ring, the hands alternating |
| Choke | the closed triangle (D♯4) cuts an open triangle (E4) ringing on the same track: a 3 ms fade |
| Level, pan | applied by the engine: level × velocity × the drum track's gain × the key's level; the kick at level 200, velocity 100: about −15 dBFS |
| State | 276 of the 280 bytes per voice |

Preset ([presets.json](presets.json)): `shell`: P1 and P2 at noon and 0, the felt and brush off, the natural ring
(Decay 170), most of the dynamics (Sustain 200), clean, the filter at the voiced position, retrig. Drum tracks apply index 0.
Imported presets live in the OP-Z's RAM: after a restart, unless baked into its user presets, a drum track picking
shell gets the OS's fallback bytes: P1 127, P2 0, Attack 0, Decay 0, Sustain 255, Release 0, filter 127, resonance 0,
retrig. Every knob is laid out for them: the kit as voiced, hand-muted (short, still musical), full dynamics, clean
([tests/fallback.scn](tests/fallback.scn)).

## The kit

Page 0, from F3. Each key is a row of the `kit` table: a shape (the `geo` table: its modes' intervals and weights),
mode 1's pitch, how many modes ring, its T60, its material's damping and stretch, its strike position, its mallet's
contact time, its bend, its noise (a click, a slap, a snare's snap, wires) and its level.

| Key | Object | Shape | Key | Object | Shape |
|---|---|---|---|---|---|
| 1 F | kick (felt beater) | membrane, 52 Hz | 13 F | tabla (na) | harmonic, 300 Hz |
| 2 F♯ | hard kick (plastic beater) | membrane, 60 Hz | 14 F♯ | bayan (its bend rises) | membrane, 92 Hz |
| 3 G | snare (wires) | membrane, 185 Hz | 15 G | frame drum | membrane, 72 Hz |
| 4 G♯ | cross-stick | block, 450 Hz | 16 G♯ | log drum | block, 320 Hz |
| 5 A | low tom | drum, 88 Hz | 17 A | wood block | block, 950 Hz |
| 6 A♯ | mid tom | drum, 128 Hz | 18 A♯ | temple block | block, 620 Hz |
| 7 B | high tom | drum, 182 Hz | 19 B | claves | bar, 2.45 kHz |
| 8 C | conga (open) | drum, 205 Hz | 20 C | cowbell | box, 560 Hz |
| 9 C♯ | conga slap | membrane, 340 Hz | 21 C♯ | agogo low | bell, 460 Hz |
| 10 D | bongo | drum, 420 Hz | 22 D | agogo high | bell, 690 Hz |
| 11 D♯ | triangle, muted (closed) | bar, 1.35 kHz | 23 D♯ | bowl | glass, 520 Hz |
| 12 E | triangle (open) | bar, 1.35 kHz | 24 E | gong | plate, 85 Hz |

## The pages

Each octave press away from page 0 plays one instrument chromatically, key 1 (F) at the frequency in the `pages`
table, the others a semitone apart (P1 moves them all):

| Page | Instrument | Shape | Key 1 (F) |
|---|---|---|---|
| −2 | timpani | drum | 43.7 Hz (F1) |
| −1 | marimba | marimba (1 : 4 : 10) | 174.6 Hz (F3) |
| +1 | steel pan | harmonic | 349.2 Hz (F4) |
| +2 | kalimba | tine (clamped bar) | 349.2 Hz (F4) |

Notes beyond ±2 pages fold onto the last one.

## Tables and tweaks

The objects are data in [plug.json](plug.json) `"tables"` ([dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)):
constants on the OP-Z, live in the lab (its tables section; `kit` follows the key played): `geo` (11 shapes: membrane,
drum, harmonic, bar, marimba, tine, bell, glass, plate, box, block; modes 2–8's intervals in cents, every mode's
weight), `kit` (24 rows) and `pages` (4 rows, the kit's columns). The numbers around them are tweaks, the lab's
sliders: the output and noise levels, the silence a voice ends at, the choke's and the mute's times, the roll's note
value, P2's material at 255 (`glass_damp`, `mat_t60`, `mat_stretch`), the filter's positions at 0 and 255 (`centre`,
`edge`), resonance's bend (`tension`, `tension_t`), attack's felt and brush (`felt`, `brush`, `brush_lvl`), sustain's
range (`dyn`), decay's (`decay_lo`, `decay_hi`), humanize's amounts and release's (`comp_db`, `drive_db`, `drive_ref`:
the drive's make-up).

## Drum tracks, and what that means here

- **Flag `0x04` wants a track of its own.** The OS skips its filter by the last plug switch on a track, not by the plug
  playing: on a track another engine uses in some pattern, the OS filter can stay on over shell after a pattern change
  (or off over the other engine). At filter 127–128 the OS filter is flat, so shell's default sounds the same; moved,
  the knob would act twice ([dev/docs/host.md](../../dev/docs/host.md#the-instrument-track-after-the-engine)).
- **Not yet proven on hardware**: flag `0x04` on a drum track (the filter page reaching the engine and the OS filter
  off), the portamento byte, the play modes' bytes and note-offs, octave pages ±2. Each degrades safely: without them
  retrig plays, the hits are the same, the pages fold. Try them first on an OP-Z: the filter and resonance knobs never
  muffle or resonate the sound (they move the strike and the bend), humanize varies the hits, gate mutes and loop rolls
  a held key, all five pages play.
- **One-shots**: each hit ends itself when its modes and noise fall under −90 dBFS (the `silence` tweak) or after 30 s.
- **A hit is set up in `onNoteOn`** (its object, pitches, decays and the mallet's response; the voice marked busy, as
  `ph3` v14), and its per-note states start on its first block in `render`.

## How it works

Each mode is a sine (the host's table) with its own exponential decay: the impulse response of a struck object's mode,
exact in fixed point at any pitch and length. Up to 8 per voice; a mode past 19.3 kHz is left out (the cost doesn't
grow with the pitch). Mode n's T60 is the key's × (f1 / fn)^damp, its weight the shape's × the mallet's response
1 / (1 + (2 f T)²) for a contact time T, its amplitude × |sin(π n p)| for a strike position p, the sum normalized so
each hit is as loud at the voiced position (and the filter knob keeps it so). The contact time also ramps the onset.
The bend moves every mode by one factor, an exponential falling with its time constant, ramped per sample while it
moves. One state-variable filter (Chamberlin, once per sample, up to 5.9 kHz) shapes xorshift noise for the key's
burst, the wires (following mode 1's ring) and the brush. The compressor's gain comes from the modes' own envelopes
(no detector); the drive is a cubic soft clip. The modes', noise's and output's loops are Blackfin asm, each with its C
twin (`SHELL_NO_ASM`): the same bits on the device, checked with `opz cycles --json`'s `outHash` on every case.

Knobs moving: P1 or the tuning rescales every mode at once, then each gets its exact pitch in turn; P2 and decay
refresh two modes a block (each within four blocks, 6 ms).

### CPU

Per sample per voice (`opz cycles`, release 255: the drive; target 150, sustained 167, one block 188): steady 85–131,
the gong and timpani (8 modes ringing long) up to ~155 with the knobs moving. **Over budget, to fix before an OP-Z
test**: the worst block is 195 with P1 and P2 moving every block, 215 in the loop mode (a roll's stroke). The slot is
nearly full (632 bytes free), so the next step is likely a 50 KB slot for faster per-block code.

## Tests

[tests/](tests/): `keys` (the kit), `pages` (each page's first, last and middle keys), `knobs` (each knob on a ringing
object), `modes` (gate and loop), `choke`, `fallback` (the OS's bytes), `extremes` (every knob at 0 and 255, the pages'
ends, velocities 1 and 127), `human` (humanize on and off), `groove` (a pattern through the OS's chain).
`opz cycles --define SHELL_FORCE_KEY=n | SHELL_FORCE_PAGE=n | SHELL_FORCE_MODE=0..3 | SHELL_FORCE_DYN=byte` times one
key, page, play mode or release value.
