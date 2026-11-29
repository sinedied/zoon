# buffer

A glitch multi-effect for the tape track, after dblue's Glitch: every key plays its own effect on the tracks marked
for tape, live or from notes on the tape's sequencer, from retrigger, roll, reverser, tape stop and scratch to delay,
gater, distortion, lofi and a random key. The tape's play mode says for how long: while the note lasts, or held until
the next one, restarted, carried on or looped. P1 and P2 mean what each effect needs; with no effect (the default,
and the first key) the marked tracks pass untouched.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags `0x10`: P2's centre cue). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: installed on an OP-Z (version 1); raise `engine_version` and `plug.version` with every binary change |
| Slot | 2 (50 KB; [dev/sdk/memory-slots.md](../../dev/sdk/memory-slots.md)) |
| Plug id | 62916, version 1 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Keys | an effect per key, the first (F) **off**; how long it plays is the **play mode** (below). The last note wins; a different key fades the playing effect out first. Delay, reverse delay and comb ring out after a gate note; any other key cuts their tail, F too |
| Play mode | the tape's note style (hold tape + the blue dial, byte 17, which nothing else reads on the tape): **gate** (the preset), **retrig**, **mono**, **loop** (below). buffer keeps the key it holds in its own state: it starts off when picked or after a restart, and a pattern change keeps the effect until its next note |
| P1, P2 | per key, below. Lengths are synced to the tempo (16ths, triplets T, dotted); a P1 or P2 step lock gives each step its own |
| Level | **dry/wet** while an effect plays: 0 the marked tracks as without tape, 255 only the effect. It is the tape **ducker**: buffer takes the marked tracks' dry signal away by that much and plays the effect in its place, so nothing doubles. With no effect playing the ducker is 0 and buffer returns nothing |
| Pan | the return's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the effect only (they don't touch the marked tracks while no effect plays) |
| Mute | muting the tape lets the marked tracks through, clean |
| Velocity | ignored |
| Memory | 1.5 MB of the tape's 2 MB pool (`memRequest`): a 5.9 s tape ring and a 3 s echo line, nothing cleared |
| CPU | `opz cycles` (cycles per sample; target 150, 200 at the worst): no effect 12; while an effect plays 40–133 by key and knobs, 174 in its worst block (a switch or a start: the fade's two returns). Per key below |

The keys (`keys` table in plug.json, one row per key, retunable in the lab; key = (note − 53) mod 24). The lower
octave replays the tape (the last seconds of the marked tracks), the upper one echoes and processes them:

| Key | Effect | P1 | P2 |
|---|---|---|---|
| F | **off**: the tracks pass | | |
| F# | **modulation**: chorus or flanger | rate 0.05 → 10 Hz | chorus, deeper to the left; flanger (centre), more feedback to the right |
| G | **delay** | time 1/64 → 1/2 | feedback 0 → 95 %, darker repeats |
| G# | **reverse delay**: each chunk echoed backwards | chunk 1/16 → 1/2 | feedback 0 → 95 % |
| A | **comb**: a pitched resonance | pitch C1 → C6 | feedback −95 % (hollow) → +95 % (ringing) |
| A# | **gater** | 0 **hold** (open while the note lasts), then rate 1/4 → 1/64, 255 **silence**; after its note a hold or a silence stays closed to the end of its step, so short notes chop | open 10 → 90 % (rates), edges from 1 ms to a swell |
| B | **tremolo/pan** | rate 1 bar → 1/32 | tremolo (left), half each (centre), auto-pan (right) |
| C | **distortion** (its loudness held) | the model by quarters: overdrive (Tube Screamer), distortion (ProCo RAT), fuzz (Big Muff), wavefolder; each bright (open) to dark (700 Hz) across its quarter | drive 0 → +60 dB past the signal's own level: 0 at the edge of breakup at any track level (the `drive` tweak; the wavefolder's half of it) |
| C# | **lofi** | bits 12 → 1, counted from the signal's own level: any level crushes alike, never to silence | sample rate 44.1 → 1 kHz |
| D | **ring mod** | 20 Hz → 4 kHz | glides over a bar: down 3 octaves (left) → none (centre) → up (right) |
| D# | **freq shifter** (mono) | feedback 0 → 90 % | shift −2 kHz → 0 (centre) → +2 kHz, finer near the centre |
| E | **filter sweep** over the note | sweep 1/16 → 4 bars | low-pass closing 15 kHz → 150 Hz (left), high-pass opening 20 Hz → 6 kHz (right); resonance grows towards each end |
| F | **retrigger**: the slice at the note's start, repeated | length 1/64 → 1/2 | pitch per repeat −12 → +12 st (centre none) |
| F# | **roll**: a repeat that keeps getting shorter | first repeat 1/32 → 1/4 | each repeat ×1 → ×½ (to 9 ms) |
| G | **reverser**: the last chunk, backwards, chunk after chunk | chunk 1/32 → 1 bar | speed ½× → 1× (centre) → 2× |
| G# | **shuffler**: slices of the last 8 played out of order | slice 1/64 → 1/4 | chaos: 25 % → every slice (centre), then reversed, double and half-speed slices too |
| A | **stretcher**: slow motion, the pitch kept | speed ½ → 1/16 | grain 10 → 150 ms |
| A# | **freeze**: the instant at the note's start, held | grain 20 → 500 ms | spread 0 → 1 s around it |
| B | **tape stop** | stop 1/32 → 2 bars | brakes late (left) → linear (centre) → early (right) |
| C | **backspin**: spun back, slowing to a stop | length 1/16 → 1 bar | speed 1× → 4× backwards |
| C# | **scratch**: back and forth behind the note's start | one stroke 1/2 → 1/32 | depth 5 → 200 ms |
| D | **pitch shift** | window 10 → 100 ms | −12 → +12 st (centre unison) |
| D# | **cloud**: grains from the last half second | grain 10 → 200 ms | pitch scatter 0 → ±12 st, up to half the grains backwards |
| E | **random**: an effect per note, held while it lasts | chance per note, never → always | seed: each value its own draws |

