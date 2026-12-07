# Rules per engine kind

Open the section for the engine you're writing. Details and evidence: `dev/docs/engines.md`; what the OS does with
every parameter and the engine contract: `dev/docs/host.md`. `opz sim` checks the contract (probe renders) and fails
on a broken rule.

## All kinds

- Entry points: `initModule` (return non-zero; set `*memRequest`), `init`, `onNoteOn`, `onNoteOff`, and `render`
  (instruments) or `renderFX` (effects). The loader refuses an engine missing any of them.
- `params[0..17]` are Q31 words that may hold any value 0…`0x7FFFFFFF` and jump the whole range in one block: derive
  indices with shifts/clamps, never trust a range.
- **Who handles what** (the OS never applies pan or level): the engine reads **P1 and P2 every block** (never only at
  note-on: the LFO, knob moves on held notes and step locks arrive between notes) and applies **level
  (`params[11]`) and pan (`params[10]`)** itself. The host owns the envelope stages, the filter (`params[8]/[9]`,
  unless plug flag `0x04`), sends, portamento, LFO and note style: never read `params[6]`, `[7]`, `[12..17]`.
- Clear your state in `init`. Keep `init` short (interrupts are masked). `onNoteOff` is short and idempotent (it can
  be called repeatedly from the overload killer).
- `render`/`renderFX` may run while `onNoteOn` is half done: compute into locals, store indices last, clamp table
  indices in the render loop. Or mark the voice busy with `onNoteOn`'s first store and its end with the last (a
  compiler barrier, `__asm__ volatile("" ::: "memory")`, after the first and before the last) and have `render` skip a
  busy voice's block (`ph3` v14).
- An instrument's `onNoteOn` calls no OS callback but `getSample` and sets up only its own voice: the sequencer, the
  envelope callbacks, the rest, and work on data the track's voices share belong in `render` (SKILL.md, Gotchas;
  `opz sim` fails on the callbacks).
- Reach host tables (sine, filter coefficients, release) only through the callback table `cb` saved in
  `initModule`, never by address.

## Synth (bass, lead, arp, chord · trackmask `0xF0`)

- **Add** into `out` (64 interleaved stereo frames, 128 values) with saturation; never overwrite: all voices share
  the buffer.
- Read `pitch` (Q32 phase increment per sample) and `pitchSlope` **every block**: legato notes glide without a new
  `onNoteOn`. Keep phase maths in `uint32_t` (pitch can exceed `0x7FFFFFFF`).
- Use the host envelope: return at once when `env->stage == 0`; call
  `cb->updateParametersADSR(env, params[2], params[3], params[4], params[5])` **every block** with the raw words (it
  is the only place a note-off reaches the voice); multiply by `env->level` per sample. A voice is freed only when the
  envelope reaches stage 0, so own envelopes must still get there (and fade within ms in stage 5).
