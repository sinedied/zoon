# Engines

op-zoo's curated synth, drum and FX engines for the OP-Z, one folder each. The app's catalog is built from this
folder; the dev kit that makes an engine is in [dev/sdk](../dev/sdk/README.md) and its commands are in the dev CLI
(`npm run opz -- --help`). Test engines live in [dev/test-engines](../dev/test-engines/README.md).

## Folder layout

```text
engines/<name>/
  plug.json             the manifest (EngineManifest: packages/core/src/engine/manifest.ts)
  presets.json          the presets (Preset[]): at least slot 0, index 0
  <name>.c              the engine (more .c/.h files may sit next to it)
  README.md             the engine's one-page manual; its first paragraph is the catalog description
  tests/*.scn           simulator scenarios (dev/sim/README.md)
  tests/golden/*.sha256 the golden render of each scenario (opz golden)
  build/                opz build, opz sim, opz crashcheck, opz cycles outputs (git-ignored)
    <name>.engine         the device binary (LDR stream), plus .elf, .map, .lst
    sim/renders/*.wav     scenario renders
  dist/<name>.engine    the released binary, copied by opz catalog (committed)
```

`<name>` is the device file name (`engines/<name>.engine` on the OP-Z): lowercase letters, digits and `_`, never a
teenage engineering or op-free engine name.

## What the app embeds

The app build embeds **every `engines/<name>/` that has `plug.json`, `presets.json` and `dist/<name>.engine`** as a
`CatalogEntry` (manifest, presets, the binary in base64, its SHA-256, and the README's first paragraph as the
description). Folders without `dist/` are work in progress and stay out of the catalog. Before it embeds or installs
an engine, the app checks the binary against its manifest with `verifyEngine(bytes, manifest)` from `@op-zoo/core`
(the OS loader's checks plus op-zoo's slot rules) and refuses it when that fails.

## From idea to catalog

```bash
npm run opz -- new fuzz --kind fx          # engines/fuzz/ from the template: test plug id, free memory slot
npm run opz -- sim engines/fuzz            # render the scenarios, listen to engines/fuzz/build/sim/renders/
npm run opz -- golden engines/fuzz         # accept the renders
npm run opz -- check engines/fuzz          # manifest, scenarios, goldens, device build
npm run opz -- crashcheck engines/fuzz     # what would crash an OP-Z
npm run opz -- cycles engines/fuzz         # CPU against the budget
# give it a released plug id (62000-62899) in plug.json, bump the versions, mark its row released in
# dev/sdk/memory-slots.md, rebuild:
npm run opz -- build engines/fuzz
npm run opz -- catalog engines/fuzz        # release checks, then dist/fuzz.engine
```

Every binary change needs `engine_version` and `plug.version` raised together (both below 128): the OP-Z only
re-imports a plug whose version increased.
