# zoon development

Everything behind the app: the OP-Z device package, the `opz` dev CLI, the engine SDK, simulator and lab, and what zoon knows about the OP-Z. Agents start with [AGENTS.md](../AGENTS.md): the conventions and the hard rules.

> [!IMPORTANT]
> Read the [golden safety rules](docs/README.md#golden-safety-rules) before anything talks to a real OP-Z: engines run with no memory protection and some device paths have no undo.

## Setup

**Prerequisites:** macOS or Linux (on Windows, [WSL](https://learn.microsoft.com/windows/wsl/install) 2 with Ubuntu: the dev servers open in the Windows browser at `localhost`, which also connects to the OP-Z), Node.js 24+, and on macOS the Xcode command-line tools (for the engine simulator).

```bash
npm install
npm run dev            # the app on http://localhost:5190 (try the demo OP-Z)
npm run lab            # the engine lab on http://localhost:5192 (needs the WebAssembly toolchain, below)
npm run recovery       # the recovery page (a full dump, the engine check and cleanup) on http://localhost:5194
npm run screen         # the live screen (what the OP-Z plays, named) on http://localhost:5198, dev only
npm test               # unit tests: core, CLI, lab, app, recovery, screen
npm run test:e2e       # Playwright on phone, iPhone (WebKit), tablet and desktop against the demo OP-Z
npm run test:e2e:lab   # Playwright on the lab: plays a note, the meters move
npm run lint && npm run typecheck
npm run build          # packages/app/dist/index.html, then dist/recovery/index.html
npm run opz -- --help  # the dev CLI
npm run internal       # zoon's maintainers: the private engines, below
npm run community      # the community engines (sinedied/zoon-community), below
```

**Private engines:** some engines' source lives in the private `sinedied/zoon-internal`. `npm run internal` clones it into `internal/` (git-ignored) and links its engines into `engines/` and its `TODO.md` at the root, so every command, page and skill finds them as before. Run it again to pull. Commit their changes in `internal/` (`git -C internal`). Without access (a fork), it skips them: their rows stay in the status and memory-slot tables, everything else builds, runs and tests, and the README's engines art test is skipped (it needs every released engine). CI checks them out with the `INTERNAL_DEPLOY_KEY` deploy key. It also holds maintainers-only packages (`internal/packages/*`, see its README), run from zoon's checkout with no install of their own: zoon's `npm test` runs their tests, and CI their typecheck and lint, when `internal/` is there.

**Community engines:** the engines OP-Z users contribute live in [sinedied/zoon-community](https://github.com/sinedied/zoon-community), never in zoon. `npm run community` clones it into `community/` (git-ignored, `--repo <url>` for your fork) and links its engines into `engines/` like the private ones, so every command, the lab and the app work on them. They take their slots and plug ids from their own part of the range ([sdk/memory-slots.md § Community range](sdk/memory-slots.md#community-range)), their rows go in `community/engines/README.md` and `community/memory-slots.md`, and their changes are committed in `community/` (`git -C community`). `opz new` makes one with `--community` (the default without `internal/`), `opz community move` turns an engine made among zoon's into one, and `opz community verify` is the gate each must pass. It runs on every pull request and daily, reproducing the `.engine` byte for byte with its [release SDK](sdk/README.md#release-sdks). The app lists them apart, behind a "community" switch. zoon's CI ignores them, its Pages deploy includes them once the `COMMUNITY_ENGINES` repository variable is `on`, and zoon-community dispatches that deploy on each push to its main. The whole procedure is the [opz-engine-community skill](../.agents/skills/opz-engine-community/SKILL.md).

Engine work needs two more toolchains:

- **WebAssembly** for the lab, the engines page's player and `opz catalog`: `dev/toolchain/wasi-sdk.sh` installs the wasi-sdk release CI uses into `~/opt/wasi-sdk` ([toolchain/README.md](toolchain/README.md#webassembly)). Homebrew's LLVM works for the lab too, but its modules differ from CI's ([sim/README.md](sim/README.md#building)).
- **Blackfin** for device builds, `crashcheck` and `cycles`: `dev/toolchain/setup.sh` builds it into `~/opt/bfin-elf` ([toolchain/README.md](toolchain/README.md)).

## Layout

| Path | What |
|---|---|
| [`packages/app/`](../packages/app/README.md) | The web app: Vite, Lit and TypeScript, built into one HTML file ([design system](../packages/app/DESIGN.md)) |
| [`packages/core/`](../packages/core/README.md) | `@zoon/core`: the OP-Z SysEx file service, file formats, backup zip, restore/install/tape plans, a fake OP-Z, and the update-mode console |
| [`packages/cli/`](../packages/cli/README.md) | The `opz` dev CLI: engines, the OP-Z's live log, firmware backups |
| [`packages/lab/`](../packages/lab/README.md) | The engine lab: an engine and the host model in the browser, on an on-screen OP-Z |
| [`packages/recovery/`](../packages/recovery/README.md) | The recovery page at the app's `/recovery/`: a full dump of an OP-Z in update mode, saved as one .zip, and the check and cleanup of unofficial engines |
| [`packages/screen/`](../packages/screen/README.md) | The live screen (dev only, not deployed): the OP-Z's state over USB or Bluetooth, every knob named as its engine means it (TE's full-track overview and its other screens, filling the screen) |
| [`engines/`](../engines/README.md) | zoon's engines and their status table: the app embeds the released ones |
| `internal/` | The private engines' clone (`npm run internal`, git-ignored), linked into `engines/`, and maintainers-only packages |
| `community/` | The community engines' clone (`npm run community`, git-ignored, sinedied/zoon-community), linked into `engines/` |
| [`dev/docs/`](docs/README.md) | What you need to know about the device, protocol, content, engines and firmware |
| [`dev/sdk/`](sdk/README.md), [`dev/sim/`](sim/README.md) | The engine SDK (C headers, templates) and the engine simulator |
| [`dev/toolchain/`](toolchain/README.md) | The Blackfin toolchain's setup |
| [`dev/engines/test/`](engines/test/README.md), [`dev/engines/inactive/`](engines/inactive/README.md) | Test engines (one shared probe identity) and engine source kept for later |
| [`docs/`](../docs/) | The logos, the README's engines art and the third-party notices |

## Building engines

Engines are fixed-point C for the OP-Z's Blackfin DSP. The `opz` CLI takes one from scaffold to the catalog:

```bash
npm run opz -- new wobble --kind synth     # or drum, fx: free memory slot and plug id (--community: a community engine)
npm run opz -- sim engines/wobble          # render the scenarios, with the ABI checks
npm run opz -- golden engines/wobble       # accept the renders
npm run opz -- check engines/wobble        # manifest, scenarios, goldens, device build
npm run opz -- crashcheck engines/wobble --full
npm run opz -- cycles engines/wobble       # CPU against the OP-Z's budget
npm run opz -- release engines/wobble && npm run opz -- build engines/wobble && npm run opz -- catalog engines/wobble
```

`opz catalog` puts the release in `dist/`, where the app picks it up, and redraws the README's engines art (`docs/images/engines.svg` and `engines-dark.svg`) and its engines badge's count (a test fails when either is stale). `npm run dev` also embeds work-in-progress builds, so you can try them on an OP-Z, and `npm run opz -- verbose-log on` turns the OP-Z's verbose log on (engine and CPU errors in `system.log`). The engine ABI is in [docs/engines.md](docs/engines.md), the SDK's headers and helpers in [sdk/README.md](sdk/README.md), the whole procedure in the [opz-engine skill](../.agents/skills/opz-engine/SKILL.md).

To hear an engine while you write it, `npm run lab` opens the [lab](../packages/lab/README.md): the engine's C and zoon's model of the OP-Z host compiled to WebAssembly (the same bits as the simulator), played from an on-screen OP-Z, the computer keyboard or a real OP-Z over USB MIDI, rebuilt on every save. Hidden **tweak** parameters ([sdk/README.md](sdk/README.md#tweaks)) get live sliders there and become constants on the device.

## What the OP-Z plays, live

The OP-Z sends its state to one client as TE's app shows it (StateSync, [docs/protocol.md](docs/protocol.md#statesync)): the open project's 16 patterns, every knob turned, the track, page and buttons held. zoon reads it, nothing more ([the replica](docs/protocol.md#the-replica-zoon)):

```bash
npm run opz -- live                        # a snapshot: every track's 18 bytes, named after its plug
npm run opz -- live --track lead --follow  # each change as it happens
npm run opz -- live --json                 # for tools; --record FILE keeps every frame
npm run opz -- live --demo                 # the fake OP-Z's scripted demo, no device
npm run screen                             # the same, as a screen, on http://localhost:5198
```

A zoon engine's knobs read as its `plug.json` names them (P1/P2, the doc's renamed knobs and zones), TE's as TE's guide does. Close TE's app and the zoon app first: the OP-Z serves one StateSync client.

## Firmware

`npm run opz -- firmware` makes a local copy of **your own** firmware, as a backup and as the reference for custom firmware work. It can decrypt the official `.zfw` with a key you supply, or read the OS off the unit in update mode using only whitelisted read-only console frames. `check`, `stage` and `clean` find and remove unofficial engines, the only subcommands that write to the OP-Z. Output goes to the git-ignored `dev/dump/`. Details and safety rules are in [docs/firmware.md](docs/firmware.md).

> [!CAUTION]
> The update-mode console is a root shell where one wrong byte can erase the unit. Use only `opz firmware`, never a serial terminal, and never commit or share anything in `dev/dump/`.

## Conventions

- [Conventional Commits](https://www.conventionalcommits.org/) for every commit, with the scopes in [AGENTS.md](../AGENTS.md).
- TypeScript runs unbuilt (Node's type stripping, erasable syntax only). Biome lints and formats (`npm run lint`), and CI fails on an unformatted file.
- Never commit teenage engineering material: firmware, keys, their engines, dumps or decompiled code.