- **No clicks** (`ph3` v4 clicked on the OP-Z, not in the lab: a sequencer steals, kills and switches more):
  - The OS's release, steal and kill fades (stage 4, 5; ~7 ms) act where the engine applies `env->level`. Applied
    **before a nonlinearity** (a drive, a clip), they get squashed: the voice stops loud. Fade the output after it
    too, once the gate is off, down to 0 at the level the OS frees the voice (`0x0010624D`, −66 dB), including the
    block the voice goes idle in (stage 0 after `updateParametersADSR`: render it silent, not loud). On a mono track
    (bass always) every overlapping note steals.
  - Never switch an algorithm on a knob mid-note at once: fade the old one out over a block, start the new one from
    silence with its states set, fade it in.
  - A state kept at a per-block scale (a normalisation shift, a gain's whole octaves in a shift) must be rescaled
    when the scale moves, or it steps; ramp gains across the block from the last block's end, exactly
    ([dynamics.md](dynamics.md)).
  - A note latches all 18 bytes onto every sounding voice of its track: a step lock, or a pattern change putting
    another engine's sound on the tails. A drive jumping 60 dB in one block pops: ease it on sounding voices (a
    bounded step per block, never on a note's first block), and ramp every gain after a clip across the block
    (`ph3` v9).
  - Reset per-note states (filters, tone stacks: a voice is reused) in `render` on the note's first block, from a
    flag `onNoteOn` stores last. `render` can run while `onNoteOn` is half done: a reset stored after that flag
    lands mid-note, a click only the OP-Z makes (`ph3` v5).
  - A sounding grain (any per-note use of a table the track's voices share) keeps the version it started on to its
    end, the previous one kept meanwhile: switched mid-grain to a freshly computed one, it steps (`bonze` v8 clicked
    when P1 swept between distant vowels; v9 plays each grain's rise to its end).
- **Costly shared work in turns, one job a block.** Coefficients a track's voices share, recomputed all at once
  whenever a knob or the LFO moves them, make the worst block. Split them into jobs and run one a block, in turns
  while several are due (`bonze`: a vowel's three formants, then the five others one a block, the grains' rise half
  a block), so a sweep costs a steady few cycles more, never a spike, and still follows within a few ms. A note's
  first block may compute them all (the stage is timed per block, all voices together), in `render`, never in
  `onNoteOn` (`bonze` v9 froze the OP-Z there).
- **Level, pan, velocity** as TE's synths (`opz_dsp.h`): in `init` keep `opz_track_gain(track)`; in `onNoteOn`
  `amp = opz_mul_q31(opz_velocity_q31(velocity), track_gain)` and `gains.started = 0`; in `render`
  `opz_voice_gains(&s->gains, params, amp, opz_key_gain(pitch), &dl, &dr)`, then per sample
  `out[L] += y·gl`, `out[R] += y·gr`, `gl += dl`, `gr += dr`, and store `gl`/`gr` back. A full-scale oscillator then
  peaks at −8 dBFS at most (level 255, velocity 127, bass), about −13 dBFS on lead at level 200. Aim the engine at
  TE's median loudness on each track **at level 128** (within ±2 dB K; host.md § TE's synths' levels) with a fixed
  output gain after its DSP, and keep the presets' level bytes near 128 (TE's 71–179) so the knob keeps headroom.
- Filter only with plug flag `0x04` (then filter on `params[8]/[9]` yourself); otherwise the OS's track filter runs
  after you. The OS skips its filter by the last plug switch on the track, not by the plug playing: a `0x04` engine
  sharing its track with another engine across patterns can get the OS filter on top of its own after a pattern
  change. Its `doc` notes tell users to keep it on a track of its own (`ph3`). More than P1/P2:
  [extra-params.md](extra-params.md).
- **Presets: 4 per track slot, 16 in all** (slot 0 bass, 1 lead, 2 arp, 3 chord; indexes 0–3), each a distinct,
  playable sound named for what it is. Index 0 is applied when the track switches to the plug: the slot's most
  typical sound. Byte 17 = note style (0–85 poly, 86–170 mono, 171–255 legato).
  - **Sends** (bytes 6, 7; the app shows them in % of the knob): bass dry (FX1 0, FX2 at most 15 %: byte 38); lead,
    arp and chord always on both, by patch: FX1 (the delay by default) 40–60 % (bytes 102–153), FX2 (the reverb)
    15–40 % (38–102). Each slot's index 0 toward the top of both (FX1 ≥ 50 %, FX2 ≥ 30 %: bytes 128, 77).
  - **Lead index 0 is the engine's showcase:** the engines page plays it first (its **try**). Make it the engine's
    classic, most representative sound (supasaw: a trance supersaw lead; ph3: a 303 acid line), at its best.
  - Listen to each through the OP-Z's chain (`opz sim --chain`, or the lab) and keep them at a similar loudness.
- On the arp track bytes 13–16 are the OS's arpeggiator (speed, pattern, style, range; the track keeps them when a
  preset is applied): the engine just gets the notes it plays. In slot-2 (arp) presets write **127, 0, 0, 0** there
  (TE's 1/16, manual, style 1, range 0), never the LFO's 128, 100, 255, 0 (1/16T, down, style 6; `opz check` warns).
  Scenarios on `track arp` arpeggiate by default (`param lfo_depth 0` for plain notes).

## Drum (kick, snare, perc, sample · trackmask `0x0F`)

- Same output rule as synths: **add** into `out`.
- `pitch` is a fixed rate on drum tracks (1024 at standard tuning): the hit comes from the note in `onNoteOn`:
  `key = (note − 53) mod 24` selects one of 24 hits, `octave = floor((note − 53) / 24)`.
- Use the AHD envelope (`cb->updateParametersAHD`, positions in frames); note-off is ignored, the voice ends when the
  envelope does.
- The green page is the engine's: the drum envelope only takes the landmarks the engine computes, so attack…release
  may mean anything (`opz_ahd_layout` is one choice). More free routes (velocity, octave pages, play modes; not portamento):
  [extra-params.md](extra-params.md).
- Level, pan and velocity as synths, with `opz_voice_gains(..., OPZ_ONE, ...)` (no key tracking: `pitch` is the
  unity rate).
- Presets: slot 0 only.

## Effect (fx 1, fx 2 · trackmask `0x300`; tape `0x400` with `"tape": true`; master `0x800` with `"master": true`)

- **Write all 128 values of `out`** every block (whatever isn't written is silence). Read `in`, don't modify it.
- TE's conventions, which users expect: output the **wet signal only** (the OS adds each sending track's dry signal
  by the FX track's byte 12, dry level); `params[10]` (pan) is the **left/right balance of the return**
  (`opz_balance`: left `min(2(1−p), 1)`, right `min(2p, 1)`), not dry/wet; `params[11]` × `gain` is the output
  level. Apply both, but on FX1/FX2 the OS pins pan to centre and level to full (they have no mix page): only the
  track's LFO (targets pan, level) moves them, so never put an effect's own control on pan or level. On tape they
  are the track's bytes. The OS runs the FX track's filter and a DC blocker after you and adds the return at unity. Never read
  params 2–9 or 13–17.
- Big buffers: request what FX1 allows via `*memRequest` in `initModule` (up to 2 MB), and clamp by `track` in
  `init`: the device's pools are fixed (FX1 and tape 2 MB, FX2 256 KB, master 16 KB) and `mem` is only the pool of
  the track it runs on. The simulator logs a larger request than the track's pool as info (`-v`) and allocates
  exactly the pool, so an engine that forgets to clamp overruns it. Either track how much has been written and read
  the rest as silence, as the template does, or clear it in `init` as TE's FX2 reverbs do (interrupts masked; up to an
  FX2 pool). Never clear big pieces per block in `renderFX`: external memory's writes cost far more on the OP-Z than
  the simulator counts (`space`: 64 KB a block, over 1,000 cycles per sample).
- **The pool can turn to zeros between any two renders, without `init`:** a third STOP press makes the OS memset
  every FX pool in its sequencer task while effects render on (`dev/docs/host.md` § The FX pools). Keep pointers,
  positions and modes in the 200-byte state and only audio in the pool, or put a mark at each end of what the pool
  holds: while either is gone, output silence and touch nothing there; once both are, rebuild the control data (no
  bulk clear: it is zero) and start from rest (`engines/space` v11). `space` v10 kept its line pointers in its pool
  and stored to address 0 (a reboot). `opz crashcheck` zeroes the pool under every effect.
- Flags in `plug.flags`: `0x01` insert-type (dry level 0 after an old-project upgrade), `0x20` squares the sending
  tracks' sends (as TE's delay). Presets: only slot 0 index 0 is used; byte 12 = the effect's dry level (255
  send/return: the usual choice; 0 insert-like).
