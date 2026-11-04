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
smoothing, LFO, voices, note styles, portamento) and, with **os chain on** (the default), the chain after it: the track
filter (skipped when `plug.json` has flag `0x04`), the mixer, the FX1 delay and FX2 reverb sends (squared with flag
`0x20`) and the master, so the output is the OP-Z's. Off, you hear the engine's tracks alone, as opzsim without `chain
on`. Saving an engine's `.c`, `.h` or `plug.json`, an SDK header or the host model rebuilds the module and swaps it
into the running audio, keeping the track, knobs, tweaks, chain settings and held notes; a build error is shown and the
last good build keeps playing.

## The page

- **Top:** the engine picker (`engines/*` and the SDK templates), the engine's manifest, and its **tweaks**: hidden
  integer parameters from `plug.json` `"tweaks"`, read by the engine with `opz_tweak()`
  ([dev/sdk/README.md § Tweaks](../sdk/README.md#tweaks)). Sliders change them live; snapshots are kept in this
  browser and can be exported; "write plug.json" bakes the values in as the device's defaults (after showing the diff).
- **The OP-Z:** the four dials (green P1, blue P2, yellow filter, red resonance: drag, wheel, arrow keys, double click to
  reset) with their readouts, the track keys with the host's voice counts, octave keys, and the 24 keys from F to E.
  The small grey dial is the monitor volume (after the engine; the meters read before it).
- **Rows:** envelope (attack, decay, sustain, release), LFO (depth, off at 124–130; speed, synced below 128 and free
  above; the eight targets; the shapes, free-running, restarted at each note or one-shot), send/mix (FX1, FX2, pan,
  level), and play (portamento, note style, velocity, pitch bend).
- **OS chain:** FX1 delay, FX2 reverb and master (tracks 8, 9 and 11: their knobs as the model names them, starting at
  the project defaults), the FX timing of FX1 and FX2 (1/128 to 4 bars, default 3/16), the mixer groups (drum, synth,
  punch, master) and the tempo (the delay, the LFO's sync). Dimmed while the chain is off. When the engine is an
  effect it takes the FX1 or FX2 panel, and the lead track's sends feed it.
- **Output:** oscilloscope, spectrum, peak and RMS meters (dBFS, exact Q31), every voice's envelope over 4 s.
- **Presets** (18 bytes, `presets.json` format: load, copy, paste), **build and checks** (compiler output, the ABI
  checks' errors and warnings, a crash in the browser, and the **engine contract**: what opzsim warns about, from its
  probe renders of the first notes: the envelope not updated, velocity, P1, P2, level, pan or pitch doing nothing, the
  filter read without flag `0x04`, OS-handled bytes read), **MIDI**.

The readouts follow OS 1.2.45 ([dev/docs/host.md](../docs/host.md)): the LFO's target and shape zones, its depth and
speed laws ([src/model/params.ts](src/model/params.ts)). Tracks start with TE's "no LFO" bytes (depth 128, speed
100, target 255, shape 0).

## Playing

| | |
|---|---|
| Computer keyboard | lower octave: white keys Z X C V B N M, black keys S D F · H J; upper octave: Q W E R T Y U and 2 3 4 · 6 7; `-` `=` octave; Esc all notes off |
| Mouse, touch | the keys (slide across them), the dials |
| MIDI | "use midi", then an input (the OP-Z first). Notes on the engine track's channel (the OP-Z sends track n on channel n: 6 = lead), or every channel; the encoders' CCs 1–16 move the matching dials of that track and of FX1/FX2 (channels 9, 10); pitch bend ±200 cents. Nothing is ever sent to the device |

## Layout

| Path | |
|---|---|
| [scripts/engine-plugin.ts](scripts/engine-plugin.ts) | dev-server side: engine list, `opz wasm` builds, watching, `bench:build` events, writing plug.json |
| [src/audio/](src/audio/) | the AudioWorklet, the module's API and WASI imports (`websim.ts`), the page's audio host |
| [src/model/](src/model/) | pure logic: parameters, keys, dials, MIDI routing, tweaks, presets, the contract's messages (unit-tested) |
| [src/bench.ts](src/bench.ts), [src/state.ts](src/state.ts) | the controller and the store (kept per engine in localStorage) |
| [src/components/](src/components/) | `wb-app`, `wb-opz` (the SVG OP-Z), `wb-knob`, `wb-rows`, `wb-chain`, `wb-tweaks`, `wb-scope`, `wb-presets`, `wb-log`, `wb-midi` |

Tests: `npm test` (the model, the plugin, and the WebAssembly build against opzsim), `npm run test:e2e:bench`
(Playwright: plays a note, the meters move). `node dev/bench/scripts/screenshot.ts out.png [engine-id]` captures the
page with a chord held while `npm run bench` runs.
