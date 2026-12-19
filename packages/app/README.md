# zoon app

The web app: back up and restore an OP-Z, change its slots, install zoon's engines and read their guide on the engines page, or try it all on a demo OP-Z. Vite + Lit + TypeScript, built into one offline `dist/index.html`, deployed to GitHub Pages by [pages.yml](../../.github/workflows/pages.yml). Who it's for and how it looks: [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md).

```bash
npm run dev            # http://localhost:5190 (strict port: open the running one)
npm run build          # packages/app/dist/index.html
```

Routes: `#/` (the device), `#/engines`, `#/engines/<name>`, `#/samples` (the samples page) and `#/about`. All device work goes through [@zoon/core](../core/README.md): components never talk to the OP-Z.

## Build

Vite plugins in [scripts/](scripts/) keep the app one self-contained file:

- **catalog** embeds every `engines/<name>/` with a `dist/` build as `virtual:zoon-catalog`, checked with `verifyEngine`. The dev server adds engines from their `build/` and the test engines of `dev/engines/test/`, so a fresh build can be tried on an OP-Z.
- **player-wasm** and **worklet** serve the engines page's player. The dev server builds each engine from its source.
- **notices** puts `docs/THIRD_PARTY_NOTICES.md` into the HTML, **favicon** inlines the icon.

`node packages/app/scripts/make-icons.ts` renders the PNG icons from `docs/icons/app-icon.svg`, `make-og.ts` the link preview card and the GitHub social previews (zoon's, and zoon-community's when `community/` is cloned), `make-engines-art.ts` the README's engines art (`docs/images/`, redrawn by `opz catalog`, checked by a test).

## Layout

| Path | What |
|---|---|
| [src/components/](src/components/) | The `oz-*` elements, `views/` for the device, engines, samples and about pages, `samples/` for the samples page's rows, waveforms, knobs, kit menu and sheets |
| [src/state/](src/state/) | The controller (`app.ts`, every user action), the store, slots, the player, progress |
| [src/flows/](src/flows/) | Restore and slot changes: read, plan, write, verify |
| [src/services/](src/services/) | Browser services: Web MIDI, Web Bluetooth, the demo OP-Z, the catalog, backups in IndexedDB, preferences, the engines page's model |
| [src/audio/](src/audio/) | The engines page's player: the AudioWorklet, the WebAssembly module's API, the loop. The samples page's decoding (any sound to mono 16-bit 44.1 kHz), audition and render (a drum key as it plays) |
| [src/styles/](src/styles/) | Design tokens and shared styles |
| [public/](public/) | PWA icons, manifest and service worker |

The lab reuses `@zoon/app/*` (`package.json` `exports`): the drawn OP-Z, the knob gesture, the player's audio, the styles.

## Tests

- `npx vitest run --project app` (happy-dom).
- `npm run test:e2e`: Playwright against the built app and the demo OP-Z, on a phone, an iPhone (WebKit), a tablet and a desktop.