- Notes on an FX track are control input (`onNoteOn` may get `params == NULL`). More than P1/P2 (notes, FX timing,
  bend), FX1/FX2 and tape: [extra-params.md](extra-params.md).
- **Tape track** (`dev/docs/host.md` § Tape track): the same `renderFX` path with a separate `out` and the tape's
  smoothed params (no LFO, pan and level not pinned). Input = the tracks marked for tape at full level (never ducked).
  - **Two pages only:** P1, P2 (the OS always cues P2's centre and never P1's: flags `0x08`/`0x10` do nothing on the
    tape), filter, resonance; FX1 send, FX2 send, pan, level. No envelope or LFO page: bytes 2–5 and 13–16 come only
    from the preset. Hold track + the blue dial sets byte 17, the play mode: retrig, mono, gate (no loop on the tape,
    unlike the drums), which nothing else reads on the tape: a 3-way switch in thirds as its LED shows them
    (`((params[17] >> 23) * 3) >> 8`, as the OS lights the LED: 0–85, 86–170, 171–255; not the drums' `>> 29`
    quarters; `engines/gater`, `engines/buffer`); the red dial byte 12, the dry level.
  - **Add or replace:** the return is added to the mix. To replace the marked tracks, set the **ducker**
    (`sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), v)`, Q31): their dry signal and FX sends × (1 − v),
    from the **next** block, constant over it. Output `in × e × …` with `e` the value you set one block earlier and
    the marked tracks sound `in·(1 − e + e·…)`: no doubling. Ramp `v` (tens of ms). Muted tape (`gain` 0): ducker 0.
  - **The OS clears the ducker only at boot**, never on a plug switch: every tape engine writes it **every block**
    (0 if it only adds). The FX template does.
  - Selecting the plug calls `init`, then `onNoteOn(OPZ_NOTE_PLUG_SWITCH = 255, …)`: ignore notes above 127 (but an
    engine keeping its key in the FX timing sets the timing's flag first, on every note: it lights the key). Keys
    send 53–76 (`(note − 53) mod 24`: 14 white, 10 black). TE's tape: white keys start a loop, black keys set its length
    in the tape's **FX timing** (key 2 of index 10), which is saved with the pattern; a project's default is 5 (the third
    black key). Write the freeze byte (`OPZ_SEQ_TAPE_FREEZE`) = `!playing` every block, as TE's tape.
  - Let the tape's own sequencer drive the effect: notes on its steps reach `onNoteOn`/`onNoteOff` at their step and
    length, are saved with the pattern and edited with the step buttons; the key (row of a 24-row `"follow": "key"`
    table) picks what the note does (`engines/gater`). Don't keep a pattern in the state: it is lost at restart.
  - The tape return skips the drum/synth bus's soft clip (`x + (x − x³)/2`, +3.5 dB on quiet signals) that the dry
    signal goes through: a replacing effect matches the level by shaping its output the same way.
  - **CPU: as low as you can.** The tape runs untimed inside the OS's block, after the instruments; TE's own tape costs
    ~25 cycles/sample, ~185 while it loops, and TE's heavier effects put on the tape misbehaved
    (`dev/docs/cpu.md`). The FX budget (target 150, 200 at the worst) is a ceiling, not a goal: Q15 and 16 × 16 multiplies, loops
    specialised per variant, coefficients held unless they move, no buffer clearing (`engines/orbit`). Count the code
    too: the device runs each block on a cold code cache, ~0.75 cycles/sample more per distinct 32-byte line of code
    the block runs, so every key's worst block (a start, a switch, a note on a moving knob) must fit 200 with it
    (`buffer` v6–v8 reached 320 so and froze units): rare paths `cold` and out of line, a start in another block than
    its note's handling, heavy loops in asm (`buffer` v13, `dev/docs/cpu.md` § How the numbers are made).
  - Tests: scenarios on `track tape` with `tape TRACK…` (the marked tracks) and `chain on`; `expect ducker FROM TO MIN
    MAX`; crashcheck and cycles run a tape-only effect on track 10 with a moving sequencer. Proven on hardware with
    `gater` (H-R2); offer the user checklist #6 of `dev/docs/open-questions.md` for each new tape effect.

## Master track (`opz new NAME --kind fx --master` · trackmask `0x800` with `"master": true`)

`dev/docs/host.md` § Master; `engines/push` is the worked example. Proven on hardware (H-R1: `push` played on an
OP-Z's master); still offer checklist #9 of `dev/docs/open-questions.md` for each new master effect.

- **In place:** the OS calls `renderFX(params, bend, state, in, NULL, 0x7fffffff)` on the main mix, after FX1 and FX2
  and before its own master filter, DC blocker, compressor, level and drive. Read and write `in`; never touch `out`
  (address 0: a crash at every load of a project that picks the plug). What is left in `in` is the mix: no wet/dry.
- **One page:** P1, P2, filter, resonance. **P2 is the OS's drive**, applied after the engine: never read it (name it
  "drive" in `parameter_names`). Filter and resonance are the OS's master filter. No pan, level, LFO, envelope or notes
  (only the plug switch, note 255); the words are the smoothed bytes (~93 ms), `gain` is always 1.0.
- **P1 0 = bypass, bit for bit:** TE's chorus at 0 leaves the mix as it is, and 147 of 160 patterns seen hold 0.
  Return before touching `in` once the engine has settled (the template does), so choosing the plug changes nothing.
- **Preset:** slot 0 index 0 with P1 0 and the master bytes projects hold: `0, 0, 127, 127, 127, 255, 127, 127, 127,
  0, 127, 128, 0, 127, 182, 232, 128, 0` (bytes 14/15 drive the OS compressor; the template has them).
- **CPU: ≤ 116 cycles per sample in every block**, what TE's chorus costs there (P1 0 included: it has no branch);
  `opz cycles` judges master-only effects so, with two full-scale input cases (a dynamics effect's costliest paths);
  the OS's master stage adds 106–132 after it (`dev/docs/cpu.md` § Master). In the simulator a branch costs 5–9
  cycles: keep hot control code branch-free (`engines/push`'s band loop). Pool 16 KB at most; stack ≤ 1 KB (push measures in two 32-frame halves to keep its
  band buffers at 512 bytes).
- Slots: zoon offers master effects on master slots 2–10; slot 1 keeps TE's chorus so every project can go back.
- Tests: scenarios on `track master` (`input …`, or a `source` synth with `chain on` for the OS's whole chain);
  `expect unchanged` for the bypass; crashcheck and cycles run a master-only effect on track 11 with `out` NULL.
