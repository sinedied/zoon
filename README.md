<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/zoon-dark.svg">
    <img src="docs/brand/zoon.svg" alt="zoon" width="200">
  </picture>
</h1>

**Back up, restore and extend your teenage engineering OP-Z, from your phone.**

[![CI](https://img.shields.io/github/actions/workflow/status/sinedied/zoon/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/sinedied/zoon/actions/workflows/ci.yml) ![Node](https://img.shields.io/badge/node-%3E%3D24-3c873a?style=flat-square) ![Lit](https://img.shields.io/badge/ui-lit-324fff?style=flat-square) [![License](https://img.shields.io/badge/license-GPL--3.0--only-111214?style=flat-square)](LICENSE)

[Features](#features) · [Use it](#use-it) · [Development](#development) · [Engines](#building-engines) · [Firmware](#firmware) · [Docs](dev/docs/README.md)

<img src="docs/images/backups.png" alt="Backups: the round back-up key, step lights and the backup list" width="280"> &nbsp; <img src="docs/images/sounds.png" alt="Slots: the bass track's ten slot keys with a pending change" width="280">

</div>

zoon is a web app that keeps an OP-Z safe and makes it yours. It backs up the whole device in one tap and puts it back, showing exactly what will change first. It also installs curated synths and effects. It's built as **one self-contained HTML file** that works offline, mobile first, in the OP-Z's own design language.

The repo is also home to zoon's own engines and, later, a curated custom firmware. It ships the TypeScript device package, the engine SDK, a simulator and the dev tools to build them.

> [!IMPORTANT]
> An independent project, not affiliated with teenage engineering. OP-Z is their product and trademark. zoon ships no teenage engineering firmware, engines, keys or artwork. Features marked **experimental** in the app have not been tried on a real OP-Z yet: see the [hardware checklist](dev/docs/open-questions.md).

## Features

- 🔒 **Beta**: for now zoon opens to its testers only. The first time, it says plainly that it is unofficial and unsupported, and suggests a full copy of your projects and samples through content mode before changing anything.
- 💾 **One-tap backup** over USB or Bluetooth: which plug sits in every slot and the zoon engines in use (the OP-Z can't give those back), in seconds. Turn **with projects** on to add the 10 projects (about 4 minutes, over USB or Bluetooth; copying the content-mode disk is faster).
- 📦 **The last 10 backups** kept in the browser, one tap from the device page: rename, download as a `.zip` (a manifest and per-file hashes), add one back, delete.
- ↩️ **Restore** the slots and the projects you pick: it writes, reads back to verify and rolls back on failure. Your own samples are never left without a slot.
- 🎛️ **Slots**: every track's ten slots shown as the OP-Z's black keys, filled with the plugs on the device now. Swap in curated engines or the OP-Z's own engines and kits, see what will change, then apply in one tap. One progress bar that fills once shows what the OP-Z is doing.
- 📶 **Bluetooth** (experimental): no cable needed in Chrome or Edge (desktop, Android) or Bluefy (iPhone, iPad). Checked on a real OP-Z: a full backup with projects in a bit under 5 minutes, engine installs work.
- 🧪 **Demo OP-Z**: a simulated device in the page, so you can try everything without hardware. Its backups stay in the page (gone on reload) and are refused on a real OP-Z.
- ✈️ **Offline**: one `index.html` (≈ 350 KB) with everything inlined. It can be installed as an app when served over https.

## Use it

Open the [app on GitHub Pages](https://sinedied.github.io/zoon/), or build it and open `packages/app/dist/index.html`. Then switch the OP-Z on normally, close teenage engineering's OP-Z app, plug it in with a USB-C data cable (or press the Bluetooth button under it: its light flashes blue), and tap **connect**.

| Browser | Back up / restore (USB MIDI) | Over Bluetooth | Keep and download backups |
|---|---|---|---|
| Chrome, Edge (desktop) | ✅ | ✅ | ✅ |
| Chrome (Android) | ✅ (USB-C) | ✅ | ✅ |
| iPhone, iPad | with a Web MIDI browser app | with Bluefy | ✅ |
| Firefox, Safari (desktop) | — | — | ✅ |

<details>
<summary>What a backup holds</summary>

| | backup | with projects |
|---|---|---|
| The plug in every slot of every track (engines, drum kits, your samples) | ✅ | ✅ |
| zoon engines in use | ✅ | ✅ |
| The 10 projects | — | ✅ |

teenage engineering's own engines and kits are never copied: every OP-Z already has them. The audio of your own samples, the presets you stored by hand and the device settings live on the content-mode disk: copy it to your computer to keep them.

</details>

## Development

**Prerequisites:** Node.js 24+, and on macOS the Xcode command-line tools (for the engine simulator).

```bash
npm install
npm run dev            # the app on http://localhost:5190 (try the demo OP-Z)
npm run lab            # the engine lab on http://localhost:5192 (needs the WebAssembly toolchain, below)
npm test               # unit tests: package, CLI, lab, app
npm run test:e2e       # Playwright on phone, iPhone (WebKit), tablet and desktop against the demo OP-Z
npm run test:e2e:lab   # Playwright on the lab: plays a note, the meters move
npm run lint && npm run typecheck
npm run build          # packages/app/dist/index.html
```

| Path | What |
|---|---|
| [`packages/app/`](packages/app/README.md) | The web app: Vite, Lit and TypeScript, built into one HTML file ([design system](packages/app/DESIGN.md)) |
| [`packages/core/`](packages/core/README.md) | `@zoon/core`: the OP-Z SysEx file service, file formats, backup zip, restore/install/tape plans, and a fake OP-Z |
| [`packages/cli/`](packages/cli/README.md) | The `opz` dev CLI: `npm run opz -- --help` |
| [`packages/lab/`](packages/lab/README.md) | The engine lab: an engine and the host model in the browser, on an on-screen OP-Z |
| [`dev/docs/`](dev/docs/README.md) | What you need to know about the device, protocol, content, engines and firmware |
| [`dev/sdk/`](dev/sdk/README.md), [`dev/sim/`](dev/sim/README.md) | The engine SDK (C headers, templates) and the engine simulator |
| [`engines/`](engines/README.md) | zoon's curated engines; the app embeds the released ones |

Commits follow [Conventional Commits](https://www.conventionalcommits.org/). See [AGENTS.md](AGENTS.md) for conventions and the hard rules.

## Building engines

Engines are fixed-point C for the OP-Z's Blackfin DSP. The `opz` CLI takes one from scaffold to the catalog:

```bash
npm run opz -- new wobble --kind synth     # or drum, fx: free memory slot and plug id
npm run opz -- sim engines/wobble          # render the scenarios, with the ABI checks
npm run opz -- golden engines/wobble       # accept the renders
npm run opz -- check engines/wobble        # manifest, scenarios, goldens, device build
npm run opz -- crashcheck engines/wobble --full
npm run opz -- cycles engines/wobble       # CPU against the OP-Z's budget
npm run opz -- release engines/wobble && npm run opz -- build engines/wobble && npm run opz -- catalog engines/wobble
```

The device steps need the Blackfin toolchain, which [`dev/toolchain/setup.sh`](dev/toolchain/setup.sh) builds into `~/opt/bfin-elf` (about 6 minutes). `npm run dev` also embeds work-in-progress builds, so you can try them on an OP-Z, and `npm run opz -- verbose-log on` turns the OP-Z's verbose log on (engine and CPU errors in `system.log`). AI agents get the whole procedure from the [`opz-engine` skill](.agents/skills/opz-engine/SKILL.md).

To hear an engine while you write it, `npm run lab` opens the [lab](packages/lab/README.md): the engine's C and zoon's model of the OP-Z host compiled to WebAssembly (the same bits as the simulator), played from an on-screen OP-Z, the computer keyboard or a real OP-Z over USB MIDI, rebuilt on every save. Hidden **tweak** parameters ([dev/sdk/README.md](dev/sdk/README.md#tweaks)) get live sliders there and become constants on the device. It needs clang with WebAssembly support once: `brew install llvm lld wasi-libc wasi-runtimes` on macOS.

## Firmware

`npm run opz -- firmware` makes a local copy of **your own** firmware, as a backup and as the reference for custom firmware work. It can decrypt the official `.zfw` with a key you supply, or read the OS off the unit in update mode using only whitelisted read-only console frames. Output goes to the git-ignored `dev/firmware-dump/`. Details and safety rules are in [dev/docs/firmware.md](dev/docs/firmware.md).

> [!CAUTION]
> The update-mode console is a root shell where one wrong byte can erase the unit. Use only `opz firmware`, never a serial terminal, and never commit or share anything in `dev/firmware-dump/`.

## Credits

Thanks to [ioma8](https://github.com/ioma8/opz-firmware-notes), who first decrypted the OP-Z firmware, and to [op-free](https://github.com/mutlisensor/op-free) for showing the way. They made this work possible. None of this would exist without [teenage engineering](https://teenage.engineering), who dreamed up such a unique little device.

zoon includes third-party code under its own licenses: see [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).
