# Content: plugs, slots, presets, samples, projects

What the device stores and how zoon may read or change it. Transport: [protocol.md](protocol.md). Labels: [README](README.md#evidence-labels).

## Engine, plug, slot

| Object | Holds | Stored in |
|---|---|---|
| **Engine** | DSP code, identified by its path, bound to one memory slot | `engines/<name>.engine` + `plugs.json` `engines[]` |
| **Plug** | what a slot holds, an engine, a sample or a drum kit: id, engine, sample pack, flags, version, presets (+ name, trackmask, knob names for apps) | `plugs.json` `plugs[]` + `plugDefinitions.dat` / preset caches |
| **Slot** | which plug sits in each of the 10 slots (black keys 1…0) of tracks 0–11 | `slotConfiguration.json` |

One engine backs many plugs (every drum pack plays on TE's `sampleplayergain`). The device holds **at most 200 plugs** ("plug count full") [code].

`settings/plugs.json` (read: id 1, changes only through `patch.json` imports and `remove` ops):

```json
{"engines":[{"path":"engines/analoga.engine","memoryslot":27,"version":2}],
 "plugs":[{"id":10,"engine":"engines/analoga.engine","samples":"","flags":20,"version":25}]}
```

`settings/slotConfiguration.json` (read: id 0, writable): tracks 0-based, slots 1–10:

```json
{"tracks":[{"index":0,"packs":[{"id":121,"slot":1},{"id":71,"slot":2}]},
           {"index":10,"packs":[{"id":38,"slot":1}]},{"index":11,"packs":[{"id":39,"slot":1}]}]}
```

TE's map: tape = {38 `tapetwo`}, master = {39 chorus}, slot 1 only [proven, user's map]. The slot map is reloaded after every sync. Track + black key picks a slot on **every** track 0–11, master included. An empty slot on an instrument track starts the sampler flow [code]. The plug chosen per track is stored **in the project** (track record `+0`, below).

## Plug ids

| Range | Owner |
|---|---|
| < 200 (≈ 1–153 used) | TE. Factory packs 71, 121–145, 146–149 control-track plugs without engine, unreleased ids 15, 16, 42, 66 (`engines/fmedit.engine`), 67 [code: TE's factory files] |
| `crc32(samples path)` (any value) | the user's own samples, flag 2 [proven, 12 of 12] |
| 60000+ | user plugs by convention [notes] |
| **62000–62999** (handed out from 62900, kept after install, 62901 the test engines' probe) | **zoon** (`packages/core` `PLUG_IDS`) |

Plug record limits: `samples` ≤ 95 characters, `flags` **one byte**, `version` **one byte, keep < 128** (the app compares it signed), engine `version` and `memoryslot` one byte each [code].

## Flags (one byte) [code, Q-08]

The OS reads the byte in six places (`getPlugFlags` `0x800fc198`) [code]:

| Bit | Read at | Meaning |
|---|---|---|
| `0x01` | project load (`0x80112340`), FX1/FX2 plugs | insert-type FX: a project older than 73.4 is upgraded by setting FX1/FX2 byte 12 (dry level) in all 16 patterns to 0 if that FX's plug has the flag, else 255. Read nowhere else (no runtime, routing or preset effect). TE: dist, crush, tapetwo |
| `0x02` | adding a user plug, content-mode cleanup | **user sample plug**: content mode's cleanup candidate. **Never set** |
| `0x04` | note-on (`0x8012d42e`), only when a voice switches plug | the engine filters itself: the OS track filter is skipped and params 8/9 are the engine's (TE `analoga`, which filters on `rFilterCoeffs`). The track's filter byte follows the last plug switch on the track, not the plug playing ([known bug KB-1](known-bugs.md#kb-1-the-track-filter-sticks-after-a-pattern-change)). Also the sample plugs 144 UserSampler and 145 GrantFX, whose engine does not filter: a dead filter page (Q-Z5) |
| `0x08` / `0x10` | the knob UI (`0x8011f056`) | P1 / P2 bipolar: a centre-detent LED cue only, and **only on page id 0** (the sound page of synths, FX1/FX2 and master). The engine still splits the knob itself (TE `ep`, `analoga` on P2). Drums always cue P1 and never P2, the tape always P2 and never P1, whatever the flags ([host.md](host.md#tape-track)) |
| `0x20` | the mixer (`0x801186be`), **FX1/FX2 plugs only** | the sending tracks' FX send is squared (s²) for this effect, as TE hard-codes for `delay` (plug 34, flags 0). On an instrument (TE `organ` has it) it does nothing |
| `0x40`, `0x80` | — | unused |

The double filter of `0x04` was heard with `ph3` [proven 2026-11-14]. `0x08`, `0x10` and `0x20` ship in released engines but their effect on a unit is still to be checked ([checklist](checklist.md)). No flag changes voicing: voices are fixed per track, and note style (param 17) picks poly/mono/legato ([host.md](host.md#voices-and-note-styles)).

**Trackmask** (u16, bits as in [device.md § Tracks](device.md#tracks)): informational only, the device never reads it. zoon uses it to decide where to offer an engine: never an instrument on tracks 8–11. On tape slots 2–10 only effects that declare `"tape": true` or the tape bit. On master only effects that declare `"master": true` and work in place (`out = NULL`, [engines.md](engines.md#effects-renderfx)), on master slots 2–10 (slot 1 keeps TE's chorus).

**TE's plugs**: `plugs.json` names only engine files, so zoon names TE's plugs as TE's guide does (§ 24), keeps them on the tracks the OS offers them on, and names TE's kits and their tracks from the plug list TE's app downloads: `TE_SOUNDS`, `TE_PACKS`, `kitTracks` in `packages/core/src/tesounds.ts`. `delay` stays off FX2: its 2 MB pool request doesn't fit FX2's 256 KB ([engines.md](engines.md#effects-renderfx)). `tapetwo` (tape) and `chorus` (master) stay in slot 1. Factory packs TE's app doesn't offer are never offered (`HIDDEN_TE_PACKS`): `UserSampler` (144), the kit the OS loads when the drum sampler starts a recording (`0x8012a040`, beside `CuckooC_keypawn` for the synth sampler at `0x8012a190`, in the routine that names `user%08d.aif`) [code, its role inferred], the synth sample `CuckooC_open` (139) [proven: missing from TE's app, 2026-12-05] and the `red` kits (125–128, in no factory slot).

## Presets

```json
{"slot":0,"index":0,"defaultOctave":-2,"name":"bias","values":[58,2,0,80,84,58,8,87,60,89,137,100,0,26,178,175,190,255]}
```

| Key | Rule [code, app + device] |
|---|---|
| `slot` | the **synth track**: 0 bass, 1 lead, 2 arp, 3 chord. Every other track reads slot 0. Clamped 0–3, default 0 |
| `index` | 0–13 (white key *n* = index *n*−1, F3…E5), required, others ignored. **Index 0 is applied when a track switches to the plug** and the pattern has no stored sound for it. With no index 0 either, the OS's fallback bytes (below) |
| `name` | required string, 11 characters kept |
| `defaultOctave` | camelCase on the device (TE's web catalogue says `default_octave`), −4…4, default −1, sets the track octave |
| `values` | 18 bytes, below, non-integers → 0 |

FX tracks have **no user preset keys**: an effect only ever gets slot 0 index 0 when chosen [proven]. 56 presets max per plug (4 × 14). Re-importing a plug **merges** (given slot/index replaced), a new id clears its masks.

**The 18 parameter bytes** (also project sound block and `$0E` order): 0 P1, 1 P2, 2 attack, 3 decay, 4 sustain, 5 release, 6 FX1 send, 7 FX2 send, 8 filter, 9 resonance, 10 pan, 11 level, 12 portamento, 13 LFO depth, 14 LFO speed, 15 LFO target, 16 LFO shape, 17 note style. What the OS does with each: [host.md](host.md#who-handles-each-byte).

- **LFO depth is bipolar, 128 = off** (0 = full negative) [proven]. TE's "no LFO": depth 128, speed 100, target 255, shape 0.
- On FX1/FX2, byte 12 is the effect's **dry level**: the dry signal of each sending track is scaled by `1 − send·(1 − dry)`: 255 send/return, 0 crossfade (insert-like) ([host.md](host.md#the-instrument-track-after-the-engine)). TE's `tapetwo` reads its byte 12 as the tape's dry level while it loops (ducker = 1 − byte 12). The tape track has no page for it, so it only comes from a preset ([host.md](host.md#tape-track)).
- Applying a preset keeps the track's pan (and on arp its LFO bytes), level is rescaled to the track.
- **Fallback bytes**: a plug switch recalls the pattern's stored sound for the plug, else applies the preset at index 0, else a fallback row by track (table `0x81018F30`, 9 rows × 18 B, track → row at `0x81018FD8`: 0–3 → 0, 4–7 → 1, FX1 2, FX2 3, tape 4, master 5) [code: app `PatternContainer::applyPreset`, the same table in the OS]. A zoon plug has no preset after a restart (below), so a fresh pattern gets the fallback. On a drum track this is what the device showed (decay 0, sustain 255) [proven, 2026-12]:

  | Row | Bytes 0–17 |
  |---|---|
  | drums | 127, 0, 0, **0**, **255**, 0, 0, 0, 127, 0, 127, 128, 0, 128, 100, 255, 0, 0 |
  | synths | 0, 0, 1, 20, 255, 60, 0, 0, 127, 0, 127, 128, 0, 128, 100, 255, 0, 0 |
  | FX1 | 127, 127, 0, 0, 0, 0, 0, 0, 127, 0, 0, 255, 0, 128, 100, 255, 0, 0 |
  | FX2 | 179, 0, 0, 0, 0, 0, 0, 0, 127, 0, 0, 255, 0, 128, 100, 255, 0, 0 |

**Lifetime.** Imported presets live **in RAM only**: at boot the OS zeroes all plug records, reloads `plugs.json` (no presets) and takes presets only from `settings/plugPresets.dat` (TE's factory cache, never rewritten) and the user-mask presets of `config/userPresets.dat` [code, proven]. Ways back after a restart:

| Route | Persists | Status |
|---|---|---|
| Re-push a `plugs[]` patch (no version bump) | until the next restart | proven (H-6) |
| Boot file `settings/plugs_patch.json` | **one** restart per write | code only (H-7 never run) |
| **Bake into `config/userPresets.dat` on the content disk** | yes, OS-maintained, no computer needed | proven (H-9). The app doesn't offer it at the moment |
| User stores by hand (track + white key 2 s) | yes | proven |

**`userPresets.dat`** (LE): `u16` version **1** + exactly **200 records × 1,756 B** = **351,202 B**. Record: preset *s*/*i* at `s·434 + i·31` = name 12 B (NUL-terminated) + 18 values + `defaultOctave` (i8), preset mask `u16[4]` at 1736, **user mask** `u16[4]` at 1744, plug id `u32` at 1752 (0 = free). Boot loads only presets whose **user-mask** bit is set, for installed plugs. A wrong size/version → no user presets load that start, and the next hand-stored preset rewrites the file from RAM: the user's presets are lost [code]. `plugPresets.dat` has the same layout.

**Bake rules** (`bakeUserPresets`, `planDiskBake`/`runDiskBake` in `@zoon/core`): content mode only. Refuse unless the file is 351,202 B, version 1, no duplicate id, no mask bit past 13, and parse → write round-trips. Back the file up. Only an engine an install just **added** (its plug id was not in `plugs.json`) and that has **no record** gets one: a free id-0 record, zeroed, its user-mask bits set. A plug the file already lists is skipped and its record left byte for byte, so presets the user stored always win, and updates never bake. Write in place, read back, restore on mismatch, delete macOS `config/._userPresets.dat`, eject. Content mode imports the file even if the device had none, and skips an identical checksum.

## Samples

| Fact | Evidence |
|---|---|
| Format: **OP-1 AIFF**, 16-bit **mono**, exactly **44,100 Hz**, the first `APPL` chunk `op-1` + JSON: `"type":"drum"` (24 regions) or `"type":"sampler"` (one sample). The OP-Z writes plain big-endian AIFF, TE's factory files are AIFF-C `sowt`: both read. A file without `op-1` metadata is only converted by the content-mode import ([pack format](#pack-format)) | [code, code app: `parseMetaData`, `saveDrumSamplePack`] |
| Max **12.0 s** (529,200 frames) per pack, synth samples use only the first 6.0 s | [code, manual p.38] |
| **14 packs** loaded in RAM at once (`0x82700000`), by request priority. A note on a plug whose pack isn't loaded is **dropped** | [code] |
| **24 MB** limit on `samplepacks/user/`, checked by content mode and the sampler, **not** by the file service | [code, manual p.63] |
| User sample: path `samplepacks/user/<name>.aif` (sampler: `user%08d.aif`), **plug id = crc32(path)**, **flags 2**, version 1, engine `sampleplayergain` (tracks 0–3) or `synthsampler` | [proven] |
| Factory: `samplepacks/<Name>.aif`, ids 71/121–145, flags 0 (144, 145: 4) | [proven] |
| Third-party packs: one folder deep only (e.g. `samplepacks/opzk_<name>.aif`, flags 0). The file service can't write into `samplepacks/user/` | [code, Q-49] |
| **Removing a plug deletes its sample file** | [code `FUN_800fe700`] |
| **Content-mode cleanup** (on eject): drop every flag-2 plug whose file is missing or that sits **in no slot**, then delete every file in `samplepacks/user/` no plug names. Flag-0 plugs and their files are untouched. Normal boots never run it | [code `FUN_80038cd8`] |
| Any engine on a plug with `samples` gets the pack (id in `init`, `getSample`) | [code, Q-27] |
| **Downloadable factory packs**: TE's list `teenage.engineering/_api/id/products/597caf1a-…/dlcs` (TE's app: `DLCListProducts`) is public, as are its files. A factory reset leaves only redmount's vol. 1 off (plugs 150–153, `redmount{Kicks,Snares,Perc,FX}.aif`, version 20). TE's app registers them as `engines/sampleplayergain.engine` with `samplepacks/<file>`, flags 0 | [code app; the user's pre-reset `plugs.json`; list read 2026-12-09] |
| TE's server lets only `*.teenage.engineering` and `http://localhost` (port 80) read the list and the files from a page (CORS), so zoon's app can't download them. A plain link does, under a generated name (no `Content-Disposition`): zoon recognises the file by its size and SHA-256 | [proven 2026-12-09] |
| zoon puts one back in a restore that needs it (`Opz.installTePacks`): the `.aif` (one folder deep), then `settings/patch.json` with top-level `plugs[]` for its plug (no engine, no slot), checked in `plugs.json` and by the skip probe on the file | [inferred, [checklist](checklist.md)] |

### Pack format

What the OP-Z reads from a pack and what it does with it [code app: `SampleLoader::parseMetaData`, `readSamples`, `SamplePlayerGain`, `SynthSampler`, `SamplerContext`, the OS's sampler `0x80121eb4`…`0x80122340`]. zoon writes packs with `@zoon/core` (`packKit`, `packSynth`), as the OP-Z writes its own.

**The file.** `FORM`/`AIFF`, `COMM` (1 channel, 16-bit, 44,100.0 Hz), then `APPL` (`op-1` + JSON, odd length padded with one 0 byte), then `SSND` (offset 0, block size 0). Readers take the first chunk of each id, in any order. `AIFC` `NONE`/`twos`/`lpcm` (big-endian) and `sowt` (little-endian) read too. Any other rate is refused, a pack over **529,200 frames** too. A pack is loaded raw: 16-bit mono only (nothing rejects a stereo pack, which plays its interleaved frames as one stream [inferred]). `"type"` must be `"drum"` or `"sampler"` (another word: "op1 synth patches are not supported"), the JSON is parsed by jsoncpp (key order and spacing don't matter).

**Drum kit** (`"type":"drum"`, tracks 1–4, engine `sampleplayergain`):

| Key | Value | Playback |
|---|---|---|
| `start`, `end` | int arrays, a position = frame × 2³¹ / 529,200 (`end` exclusive). The region count is `min(len(start), 24)` | key *k* (MIDI 53 + *k* at octave 0) plays region *k*, keys past the count play the last one. Not checked against the audio: `end ≤ start` or past the file plays garbage |
| `pitch` | 512 a semitone, ±24,576 (±48 st), default 0 | the key's playback rate, with P1 and the octave |
| `volume` | 0–32,767, **8192 unity**, default 8192 | gain (v/8192)²: 4096 −12 dB, 16,384 +12 dB |
| `playmode` | byte = (v & 0x7F80) >> 7: under 86 **gate**, 86–170 **trigger**, from 171 **loop** (v < 11,008 / < 21,888 / more). Default 16,384 (trigger). In sample mode (shift, red dial) the red encoder lights 500 ms in the mode's colour, gate green, trigger blue, loop lime, and step key 1–3 white [code: `0x8012260e`, LED overlay 13 `0x8003cc58`, colours `0x81015ec0` = palette 1–3 of `0x81015fec`] [proven on a unit, 2026-12-10] | only on an **editable** pack and when the track's note style is retrig (byte 17 < 64): else the note style rules every key |
| `reverse` | reversed when bit 14 is set (16,384–32,767), default 8192 | always. P2 over half reverses every key |
| `drum_version` | default 2. Under 3 every pitch is floored to whole semitones | |
| `editable` | default false, forced true under `samplepacks/user/` (every content-mode import) | gates the per-key play mode |

The OP-Z ignores `name`, `octave`, `dyna_env`, `fx_*` and `lfo_*`. Its own editor keeps regions ≥ 64 frames and writes playmode 4,096…24,576, reverse 8,192…24,576, `drum_version` 3. A kit re-saved with one region becomes a synth sample (`saveUserSamplePack`). On a drum track P1 transposes (−32…+31 st), P2 reverses, bytes 2–5 are the start offset, attack, hold and decay inside the region.

**Synth sample** (`"type":"sampler"`, tracks 5–8, engine `synthsampler`): exactly 8 `knobs` (0–32,767) and `base_freq`. Positions are 31-bit fractions of **264,600 frames (6 s)**: k0 start and k3 end (`Q = k << 16`, ≈ 8-frame steps, k = 32,767 reaches frame 264,591), k1/k5 loop in and k2/k6 loop out (`Q = coarse << 16 | fine << 1`, frame-exact), k4 reverse (as `reverse`, only when editable), k7 gain (as `volume`). Points are clamped into the audio and into start ≤ loop in ≤ loop out ≤ end. It **loops only when loop in < loop out < end**, while the key is held, then plays on to the end. `base_freq` (16.35–4,186 Hz, default 261.63, C4) is the frequency it plays unchanged at: the OP-Z's pitch knob writes `261.6256 × 2^(−cents/1200)`. Every note plays the one sample. P1 is a crush, P2 does nothing.

**Content-mode import** of a dropped file [code app: `Content::processSlotConfiguration`, `importUserPlug`]: a name already known as a plug (`samplepacks/<name>` or `samplepacks/user/<name>`) is **assigned as it is, not imported** (a changed pack needs a new name). An `op-1` pack is copied byte for byte if its type fits the track (a drum kit on 1–4, a synth sample on 5–8). A file without it is converted: AIFF at 44.1 kHz only, WAV at any rate (**not resampled**: a 48 kHz WAV plays 1.47 semitones flat), stereo mixed L/2 + R/2, 24-bit AIFF broken. On drum tracks it becomes a kit of 16 sixteenths (keys 1–16) and 8 eighths (keys 17–24), on synth tracks a sample with the defaults above.

**zoon's packs** (`packages/core/src/samples`): plain AIFF as above, the OP-Z's own JSON with `editable: true` and `drum_version: 3`, positions rounded up so the OP-Z reads back the exact frame, play mode 8192 / 16,384 / 24,576, reverse 8192 / 24,576. A kit's 24 keys are packed into one buffer (each source's used stretches merged, overlaps kept), an empty key plays 64 frames of silence. Its JSON also carries `zoon_sounds` (the sources' names, in pack order), `zoon_bounds` (the frame each starts at in the pack, then where the last ends) and `zoon_names` (the 24 key names, `""` for a key named as its sound), so zoon opens the kit again as its sounds. The OP-Z reads none of them [code app: `parseMetaData`, `readSamples`], and its own re-save drops them. The OP-1 is untested. Names are printable ASCII and are shortened, then key names are left out, to keep the JSON within 2,047 B (the OP-Z's own save holds its JSON in 2,048 B [code app: `saveDrumSamplePack`]). A pack without these keys, or whose regions no longer fit them, opens as one sound. A synth sample keeps only its start-to-end stretch (≤ 264,591 frames). The file name ends in 6 hex digits of the pack's CRC, so a changed pack gets a new name.

**zoon's processing** (`process.ts`): fades (linear), a loop crossfade, normalize, compress, a bit reducer, a rate reducer and lo-fi are settings kept with a key or synth sample, rendered into the pack in this order: normalize, compress (one amount: threshold 0 → −30 dB under the stretch's peak, ratio 1:1 → 6:1, the level read 10 ms ahead, 5 ms attack, 80 ms release, made up to the stretch's peak, so a hit is turned down as it arrives and the make-up lifts its tail), the bit reducer (2^bits steps across the stretch's peak, so a quiet sound is reduced as a loud one), the rate reducer (sample and hold, no filter), the crossfade, the fades, lo-fi. A plain key shares its sound's stretch as above, a processed key gets its own rendered stretch, in `zoon_sounds` as a sound of its own named as the key: the kit opens again as it sounds, its settings rendered in. **Lo-fi** keeps one frame in 2, 4 or 8 (X2, X4, X8) after a low-pass (a Blackman windowed sinc of 31 × k + 1 taps at 90 % of the new rate's Nyquist) and has the OP-Z play it back down. A drum key's `pitch` goes 12, 24 or 36 st lower (6,144, 12,288 or 18,432), so its own pitch stops at −36, −24 or −12 st (`pitch` stops at −48 st), and a reopened key shows the shift as its pitch. A synth sample's `base_freq` is 2, 4 or 8 times higher, so its root must be at most C7 (2,093 Hz), C6 (1,047 Hz) or C5 (523 Hz) to stay under 4,186 Hz. A 12 s kit then holds 24, 48 or 96 s of sound, a 6 s synth sample 12, 24 or 48 s, the highs cut at about 10, 5 or 2.5 kHz. Settings saved as "lo" and "xl" read as X2 and X4. The **crossfade** mixes the audio before loop in into the loop's end (or the audio after loop out into its start) at equal power, over up to the whole loop and as much as there is on that side.

## Content-mode disk

Hold TRACK at power-on (or `restart-into-content`, untested). The OS formats a **fresh FAT disk in RAM** each time (33 MB at `0x81B00000`, over the engine slots) and exports into it [code]:

| On the disk | Behaviour |
|---|---|
| `projects/project01.opz` … `project10.opz` | other names rejected. **A deleted file becomes an empty project** [manual: TE's `how_to_import.txt`]. Whether imports are checked: Q-43 |
| `config/` (`json\|dat`) | `general.json`, `midi.json`, `dmx.json`, `userPresets.dat` if present. On import: `userPresets.dat` always taken, `dmx.json` validated, other files only if the device already has one, identical checksum skipped |
| `bounces/` | recordings |
| `samplepacks/1-kick/01/` … `8-chord/10/` | **virtual slot view**: one pack per slot folder, the same pack in several slots shows as a 0-byte `~name.aif`. A dropped `.aif`/`.wav` is imported (WAV converted, `FUN_80037df4`) to `samplepacks/user/<name>.aif` as a flag-2 plug in **that** slot, its id crc32 of that path [code]. Never write into factory pack folders (Never rule 3), never put `.engine` files here |
| `rejected/` | files refused at the last import |
| `import.log` | the last import's log |

- **Eject or press PLAY** → import → cleanup (above) → `loadPresets` → restart.
- **Cannot reach** `settings/` (plug list, slot map, boot file) or `engines/`. Engines can't be imported or deleted.
- User samples **in no slot are invisible** on the disk (no slot folder) and are deleted on eject [code + inferred].
- macOS writes `._name` AppleDouble files on FAT. The OP-Z would move `config/._userPresets.dat` to `rejected/` [code], and other `._` files are at best rejected [inferred]. Delete them (and `.DS_Store`) before eject.

## Project files

`projects/projectNN.opz`, NN = 01…10. All ten are held in RAM (loaded at boot). Little-endian, **no checksum, magic or length field** [code, proven on the user's ten files].

| Version | Layout | Size |
|---|---|---|
| 73.7 (current) | `u32 major 73` · 568-B global block · 16 × 21,392-B patterns · `u32 minor 7` | **342,848** |
| 71.0 / 72.0 | same without the minor word | **342,844** |

**Pattern** (21,392 B):

| Offset | Size | Content |
|---:|---:|---|
| 0 | 16 × 12 | track records |
| 192 | 880 × 8 | note records (55 per step, per-track slot counts 2,2,2,2,4,4,8,4,1,1,1,4,6,6,4,4) |
| 7,232 | 256 × 54 | step records, `7232 + (track × 16 + step) × 54` |
| 21,056 | 16 × 18 | sound: the 18 parameter bytes per track |
| 21,344 | 10 × 4 | mute groups (2 bits per track) |
| 21,384 | 2 | **tape routing mask** (bit = track) |
| 21,386 | 2 | **master routing mask** (tracks transposed by master) |
| 21,388 | 1 + 3 | active mute group, 3 unknown (0) |

- **Track record** (12 B): `+0` **active plug id (u32)** for this track in this pattern, `+4` step count 1–16, `+5` FX timing (sequencer key 2: note − 53 on the FX track) [inferred, 5 = 3/16 in every project seen, proven], `+6` step length, `+7` quantize, `+8` (0 in every project seen: `PatternData::PatternData` zeroes it, the OS copies it with the track and saves it, never reads it [code]), `+9` note length (64), `+10` last note, `+11` (0, never touched [code]).
- **Note** (8 B): `i32 duration` (6,200 per step, the OS writes −256 too), note (`FF` = unused), velocity, `i8` micro (−96…+95, any value, not only multiples of 8) [proven, 1.2.45 projects, 2026-12-09], age. **Step** (54 B): `u16` component mask (bits 0–13), 16 component values, 18 lock values, 18 lock enables (`FF` = on).
- **Global block** (568 B): 16 chain records × 32 (15 saved + live, entries 0-based, `FF`-terminated, ≤ 31 played), `512` levels drum/synth/punch/master, `516` tempo u16 40–200, `561` swing, `562`/`563` metronome, `564` selected chain, the rest opaque, keep it.
- 64 steps without firmware (F-18): four consecutive patterns plus a saved chain. All tracks switch pattern together, ≤ 31 chain entries. The manual says 14 chains of 32, the code 15 and 31 (Q-42).

**Versions**: `loadProject` (`0x80112508`) accepts majors 70–73 and upgrades step by step 70 → … → 73.7. An unknown minor is copied as current, an unknown major resets the live global block and leaves the patterns. Only write 73.7. Malformed input is barely checked (step count/length repaired, everything else taken as is) [code].

**Saving** [code, proven]: a dirty project is saved ~2 s after the last change (`.tmp` + rename, atomic). The open project's file changes as the user plays, so read a project **after switching away** from it. The device also saves patterns the user opens **from RAM over a written file**.

**Rules for writing** (backup restore or patch):

1. **Only bytes the device itself wrote** (Q-50): patterns built on a never-used pattern are dropped on load or stay dark, through the file service *and* content mode [proven]. Build changes on a copy of a used pattern.
2. **The open project may be written** (Q-39): after `loadProject` the write calls the reload functions `0x80108644` and `0x801091ac` [code], and the device reloads it at once: its unsaved edits are replaced, a playing sequencer stops, the open pattern stays, the file is the one written (skip probe), and after switching away and back it still is [proven 2026-12-09, over USB]. `$07` byte 19 = the current project ([protocol.md](protocol.md#statesync)). zoon's restore asks which project is open just before writing and writes that one last.
3. **Only `project01`…`project10`**: the index after `projects/project` is used as `index − 1` **with no bounds check** (`0x8012824a`): other names corrupt RAM [code].
4. Back up all ten first. Write through the file service (it reloads that project at once [proven, H-P1]) and check it on the device. zoon's restore writes the backup's copy without reading the OP-Z's first, checks it with the skip probe (the same push again, skipped when the file has its CRC: [protocol.md](protocol.md#write-rules), [proven 2026-12-09]), and reads it back (id 3–12) only when the probe is not skipped. A write that doesn't take is reported, not rolled back: the backup still holds the project.
