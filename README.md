<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/icons/zoon-dark.svg">
    <img src="docs/icons/zoon.svg" alt="zoon" width="200">
  </picture>
</h1>

**New life for your OP-Z.**

[![Ko-fi](https://img.shields.io/badge/ko--fi-support-f6c700?style=flat-square&labelColor=3a3b3f&logo=kofi&logoColor=white)](https://ko-fi.com/sinedied) [![Engines](https://img.shields.io/badge/engines-16-e8392c?style=flat-square&labelColor=3a3b3f)](https://sinedied.github.io/zoon/#/engines) [![CI](https://img.shields.io/github/actions/workflow/status/sinedied/zoon/ci.yml?branch=main&style=flat-square&labelColor=3a3b3f&label=ci)](https://github.com/sinedied/zoon/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-GPL--3.0--or--later-3b7cf0?style=flat-square&labelColor=3a3b3f)](LICENSE)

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

---

zoon takes your OP-Z into uncharted territory of sound: new synths, drums and effects compatible with the official firmware. Hear it in the browser, then install it in a tap, after a backup that puts everything back if you change your mind. It runs in the browser, works offline and installs as an app.

> *zoon is an independent, unsupported project, not affiliated with teenage engineering. OP-Z is teenage engineering's product and trademark, and zoon ships none of their firmware, engines, keys or artwork.*

## Features

- 🎹 **New synths, drums and effects** for your OP-Z, each with its guide and a player to try it before you install it.
- 🎚️ **Sample editor**: turn any sound into OP-Z drum kits and synth samples. Edit your samples and save them in OP-Z audio format.
- 🎛️ **Synths beyond P1 and P2**: taking over the filter, envelope or other knobs as new controls, for a far wider range of sounds.
- 🥁 **Drum synths**: tired of same old sample kits? zoon's drum machines brings real synthesized drums.
- 📼 **New tape and master effects**: replace the fixed tape and master chorus with all new effects! zoon brings gates, modulation, compression, drive and more.
- 💾 **One-tap backup**: backup just your plug config, or includes your projects.
- 📶 **USB or Bluetooth**: plug in a USB-C cable, or go wireless in Chrome or Edge (desktop, Android) or Bluefy (iPhone, iPad).
- ✈️ **Offline**: one self-contained HTML file, installable as an app.

## Engines

zoon's engines cover every kind of OP-Z track: **synths** for bass, lead, arp and chord, **drums** for kick, snare, perc and sample, **fx** for the two send effects, **tape fx** for the tape track and **master fx** for the master track.

The [engines page](https://sinedied.github.io/zoon/#/engines) documents each one the way the OP-Z guide does (P1 and P2, the knobs that differ from the OS, what its keys play) and plays it right there: its own code on an on-screen OP-Z, from its keys, your computer keyboard or the mouse. Install them from the device page, in any slot that fits.

More engines, made by OP-Z users, are shared in [zoon-community](https://github.com/sinedied/zoon-community): turn on **community** on the engines page to list them.

> [!WARNING]
> zoon engines, the community's included, can't be used alongside other custom engines: their memory slots may clash and leave your OP-Z unusable. If you installed any before, back up your OP-Z and factory reset it before using zoon.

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

Made one you'd like to share? Publish it in [zoon-community](https://github.com/sinedied/zoon-community) (`npm run opz -- new wobble --community`), where zoon's app lists it.

Setup, toolchains and the whole workflow are in the [developer guide](dev/README.md), the engine ABI in [dev/docs/engines.md](dev/docs/engines.md) and the SDK in [dev/sdk](dev/sdk/README.md), and what zoon knows about the OP-Z in the [docs](dev/docs/README.md).

## Supporting zoon

If you enjoy using zoon, consider supporting its development by giving it a star ⭐ on GitHub and buying me [a cup of coffee](https://ko-fi.com/sinedied).

<!-- You can also support all my open-source projects through [GitHub Sponsors](https://github.com/sponsors/sinedied). -->

## Credits

Thanks to [ioma8](https://github.com/ioma8/opz-firmware-notes), who first decrypted the OP-Z firmware, and to [op-free](https://github.com/mutlisensor/op-free) for showing the way. They made this work possible. None of this would exist without [teenage engineering](https://teenage.engineering), who dreamed up such a unique little device.

zoon includes third-party code under its own licenses: see [THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).
