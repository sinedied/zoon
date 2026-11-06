# op-zoo bench

The engine workbench: play and tune an OP-Z engine in the browser before it meets an OP-Z. A dev tool (not shipped),
same stack and design language as the app (Vite + Lit + TS, [app/DESIGN.md](../../app/DESIGN.md)).

```bash
npm run bench          # http://localhost:5192
```

It needs the WebAssembly toolchain once (macOS: `brew install llvm lld wasi-libc wasi-runtimes`;
[dev/sim/README.md](../sim/README.md)). Without it the page says what to install.

## What plays

The engine's real fixed-point C, linked with op-zoo's model of the OP-Z host (`dev/sim/src` + `dev/sim/wasm/websim.c`)
into one WebAssembly module (`npm run opz -- wasm <engine>`), run block by block in an AudioWorklet at 44.1 kHz. It is
the same code as opzsim, so the same bits (tests render scenarios both ways, with and without the OS chain, and compare
every sample): what the host model does is what you hear. That is the OS around the engine (envelopes, parameter
smoothing, LFO, voices, note styles, portamento) and the chain after it, always on: the track filter (skipped when
`plug.json` has flag `0x04`), the mixer, the FX1 delay and FX2 fdn reverb sends (squared with flag `0x20`) and the master,
so the output is the OP-Z's (opzsim's `chain on`; websim's `ws_chain` can still turn it off). Saving an engine's `.c`,
`.h` or `plug.json`, an SDK header or the host model rebuilds the module and swaps it into the running audio, keeping
the track, knobs, tweaks, chain settings and held notes; a build error turns the status dot red and the last good
build keeps playing.

## The page

Top to bottom, in one column on a phone:

