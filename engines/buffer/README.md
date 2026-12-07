# buffer

An insert multi-effect and glitch machine for the tape track, after dblue's Glitch: every key plays its own effect on
the tracks marked for tape, live or from notes on the tape's sequencer. The lower octave colours the sound (delay, modulation, gater,
distortion, lofi, filter…), the upper one cuts the tape (retrigger, roll, reverser, tape stop, scratch, slow…), with a
random key last. The tape's play mode says for how long: while the note lasts, to play glitches, or held until
the next one, restarted or carried on, to keep an effect on the pattern. P1 and P2 mean what each effect needs; with no effect (the default,
and the first key) the marked tracks pass untouched.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags `0x10`: P2's centre cue). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: installed on an OP-Z; raise `engine_version` and `plug.version` with every binary change |
| Slot | 2 (50 KB; [dev/sdk/memory-slots.md](../../dev/sdk/memory-slots.md)) |
| Plug id | 62916, version 13 (v2: the key map below, slow, the static filter, straight centres; v3: two-sided P2s on the delays, lofi, roll, freeze and scratch; v4: the delays' P2 ends only the repeats, no hard clipping, a Juno chorus, the gater's windows, a shuffler and a freeze that sound like themselves, no cloud; v5: the delays, the filter, the freq shifter and the fades cheaper, the same sound; v6: the output tamed: the blend through one soft clip, a limiter holding each effect to the tracks' peak, no jump at a start or an end; v7: no loop mode, the tape's dial has three; v8: the play modes in thirds, as the dial's LED; v9–v12: diagnostic builds for a freeze; v13: every key within 200 a sample in its worst block on the device's cold code cache, an effect starting the block after its note, the RAT in 16-bit lanes without the diodes' knee) |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Keys | an effect per key, the first (F) **off**; how long it plays is the **play mode** (below). The last note wins; a different key fades the playing effect out first. Delay, reverse delay and comb ring out after a gate note; any other key cuts their tail, F too |
| Play mode | the tape's note style (hold tape + the blue dial, byte 17, which nothing else reads on the tape): **retrig** (0–85), **mono** (86–170), **gate** (171–255, the preset: 255), in thirds as the dial's LED shows them (below; no loop on the tape). buffer keeps the key it holds in its own state: it starts off when picked or after a restart, and a pattern change keeps the effect until its next note |
| P1, P2 | per key, below. Lengths are synced to the tempo (16ths, triplets T, dotted); a P1 or P2 step lock gives each step its own |
| Level | **blend** while an effect plays, a crossfade from the marked tracks to the effect: 0 the tracks as without tape, 255 only the effect (not the effect's volume: the tracks fade out as it rises). It is the tape **ducker**: buffer takes the marked tracks' dry signal away by that much and plays the effect in its place, so nothing doubles. With no effect playing the ducker is 0 and buffer returns nothing. The delay, reverse delay, comb and modulation keep the signal in their effect (a comb or a chorus is its mix with the signal); the delays' P2 ends take it out: only the repeats. The dry signal and the effect are mixed before the bus's soft clip, as one signal: at any level the mix stays under full scale |
| Pan | the return's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the effect only (they don't touch the marked tracks while no effect plays) |
| Mute | muting the tape lets the marked tracks through, clean |
| Velocity | ignored |
| Memory | 1.5 MB of the tape's 2 MB pool (`memRequest`): a 5.9 s tape ring and a 3 s echo line, nothing cleared |
| CPU | on the device, its cold code cache counted (cycles per sample: simulated + 0.75 per distinct 32-byte line of code a block runs; 200 at the worst): 138–196 in a key's median block, 156–199 in its worst (v8: up to 321); `opz cycles` alone: 9.9 with no effect, 61–96 a key's mean, 72–114 its worst block. Per key below |

The keys (`keys` table in plug.json, one row per key, retunable in the lab; key = (note − 53) mod 24), laid out to be
remembered:

- **The lower octave colours the sound** (a multi-effect, best latched): echoes and modulation on F–B, tone on C–E.
- **The upper octave cuts the tape** (breaks, live or on steps), from its last seconds: repeats, slices and speed on
  F–B (the break kit), grains on C–D#.
- **A white key and the black key to its right are twins**: delay and reverse delay, modulation and tremolo, distortion
  and lofi, ring mod and freq shifter; retrigger and roll, reverser and shuffler, tape stop and backspin, stretcher
  and freeze (time slowed, or stopped), pitch shift and slow (the pitch alone, or with the time). Comb, gater, filter
  and scratch stand alone.
- **Off first, random last.** Every P1 is when (a length or a rate, synced; one way, the tape cues no centre on it)
  or which (the distortion's model, the gater's window), every P2 which way and how much: the tape cues its centre,
  which plays each effect plain (a single echo, a steady roll, the instant held…), its two sides two characters; the
  few one-way P2s (distortion, backspin, stretcher, slow) put a useful setting there too.

| Key | Effect | P1 | P2 |
|---|---|---|---|
| F (lower) | **off**: the tracks pass | | |
| F# | **comb**: a pitched resonance | pitch C1 → C6 | feedback −95 % (hollow) → +95 % (ringing) |
| G | **delay** | time 1/32 → 1 bar (centre a dotted 1/8) | a single echo at the centre; to either side first more feedback (to 60 % halfway, the signal at full), then the signal fades out as the feedback goes on to 90 %: only the repeats at each end (a dub throw; after the note the signal is back under them). Darker repeats (left), ping-pong (right: the input's mono sum to the left, the repeats crossed, so they bounce) |
| G# | **reverse delay**: each chunk echoed backwards | chunk 1/16 → 1/2 | as the delay: a single reversed echo at the centre, more feedback then only the reversed repeats to either side, darker (left) or ping-pong (right) |
| A | **modulation**: chorus or flanger | rate 0.05 → 10 Hz | chorus (left: a Juno's, a triangle sweeping its sides in antiphase, bending the pitch ±6 cents next to the centre to ±25 at the end, at any rate; its wet darkened); flanger (centre), more feedback to the right |
| A# | **tremolo/pan** | rate 1 bar → 1/32 | tremolo (left), half each (centre), auto-pan (right) |
| B | **gater**: the [gater](../gater/README.md) engine's windows, steps from the note's start | by tenths: **hold** (open while the note lasts), **1/2** (each step's first half), **3/2** (a hold, then the next step's first half); the same on the left side only, then the right only (the other side cut); **silence**. After its note a window plays its step out (a 3/2 the next step's half), then closes: to that step's end in gate mode (then the tracks pass: short notes chop), until the next note latched | edges: hard (1 ms) at the centre; a pumping swell to the left (at 0 rising over the whole window, falling over the whole closed part); a release tail to the right |
| C | **distortion** (its loudness held) | 4 models by quarters: overdrive (Tube Screamer), distortion (ProCo RAT), fuzz (Big Muff), wavefolder; each bright (open) to dark (700 Hz) across its quarter | drive 0 → +60 dB past the signal's own level: 0 at the edge of breakup at any track level (the `drive` tweak; the wavefolder's half of it) |
| C# | **lofi** | bits 12 → 1, counted from the signal's own level: any level crushes alike, never to silence | full rate at the centre (the bits alone), down to 1 kHz to either side: raw, aliasing (left), smoothed as a vintage sampler (right) |
| D | **ring mod** | 20 Hz → 4 kHz | glides over a bar: down 3 octaves (left) → none (centre) → up (right) |
| D# | **freq shifter** (mono) | feedback 0 → 90 % | shift −2 kHz → 0 (centre) → +2 kHz, finer near the centre |
| E | **filter** | 0–31 **static** (a DJ filter on P2), then a sweep over the note 1/16 → 4 bars | low-pass closing 15 kHz → 150 Hz (left), high-pass opening 20 Hz → 6 kHz (right), open at the centre; static: a mild bump, swept: resonance growing towards each end (the input down to −6 dB as it grows) |
| F (upper) | **retrigger**: the slice at the note's start, repeated | length 1/64 → 1 bar (centre 1/8) | pitch per repeat −12 → +12 st (centre none) |
| F# | **roll**: a repeat that keeps changing length | first repeat 1/32 → 1/2 (centre 1/8) | steady at the centre; each repeat shorter, to ×½ (left: a roll speeding up, to 9 ms), or longer, to ×2 (right: slowing down, playing on what followed the slice) |
| G | **reverser**: the last chunk, backwards, chunk after chunk | chunk 1/32 → 1 bar | speed ½× → 1× (centre) → 2× |
| G# | **shuffler**: slices of the last 8 played out of order, never a whole number of beats back (on a steady pattern it would sound as played) | slice 1/64 → 1/4 | chaos: 25 % of the slices jump, none backwards (left) → every slice, 1 in 4 backwards (centre) → more backwards, double and half-speed slices too (right) |
| A | **tape stop** | stop 1/32 → 2 bars | brakes late (left) → linear (centre) → early (right) |
| A# | **backspin**: spun back, slowing to a stop | length 1/16 → 1 bar | speed 1× → 4× backwards |
| B | **scratch**: back and forth behind the note's start | one stroke 1/2 → 1/32 | 50 ms deep at the centre, to 200 ms either side: smooth strokes (left), the crossfader closed on each pull back (right: a chirp) |
| C | **stretcher**: slow motion, the pitch kept | speed ½ → 1/16 | grain 10 → 150 ms |
| C# | **freeze**: the instant at the note's start, held | grain 20 → 500 ms | held at the centre (each grain from a random point up to half a grain before the note: a sustained sound, never a loop); spread in time over up to 1 s more (left), or in pitch (right: more and more grains an octave up, a fifth up or an octave down, a shimmer) |
| D | **pitch shift** | window 10 → 100 ms | −12 → +12 st (centre unison) |
| D# | **slow**: the tape slowed down, pitch and time, then held (a half-time break) | 0–36 at once, then a slide 1/16 → 2 bars (centre a beat) | how far down: 0 → −24 st (centre −12: half speed) |
| E | **random**: an effect per note, held while it lasts | chance per note, never → always | seed: each value its own draws |

The play modes, and how to use them:

| Mode | A note… | Best for |
|---|---|---|
| **gate** (the preset) | plays its effect from its start to its end (a held key, or a step's length), then the tracks pass; echoes ring out | performing, as Glitch: hold keys live, or shape the glitches with step lengths |
| **retrig** | latches its effect until the next note; every note restarts it (a new capture), the same key included | switching by tapping, without holding; stutters that re-capture on every step |
| **mono** | latches its effect; a note for the effect already playing carries it on (no restart, no new capture, random keeps its draw); another key switches | setting a pattern's sound (lofi, distortion, delay, modulation) without steps restarting it: a repeated delay step keeps its echoes |

In both latch modes F turns the effect off, and turning the dial to gate with no key held ends it. Latched for long, the capturing effects (retrigger, roll,
freeze, scratch) hold what they captured, which after a few seconds pauses the ring's recording until they end; the
one-shots (tape stop, backspin, the filter's sweep, ring mod's glide) hold their end: a tape stop stays stopped until
the next note. The stretcher and slow, which fall further behind live the longer they play, jump back to live (their
grains or heads crossfade) before the ring would stop recording.

The knobs turn without clicks: a new delay time crossfades its taps (23 ms), the tape stop's, backspin's, slow's and
the filter's lengths change their speed, not where they are, every feedback and the delays' share of the signal ramp
per sample, and a knob crossing a mode (distortion's quarters, modulation's and the filter's centre, the gater's
sides) dips to the dry signal for ~7 ms and switches there.

Tweaks (`plug.json` `"tweaks"`, live in the lab): `drive`, the distortion's drive at P2 255 past the signal's level, 12–72 dB (60); `margin`, how far an effect may peak over the tracks it replaces before the limiter holds it, 0–6 dB (0).

CPU per key on the device (v13; simulated cycles + 0.75 a sample per distinct 32-byte code line a block runs, its
cold code cache; a key's median block / its worst over the knobs moving, notes, a random walk, the pool zeroed and the
plug selected again, at level 200). Lower: comb 168 / 177, delay 155 / 184, reverse delay 156 / 169, modulation
191 / 198, tremolo/pan 153 / 156, gater 161 / 174, distortion by model 192 / 195 (overdrive), 196 / 199 (distortion),
182 / 192 (fuzz), 182 / 193 (wavefolder), lofi 163 / 189, ring mod 152 / 166, freq shifter 171 / 175, filter
167 / 194. Upper: retrigger 142 / 186, roll 142 / 187, reverser 149 / 193, shuffler 142 / 194, tape stop 141 / 186,
backspin 138 / 183, scratch 154 / 182, stretcher 157 / 188, freeze 164 / 187, pitch shift 150 / 192, slow 139 / 184,
random 149 / 188; switching keys 173 / 187; no effect 23 / 81. Counted so, v8's worst blocks reached 321 (the
distortion), 309 (the reverser), 260–280 (the delays, the freq shifter, the tape stop): v6–v8 froze units, CPU the
likeliest cause ([dev/docs/open-questions.md](../../dev/docs/open-questions.md), Q-buffer). The simulator alone (`opz cycles`): the
stock cases' notes switching effects 77 / 97 (v8: 121 / 151), every word jumping with notes 76 / 97 (v8: the freq
shifter at 175). Where these sit against TE's own: [dev/docs/cpu.md](../../dev/docs/cpu.md).

**Random** draws once when its note starts and holds the draw while the note lasts (latched: until the next note): with P1's chance an effect (each
row weighted by its `chance` column) with its own random P1 and P2, else nothing; an echo it drew rings out with its
own knobs. The draws follow the step the note starts on and P2, so a pattern plays the same glitches every time it
comes round (turn P2 for others); with the sequencer stopped each live press draws anew.

Each row: `type` (the effect: rearrange the keys in the lab), `chance` (random's weight) and `gain` (% to match
the dry loudness).

Preset ([presets.json](presets.json)): `buffer`, slot 0 index 0 (the only one the OP-Z applies on the tape): P1 128,
P2 128 (the centre: every effect's middle setting), pan 128, level 255 (only the effect while one plays), play mode
gate (255).

Tests ([tests/](tests/)): `basic` (retrigger, delay with its tail, tape stop, the dry signal between), `tape` (the 11
tape effects of the upper octave), `echoes` (modulation, delay, reverse delay and comb, with their tails), `processors` (the 7
processors), `random` (8 one-step notes, then a note of 8 steps holding its draw), `gater` (holds of
a quarter to two steps, a 1/2, a 3/2, a hold on the left, a 1/2 on the right, a silence, a 1/2 swelling and
releasing), `switch` (effects back to back, the same key on consecutive steps, a tail
cut by F, off), `drywet` (in the OS chain: level 255, 128, 0, 255), `mute`, `stopped` (live keys, the
sequencer stopped), `extremes` (every key with P1 and P2 at 0, then 255, back to back), `slow` (40 BPM, the longest
lengths), `fast` (200 BPM, the shortest), `knobs` (knobs turned while effects play: the delay's time, modulation
and the filter's sweep across P2's centre, the tape stop's length, distortion through its four models, lofi's bits),
`modes` (retrig latching the reverser until F, mono carrying the distortion on, the dial to gate ending it, a gate
note, mono at 150 and gate at 180 to check the thirds) and `latched` (the stretcher, freeze and retrigger latched
for 5–15 s, then random latched with the sequencer stopped), `slowdown` (slow at once, over a
beat, two octaves down, then latched 15 s through its jumps back to live), `djfilter` (the static filter latched,
P2 from the low-pass through the centre to the high-pass, then a sweep from there) and `sides` (v3's two-sided P2s,
each key at P2 left, centre and right: delay, reverse delay, lofi, roll, freeze, scratch; the delay held while P2
sweeps through the centre) and `throw` (the delays at P2's ends: only the repeats while the note lasts, silent until
the first, the signal back under them after it) and `headroom` (in the OS chain, a hot lead: the delay's repeats piled
on the signal, then its tail; the main mix stays under −0.2 dBFS, where v5 reached full scale). v2's key map moved the notes of
the scenarios with the effects: their renders differ only by the per-note random seeds and random's draws (proven on
a copy seeding as before).

In the lab (`npm run lab`), the tape block has the play mode, the 24 keys named by the table and a 16-step
grid: put keys on steps, their length is the effect's (gate).

## How it works

- **Passing, then replacing.** With no effect playing buffer sets the ducker to 0 and returns nothing, so the marked
  tracks pass as without tape (the tape's filter and sends don't touch them). A note ramps the ducker to the level
  over 4 blocks while the return carries the dry signal, `shape(x) − shape((1 − e) x)` with `shape` the drum/synth
  bus's soft clip (`x + (x − x³)/2`): with the ducked dry signal through the bus it sums to the undisturbed one
  whatever the ducker's step. The OS applies a ducker one block late and ramps the bus to it across that block from
  the one before ([dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)): `1 − e` follows the same ramp
  (up to v5 it took the new value at once, +1.9 dB for a few milliseconds at every start and end, a click of clipping
  on a hot mix). Once the ducker holds, the return crossfades into
  the effect over two blocks (2.9 ms, a smoothstep). A release crossfades back to the dry signal, then ramps the
  ducker to 0. A different key fades the playing effect out the same way first (latency: two blocks); the same key
  restarts in place. An effect starts, or restarts, the block after its note (1.45 ms): a block never runs both the
  note's handling and an effect's start (the device's costliest blocks, see Cost).
- **The play modes** read the tape's byte 17 every block, in thirds as the dial's LED shows them (the synths' note
  style's: 0–85, 86–170, 171–255; up to v7 the drums' quarters, which turned the LED's mono into gate).
  Gate releases the effect with its note; retrig and mono skip the release, so the effect stays until the next note.
  Mono turns a note for the effect playing into a carry-on (as the OS's resend of a held note). Up to v6 there was a
  loop mode (the key again every N steps), which the tape's dial doesn't offer.
- **The tape ring** records the marked tracks all the time (1 MB: 2¹⁸ frames, 5.9 s, both channels in a word, Q15)
  and every tape effect reads it. Retrigger, roll, reverser, shuffler and the varispeed effects (tape stop,
  backspin, scratch, slow) read it through two playheads: a head that jumps hands its old position to the second one, which
  fades out over 128 samples (a smoothstep), so a slice edge never clicks. Whole frames at 1× are copied, anything
  else is interpolated. A stretcher or pitch shift plays two grains with triangle windows half a grain apart (they
  read the same audio: their amplitudes sum to one); the freeze's grains read from random points, so theirs are half
  sines (their powers sum to one). An effect that holds old audio (retrigger, freeze…) stops the ring before it would overwrite it, past
  ~5.8 s.
- **The echo line** (512 KB, 3 s) is written only while an echo effect plays. P2's side picks what the delay and the
  reverse delay write back: the input and the darkened repeats (left), or the input's mono sum to the left channel
  only and the repeats crossed (right: each repeat changes side); a side change crossfades the two over a block,
  feedback included, so P2 sweeps through its centre without a step. The line holds half scale and a cubic soft limit
  as deep as the feedback keeps its repeats from piling up (at 90 % they saturate as a tape echo, never clip); the
  signal's share of the effect ramps per sample. Its taps read nothing written before the
  effect started (the first echo comes a delay after the note), the send ramps over two blocks, and an echo's
  tail holds the ducker until it has stayed below −54 dBFS for a whole echo (at least 16 blocks): the repeats of a
  delay longer than its note have gaps, which don't end it.
- **Distortion**: ph3's three pedal models, plus a wavefolder. A peak follower (instant attack, 1.5 s release, from
  −50 dBFS) scales the input so its peaks reach 0.7, then the drive (P2, linear in dB, ramped per sample, at most half
  an octave per block) goes into the model:
  - **overdrive** (a Tube Screamer): the clean signal plus its part above 720 Hz times the drive − 1, soft clipped (the
    bass stays clean, the mids break up);
  - **distortion** (a ProCo RAT): its gain stage, the LM308's two-pole filter of the gain (a treble shelf at low gain,
    then a resonant hump moving down from 2 kHz to 400 Hz as it rises), both channels in 16-bit lanes of one hardware
    loop (the gain split around the filter so a high drive adds no grit to quiet tails), then the clip. Up to v12 the
    filter ran in 32 bits, the channels one after the other, with the diodes' cubic knee after the clip: −35 to −50 dB
    from v13 once it drives, cleaner below the clip without the knee; `opz build --define DIST_RAT_FULL=1` builds it
    (34 a sample over the budget);
  - **fuzz** (a Big Muff): two stages of √drive, a soft clip then a hard one, then its tone stack at noon (a 9 dB scoop
    around 870 Hz);
  - **wavefolder**: `sin(π/2 · drive · x)` unclipped (it folds on).

  Then the darkening (a one-pole low-pass), a DC blocker at 20 Hz, and the input's level back. An auto gain matches
  the effect's loudness to the input's: both through BS.1770's weighting (two high-passes at 38 Hz, a shelf +4 dB
  above 1.5 kHz) on 16 frames of a block, the input and the effect each once every four blocks, averaged over
  ~190 ms (held below −54 dBFS). A start or a model change measures both on the same unheard blocks before it fades
  in, so it starts at its level. The drive and the tone change the sound, not the loudness: within ±2 LU over the four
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
- **Slow**: the varispeed heads glide in semitones (an exponential in the speed) from 1× to P2's depth over P1's
  length, then hold it, set on its rate exactly (the per-sample step falls short of it otherwise).
- **Filter**: in P1's first eighth the cutoff is P2's distance from the centre (a sweep from there goes on from it),
  with a mild fixed resonance; else it sweeps over the note. Zavalishin's trapezoidal state-variable filter in Simper's form, stable at any cutoff at the sample
  rate (`v1 = c² D ic1 + s c D v3`, `v2 = ic2 + g v1`, with `s, c = sin, cos (π f / fs)` and `D = 1 / (1 + k s c)`: one
  hardware division a block; `s` and `c` from the OS's sine table and the cutoff from a quadratic 2^x, within 3.5
  cents), Q31 states, the band-pass state into its two feedback products by its top 16 bits (both channels in one
  hardware loop).
- **Headroom**: the OS sums the bus (the ducked dry signal, through its soft clip) and the tape's return, then its
  master scales the mix by its level (+5 dB at 128) and clips: anything louder than the passthrough clips there before
  it reaches full scale. Three things keep the return under the passthrough's peak:
  - **One clip for the mix.** The return is `shape((1 − e) x + e y) − shape((1 − e) x)`: with the bus's own
    `shape((1 − e) x)` the main mix is the blend through one soft clip, as if the bus did it. Clipped apart
    and then summed (up to v5), the two passed full scale by up to 4 dB at a level under 255. At 255 nothing changes.
  - **A limiter** holds each effect, at full level, to the peak of the tracks it replaces: their peak over the last
    3–6 s, kept while an effect plays, an echo rings or the input is silent, plus the `margin` tweak (0 dB), never under
    −12 dBFS (no clip that low) nor over −0.9 dBFS. The effect's block is rendered before the return, so the limiter
    knows its peak in advance: the reduction ramps in across the block (the soft clip takes what the ramp's start
    lets through) and releases by 1/64 a block (~90 ms). It catches what piles up: a delay's repeats on the signal,
    a resonance, overlapping grains (the stretcher at its slowest peaked 7 dB over its input).
  - **Half scale inside.** The effects that add to the signal (the echoes, modulation, the filter's resonance, the
    freq shifter's feedback) render at half scale and the return doubles them (in its coefficient), so what they add
    reaches the clip whole instead of clipping inside; the freq shifter's feedback loop is soft-limited and a swept
    filter's input comes down as its resonance grows.

  On a hot mix through the OS's chain (the passthrough at −0.7 dBFS) no key passes full scale; v5 did at every start
  and in the delays' tails. Not reachable from the engine: tracks not marked for tape (they share the bus's clip, the
  return adds after it) and FX sends on marked tracks (the bus then holds less than the tape's input).
- **Cost**: everything runs on frames as the Blackfin's 2 × 16 vectors (one instruction for both channels: an
  interpolation in three, the soft clip in six), with the host's copy of the same arithmetic for the simulator. One
  effect renders per block. Integers only, no division in the sample loop, nothing cleared. The device runs a block
  from a cold code cache (the instruments' and the OS's code evict it): each distinct 32-byte line of code a block
  runs costs about 0.75 cycles a sample, so a block's code is kept short (rare paths out of line, a start apart from
  its note), and the effects' loops are Blackfin assembly with a C version that renders the same bits.
