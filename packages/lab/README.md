# zoon lab

The engine lab: play and tune an OP-Z engine in the browser before it meets an OP-Z. A dev tool (not shipped),
same stack and design language as the app (Vite + Lit + TS, [packages/app/DESIGN.md](../../packages/app/DESIGN.md)).

```bash
npm run lab            # http://localhost:5192
```

`http://localhost:5192/?engine=<name>` opens on `engines/<name>` (else on the engine played last); the URL follows the
picker, so a reload stays on the engine picked. The port is strict: a second `npm run lab` fails instead of taking
the next port, so open the running one.

It needs the WebAssembly toolchain once (macOS: `brew install llvm lld wasi-libc wasi-runtimes`;
[dev/sim/README.md](../../dev/sim/README.md)). Without it the page says what to install.

## What plays

The engine's real fixed-point C, linked with zoon's model of the OP-Z host (`dev/sim/src` + `dev/sim/wasm/websim.c`)
into one WebAssembly module (`npm run opz -- wasm <engine>`), run block by block in an AudioWorklet at 44.1 kHz. It is
the same code as opzsim, so the same bits (tests render scenarios both ways, with and without the OS chain, and compare
every sample): what the host model does is what you hear. That is the OS around the engine (envelopes, parameter
smoothing, LFO, voices, note styles, portamento) and the chain after it, always on: the track filter (skipped when
`plug.json` has flag `0x04`), the mixer, the FX1 and FX2 sends (squared with flag `0x20`) into the effects picked there
(delay and fdn reverb by default) and the master with its chorus,
so the output is the OP-Z's (opzsim's `chain on`; websim's `ws_chain` can still turn it off). Saving an engine's `.c`,
`.h` or `plug.json`, an SDK header or the host model rebuilds the module and swaps it into the running audio, keeping
the track, knobs, tweaks, chain settings and held notes (the page compiles it, so the audio thread only instantiates
it); a build error turns the status dot red and the last good build keeps playing.

## The page

Top to bottom, in one column on a phone:

