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
smoothing, LFO, voices, note styles, portamento) and the chain after it, always on: the track filter (skipped
when `plug.json` has flag `0x04`), the mixer, the FX1 delay and FX2 reverb sends (squared with flag `0x20`) and the
master, so the output is the OP-Z's (opzsim's `chain on`; websim's `ws_chain` can still turn it off). Saving an engine's `.c`, `.h` or `plug.json`, an SDK header or the host model rebuilds the module and swaps it
into the running audio, keeping the track, knobs, tweaks, chain settings and held notes; a build error is shown and the
last good build keeps playing.

## The page

Top to bottom, in one column on a phone:

- **Top bar:** the engine picker (`engines/*` and the SDK templates), rebuild and the build's state, audio on/off,
  panic.
- **The engine and its tweaks:** the manifest on the left; on the right the **tweaks**, hidden integer parameters from
  `plug.json` `"tweaks"` read by the engine with `opz_tweak()` ([dev/sdk/README.md § Tweaks](../sdk/README.md#tweaks)),
  as knobs in four columns (in detents when a tweak has labels or few steps; a yellow dot marks one changed from
  plug.json). Under them: reset, snapshots kept in this browser (keep, load, delete, export) and "write plug.json",
  which bakes the values in as the device's defaults (after showing the diff).
- **The OP-Z**, drawn after TE's top view: the four encoders are P1 (green), P2 (blue), filter (yellow) and resonance
  (red) of the engine's track, with their value and name; the 14 white keys and the 10 numbered black keys play (lit
  while held, from any input); − and + change the octave (their glyph lights while it is below or above 0); the other
  keys are drawn and do nothing. On a narrow screen the device keeps its size and its left side is cut off.
- **Envelope, LFO, mix:** three rows of four knobs, each column under its encoder and in its colour, as the OP-Z's
  pages: attack, decay, sustain, release; LFO depth (off at 124–130), speed (synced below 128, free above), target and
  shape (detents through the eight targets and the twelve shapes: free-running, restarted at each note, one-shot);
  FX1 send, FX2 send, pan, level.
- **Presets** (folding): the engine's presets for the track, the current 18 bytes as a `presets.json` entry (copy),
  paste and load.
- **Global** (folding): play (track, note style, portamento, velocity, pitch bend that springs back, octave; an
  effect's input), tempo and the project mixer (drum, synth, punch, master), the OS chain's FX1 delay (with its FX
  timing, 1/128 to 4 bars, default 3/16), FX2 reverb and master (tracks 8, 9 and 11, starting at the project defaults;
  an effect engine takes the FX1 or FX2 page and the lead track's sends feed it), the monitor volume (after
  everything; the meters read before it) and MIDI.
- **Output** (folding, open at first): oscilloscope, spectrum, peak and RMS meters (dBFS, exact Q31), every voice's
  envelope over 4 s, then build and checks: compiler output, the ABI checks' errors and warnings, a crash in the
  browser, and the **engine contract** (what opzsim warns about, from its probe renders of the first notes: the
  envelope not updated, velocity, P1, P2, level, pan or pitch doing nothing, the filter read without flag `0x04`,
  OS-handled bytes read).

Every control is a knob: drag up or right (Shift: fine), the wheel, or the arrows, Page Up/Down, Home and End when
focused; double click resets it. Which sections are open, the tempo, mixer, FX timing and monitor are kept in this
browser, the track, bytes, tweaks and octave per engine.

The readouts follow OS 1.2.45 ([dev/docs/host.md](../docs/host.md)): the LFO's target and shape zones, its depth and
speed laws ([src/model/params.ts](src/model/params.ts)). Tracks start with TE's "no LFO" bytes (depth 128, speed
100, target 255, shape 0).

## Playing

| | |
|---|---|
| Computer keyboard | white keys on A S D F G H J K L ; ' (A = F, the OP-Z's first key, to ' = B); black keys above them: W E R (F# G# A#), Y U (C# D#), O P [ (F# G# A#); Z and X octave down and up; Esc all notes off. By physical position (`KeyboardEvent.code`), so any layout works; the keys play whatever has the focus, except a text field |
| Mouse, touch | the keys (slide across them), the encoders and knobs |
| MIDI | "connect midi" in Global, then an input (the OP-Z first). Notes on the engine track's channel (the OP-Z sends track n on channel n: 6 = lead), or every channel; the encoders' CCs 1–16 move the matching knobs of that track and of FX1/FX2 (channels 9, 10); pitch bend ±200 cents. Nothing is ever sent to the device |

## Layout

| Path | |
|---|---|
| [scripts/engine-plugin.ts](scripts/engine-plugin.ts) | dev-server side: engine list, `opz wasm` builds, watching, `bench:build` events, writing plug.json |
| [src/audio/](src/audio/) | the AudioWorklet, the module's API and WASI imports (`websim.ts`), the page's audio host |
| [src/model/](src/model/) | pure logic: parameters, keys, knobs, the device's geometry, MIDI routing, tweaks, presets, the contract's messages (unit-tested) |
| [src/bench.ts](src/bench.ts), [src/state.ts](src/state.ts) | the controller and the store (kept per engine in localStorage) |
| [src/components/](src/components/) | `wb-app` (the page, keyboard play), `wb-opz` (the SVG OP-Z), `wb-knob` and `knob-gesture` (every knob and encoder), `wb-rows`, `wb-tweaks`, `wb-global`, `wb-presets`, `wb-scope`, `wb-log` |
| [src/assets/](src/assets/) | the op-zoo wordmark, light and dark |

Tests: `npm test` (the model, the knobs, the plugin, and the WebAssembly build against opzsim), `npm run
test:e2e:bench` (Playwright: a note moves the meters, the keys play while a knob or the picker has the focus, A plays F,
Z/X change the octave, the encoders and knobs set bytes, a 390 px phone keeps the encoders in view without scrolling
sideways). `node dev/bench/scripts/screenshot.ts DIR [engine-id]` writes desktop.png, opz.png, mobile.png and
global.png while `npm run bench` runs.