- **Nav bar:** the engine picker (the engines of `engines/`, grouped synth, drum, fx; a kind without an engine has no
  group; never the SDK templates or `dev/test-engines`); one status dot for the build and the checks (green ok, neutral
  while building, yellow for engine-contract findings or ABI warnings, red for a failed build, ABI errors, the engine
  crashing (a WebAssembly trap: on an OP-Z it reboots the unit) or a bench error (any other exception in the worklet:
  not the engine's; the bench loads the engine again with the current sound); click it for the details: compiler output,
  the ABI log, the contract's findings); the MIDI inputs; **panic** (every voice cut and the delay and reverb tails
  cleared: `ws_panic`). The first key press or click starts the audio; saving a source rebuilds (no buttons for either).
  The wordmark's letters and "bench" are centred on the line through the picker's text. Under 640 px the nav bar stays
  on one line: the brand, the status dot alone, panic and a menu: a compact sheet listing the engines under the same
  groups (tap one, or arrows and Enter; the current one marked), with the MIDI state at its foot (under 370 px the
  logo's single dial replaces the wordmark).
- **The engine and its tweaks:** the engine's name and summary, its kind and folder on the left; on the right the
  **tweaks**, hidden integer parameters from `plug.json` `"tweaks"` read by the engine with `opz_tweak()`
  ([dev/sdk/README.md § Tweaks](../sdk/README.md#tweaks)), as knobs in four columns (in detents when a tweak has labels
  or few steps; a yellow dot marks one changed from plug.json). Under them, one line that never moves: the **snapshots**
  menu (kept in this browser, lowercase names: click one to load it, × on the hovered row deletes it, "+ keep these
  tweaks" names the current ones; the current snapshot has the blue dot), reset, how many tweaks differ from plug.json
  ("3 changes") and **save as defaults**, which writes the current values into plug.json as the tweaks' defaults: the
  constants the device build compiles in (run `opz sim`, `golden` and `cycles` after it: the device sound changed).
- **The OP-Z**, drawn after TE's top view: the four encoders are P1 (green), P2 (blue), filter (yellow) and resonance
  (red) of the engine's track, with their value and name; the 14 white keys and the 10 numbered black keys play (lit
  while held, from any input); − and + change the octave (their glyph lights while it is below or above 0); the other
  keys are drawn and do nothing. On a narrow screen the device keeps its size and its left side is cut off.
- **envelope, lfo, mix:** three rows of four knobs, each column under its encoder and in its colour, as the OP-Z's
  pages: attack, decay, sustain, release; LFO depth (off at 124–130), speed (synced below 128, free above), target
  and shape (detents through the eight targets and TE's twelve shapes: sine, triangle, square, saw, random, gyro
  free-running; bell, triangle, square, saw, random restarted at each note, marked ↻; saw (single), one ramp down);
  FX1 send, FX2 send, pan, level. The row names stay left of the knobs until the four knob columns leave no room for
  them. On the **arp** track the lfo row is the arpeggiator, as on the OP-Z (bytes 13–16,
  [dev/docs/host.md § Arpeggiator](../docs/host.md)): speed (off, 1/4 … 1/64), pattern (manual, up, down, up/down,
  down/up, random), style (1–6) and range (1–3 octaves); the track starts at TE's arp bytes 127, 0, 0, 0 (1/16,
  manual, style 1), and a page or preset still holding the LFO page's defaults there gets them too. Held keys
  arpeggiate from the sequencer clock, also while it's stopped.
- **Presets** (folding): the engine's presets for the track's slot as one-line chips (index, name); a click loads one
  (its 18 bytes and octave) and fills its chip until a knob changes the sound. **Write mode** (yellow): a chip takes the
  current sound over, keeping its name, and **+** opens a name field in the row (up to 11 characters, Enter saves) for a
  new preset at the slot's next free index (14 per slot), straight into the engine's `presets.json` through the dev
  server, in the file's own format; write mode turns off after each save. **Export all** downloads the whole
  presets.json.
- **FX** (folding): the send effects, tracks 8 and 9 of the OS chain, starting at the project defaults: FX1 delay
  (with its FX timing, 1/128 to 4 bars, default 3/16) and FX2 fdn reverb (with its pre-delay, the same FX timing). An
  effect engine takes the FX1 or FX2 page, and the lead track's sends feed it.
- **Global** (folding): play (track, note style, portamento, velocity, pitch bend that springs back, octave; an
  effect's input), tempo and the project mixer (drum, synth, punch, master), the master track (11) and MIDI (which
  channels play).
- **Output** (folding, open at first): oscilloscope, spectrum, every voice's envelope over 4 s, peak and RMS meters
  (dBFS, exact Q31).

The **engine contract** in the status popover is what opzsim warns about, from its probe renders of the first notes:
the envelope not updated, velocity, P1, P2, level, pan or pitch doing nothing, the filter read without flag `0x04`,
OS-handled bytes read.

Every control is a knob: drag up or right (Shift: fine), the wheel, or the arrows, Page Up/Down, Home and End when
focused; double click resets it. Which sections are open, the tempo, mixer and FX timing are kept in this browser, the
track, bytes, tweaks, octave and snapshots per engine.

The readouts follow OS 1.2.45 ([dev/docs/host.md](../docs/host.md)): the LFO's target and shape zones, its depth and
speed laws ([src/model/params.ts](src/model/params.ts)). Tracks start with TE's "no LFO" bytes (depth 128, speed
100, target 255, shape 0).

## Playing

| | |
|---|---|
| Computer keyboard | white keys on A S D F G H J K L ; ' (A = F, the OP-Z's first key, to ' = B); black keys above them: W E R (F# G# A#), Y U (C# D#), O P [ (F# G# A#); Z and X octave down and up; Esc all notes off. By physical position (`KeyboardEvent.code`), so any layout works; the keys play whatever has the focus, except a text field |
| Mouse, touch | the keys (slide across them), the encoders and knobs |
| MIDI | asked for when the page loads; every input plays, devices plugged in later too (the OP-Z first in the nav bar). Notes on the engine track's channel (the OP-Z sends track n on channel n: 6 = lead), or every channel; the encoders' CCs 1–16 move the matching knobs of that track and of FX1/FX2 (channels 9, 10); pitch bend ±200 cents. Nothing is ever sent to the device |

## Layout

| Path | |
|---|---|
| [scripts/engine-plugin.ts](scripts/engine-plugin.ts) | dev-server side: engine list, `opz wasm` builds, watching, `bench:build` events, writing plug.json (save as defaults) and presets.json (write mode) |
| [src/audio/](src/audio/) | the AudioWorklet, the module's API and WASI imports (`websim.ts`), the page's audio host |
| [src/model/](src/model/) | pure logic: parameters, keys, knobs, the device's geometry, the nav bar's brand placement, MIDI routing, tweaks, presets (writing, the file format), the status dot, the contract's messages (unit-tested) |
| [src/bench.ts](src/bench.ts), [src/state.ts](src/state.ts) | the controller and the store (kept per engine in localStorage) |
| [src/components/](src/components/) | `wb-app` (the page, keyboard play), `wb-opz` (the SVG OP-Z), `wb-knob` and `knob-gesture` (every knob and encoder), `wb-rows`, `wb-tweaks`, `wb-fx`, `wb-global`, `wb-presets`, `wb-scope`, `wb-log` (the status popover) |
| [src/services/](src/services/) | the dev server's API, Web MIDI (every input, hot-plug) |
| [src/assets/](src/assets/) | the op-zoo wordmark, light and dark |

Tests: `npm test` (the model, the knobs, MIDI hot-plug, preset writing, the plugin, and the WebAssembly build against
opzsim, panic included), `npm run test:e2e:bench` (Playwright, in Chromium and, for the phone's menu, WebKit: a note
moves the meters, no audio/rebuild/monitor/MIDI buttons, the keys play while a knob or the picker has the focus, A plays
F, Z/X change the octave, the encoders and knobs set bytes, FX in its own section with the fdn reverb alone, the arp
track's page and a held key repeating, a 390 px phone keeps the nav bar on one line with a compact menu listing the
engines by kind and the encoders in view without scrolling sideways, and on a temporary copy of an engine
(`engines/zz-e2e-*`, removed after) the tweak line stays put, the snapshots menu keeps, loads and deletes in lowercase
with × on the hovered row only, and write mode writes presets.json and turns off). `npx playwright install webkit` once
for the WebKit run. `node dev/bench/scripts/screenshot.ts DIR [engine-id]` writes desktop, nav, opz, global, arp-page,
mobile, mobile-burger, snapshots-menu, presets, presets-write, presets-after-save and menu-phone PNGs while `npm run
bench` runs (the engine's own files are never written).