The play modes, and how to use them:

| Mode | A note… | Best for |
|---|---|---|
| **gate** (the preset) | plays its effect from its start to its end (a held key, or a step's length), then the tracks pass; echoes ring out | performing, as Glitch: hold keys live, or shape the glitches with step lengths |
| **retrig** | latches its effect until the next note; every note restarts it (a new capture), the same key included | switching by tapping, without holding; stutters that re-capture on every step |
| **mono** | latches its effect; a note for the effect already playing carries it on (no restart, no new capture, random keeps its draw); another key switches | setting a pattern's sound (lofi, distortion, delay, modulation) without steps restarting it: a repeated delay step keeps its echoes |
| **loop** | latches its effect and plays it again every N steps, N the note's length (1 to 64 steps): on the sequencer's steps while it plays, on the tempo while stopped; random draws again each time | one note as a rhythm: a 4-step tape stop stops every beat, a one-step retrigger stutters on every step, a 16-step filter sweep sweeps every bar |

In every latch mode F turns the effect off, and turning the dial to gate with no key held ends it. A key held in loop
plays as in retrig until its release measures its length. Latched for long, the capturing effects (retrigger, roll,
freeze, scratch) hold what they captured, which after a few seconds pauses the ring's recording until they end; the
one-shots (tape stop,
backspin, filter sweep, ring mod's glide) hold their end: a tape stop stays stopped until the next note. The
stretcher, which falls further behind live the longer it plays, jumps back to live (the grains crossfade) before the
ring would stop recording.

The knobs turn without clicks: a new delay time crossfades its taps (23 ms), the tape stop's, backspin's and filter
sweep's lengths change their speed, not where they are, every feedback ramps per sample, and a knob crossing a mode
(distortion's quarters, modulation's and filter sweep's centre) dips to the dry signal for ~7 ms and switches there.

Tweak (`plug.json` `"tweaks"`, live in the lab): `drive`, the distortion's drive at P2 255 past the signal's level, 12–72 dB (60).

CPU per key (`opz cycles` on a copy with the key held, steady by P1/P2 / worst block): retrigger 45–87 / 113, roll
45–61 / 110, reverser 54–70 / 156, shuffler 45–56 / 109, stretcher 52–74 / 92, freeze 51 / 92, tape stop 41–42 / 91,
backspin 41–42 / 90, scratch 61 / 101, pitch shift 40–106 / 113, cloud 40–100 / 114, modulation 97–109 / 149, delay
88–95 / 141, reverse delay 112–116 / 152, comb 112–113 / 153, gater 42–45 / 82, tremolo/pan 47 / 88, distortion by
model 96–106 (overdrive), 127–133 (distortion), 106–114 (fuzz), 97–105 (wavefolder) / 174, lofi 61–75 / 115, ring mod
52 / 93, freq shifter 130 / 170, filter sweep 104–118 / 158, random as the effect it draws. The stock `opz cycles`
cases: 12 without notes, 134 / 168 with notes switching effects every four blocks (in retrig: the cases' byte 17 is 0). Where these sit against TE's own: [dev/docs/cpu.md](../../dev/docs/cpu.md).

**Random** draws once when its note starts and holds the draw while the note lasts (latched: until the next note; in
loop, each time it plays again): with P1's chance an effect (each
row weighted by its `chance` column) with its own random P1 and P2, else nothing; an echo it drew rings out with its
own knobs. The draws follow the step the note starts on and P2, so a pattern plays the same glitches on every loop
(turn P2 for others); with the sequencer stopped each live press draws anew.

Each row: `type` (the effect: rearrange the keys in the lab), `chance` (random's weight) and `gain` (% to match
the dry loudness).

Preset ([presets.json](presets.json)): `buffer`, slot 0 index 0 (the only one the OP-Z applies on the tape): P1 128,
P2 128 (the centre: every effect's middle setting), pan 128, level 255 (only the effect while one plays), play mode
gate (160).

Tests ([tests/](tests/)): `basic` (retrigger, delay with its tail, tape stop, the dry signal between), `tape` (the 11
tape effects), `echoes` (modulation, delay, reverse delay and comb, with their tails), `processors` (the 7
processors), `random` (8 one-step notes, then a note of 8 steps holding its draw), `gater` (holds of
a quarter to two steps, P1 from the hold through the rates to the silence, silences), `switch` (effects back to back, the same key on consecutive steps, a tail
cut by F, off), `drywet` (in the OS chain: level 255, 128, 0, 255), `mute`, `stopped` (live keys, the
sequencer stopped), `extremes` (every key with P1 and P2 at 0, then 255, back to back), `slow` (40 BPM, the longest
lengths), `fast` (200 BPM, the shortest), `knobs` (knobs turned while effects play: the delay's time, modulation
and filter sweep across P2's centre, the tape stop's length, distortion through its four models, lofi's bits),
`modes` (retrig latching the reverser until F, mono carrying the distortion on, the dial to gate ending it, a gate
note, loop repeating the tape stop every two steps) and `latched` (the stretcher, freeze and retrigger latched for
5–15 s, then loop with the sequencer stopped, random drawing every three steps). Every other scenario plays gate, the
mode buffer had before the play modes: their goldens didn't move.

In the lab (`npm run lab`), the tape block has the play mode, the 24 keys named by the table and a 16-step
grid: put keys on steps, their length is the effect's (gate) or loop's cycle.

## How it works

- **Passing, then replacing.** With no effect playing buffer sets the ducker to 0 and returns nothing, so the marked
  tracks pass as without tape (the tape's filter and sends don't touch them). A note ramps the ducker to the level
  over 4 blocks while the return carries the dry signal, `shape(x) − shape((1 − e) x)` with `shape` the drum/synth
  bus's soft clip (`x + (x − x³)/2`): with the ducked dry signal through the bus it sums to the undisturbed one
  whatever the ducker's step (the OS applies a ducker one block late, constant over a block:
  [dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)). Once the ducker holds, the return crossfades into
  the effect over two blocks (2.9 ms, a smoothstep). A release crossfades back to the dry signal, then ramps the
  ducker to 0. A different key fades the playing effect out the same way first (latency: two blocks); the same key
  restarts in place.
- **The play modes** read the tape's byte 17 every block (`params[17] >> 29`, the zones of TE's drum sampler).
  Gate releases the effect with its note; the other three skip the release, so the effect stays until the next note.
  Mono turns a note for the effect playing into a carry-on (as the OS's resend of a held note). Loop measures the
  note's length at its release (samples to steps through the tempo's cached reciprocal, rounded) and counts the
  sequencer's step changes while it plays, or the tempo's steps from the note's start while stopped; at N it plays the
  key again as a note would, so random draws again and the capture is new.
- **The tape ring** records the marked tracks all the time (1 MB: 2¹⁸ frames, 5.9 s, both channels in a word, Q15)
  and every tape effect reads it. Retrigger, roll, reverser, shuffler and the varispeed effects (tape stop,
  backspin, scratch) read it through two playheads: a head that jumps hands its old position to the second one, which
  fades out over 128 samples (a smoothstep), so a slice edge never clicks. Whole frames at 1× are copied, anything
  else is interpolated. A stretcher, freeze, cloud or pitch shift plays two grains with triangle windows half a grain
  apart. An effect that holds old audio (retrigger, freeze…) stops the ring before it would overwrite it, past
  ~5.8 s.
- **The echo line** (512 KB, 3 s) is written only while an echo effect plays; its taps read nothing written before
  the effect started (the first echo comes a delay after the note), the send ramps over two blocks, and an echo's
  tail holds the ducker until it falls below −54 dBFS for 16 blocks after a whole echo.
- **Distortion**: ph3's three pedal models, plus a wavefolder. A peak follower (instant attack, 1.5 s release, from
  −50 dBFS) scales the input so its peaks reach 0.7, then the drive (P2, linear in dB, ramped per sample, at most half
  an octave per block) goes into the model:
  - **overdrive** (a Tube Screamer): the clean signal plus its part above 720 Hz times the drive − 1, soft clipped (the
    bass stays clean, the mids break up);
  - **distortion** (a ProCo RAT): its gain stage, the LM308's two-pole filter of the gain (a treble shelf at low gain,
    then a resonant hump moving down from 2 kHz to 400 Hz as it rises), in 32 bits from its scaled input on (one
    hand-written hardware loop on the device, the same bits as its C), then the clip and the diodes' knee;
  - **fuzz** (a Big Muff): two stages of √drive, a soft clip then a hard one, then its tone stack at noon (a 9 dB scoop
    around 870 Hz);
  - **wavefolder**: `sin(π/2 · drive · x)` unclipped (it folds on).

  Then the darkening (a one-pole low-pass), a DC blocker at 20 Hz, and the input's level back. An auto gain matches
  the effect's loudness to the input's: both through BS.1770's weighting (two high-passes at 38 Hz, a shelf +4 dB
  above 1.5 kHz) every fourth frame, at the output's level, averaged over ~190 ms (fast after a start or a model
  change, held below −54 dBFS). The drive and the tone change the sound, not the loudness: within ±2 LU over the four
  models, the whole darkening, every drive, from −40 to −3 dBFS on sines, saws and drums (the overdrive on a −3 dBFS
  saw −2.7 LU: the bus's own clip). A heavy drive still sustains. A gate fades it out below −60 dBFS, so 60 dB of
  drive doesn't raise the noise.
- **Lofi**: a peak follower (instant attack, ~190 ms release) sets the crusher's level, so P1's bits count from the
  signal and a quiet track crushes as much as a loud one. The input is scaled so that level is half scale, rounded to
  a multiple of 2^K by a mask (mid-tread: silence stays silent) and scaled back, on both channels at once.
- **Freq shifter**: Niemitalo's 90° allpass pair (four second-order sections each, the two chains as the two lanes of
  one vector register; in z⁻² so the even and odd samples run separate states), rounded multiplies (truncation left a
  DC that leaked the carrier at −30 dB), rotated by a sine from the OS's table. Image rejection ~−50 dB, noise
  ~−70 dBFS.
- **Filter sweep**: Zavalishin's trapezoidal state-variable filter in Simper's form, stable at any cutoff at the sample
  rate (`v1 = c² D ic1 + s c D v3`, `v2 = ic2 + g v1`, with `s, c = sin, cos (π f / fs)` and `D = 1 / (1 + k s c)`: one
  reciprocal per block), Q31 states, three 32 × 16 multiplies per channel.
- **Cost**: everything runs on frames as the Blackfin's 2 × 16 vectors (one instruction for both channels: an
  interpolation in three, the soft clip in six), with the host's copy of the same arithmetic for the simulator. One
  effect renders per block. Integers only, no division in the sample loop, nothing cleared.
