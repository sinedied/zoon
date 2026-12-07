<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/icons/zoon-dark.svg">
    <img src="docs/icons/zoon.svg" alt="zoon" width="200">
  </picture>
</h1>

**New life for your teenage engineering OP-Z: back up, restore and add curated synths and effects, from your phone.**

[![Open the app](https://img.shields.io/badge/app-open-f6c700?style=flat-square)](https://sinedied.github.io/zoon/) [![CI](https://img.shields.io/github/actions/workflow/status/sinedied/zoon/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/sinedied/zoon/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-GPL--3.0--only-111214?style=flat-square)](LICENSE)

[Features](#features) · [Engines](#engines) · [Get started](#get-started) · [Development](#development)

<a href="https://sinedied.github.io/zoon/#/engines">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/engines-dark.svg">
    <img src="docs/images/engines.svg" alt="zoon's engines, each with its icon, name and kind">
  </picture>
</a>

</div>

zoon is a web app that keeps an OP-Z safe and makes it yours. Back up the whole device in one tap and put it back, seeing exactly what will change first, then fill its slots with zoon's own synths, drums and effects. It runs in the browser, works offline and installs as an app: mobile first, in the OP-Z's own design language.

> [!IMPORTANT]
> zoon is in closed beta: for now it opens to its testers only. It's an independent, unsupported project, not affiliated with teenage engineering: copy your projects and samples through content mode before changing anything. OP-Z is teenage engineering's product and trademark, and zoon ships none of their firmware, engines, keys or artwork.

## Features

- 💾 **One-tap backup** over USB or Bluetooth: the plug in every slot and the zoon engines in use, in seconds. Turn **with projects** on to add the 10 projects (about 4 minutes).
- 📦 **Your last 10 backups**, kept in the browser: rename, download as a `.zip`, add one back, delete.
- ↩️ **Safe restore** of the slots and the projects you pick: it writes, reads back to verify and rolls back on failure. Your own samples are never left without a slot.
- 🎛️ **Slots** shown as the OP-Z's black keys, track by track: swap in zoon's engines or the OP-Z's own engines and kits, see what will change, then apply it in one tap.
- 🎹 **Engines**: zoon's curated synths, drums and effects, each with its guide and a player to try it in the browser before you install it.
- 📶 **Bluetooth** (experimental): no cable needed in Chrome or Edge (desktop, Android) or Bluefy (iPhone, iPad).
- 🧪 **Demo OP-Z**: a simulated device in the page, to try everything without hardware.
- ✈️ **Offline**: one self-contained HTML file, installable as an app.

## Engines

zoon's own engines cover every kind of OP-Z track: **synths** for bass, lead, arp and chord, **drums** for kick, snare, perc and sample, **fx** for the two send effects, **tape fx** for the tape track and **master fx** for the master track.

The [engines page](https://sinedied.github.io/zoon/#/engines) documents each one the way the OP-Z guide does (P1 and P2, the knobs that differ from the OS, what its keys play) and plays it right there: its own code on an on-screen OP-Z, from its keys, your computer keyboard or the mouse. Install them from the device page, in any slot that fits. More are on the way: see their [status](engines/README.md#status).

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

## Development

This repo also holds what zoon is built with: `@zoon/core`, the device package, the `opz` dev CLI, the engine SDK, simulator and lab, and documented research on the OP-Z. Start with the [developer guide](dev/README.md).

```bash
npm install
npm run dev   # the app on http://localhost:5190: try the demo OP-Z
```

## Credits

Thanks to [ioma8](https://github.com/ioma8/opz-firmware-notes), who first decrypted the OP-Z firmware, and to [op-free](https://github.com/mutlisensor/op-free) for showing the way. They made this work possible. None of this would exist without [teenage engineering](https://teenage.engineering), who dreamed up such a unique little device.

zoon includes third-party code under its own licenses: see [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).

⭐ If you like zoon, star it on GitHub, or support it on [GitHub Sponsors](https://github.com/sponsors/sinedied) or [Ko-fi](https://ko-fi.com/sinedied).
