<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/icons/zoon-dark.svg">
    <img src="docs/icons/zoon.svg" alt="zoon" width="200">
  </picture>
</h1>

**New life for your OP-Z.**

[![Ko-fi](https://img.shields.io/badge/ko--fi-support-f6c700?style=flat-square&labelColor=3a3b3f&logo=kofi&logoColor=white)](https://ko-fi.com/sinedied) [![Engines](https://img.shields.io/badge/engines-15-e8392c?style=flat-square&labelColor=3a3b3f)](https://sinedied.github.io/zoon/#/engines) [![CI](https://img.shields.io/github/actions/workflow/status/sinedied/zoon/ci.yml?branch=main&style=flat-square&labelColor=3a3b3f&label=ci)](https://github.com/sinedied/zoon/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-GPL--3.0--or--later-3b7cf0?style=flat-square&labelColor=3a3b3f)](LICENSE)

⭐ If you like zoon, star it on GitHub, and support it on [GitHub Sponsors](https://github.com/sponsors/sinedied) or [Ko-fi](https://ko-fi.com/sinedied).

[Features](#features) · [Engines](#engines) · [Get started](#get-started) · [Make your own engines](#make-your-own-engines)

<p>
  <a href="https://sinedied.github.io/zoon/#/engines">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/engines-dark.svg">
      <img src="docs/images/engines.svg" alt="zoon's engines, by kind">
    </picture>
  </a>
</p>

</div>

zoon takes your OP-Z into uncharted territory of sound: new synths, drums and effects compatible with the official firmware. Hear it in the browser, then install it in a tap, after a backup that puts everything back if you change your mind. It runs in the browser, works offline and installs as an app.

> [!IMPORTANT]
> zoon is in closed beta: for now it opens to its testers only. It's an independent, unsupported project, not affiliated with teenage engineering: copy your projects and samples through content mode before changing anything. OP-Z is teenage engineering's product and trademark, and zoon ships none of their firmware, engines, keys or artwork.

## Features

- 🎹 **New synths, drums and effects** for your OP-Z, each with its guide and a player to try it before you install it.
- 🎛️ **Synths beyond P1 and P2**: they also take over the filter, envelope or other knobs as controls of their own, for a far wider range of sounds.
- 🥁 **Drum synths**: the OP-Z's drum tracks only played sample kits. zoon's drum machines synthesize every hit, a different sound on each key.
- 📼 **New tape and master effects**: the OP-Z had a single fixed one on each of these tracks. zoon brings gates, modulation, compression, drive and more.
- 💾 **One-tap backup**: the plug in every slot and the zoon engines in use, in seconds. Turn **with projects** on to add the 10 projects (about 4 minutes).
- 📦 **Your last 10 backups**, kept in the browser: rename, download as a `.zip`, add one back, delete.
- 📶 **USB or Bluetooth**: plug in a USB-C cable, or go wireless in Chrome or Edge (desktop, Android) or Bluefy (iPhone, iPad).
- ✈️ **Offline**: one self-contained HTML file, installable as an app.

## Engines

zoon's engines cover every kind of OP-Z track: **synths** for bass, lead, arp and chord, **drums** for kick, snare, perc and sample, **fx** for the two send effects, **tape fx** for the tape track and **master fx** for the master track.

The [engines page](https://sinedied.github.io/zoon/#/engines) documents each one the way the OP-Z guide does (P1 and P2, the knobs that differ from the OS, what its keys play) and plays it right there: its own code on an on-screen OP-Z, from its keys, your computer keyboard or the mouse. Install them from the device page, in any slot that fits.

> [!WARNING]
> zoon engines can't be used alongside other custom engines: their memory slots may clash and leave your OP-Z unusable. If you installed any before, back up your OP-Z and factory reset it before using zoon.

## Get started

1. Update your OP-Z to OS 1.2.45, the latest.
2. Open [zoon](https://sinedied.github.io/zoon/) in a browser from the table below. To use it offline, install it as an app from the browser's menu.
3. Switch the OP-Z on normally and close teenage engineering's OP-Z app.
4. Plug it in with a USB-C data cable, or press the Bluetooth button under it (its light flashes blue).
5. Tap **connect**, and back up before you change anything.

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

## Make your own engines

zoon's engines are made with its own SDK, and so can yours: fixed-point C for the OP-Z's Blackfin DSP, with everything to write, hear and check one before it reaches a device.

- **The SDK**: the engine ABI as C headers, templates for synths, drums and effects, tweaks and tables for live tuning.
- **The simulator** renders an engine's scenarios on your computer, checks the ABI and compares golden renders.
- **The lab** plays it in the browser on an on-screen OP-Z, from your keyboard or a real OP-Z, rebuilt on every save.
- **The `opz` CLI** scaffolds it, builds it for the device, crash-checks it and measures its CPU against the OP-Z's budget.

```bash
npm install
npm run opz -- new wobble --kind synth  # scaffold a synth in engines/wobble
npm run lab                             # play it, rebuilt on every save
npm run opz -- sim engines/wobble       # render its test scenarios
```

> [!CAUTION]
> An engine runs on the OP-Z with no memory protection: a bad one can crash it. Read the [safety rules](dev/docs/README.md#golden-safety-rules) and try yours in a spare project.

Setup, toolchains and the whole workflow are in the [developer guide](dev/README.md), the ABI in the [SDK](dev/sdk/README.md), and what zoon knows about the OP-Z in the [docs](dev/docs/README.md).

## Credits

Thanks to [ioma8](https://github.com/ioma8/opz-firmware-notes), who first decrypted the OP-Z firmware, and to [op-free](https://github.com/mutlisensor/op-free) for showing the way. They made this work possible. None of this would exist without [teenage engineering](https://teenage.engineering), who dreamed up such a unique little device.

zoon includes third-party code under its own licenses: see [THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).
