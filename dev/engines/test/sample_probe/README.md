# sample_probe

A test instrument for engine samples (the route of [memory-slots.md § Sample plugs](../../../sdk/memory-slots.md#sample-plugs), Q-27's [code] answer in [content.md § Samples](../../../docs/content.md#samples)): the probe identity playing what `getSample` gives for its plug's sample pack. It answers whether an engine can play a user's sample on the OP-Z before a sample engine is built on it. Not a musical engine, never in the app's release catalog. Install it only on a spare project.

| | |
|---|---|
| Identity | the probe identity: `host_probe`, plug 62901, version 15, slot 58 ([README](../README.md)) |
| Its sample plug | 62999 (`SAMPLE_PLUG_IDS.probe`), added by the dev app's device page on the installed `host_probe`: the engine's presets, the picked file as a synth pack in `samplepacks/<file>-<crc>.aif` |
| Kind | synth (`trackmask` 240: bass, lead, arp, chord) |
| P1 **sample** (0–63, latched at note-on) | the slice at the note, C4 its original speed, × its `rate` field and its volume (clipped at 1.0), with TE's gains × the envelope. One shot |
| P1 **raw** (64–127) | the slice at one frame a sample whatever the note and `rate`: its length as heard is `frames` |
| P1 **loop** (128–191) | as sample, then `loopStart`..`loopEnd` over and over while the voice sounds (one shot when they're unusable) |
| P1 **report** (192–255) | `frames` in tenths of a second, beeped at a fixed level: each digit that many 1 kHz beeps, a 0 one long 500 Hz beep, a pause between digits. 1 s: one beep, a pause, a long one (hold the key) |
| No slice | a fixed-level tone in every mode: **125 Hz** the plug has no pack (`init`'s `arg2` 0: `host_probe` itself), **250 Hz** `getSample` gave NULL (the pack isn't loaded), **500 Hz** the slice is unusable (no data, an odd address, no frames) |
| P2 | nothing |
| Presets | 0 sample, 1 raw, 2 loop, 3 report. Installed presets are gone after a restart: set P1 by hand then |

Off the OP-Z, `opz sim` serves its builtin pack (`sample builtin`: 1 s of a decaying 440 Hz sine) and the device bench its own (0.74 s, [dev/sim/README.md](../../../sim/README.md#the-device-bench)). Worst block 129 cycles a sample a voice.

## Procedure

1. **Back up** the OP-Z (the app's backup). If `host_probe` is placed on master from `load_meter`, take it off first (TE's chorus back): this one is a synth.
2. `npm run opz -- build dev/engines/test/sample_probe` (the dev app offers the newest build of the probe identity: rebuild this one last), `npm run dev`, device page: install "test engine sample_probe".
3. **Restart the OP-Z** ([KB-4](../../../docs/known-bugs.md#kb-4-a-replaced-engine-runs-its-old-code-until-a-restart)).
4. Device page, "engine samples" at the bottom (dev only): "add to host_probe", then a short sound file (a spoken word, 1–3 s). It lands as plug 62999, its pack `samplepacks/<file>-<crc>.aif`, named `host_probe <file>-<crc>` in a synth slot's picker.
5. Place it in a lead slot and `host_probe` itself in a bass slot of the spare project, apply, then pick those slots on the OP-Z.

The hardware cases:

| Case | Do | Pass |
|---|---|---|
| **H1** | P1 at 0, play C4 on lead, then other notes. Play bass (`host_probe`, no pack) | lead: the sample at its pitch at C4, transposed on the other keys. bass: 125 Hz. A 250 Hz tone on lead means the pack isn't served to the engine |
| **H2** | P1 at report, hold C4: the number of tenths. P1 at raw: its length. Trim the sample in the OP-Z's sampler (start, end, the knobs that change speed and loop), then the same | the report and raw match the file's length (or the trim's, if the slice follows the sampler's start and end). Note which fields follow the sampler: `frames`, `rate`, `loopStart`/`loopEnd` (loop mode) |
| **H3** | restart the OP-Z, switch lead to another plug and back, change pattern and project, then play lead again | the sample still plays (no 250 Hz tone, no silence) |
| **H4** | put sample packs on as many other tracks and projects as the OS caches (14 in total), play them all, then lead | the sample plays, or note when it turns into the 250 Hz tone (the pack evicted) |

Results go into [content.md § Samples](../../../docs/content.md#samples) (the `getSample` row, [proven] with the date) and the slice's fields into [engines.md](../../../docs/engines.md). To remove the sample: take it out of its slots, then "remove" in "engine samples". Remove it before installing a test engine of another kind on the probe identity.
