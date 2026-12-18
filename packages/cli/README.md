# opz, the dev CLI

zoon's command line for engines, the device and firmware. TypeScript run unbuilt by Node 24.

```bash
npm run opz -- --help              # every command, one line each
npm run opz -- <command> --help    # its usage
```

Commands take `--json` where they report and exit 0 (ok), 1 (failed), 2 (usage) or 3 (no Blackfin toolchain: run [dev/toolchain/setup.sh](../../dev/toolchain/setup.sh)).

## Commands

| Area | Commands | Procedure |
|---|---|---|
| Engines | `new`, `sim`, `golden`, `check`, `build`, `verify`, `crashcheck`, `cycles`, `estimate`, `wasm`, `release`, `catalog`, `internal` (the private engines), `community` (the community engines: clone, move, verify) | [dev/README.md § Building engines](../../dev/README.md#building-engines), the [opz-engine skill](../../.agents/skills/opz-engine/SKILL.md) |
| Device | `live`, `log`, `verbose-log`, `ab` | [dev/README.md § What the OP-Z plays](../../dev/README.md#what-the-op-z-plays-live) (live), [device.md § Live log](../../dev/docs/device.md#live-log-over-usb-debug-mode), [open-questions.md](../../dev/docs/open-questions.md) (A/B) |
| Firmware | `firmware` | [firmware.md](../../dev/docs/firmware.md) |

Only the whitelisted SysEx and console frames of `@zoon/core` and this package may reach a device ([golden safety rules](../../dev/docs/README.md#golden-safety-rules)).

## Layout

| Path | What |
|---|---|
| [src/cli.ts](src/cli.ts) | The command registry and `--help` |
| [src/commands/](src/commands/) | One file per command, exporting a `Command` (`summary`, `usage`, `run`) |
| [src/engine/](src/engine/) | Engine work: scaffolding, the simulator and device bench, the toolchain, tweaks and tables, WebAssembly builds, the status and slot tables |
| [src/oslog/](src/oslog/) | The OP-Z's live log and crash-log symbols |
| [src/firmware/](src/firmware/) | Firmware backup: decrypting a `.zfw`, reading the OS in update mode (the console's frames, `ConsoleDevice` and the listing are `@zoon/core/firmware/*`, shared with the recovery page) |
| [src/ab/](src/ab/) | Hardware A/B against the simulator: MIDI sequences, USB audio capture, the report |
| [src/device/](src/device/) | The OP-Z's USB-MIDI ports as an `Opz` from `@zoon/core` |
| [ghidra/](ghidra/) | The Ghidra script behind `opz estimate` |

A new command is a file in `src/commands/` plus its line in `COMMANDS` (`src/cli.ts`).

## Tests

`npx vitest run --project cli`.
