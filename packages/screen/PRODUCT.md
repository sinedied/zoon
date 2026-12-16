# Product

<!-- impeccable:product-schema 1 -->

> Written from the owner's brief (2026-12-15). The follow-up questions got no answer: facts marked *(inferred)* should be confirmed.

## Platform

web

## Users

The project's owner first, while building and debugging zoon engines: the OP-Z on the desk, the screen on a laptop beside it, turning knobs and checking what the device really holds (a preset lost, a value the knob's LED can't show) *(inferred: debugging is the main scene, from "very helpful during debugging")*. Then anyone playing an OP-Z who wants the screen the device lacks, on a tablet or a phone propped beside it *(inferred)*.

## Product Purpose

A remote screen for the OP-Z, like teenage engineering's OP-Z app's: it follows the device live over USB or Bluetooth and shows what it plays, every screen of TE's app the OP-Z feeds (a track's parameters, step components, punch-in effects, tempo, mixer, project, mic, sampler, module, lights, motion, master's chord), but the engine and plug settings, which the zoon app has. Unlike TE's app it knows zoon's engines: their P1/P2 names, the knobs they give another job, the zones a knob is split in, on synth, drum, FX, tape and master tracks. Success: the owner never has to guess a value again, and a zoon engine reads as clearly as one of TE's.

## Positioning

The only OP-Z screen that names what a zoon engine does with each knob, from the engine's own manifest, zoon's tape and master effects included. It mirrors the OP-Z's own StateSync session as TE's app does, read only, and computes what TE's app computes itself (master's chord, the lights' colours) with zoon's own port of the OP-Z's logic. The raw bytes stay in `npm run opz -- live`.

## Operating Context

- An OP-Z in normal mode, linked by USB-C (Web MIDI with SysEx) or Bluetooth (Web Bluetooth). One StateSync client at a time: TE's app and the zoon app's live reads must be closed.
- A dev server (`npm run screen`), not deployed: the engines' manifests come from the repo, the private ones included.
- Laptop or desktop next to the device, a tablet, a phone *(owner's choice of targets)*.
- No device at hand: a scripted demo OP-Z plays the same screens.

## Capabilities and Constraints

- Read only: the screen never changes the OP-Z (StateSync gets `$00`, `$0B`, `$08`, the waveform picture's `$15` and its `$17` acks, the file service only reads plugs.json). Controlling the OP-Z from the screen is undecided *(inferred: read only for now)*.
- Follows the device: the active track, the page and the button held choose what shows, as on TE's app: every parameter of the active track at once, the page the dials are on lit.
- Shows: every track's 18 bytes as its pages (sound, envelope, LFO or arp, mix, track), the plug and its type line, the held step's locks, the 16 steps and the playhead, tempo, swing, mixer groups, project, pattern and chain, battery and volume.
- One screen: TE's full-track overview (faithful), chosen by the owner from two (pages dropped, 2026-12-16), in TE's grid language on zoon's black panel, with TE's sequencer where its app has one (not on the tape, master and lights). No byte details.
- Fills a device's screen with no scrolling: landscape down to a phone (844 × 390), portrait too, a full screen mode without the bar.

## Brand Commitments

zoon's: the name, the wordmark, teenage engineering's print and OP-Z hardware language, and the app's design system (packages/app/DESIGN.md). TE's names for the OP-Z's own things (tracks, pages, knobs).

## Evidence on Hand

The live state itself (USB, Bluetooth or the demo), zoon's engines' plug.json docs and icons, TE's engine names from its guide. TE's app's layout, measured from its own Unity scene and code ([dev/docs/firmware.md § TE's desktop app](../../dev/docs/firmware.md#tes-desktop-app-macos-131)). No screenshots of TE's app are used.

## Product Principles

1. The device is the truth: show what the OP-Z holds, never a guess, and say when something isn't known yet.
2. Name it as the engine means it: a zoon engine's own words before the OS's.
3. Follow, don't steer: the screen moves when the device moves.
4. Readable at a glance, exact on a look: the value as the OS reads it, in TE's own words.
