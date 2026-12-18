# AGENTS.md

zoon: tools and new sound engines for the teenage engineering OP-Z.

## Layout

| Path | What |
|---|---|
| `packages/app/` | Web app (Vite + Lit + TS), built into one offline `dist/index.html`, deployed to GitHub Pages; its engines page's player (`oz-player`, `oz-opz`, `src/audio/`) plays engines from their `dist/<name>.wasm` |
| `packages/core/` | `@zoon/core`: SysEx file service, StateSync, file formats, sample packs (`samples/`), plans, backup zip, fake OP-Z; `play/`: the OP-Z's keys, knobs, parameter bytes and layout the lab and the app's player share. `firmware/`: the update-mode console (its frame whitelist, `ConsoleDevice`, the full dump and its zip, the engine check and cleanup) the CLI and the recovery page share. Shared by app, lab, recovery and CLI; no DOM |
| `packages/cli/` | `opz` dev CLI (TS, run with Node type stripping): engines, the OP-Z's live log (`opz log`), firmware dumps and the unofficial-engine check and cleanup (`opz firmware check\|stage\|clean`) |
| `packages/cfw/` | `@zoon/cfw` (standalone experimental CFW package and `npm run cfw` CLI, kept separate from `@zoon/core`, `@zoon/cli` and the web app): OS 1.2.45 LDR patcher, CFW-only console whitelist (`os.ldr`/`os.crc32` renames) and keyless stage/flash workflow |
| `packages/emu/` | `@zoon/emu` (end-to-end Blackfin+ OP-Z OS 1.2.45 firmware emulator and interactive Web UI, `npm run emu` at `http://localhost:5196`): boots your own stock or CFW `os.ldr` against a disposable `/yaffs2/` copy with all 51 keys, 4 dials, 53 live RGBW+blink LEDs, WebAudio streaming + WAV bounce, live RAM inspector and a virtual update-mode console for testing `@zoon/cfw` flashes offline |
| `packages/lab/` | Engine lab (Vite + Lit + TS dev tool, `npm run lab`): plays an engine's WASM build with the host model on an on-screen OP-Z, live tweaks, hot rebuild |
| `packages/recovery/` | Recovery page (Vite + Lit + TS, `npm run recovery`): a full dump of an OP-Z in update mode (Web Serial), saved as one .zip, and the engines tab (the check and cleanup of unofficial engines, local builds only for now). Built into the app's `dist/recovery/`, served at `/recovery/`, linked from nowhere |
| `packages/screen/` | Live screen (Vite + Lit + TS, `npm run screen`, dev only, never built or deployed): follows an OP-Z over USB or Bluetooth as a StateSync replica (`@zoon/core`'s `live/`, read only) and names every knob from the engines' plug.json. TE's full-track overview and every other screen of TE's app the OP-Z feeds (master's chord and the lights computed by zoon's port), filling the screen with no scrolling |
| `dev/` | The developer guide, [dev/README.md](dev/README.md): setup, layout, the engine flow, firmware. The root `README.md` is user-facing: dev content goes here |
| `dev/cfw/` | Experimental OS 1.2.45 Blackfin C/assembly patch sources (`kb1`, `speed2x`), `bfin-elf-run` simulator tests, current status and spare-unit hardware checklist ([dev/cfw/README.md](dev/cfw/README.md)) |
| `dev/sdk/`, `dev/sim/` | Engine SDK (C headers, templates, linker script) and the C engine simulator (native + WASM) |
| `dev/docs/` | Essential device, protocol, engine and firmware docs. Read these before touching device code |
| `engines/` | Curated zoon engines (source + built artifacts); only real engines, the app's catalog and engines page read it. Their status table (in development, experimental, released) is in [engines/README.md](engines/README.md) |
| `internal/` | Git-ignored clone of the private `sinedied/zoon-internal` (maintainers only, `npm run internal`): the private engines' source and `TODO.md`, linked as `engines/<name>` and `TODO.md`. Absent in forks: those engines are skipped |
| `community/` | Git-ignored clone of `sinedied/zoon-community` (`npm run community`, `--repo` a fork): the engines OP-Z users contribute, linked as `engines/<name>`, in their own slot and plug id range (`dev/sdk/memory-slots.md` § Community range), their status and slot rows in `community/README.md` and `community/memory-slots.md`. The app lists them behind a "community" switch |
| `dev/engines/test/` | Test engines (one shared probe identity, never in the catalog): `host_probe` for the hardware A/B, `param_probe` for extra-parameter routes |
| `dev/engines/inactive/` | Engine source retained without an active slot reservation or default catalog/check inclusion |
| `docs/icons/` | Logo sources: wordmark (light, dark), favicon, app icon. `node packages/app/scripts/make-icons.ts` renders the app's PNG icons from `app-icon.svg`; `node packages/app/scripts/make-og.ts` the link preview card (`public/og.png`) and the GitHub social preview (`docs/images/social-preview.png`) from the dark wordmark and engine icons |
| `docs/images/` | The GitHub social preview (`social-preview.png`, from `make-og.ts`) and the README's engines art (`engines.svg`, `engines-dark.svg`): the released engines by kind, drawn by `node packages/app/scripts/make-engines-art.ts`, which `opz catalog` runs. It also sets the README's engines badge count. A test fails when either is stale |
| `.agents/skills/` | Agent skills: `opz-engine` (build, test and release a synth, drum or FX engine), `opz-engine-docs` (an engine's engines-page doc and icon), `opz-engine-cleanup` (rework an engine's README and source comments to the short card), `opz-engine-community` (make, move and publish a community engine) |

## Commands

```bash
npm install
npm run dev            # app dev server, http://localhost:5190
npm run lab            # engine lab, http://localhost:5192 (needs the WASM toolchain: dev/sim/README.md)
npm run recovery       # recovery page, http://localhost:5194
npm run screen         # live screen, http://localhost:5198 (dev only)
npm run emu:build      # build native Blackfin+ OP-Z firmware emulator (packages/emu/native/build/opz-emu)
npm run emu            # OP-Z firmware emulator Web UI, http://localhost:5196
npm run emu:cfw -- help # virtual update-mode CFW flash/restore CLI against the emulator
npm test               # all unit tests (vitest)
npm run lint           # biome
npm run typecheck
npm run build          # app → packages/app/dist/index.html, then the recovery page → dist/recovery/index.html
npm run opz -- --help  # dev CLI
npm run internal       # clone or pull the private engines into internal/ and link them (maintainers only)
npm run community      # clone or pull the community engines into community/ and link them
npm run cfw -- help    # standalone experimental CFW CLI (@zoon/cfw)
```

## Conventions

- **Conventional Commits** for every commit: `feat(app): …`, `fix(core): …`, `docs(dev): …`, `chore: …`. Scopes: `app`, `core`, `cli`, `cfw`, `emu`, `sim`, `sdk`, `lab`, `recovery`, `screen`, `engines`, `skills`, `docs`, `ci`.
- TypeScript runs unbuilt (`.ts` imports, erasable syntax only: no enums, namespaces or parameter properties). Lit components use `static properties` with `declare` fields (no decorators).
- Keep code split by responsibility: no DOM in `packages/core`, no device logic in components.
- **No hard wraps in Markdown:** one line per paragraph or list item. Editors and GitHub wrap it.
- **No `;` mid-sentence** in any prose you write (docs, skills, comments, UI text): a period, a colon or a comma instead.

## Workflow

- **Replies to the user:** only facts, numbers and the context needed to decide or to understand what changed. No filler, recaps or narration.
- **Always commit your changes** when a task is done, in Conventional Commits. Commit only your own files, after `npx biome check --write <your files>` (CI fails on any unformatted file).
- **Private engines** (`engines/<name>` links into `internal/`, `TODO.md` too): commit their changes in `internal/` (`git -C internal`), never here. Their status and memory-slot rows stay in this repo. A new private engine: `npm run opz -- new <name> --kind … --dir internal/engines`, then `npm run internal -- --link`.
- **Community engines** (`engines/<name>` links into `community/`): commit their changes in `community/` (`git -C community`), never here, and their status and memory-slot rows too (`community/README.md`, `community/memory-slots.md`): zoon's tables never hold one. `opz new` makes one of zoon's engines when `internal/` is there, a community one otherwise: pass `--zoon` or `--community` to be explicit. Their publishing gate is `npm run opz -- community verify engines/<name>` (the opz-engine-community skill).
- **One dev server of each kind:** at most one app (`npm run dev`), one lab (`npm run lab`), one recovery (`npm run recovery`), one emulator (`npm run emu`) and one screen (`npm run screen`) server run at a time. Before starting one, check its port (`lsof -iTCP:5190 -sTCP:LISTEN`, `5192` for the lab, `5194` for the recovery page, `5196` for the emulator, `5198` for the screen): if it's already running, just open its URL. The ports are strict: a second server fails instead of taking the next port. All five run `vite --configLoader runner`, so their server-side plugins' workspace packages are config dependencies: an edit to `packages/core` or `packages/cfw` restarts the server with the new code.
- **The OP-Z's live state while debugging:** `npm run opz -- live` prints every track's 18 bytes as the OP-Z holds them, named after the plug on the track (`--track lead --follow` streams each change, `--json` for tools). Read only, one StateSync client at a time (TE's app and the screen closed).
- **Open the lab after every engine change:** `http://localhost:5192/?engine=<name>` opens it on `engines/<name>` (start `npm run lab` first if it isn't running).

## Hard rules

- Never copy a private engine's source (anything under `internal/`) into this repo, its commits or its docs: it stays in `sinedied/zoon-internal`.
- Never commit teenage engineering material: firmware (`*.zfw`, `*.ldr`), keys, TE engines, decompiled code or dumps.
- Never send unknown SysEx or update-mode console commands. Only the whitelisted ones in `packages/core` and `packages/cli` may reach a device. The only console file writes are `0x37` and `0x29` from the engine cleanup's plan or the rename test (`dev/docs/firmware.md`).
- **Third-party sources:** a project, app or plugin whose code or data zoon uses is named only in [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md) and the license notices a file must carry (ph3's Open303), and is added there only with the user's approval. teenage engineering's own firmware and apps (the docs' `[code]` and `[code app]` evidence), hardware, published techniques and design inspirations are fine to use and mention.
- **No hang trap in an engine** ([dev/docs/engines.md](dev/docs/engines.md#rules) rule 11): never a short loop that fills a local array from the engine's own tables with a multiply. It hung the OP-Z with `fuse` and `nioh`, and `opz build` fails on it: compute each value where it's read or write the statements out, never work around the check.
- **Every test engine uses the probe identity** (`dev/engines/test/`): name `host_probe`, plug id 62901, memory slot 58 (5 KB: only `slot_probe` takes it past 89, for H-16). An engine can't be removed from an OP-Z (its definition and memory slot stay), so test engines replace each other instead of piling up. Don't run `opz new` for one: copy the identity into its `plug.json`, raise `engine_version` and `plug.version` past the highest version given so far (one shared counter, < 128, kept in [dev/engines/test/README.md](dev/engines/test/README.md)) and restart the OP-Z after installing.
