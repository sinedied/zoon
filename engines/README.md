# Engines

zoon's curated synth, drum and FX engines for the OP-Z, one folder each. The app's catalog is built from this
folder; the dev kit that makes an engine is in [dev/sdk](../dev/sdk/README.md) and its commands are in the dev CLI
(`npm run opz -- --help`). Test engines live in [dev/engines/test](../dev/engines/test/README.md), and source kept for
later work lives in [dev/engines/inactive](../dev/engines/inactive/README.md) without an active memory allocation.

## Status

An engine goes through three states:

- **in development**: early stage, not optimized, not tested on hardware.
- **experimental**: tested on an OP-Z, but its parameters or its sound may still change, and it may have quirks.
- **released**: optimized, validated on hardware, its CPU cost below, its own `icon.svg` and `doc` block (its tweaks
  baked into its code or kept, their defaults the device's constants): it is in the app's catalog and on its engines
  page.

`opz new` adds an engine's row (in development), `opz release` marks it released; set experimental by hand after a
first hardware test. Each engine's README mirrors its row in a status badge: `opz new`'s template starts it, `opz
release` sets it, set experimental by hand with the row (`opz check` warns and `opz catalog` fails when they
disagree). An active engine keeps its plug id; once installed, a released engine updates the build tried on an OP-Z
in place (raise the versions). A never-installed parked engine releases its repository id. CPU: `opz cycles`, in
cycles per sample (per voice for synths and drums), required for a release; the row holds the headline, the engine's
`.c` header the breakdown. `opz catalog` checks the row. The engines page lists each kind in the table's order.

| Engine | Kind | Status | CPU |
|---|---|---|---|
| `supasaw` | synth | released | 124 per voice, 140 driven |
| `pingpong` | fx | experimental | 72–83 steady by P2 (78–89 full line, 64–74 holding), worst block 122 (key 11, knobs moving) |
| `tonic` | drum | in development | |
| `gater` | tape fx | released | 31 steady (20 resting closed), worst block 70 (P1 and P2 at random, the keys changing); the fastest tremolo at 400 BPM 96, worst block 105 |
| `orbit` | tape fx | released | 78–162 steady by key (off 17), 181 with feedback (the 4-stage phasers), worst block 185 (the drifting phaser 4) |
| `ph3` | synth | released | 120–144 per voice by model, worst block 173 |
| `bonze` | synth | experimental | 125–146 per voice by mode, 168 with the LFO on pitch, worst block 238 (aura and ascend swept every block; budget exception in bonze.c) |
| `mf2` | synth | experimental | 90–154 per voice by path (clean 90, driven with an effect 154), worst block 163 |
| `shon` | synth | in development | |
| `space` | fx | released | 236–314 steady by key and knobs, worst block 391 |
| `buffer` | tape fx | experimental | |
| `push` | master fx | released | 96 steady, worst block 112 (a full-scale input, the plug selected again while playing), 1.7 at P1 0: under the chorus's 116 |
| `nioh` | drum | released | 75–122 per voice by sound (Release 255, the crunch drive), worst block 161 (the rim); the soak's costliest render 196 |
| `otoh` | drum | released | 58–106 per voice by sound (Release 64, the compressor), worst block 146 (the rim; its humanized roll compressed 158); the soak's costliest render 180 |
| `overdone` | master fx | released | 101 steady, worst block 102 (every tweak value and a full-scale input included), 1.0 at P1 0 |
| `stripes` | master fx | released | 99 steady, worst block 113 (every tweak value and a full-scale input included), 74 at P1 0 |
| `stage` | master fx | released | 98 steady, worst block 108 (a full-scale input and every tweak value included), 1.1 at P1 0 |
| `vinyl` | master fx | released | 101 steady, worst block 116 (117 at the costliest tweak values; a full-scale input included), 1.2 at P1 0: up to 1 over the chorus's 116, within the 120 agreed |
| `fume` | drum | in development | |

## Folder layout

```text
engines/<name>/
  plug.json             the manifest (EngineManifest: packages/core/src/engine/manifest.ts), with its "doc" block
  presets.json          the presets (Preset[]): at least slot 0, index 0
  <name>.c              the engine (more .c/.h files may sit next to it)
  README.md             the engine's short card: its icon (released engines), title, status badge, a one- or
                        two-sentence description (the catalog's: its first paragraph of text) and any credit line.
                        The design, numbers and CPU are in <name>.c's header; names, flags and versions in plug.json
  CHANGELOG.md          what a player hears changed in each plug.version, newest first (from its first hardware test)
  icon.svg              the engine's icon on the app's engines page (released engines)
  tests/*.scn           simulator scenarios (dev/sim/README.md)
  tests/golden/*.sha256 the golden render of each scenario (opz golden)
  build/                opz build, opz sim, opz crashcheck, opz cycles outputs (git-ignored)
    <name>.engine         the device binary (LDR stream), plus .elf, .map, .lst
    sim/renders/*.wav     scenario renders
  dist/<name>.engine    the released binary, copied by opz catalog (committed)
  dist/<name>.wasm      the engine and zoon's host model as WebAssembly, what the engines page's try plays (an
                        effect with supasaw linked in as its source), written by opz catalog (committed)
```

`<name>` is the device file name (`engines/<name>.engine` on the OP-Z): lowercase letters, digits and `_`, never a
teenage engineering engine name.

## The engines page

The app's **engines** tab documents the released engines the way teenage engineering's OP-Z guide documents its own
(guide § 24.1 synth engines): grouped as synths, drums, fx, tape fx and master fx, each with its icon, a type line, P1 (green)
and P2 (blue), the knobs that do something else than on TE's engines, a key map and notes. It reads plug.json's `doc`:

```jsonc
"doc": {
  "type": "seven-saw supersaw",                          // TE's type line: two to four lowercase words
  "p1": { "text": "…", "zones": [{ "to": 128, "name": "detune" }, { "to": 255, "name": "drive" }] },
  "p2": { "text": "…" },                                 // one line each; names are plug.parameter_names; false: unused
  "knobs": { "pan": { "name": "width", "text": "…" } },  // only what differs from the OS (EngineDoc's DOC_KNOBS)
  "keys": { "name": "gate", "text": "…", "names": "keys" }, // the key map: what they set, how, their names; or false
  "notes": [{ "title": "p1 and p2 by effect", "text": "…", "keys": true, "columns": ["p1", "p2"], "rows": [["…", "…"]] }]
}
```

`zones` (optional, any knob) split a knob's 0–255 travel where it changes job, down to a single value; note style's
modes (play mode) are drawn by the app, each with its dial LED's colour. `p1` or `p2`
`false`: a knob the engine doesn't use (push's P2, the OS's master drive), drawn as an empty dial, with no row. The key map
is a row like a knob's: a key cap, `name` (what the keys set, a word or two, as a knob's name) and the one-line `text`,
over the 24 keys drawn as on the OP-Z (F to E twice, the black keys numbered 1 to 0), each with
its name: the rows of the table `names` names, else of the table with `"follow": "key"`, or `names` itself as 24 names
when no table drives the keys (rebound's delay times); `false`: none (an engine whose table follows the key needs one
or the other). `notes` (optional, 1–8) hold what a one-line row can't, under the key map: each a page of its own, its
`title` by an unlit LED, folded until pressed (a caret), holding a paragraph (`text`), a table (`columns`, then `rows`
of one string per column, `""` for none) or both. A header that names a knob (`p1`, `p2`, `level`…) shows its dial.
`"keys": true` makes the 24 rows the keys, F to E twice: each row starts with its key's name from the key map
(buffer: each effect's P1 and P2). Ranges read with arrows: `1/64 → 1/2`.
Each spec's name bar has **try it**: an OP-Z docks under the page and plays the engine's `dist/<name>.wasm` (a synth on
the lead, a drum on the kick, an effect on its track with supasaw's lead or a built-in loop playing into it; a tape
effect's 16 steps start as plug.json's `"pattern"`, empty without one).
`icon.svg`: square `viewBox`, one colour (the app draws it as a mask in
its ink), shapes only: no script, links or images, at most 16 KB; a shade comes from `fill-opacity`, never an inner
`<mask>` (Safari draws it pixelated); an abstract pattern of the sound, like TE's. The dev server
(`npm run dev`) also shows unreleased engines that have a doc, with their status: `#/engines/<name>`.

## What the app embeds

The app build embeds **every `engines/<name>/` that has `plug.json`, `presets.json` and `dist/<name>.engine`** as a
`CatalogEntry` (manifest, presets, the binary in base64, its SHA-256, the README's first paragraph as the
description, `icon.svg`, the status row and `dist/<name>.wasm` in base64, which the engines page plays when you try
the engine; on the dev server, every engine plays from its current source, built into its `build/wasm/` when tried,
the lab's file). Folders without `dist/` are work in progress and stay out of the catalog. Before it embeds or installs
an engine, the app checks the binary against its manifest with `verifyEngine(bytes, manifest)` from `@zoon/core`
(the OS loader's checks plus zoon's slot rules) and refuses it when that fails.

## From idea to catalog

```bash
npm run opz -- new fuzz --kind fx          # engines/fuzz/ from the template: free plug id and memory slot
npm run opz -- sim engines/fuzz            # render the scenarios, listen to engines/fuzz/build/sim/renders/
npm run opz -- golden engines/fuzz         # accept the renders
npm run opz -- check engines/fuzz          # manifest, scenarios, goldens, device build
npm run opz -- crashcheck engines/fuzz     # what would crash an OP-Z
npm run opz -- cycles engines/fuzz         # CPU against the budget
# tried on an OP-Z: mark it experimental in the status table above
# to release: bake its tweaks into the code or keep them, write its "doc" block and icon.svg, then
npm run opz -- release engines/fuzz        # marks it released (same plug id): write its CPU in its status row
npm run opz -- build engines/fuzz
npm run opz -- catalog engines/fuzz        # release checks, then dist/fuzz.engine and dist/fuzz.wasm
```

Every binary change needs `engine_version` and `plug.version` raised together (both below 128): the OP-Z only
re-imports a plug whose version increased.
