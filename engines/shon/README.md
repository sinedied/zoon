# shön

An SH-101-style everyday synth for the bass, lead, arp and chord tracks: one oscillator from saw through square to a
narrow pulse, a sub-oscillator one or two octaves down with noise, one envelope for both the volume and the filter, and
an LFO on the pitch. P1 picks the wave (the OP-Z's LFO on it gives pulse-width modulation), P2 how far the envelope
sweeps the filter; the filter page is the OP-Z's own filter, decay doubles as release (or holds at its top), sustain is
the vibrato's depth and release the sub and noise.

| | |
|---|---|
| Kind | synth: bass, lead, arp, chord (`trackmask` 240 = 0xF0) |
| Slot | 12 (10 KB; 9.9 KB used) |
| Plug id | 62913, version 1; flags 0x14: P2 bipolar (a centre cue at 128), the engine owns the filter page (no track filter) |
| P1 **wave** | continuous: saw (0), saw and square (64, each at 50 %: `mix_level`), square (128, at 60 %: `square_level`), then the pulse narrows from 50 % to 5 % (255, `pw_min`), its gain rising to 75 % (`pulse_level`) as it thins. Saw and square mix in phase (the square falls with the saw), so 64 is its own timbre, not a shifted saw. Loudness within about 3.5 dB across the knob (a narrow pulse sounds thinner). No jump anywhere: the OS's LFO on P1 sweeps through it (from 128 up: pulse-width modulation). The mix and the width ramp across each block |
| P2 **env mod** | bipolar: how far the envelope turns the filter knob, up right of the centre, down left of it; none at 128. Squared, up to 112 bytes of the filter knob at either end (`env_span`; about 12.6 bytes an octave: 9 octaves of low-pass). Velocity scales it around 100, the OP-Z's default step: 100 plays the knob's depth, 127 half as much again (`vel_depth`), softer steps less (50: half), so loud steps sound accented. The push stays on the knob's side: from a low-pass (filter below 130) it opens it up to flat or closes it, from a high-pass (130 and up) it raises it from 25 Hz or lowers it |
| Filter, resonance | the OP-Z's own track filter, copied into the engine so the envelope can sweep it: the same 12 dB biquad on the OS's coefficient grid (low-pass below 120: 25 Hz at 0, 1 kHz at 64, 16 kHz at 112; flat from 120 to 139; high-pass above: 25 Hz at 140, 500 Hz at 192, 20 kHz at 255), the same resonance (Q up to 16 low-pass, 4 high-pass, by 112; above, the knob drives the filter), and on the bass track the same make-up gain as the low-pass closes below 1 kHz (up to +12 dB; here on the swept cutoff). With P2 at the centre it sounds as the stock filter does (a float model of the OS's filter on the same input: within −29 dB at a 125 Hz cutoff with full resonance and drive, −45 to −73 dB elsewhere, the same loudness). Each note sweeps its own filter |
| Attack | the OS's attack, for the volume and the filter's push alike |
| Decay | the OS's decay for both; the release follows it, so a note goes on decaying at the same rate once its key is up (a pluck: its length doesn't matter). 0 is the OS's shortest, 41 ms. From 250 (`hold_from`) the note holds at full level until the key is up, then releases in 41 ms (`hold_release`, the OS's release index 1) |
| Sustain **vibrato** | the LFO's pitch depth, squared: 0 to ±1 octave at 255 (`vib_max`): ±19 cents at 32, ±75 at 64, ±3 semitones at 128. The LFO is the engine's, at the speed and in the shape of the OS's LFO page (bytes 14 and 16): synced speeds follow the tempo and restart at play start, free speeds run from 62 s to 86 Hz; sine, triangle, square (a trill), saw, random, and the shapes that restart on each new note (not on legato): bell, triangle, square, saw, random, and saw (single), a drop from +depth to the note. Gyro gives none (the engine can't read the tilt). One LFO per track, in step with the OS's own LFO while notes sound (in silences the OS's runs on and the engine's waits). The OS's LFO keeps its own depth and target: aim it at P1 for PWM, and the vibrato shares its speed and shape |
| Release **sub/noise** | three zones: 0–85 no sub, 86–170 a square an octave down, 171–255 two octaves down, at 80 % of the saw (`sub_level`), locked to the oscillator. Across each zone the noise rises from none to 50 % (`noise_max`, squared: fine at the bottom). The noise is an analog generator's, not a bare digital one's: it rolls off from 6 kHz (−3 dB, `noise_tone`: 1.5 to 11 kHz) at 12 dB an octave to nothing at Nyquist (−10 dB from 10 to 15 kHz, −19 dB above), so it hisses without fizz, and its levels spread as a transistor's do (Gaussian); its loudness is the white noise's. Each voice has its own. As sub and noise come in the whole mix comes down by half their peak: a full sub adds weight and about 2 dB, not 5. A step lock across zones eases over about 9 ms |
| Level, pan | applied by the engine as on TE's engines: level × velocity × track gain × key gain before the filter (its drive sees the levels the OS's filter would), pan's balance after it |
| Glide, note style | the OS's: legato with portamento glides without a new note (the envelope and the filter's push carry on), mono steals |
| Arp track | the OS's arpeggiator takes the LFO page there, and hands the arp track the lead track's LFO words: the vibrato runs at the lead's LFO speed and shape. Its presets keep sustain at 0 |
| Top of the keyboard | from 5.5 kHz (about F8) the saws play their fundamentals and second harmonics (the third, from 16.5 kHz, is left out), the subs their fundamentals; from 11 kHz the fundamentals only. Below, PolyBLEP saws (C7: aliases 28 dB under the harmonics, near Nyquist) |
| Peak | about −11 dBFS per voice for a lead at level 200; −3 dBFS on the bass track at level 200 with a resonant low-pass below 1 kHz and its make-up gain, as with the OS's own filter (the tests keep under −6 dBFS) |
| CPU | per sample per voice (`opz cycles`): 86–91 with the filter flat, 123–128 filtering (the noise on, as the bench's release byte has it; about 12 less without), 147 in the worst block, every case within the target (budget: target 150, sustained 167, one block 188). Forced on copies: a resonant low-pass or high-pass with the sub and noise 132–135 (worst block 145); with a filter that never opens, the sub and noise, up to 153 at the top of the keyboard (worst block 175) |

Presets ([presets.json](presets.json)):

| Track | Presets |
|---|---|
| bass | `101 bass` (saw with the sub an octave down, a plucky sweep), `sub thump` (square two octaves down, dark), `acid` (saw, resonant, a short sweep, legato slides), `pwm bass` (a pulse swept by the OS's LFO on P1, the sub) |
| lead | `101 lead` (a 35 % pulse, held, light vibrato, legato glide), `pwm lead` (pulse-width modulation by the OS's LFO, held), `trill` (a held square, a square vibrato: a whole-tone trill at about 9 Hz) |
| arp | `101 pluck` (saw and square, resonant, short), `blip` (square, very short) |
| chord | `poly pad` (a PWM pulse, slow attack, long decay), `stab` (saw with the sub, a short sweep) |

Tests ([tests/](tests/)): `basic`, `wave` (P1 across its range, then the OS's LFO on it), `envmod` (P2 both ways at three
velocities, on a low-pass and a high-pass), `filter` (the filter page from low-pass to high-pass at three resonances,
bass track), `envelope` (plucks, hold, its release), `subnoise` (release across the zones, step locks between them),
`lfo` (sustain's depth, every shape, restarted shapes, a synced speed restarted at play), `chord`, `arp`, `legato`,
`clicks` (mono steals at high resonance, P1 and the zones moving under a held note, short held notes), `tail` (keys let
go and notes stolen below −30 dB: the fade after the filter ramps from the gain it had),
`latch` (step locks jumping every knob under held notes), `extremes`.

**Keep shön on a track of its own.** The OP-Z doesn't skip its track filter by the plug playing but by the last plug
switch on a voice of the track ([host.md](../../dev/docs/host.md#the-instrument-track-after-the-engine)). If another
engine plays on shön's track in some pattern of the project, after a pattern change the OS's filter can stay on over
shön's own: two filters, a doubled resonance, clicks as the cutoff moves. shön can neither see nor change it. If it
happens, pick another engine on that track, play a note, pick shön again and play, or restart the OP-Z (from the OS's
code, not yet tried: Q-Z18 in [open-questions.md](../../dev/docs/open-questions.md)).

Not yet played on an OP-Z.
