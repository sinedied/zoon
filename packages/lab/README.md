# zoon lab

The engine lab: play and tune an OP-Z engine in the browser before it meets an OP-Z. A dev tool, never shipped, with the app's stack and design language (Vite + Lit + TS, [DESIGN.md](../app/DESIGN.md)).

```bash
npm run lab            # http://localhost:5192
```

`?engine=<name>` opens it on `engines/<name>`, else on the engine played last. The port is strict: a second `npm run lab` fails, so open the running one. It needs the WebAssembly toolchain once (`dev/toolchain/wasi-sdk.sh`, [dev/sim](../../dev/sim/README.md#building)). Without it the page says what to install.

## What plays

The engine's C and zoon's model of the OP-Z host (`dev/sim`) are linked into one WebAssembly module (`opz wasm`) and run in an AudioWorklet at 44.1 kHz. It is opzsim's code, so the same bits (tests compare every sample): the OS around the engine (envelopes, LFO, voices, note styles) and the chain after it (track filter, mixer, FX1 and FX2 sends, master). Saving an engine's `.c`, `.h` or `plug.json`, an SDK header or the host model rebuilds and hot-swaps the module, keeping the sound and held notes. A failed build turns the status dot red and the last good build keeps playing.

## The page

- **Nav bar:** the engine picker (`engines/` by kind), the status dot (build, ABI and engine-contract findings: click it for the details), MIDI inputs, **panic** (Esc).
- **Engine:** name, status from the [engines table](../../engines/README.md#status), summary, version.
- **Tweaks** and **tables** (for engines with `"tweaks"` or `"tables"` in `plug.json`): live knobs, snapshots kept in the browser, **save as defaults** writes them into `plug.json`. Then run `opz sim`, `golden` and `cycles` again: the device sound changed.
- **Sample** (for engines whose C calls `getSample`): a WAV or AIFF file chosen or dropped on the line, the sample pack the engine gets, as the OP-Z holds a synth sample (mono, 44.1 kHz, its first 6 s). Kept for the engine in the browser. **clear**: no pack, as on a plug without one.
- **The OP-Z:** P1, P2, filter and resonance encoders, the keys and octave.
- **envelope, lfo, mix:** the track's other knobs, as the OP-Z's pages. On the arp track the lfo row is the arpeggiator.
- **Presets:** load one. **Write mode** saves the sound over a preset or as a new one, straight into `presets.json`.
- **FX:** FX1 and FX2 pick TE's effects or a zoon effect from `engines/` (linked into the module, within the track's memory pool).
- **Global:** track, play mode, velocity, tempo, mixer, the master track, MIDI channels.
- **Output:** scope, spectrum, voice envelopes, peak, RMS and LUFS meters. **dock** pins it to the bottom of the window.

**An effect** is tested in place, fed by a **synth** of `engines/` on the lead (linked into its module) or a **loop**: zoon's groove, a WAV or AIFF in [`loops/`](loops/) (gitignored, yours) or a dropped file. A master effect gets the master's page in the FX block's place. A tape effect gets the tape's pages, the sequencer, the ducker, the 24 tape keys and the 16-step grid (**save as default** writes it as `plug.json`'s `"pattern"`).

The **engine contract** in the status popover is what opzsim warns about: the envelope not updated, velocity, P1, P2, level, pan or pitch doing nothing, the filter read without flag `0x04`, OS-handled bytes read.

## Playing

| | |
|---|---|
| Keyboard | By position, any layout: A to ' play the white keys from F and the row above plays the black keys. Z and X change the octave, Shift plays at velocity 127, Esc stops everything, Space plays an effect's loop |
| Mouse, touch | The keys (slide across them), encoders and knobs |
| MIDI | Every input, hot-plugged. Notes on the played track's channel (or all), CCs 1–16 move its encoders, pitch bend ±200 cents. Nothing is ever sent to the device |

Knobs: drag, wheel or arrow keys (Shift: fine), double click resets. The track, bytes, tweaks and snapshots are kept per engine in the browser, the rest of the setup globally.

## Layout

| Path | What |
|---|---|
| [scripts/engine-plugin.ts](scripts/engine-plugin.ts) | Dev-server side: the engine list and statuses, `opz wasm` builds, watching, writing `plug.json` and `presets.json`, the loops folder |
| [src/lab.ts](src/lab.ts), [src/state.ts](src/state.ts) | The controller and the store |
| [src/components/](src/components/) | The page's sections (`lab-*`) |
| [src/model/](src/model/) | Pure, unit-tested logic: MIDI routing, tweaks, tables, loops, the scope, the status dot, the contract's messages |
| [src/audio/](src/audio/) | The AudioWorklet and its host, AIFF decoding, meter levels |
| [src/services/](src/services/) | The dev server's API, Web MIDI, each engine's sample (IndexedDB) |
| [../core/src/play/](../core/src/play/) | Shared with the app's player: parameters, keys, knobs, the OP-Z's geometry, presets, the tape grid |
| [../app/src/audio/](../app/src/audio/), [../app/src/components/](../app/src/components/) | Shared with the app's player: the module's API (`websim.ts`), the loop, worklet errors, `oz-opz` (the drawn OP-Z), `knob-gesture` |
| [loops/](loops/) | Your own loops for an effect's source |

## Tests

- `npx vitest run --project lab`: the model, the controller, the plugin, the meters, and the WebAssembly build against opzsim (CI runs it with wasi-sdk).
- `npm run test:e2e:lab`: Playwright in Chromium, plus WebKit for the phone menu (`npx playwright install webkit` once). CI runs the Chromium project.
- `node packages/lab/scripts/screenshot.ts DIR [engine]` writes screenshots of every section while `npm run lab` runs.