- **Nav bar:** the engine picker (the engines of `engines/`, grouped synth, drum, fx, tape fx, master fx;
  empty groups are hidden; never the SDK templates, `dev/engines/test`, or `dev/engines/inactive`);
  one status dot for the build and the checks (green ok, neutral
  while building, yellow for engine-contract findings or ABI warnings, red for a failed build, ABI errors, the engine
  crashing (a WebAssembly trap or the call stack overflowing, also while it loads: on an OP-Z it reboots the unit) or
  a lab error (any other exception in the worklet: not the engine's; the lab loads the engine again with the
  current sound); click it for the details: compiler output, the ABI log, the contract's findings); the MIDI inputs;
  **panic** (also Esc: stop the loop, cut every voice and clear the delay and reverb tails). The first key press or click starts
  the audio; saving a source rebuilds (no buttons for either).
  The wordmark's letters and "lab" are centred on the line through the picker's text. Under 640 px the nav bar stays
  on one line: the brand, the status dot alone, panic and a menu: a compact sheet listing the engines under the same
  groups (tap one, or arrows and Enter; the current one marked), with the MIDI state at its foot (under 370 px the
  wordmark stands alone, without "lab").
- **The engine:** its name, with its status from the table in [engines/README.md](../../engines/README.md#status)
  (a solid pill: grey in development, yellow experimental, green released; matched by plug name, none without a row),
  its summary, its kind, version (`engine_version`; `plug.version` beside it when the two differ) and folder. Editing
  the table, `opz release` or a version raised in plug.json shows at once.
- **Tweaks** (folding, open at first; only for an engine with `plug.json` `"tweaks"`): hidden integer parameters read by
  the engine with `opz_tweak()` ([dev/sdk/README.md § Tweaks](../../dev/sdk/README.md#tweaks)), as knobs laid out as the
  tables' columns (in detents when a tweak has labels or few steps; a yellow dot marks one changed from plug.json).
  Under them, one line that never moves: the **snapshots** menu (the tweaks and tables, kept in this browser, lowercase
  names: click one to load it, × on the hovered row deletes it, "+ keep these tweaks" names the current ones; the
  current snapshot has the blue dot), reset, how many tweaks differ from plug.json ("3 changes") and **save as
  defaults**, which writes the current values into plug.json as the tweaks' defaults (the tables stay as they are):
  the constants the device build compiles in (run `opz sim`, `golden` and `cycles` after it: the device sound
  changed). Snapshots keep the tables too. The values follow plug.json: when it changes (an edit, a commit, another
  save), every tweak and cell you haven't moved takes its new value, live and on the next visit; the ones you moved
  stay, and count as changes.
- **Tables**, under the tweaks and above the OP-Z (folding, open at first; only for an engine with `plug.json`
  `"tables"`, [dev/sdk/README.md § Tables](../../dev/sdk/README.md#tables)): for each table the row it shows (a
  `"follow": "key"` table jumps to the drum key you play; ‹ › and the menu pick any row), that row's columns as knobs
  (labels, units, decimals; a yellow dot marks a cell changed from plug.json), reset row and reset table; under them
  how many cells differ and **save as defaults**, which writes the tables into plug.json (the tweaks stay as they
  are). Edits reach the engine live (`ws_table`), as tweaks do.
- **The OP-Z**, drawn after TE's top view (the production unit's key marks and top-edge prints, no name on it): the
  four encoders are P1 (green), P2 (blue), filter (yellow) and resonance (red) of the engine's track, with their value
  and name; the 14 white keys and the 10 numbered black keys play (lit while held, from any input); − and + change the
  octave (their mark lights while it is below or above 0); the other keys are drawn and do nothing. On a narrow screen the device keeps its size and its left side is cut off.
- **envelope, lfo, mix:** three rows of four knobs, each column under its encoder and in its colour, as the OP-Z's
  pages: attack, decay, sustain, release; LFO depth (off at 124–130), speed (synced below 128, free above), target
  and shape (detents through the eight targets and TE's twelve shapes: sine, triangle, square, saw, random, gyro
  free-running; bell, triangle, square, saw, random restarted at each note, marked ↻; saw (single), one ramp down);
  FX1 send, FX2 send, pan, level. The row names stay left of the knobs until the four knob columns leave no room for
  them. On the **arp** track the lfo row is the arpeggiator, as on the OP-Z (bytes 13–16,
  [dev/docs/host.md § Arpeggiator](../../dev/docs/host.md)): speed (off, 1/4 … 1/64), pattern (manual, up, down, up/down,
  down/up, random), style (1–6) and range (1–3 octaves); the track starts at TE's arp bytes 127, 0, 0, 0 (1/16,
  manual, style 1), and a page or preset still holding the LFO page's defaults there gets them too. Held keys
  arpeggiate from the sequencer clock, also while it's stopped.
- **Presets** (folding): the engine's presets for the track's slot as one-line chips (index, name); a click loads one
  (its 18 bytes and octave) and fills its chip until a knob changes the sound. **Write mode** (yellow): a chip takes the
  current sound over, keeping its name, and **+** opens a name field in the row (up to 11 characters, Enter saves) for a
  new preset at the slot's next free index (14 per slot), straight into the engine's `presets.json` through the dev
  server, in the file's own format; write mode turns off after each save. **Export all** downloads the whole
  presets.json.
- **FX** (folding): the send effects, tracks 8 and 9 of the OS chain. Each picks its effect from the OP-Z's list for
  that track (FX1: delay, reverb, dist, crush, fdn reverb, chorus; FX2 the same without delay; `ws_fx_model`), which
  loads the bytes a project gives it, except the tracks' defaults, which start at zoon's (as the app's engines page):
  FX1's delay with feedback 180 at 3/16, FX2's fdn reverb at 8.5 s with its tone at 12 kHz, its filter flat and a 23 ms
  pre-delay. Its knobs are P1/P2 by the effect's names, filter, reso, the sending tracks' dry
  level (byte 12), the FX timing where the effect uses it (the delay's time, 1/128 to 4 bars; the fdn
  reverb's pre-delay) and the track's LFO. No pan or level: the OS pins them at centre and full on FX tracks (only the
  LFO moves them). Each track's **reset** gives it its default back (FX1 delay, FX2 fdn reverb), with its bytes and
  timing. The picks are kept in
  this browser. Under TE's effects each picker lists the **zoon** effects of `engines/` the OP-Z offers on that
  track (trackmask `0x100` FX1, `0x200` FX2, or neither FX bit; never a tape-only effect, never the engine under
  test): one picked is linked into the module (`opz wasm … --fx1/--fx2 <fx>`, a rebuild the first time, rebuilt when
  it changes), runs in TE's effect's place (`ws_fx_engine`, its plug flags, its first preset's bytes, its P1/P2 by
  plug.json's names) and gets at most the track's pool, as on the OP-Z: FX1 2 MB, FX2 256 KB (the header shows what it
  asked for against the pool; an effect clamps by init's track).
- **Global** (folding): play (track, note style and portamento, or a drum engine's play mode: retrig, mono, gate,
  loop; velocity, pitch bend that springs back, octave), tempo and the project mixer (drum, synth, punch, master), the
  master track (11: chorus on P1, off at 0, drive, filter, resonance) and MIDI (which channels play).
- **Output** (folding, open at first): oscilloscope, spectrum, every voice's envelope over 4 s, peak and RMS meters
  (dBFS, exact Q31). The scope is normalized: it follows the signal's peak (up at once, down over about a second) and
  draws it to fill its height, never smaller than it is (full scale is drawn as it is) and at most +40 dB louder, the
  gain beside its name; the meters stay absolute. Under the meters, their details: **peak** (the highest sample,
  dBFS, red once it clipped), **rms** (both channels, silence left out: 100 ms below −70 dBFS) and the loudness in
  **LUFS** as ITU-R BS.1770 / EBU R128 measure it (K-weighted: **s**hort-term over 3 s, **i**ntegrated, gated at
  −70 LUFS then 10 LU under its mean; under −70 LUFS reads −∞), all measured on the worklet's exact output; **reset** starts the peak, the rms
  and the integrated loudness over (they run from the audio's start until then). Docked, they show when the meters
  have room (not on a phone). A line of toggles above them shows or hides each viewer (a hidden one isn't drawn; the
  envelopes are off at first), and **dock** pins the output to the bottom of the window, always in view while you scroll: one
  row (the viewers 16 % of the window's height, 64 to 180 px; the captions inside the canvases, no voice list), the
  section gone from the page until **undock**. The
  viewers and the dock are kept in this browser.

**An effect engine** (kind `fx`) is tested in place, with the page reordered around it: its name, summary and tweaks;
then its FX block, without a title as the OP-Z for a synth: the engine on FX1 or FX2 (marked with the blue dot; a switch
moves it; its P1/P2 by plug.json's names, filter, reso, dry level, FX timing and LFO; the other track keeps its picker
and reset); then **Presets** (slot 0; index 0 is marked "default": the only one the device applies, when the plug is
picked); then **Synth**, its source, which plays in the lead track's place so the lead's sends feed it. The source is
one line: **synth** or **loop**, then the synth's picker, or the loop's controls and knobs:

- **synth**: a synth of `engines/` (supasaw at first) on the lead, played by the keys and drawn on the OP-Z with its
  rows under the line; its FX send to the tested track starts at full. The dev server links it into the effect's module
  (`opz wasm <fx> --source <synth>`, `<fx>+<synth>.wasm`) and rebuilds it when either engine changes.
- **loop**: **play** and **stop** (also Space, whatever has the focus but a text field), a picker of what it plays, **file…**, then a **gain** knob (−24 to +6 dB, clipped
  at full scale; kept with the source: a mix as quiet as inside the OP-Z, or hotter) and the lead's mix (sends, pan,
  level), all in the line (it wraps on a narrow screen). The picker lists zoon's own groove (kick, snare, hats, bass and
  chord stabs over Am F C G, two bars at the tempo, deterministic), the WAV/AIFF files of
  [`packages/lab/loops/`](loops/) (gitignored: your own; the first one by name plays until another is picked, the pick is
  kept in this browser; adding, removing or saving a file there updates the picker live, and the loop when it is the
  file playing) and a file dropped anywhere on the line (it shows where it drops; dropped while the synth plays, the
  source turns to the loop) or chosen with **file…** (this visit only). Every file is decoded, its first 60 s resampled
  to 44.1 kHz; one chosen before the audio started plays once it starts. It plays through `ws_loop_input`. For master
  effects, the loop's play and stop also drive the sequencer transport, so effects that listen for Play (such as
  vinyl's crackle) follow the loop.

Then Global and Output as for any engine. An effect on the **tape** or the **master** has its own block in the FX
block's place (below), and FX1 and FX2, which keep their built-in effects, fold in their own **FX** section between
Synth and Global (closed at first).

**An effect on the master** (trackmask with `0x800`) gets a **master** block: master's one page, P1 the engine's, P2 the
OS's drive after it (the engine never reads it), the master filter and resonance; the source plays into the main mix,
without a send.

**An effect for the tape track** (trackmask with `0x400`; a tape-only one plays nowhere else) gets a **tape** block:
the tape's two pages as on the OP-Z
(P1 and P2 by plug.json's names, filter, reso; FX1 send, FX2 send, pan as the return's balance, level: no LFO, no dry
level), **sequencer** (the play key: tempo-synced effects lock to step and tick while it plays, `ws_transport`),
the **ducker** the engine sets (`ws_tape_ducker`;
[dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)), the tape's 24 keys (MIDI 53–76, named by the engine's
tables: a 24-row `"follow": "key"` table names every key, else a 14-row table the white keys and a 10-row one the
black; the player's keys still play the source, and the tables section follows the tape key tapped), and the tape's
**16-step grid** (`ws_tape_step`), as the OP-Z's sequencer on the tape track: a click puts the last tapped key in a
step, again empties it, **fill** and **clear** do every step, **reset** gives the grid plug.json's `"pattern"` back
(empty without one; gater's is the classic trance gate: retrig, retrig, hold, silence, four times, white keys 8, 8, 1
and 7) and **save as default** writes the grid there (both off while the grid is the pattern); each step plays its key
for one step while the sequencer runs, the playhead lit. The grid and the key are kept per engine (a grid kept from
before patterns, still the trance gate, takes the engine's pattern). The source sends nothing to
FX1/FX2: on tape it is marked instead (always: the source synth or the loop feeds the tape and is ducked by it).

The **engine contract** in the status popover is what opzsim warns about, from its probe renders of the first notes:
the envelope not updated, velocity, P1, P2, level, pan or pitch doing nothing, the filter read without flag `0x04`,
OS-handled bytes read.

Every control is a knob: drag up or right (Shift: fine), the wheel, or the arrows, Page Up/Down, Home and End when
focused; double click resets it. The wheel turns a knob unless the page was scrolling (in the last 0.4 s): then the
page scrolls on past it; a knob the wheel is turning keeps it until the wheel rests. Which sections are open, the
output's viewers and dock, the tempo, mixer, FX timing and effects and an effect's source (and the loop picked) are kept
in this browser, the track, bytes, tweaks, octave and snapshots per engine.

The readouts follow OS 1.2.45 ([dev/docs/host.md](../../dev/docs/host.md)): the LFO's target and shape zones, its depth and
speed laws ([packages/core/src/play/params.ts](../core/src/play/params.ts)). Tracks start with TE's "no LFO" bytes (depth 128, speed
100, target 255, shape 0).

## Playing

| | |
|---|---|
| Computer keyboard | white keys on A S D F G H J K L ; ' (A = F, the OP-Z's first key, to ' = B); black keys above them: W E R (F# G# A#), Y U (C# D#), O P [ (F# G# A#); Z and X octave down and up; Esc all notes off; Space plays and stops an effect's loop source. Notes play at the velocity knob's value (Global; 100 by default, the OP-Z's default step), or 127 with shift held (an accent on engines that accent above 100). By physical position (`KeyboardEvent.code`), so any layout works, the hint under the OP-Z naming its keys (read in Chrome and Edge, learned from the keys pressed elsewhere); the keys play whatever has the focus, except a text field; keys held when the page loses the focus are released (MIDI notes and the effects' tails go on) |
| Mouse, touch | the keys (slide across them; with shift held, at velocity 127), the encoders and knobs |
| MIDI | asked for when the page loads; every input plays, devices plugged in later too (the OP-Z first in the nav bar). Notes on the channel of the track the keys play (the OP-Z sends track n on channel n: 6 = lead; for an effect under test, the lead's, where its source synth plays), or every channel; the encoders' CCs 1–16 move the matching knobs of that track and of FX1/FX2 (channels 9, 10); pitch bend ±200 cents. Nothing is ever sent to the device |

## Layout

| Path | |
|---|---|
| [scripts/engine-plugin.ts](scripts/engine-plugin.ts) | dev-server side: engine list (with each engine's status), `opz wasm` builds (an effect with its source synth linked in too), watching, `lab:build` events, writing plug.json (save as defaults) and presets.json (write mode), the loops folder's files (`lab:loops` when it changes) |
| [src/audio/](src/audio/) | the AudioWorklet, the page's audio host, AIFF decoding (`audiofile.ts`) and the meters' levels (`levels.ts`: peak, RMS, loudness) |
| [src/model/](src/model/) | pure logic: the nav bar's brand placement, MIDI routing, tweaks, tables, the loops folder (which file plays), the scope's gain, the status dot, the contract's messages (unit-tested) |
| [../core/src/play/](../core/src/play/) | shared with the app's player (`@zoon/core/play/*`), pure: parameters, keys, knobs, the device's geometry, presets (writing, the file format), the tape's grid |
| [../app/src/audio/](../app/src/audio/) | shared with the app's player (`@zoon/app/audio/*`): the module's API and WASI imports (`websim.ts`), the loop (`loop.ts`: the groove, a file), what an exception in the worklet means (`errors.ts`) |
| [src/lab.ts](src/lab.ts), [src/state.ts](src/state.ts) | the controller and the store (kept per engine in localStorage) |
| [src/components/](src/components/) | `lab-app` (the page, keyboard play), `oz-opz` (the SVG OP-Z, shared with the app: `@zoon/app/components/oz-opz.ts`), `lab-knob` and the app's `knob-gesture` (every knob and encoder), `lab-rows`, `lab-tweaks`, `lab-fx`, `lab-source` (an effect's source), `lab-global`, `lab-presets`, `lab-scope` (the output, its viewers and dock), `lab-log` (the status popover) |
| [src/services/](src/services/) | the dev server's API, Web MIDI (every input, hot-plug) |
| [src/assets/](src/assets/) | the zoon wordmark, light and dark |
| [loops/](loops/) | your own loops for an effect's loop source (gitignored but for its README) |

Tests: `npm test` (the model, the knobs and the wheel's scroll latching, MIDI hot-plug, preset writing, the plugin
(each engine's status by its plug name), FX1/FX2's lists and reset, the loop and AIFF decoding, the meters' levels (EBU Tech 3341's loudness cases, the
RMS leaving silence out, reset), the controller (a build loaded once, a stale one dropped, MIDI
routed to an effect's source, focus loss, a loop file chosen before the audio, the loops folder's first file, the one
picked, the groove and a dropped file, a worklet that takes bytes only), the loops folder's listing and serving, what
is kept (the loop picked, the output's dock and viewers), the
errors that count as a crash, and the WebAssembly build against opzsim, panic, the effects' bytes, a source synth and
two builds of one effect at the same time included; CI runs them with wasi-sdk),
`npm run test:e2e:lab` (Playwright, in Chromium and, for the phone's menu, WebKit; CI runs the Chromium project: a
engine's status and version show, a note moves the meters, no
audio/rebuild/monitor/MIDI buttons, the keys play while a knob or the picker has the focus, A plays F, Z/X change the
octave, the encoders and knobs set bytes, FX1/FX2's pickers and reset, the output's viewers and its dock (remembered),
the meters' details and their reset, an effect under test (the sections' order, the FX1/FX2 switch, the synth and loop sources in one line, the loop played
and stopped, a file of `packages/lab/loops` added live, picked and played, the folder's first one at first, a file dropped
on the source's line, its presets), an effect on the master (its block on top, FX1/FX2 in their own folding section,
the source switch's halves joined), Space playing and stopping the loop, an effect for the tape (its two pages, FX1/FX2 in their folding section, the tape
keys, the step grid and its playhead, the sequencer, the ducker), the
arp track's page and a held
key repeating, a 390 px phone keeps the nav bar on one line with a compact menu listing the engines by kind and the
encoders in view without scrolling sideways, and on a temporary copy of an engine (`engines/zz-e2e-*`, removed after)
the tweak line stays put, the snapshots menu keeps, loads and deletes in lowercase with × on the hovered row only, and
write mode writes presets.json and turns off). `npx playwright install webkit` once for the WebKit run. `node
packages/lab/scripts/screenshot.ts DIR [engine-id]` writes desktop, nav, opz, global, arp-page, mobile, mobile-burger,
snapshots-menu, presets, presets-write, presets-after-save, menu-phone, fx-section, fx-mode, fx-mode-top, fx-mode-loop
and output-dock PNGs while `npm run lab` runs (the engine's own files are never written; the engine needs tweaks for
the snapshots menu: `engines/bonze`).
