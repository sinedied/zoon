# Engines

zoon's curated synth, drum and FX engines for the OP-Z, one folder each. The app's catalog embeds those with a `dist/` build (written by `opz catalog`). Others are work in progress. The dev kit that makes an engine is in [dev/sdk](../dev/sdk/README.md) and its commands are in the dev CLI (`npm run opz -- --help`). Test engines live in [dev/engines/test](../dev/engines/test/README.md), and source kept for later work lives in [dev/engines/inactive](../dev/engines/inactive/README.md) without an active memory allocation.

Engines made by OP-Z users live in [zoon-community](https://github.com/sinedied/zoon-community), linked here by `npm run community` (their status table is that repository's `engines/README.md`). This folder and its table are zoon's own.

## Missing engines?

Some of the engines listed below (like ph3, bonze, and fuse) are ports of closed-source commercial VSTs (not yet released) that I've been working on for quite some time. I decided to make the OP-Z versions free to use, but you won't find their source code here. 🙂

## Status

An engine goes through three states:

- **in development**: early stage, not optimized, not tested on hardware.
- **experimental**: tested on an OP-Z, but its parameters or its sound may still change, and it may have quirks.
- **released**: optimized, validated on hardware, its CPU cost below, its own `icon.svg` and `doc` block (its tweaks baked into its code or kept, their defaults the device's constants): it is in the app's catalog and on its engines page.

CPU: `opz cycles`, in cycles per sample (per voice for synths and drums). The breakdown is in each engine's `.c` header. The engines page lists each kind in the table's order.

| Engine | Kind | Status | CPU |
|---|---|---|---|
| `supasaw` | synth | released | 126 per voice, 142 driven |
| `rebound` | fx | released | 80–86 steady by P2 (70–74 holding), worst block 122 (key 11, knobs moving) |
| `tonic` | drum | in development | |
| `gater` | tape fx | released | 31 steady (20 resting closed), worst block 70 (P1 and P2 at random, the keys changing); the fastest tremolo at 400 BPM 96, worst block 105 |
| `orbit` | tape fx | released | 78–162 steady by key (off 17), 181 with feedback (the 4-stage phasers), worst block 185 (the drifting phaser 4) |
| `ph3` | synth | released | 126–151 per voice by model, worst block 178 |
| `bonze` | synth | released | 125–147 per voice by mode, 169 with the LFO on pitch, worst block 238 (aura and ascend swept every block; budget exception in bonze.c) |
| `fuse` | synth | released | 90–154 per voice by path (clean 90, driven with an effect 154), worst block 163, ~4 more since v6 |
| `space` | fx | released | 240–318 steady by key and knobs, worst block 395 |
| `buffer` | tape fx | released | 148–191 by key on the device's cold code cache (no effect 29), worst block 201 (the filter); `opz cycles` alone 65–92, worst block 109 |
| `push` | master fx | released | 96 steady, worst block 112 (a full-scale input, the plug selected again while playing), 1.7 at P1 0: under the chorus's 116 |
| `nioh` | drum | released | 75–122 per voice by sound (Release 255, the crunch drive), worst block 163 (the rim); the soak's costliest render 198 |
| `otoh` | drum | released | 65–107 per voice by sound (Release 64, the compressor), worst block 146 (the rim; its humanized roll compressed 159); the soak's costliest render 180 |
| `overdone` | master fx | released | 101 steady, worst block 102 (every tweak value and a full-scale input included), 1.0 at P1 0 |
| `stripes` | master fx | released | 99 steady, worst block 113 (every tweak value and a full-scale input included), 74 at P1 0 |
| `stage` | master fx | released | 98 steady, worst block 108 (a full-scale input and every tweak value included), 1.1 at P1 0 |
| `vinyl` | master fx | released | 101 steady, worst block 116 (117 at the costliest tweak values; a full-scale input included), 1.2 at P1 0: up to 1 over the chorus's 116, within the 120 agreed |
| `fume` | drum | in development | |
| `nori` | synth | experimental | |
| `shon` | synth | experimental | |
| `final` | master fx | in development | |
| `helix` | synth | in development | 122–132 per voice mono by shape zone, 135–146 in stereo unison (141 in the rhythm zone, the bench's tick callback), worst block 158, the same for every genome, the soak's costliest render 158 |

## Folder layout

```text
engines/<name>/
  plug.json      the manifest (EngineManifest), with its "doc" block
  presets.json   the presets (Preset[])
  <name>.c       the engine, its design, numbers and CPU in its header (more .c/.h files may sit next to it)
  README.md      the short card: icon, title, status badge, a one- or two-sentence description (the catalog's), any credit line
  CHANGELOG.md   what a player hears changed in each plug.version, from its first hardware test
  icon.svg       its icon on the app's engines page (released engines)
  tests/         simulator scenarios (*.scn) and their golden renders (golden/*.sha256)
  build/         opz build, sim, crashcheck and cycles outputs (git-ignored)
  dist/          <name>.engine and <name>.wasm (the engines page's player), written by opz catalog (committed)
```

`<name>` is the device file name (`engines/<name>.engine` on the OP-Z): lowercase letters, digits and `_`, never a teenage engineering engine name.
